const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { randomUUID } = require('node:crypto');
global.Observed = target => target;
const output = path.resolve('.local/ci/logic/dist');
const load = file => require(path.join(output, file));
const { HttpClient } = load('core/network/HttpClient.js');
const { HttpConfig, HttpMethod, HttpResponse, HttpStreamResponse } = load('core/network/HttpTypes.js');
const { CancellationToken } = load('core/network/CancellationToken.js');
const { AppError } = load('core/error/AppError.js');
const { Book, BookFormat } = load('domain/model/Book.js');
const { RemoteBookSource } = load('domain/model/RemoteBookSource.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { ReadingRecord } = load('domain/model/ReadingRecord.js');
const { AccountSession } = load('domain/model/AccountSession.js');
const { DownloadState } = load('domain/model/ShelfEntry.js');
const { BookSnapshot } = load('data/local/BookSnapshot.js');
const { BookFileValidator } = load('data/local/BookFileValidator.js');
const { MemoryBookshelfRepository } = load('data/local/MemoryBookshelfRepository.js');
const { BookshelfViewModel } = load('features/bookshelf/BookshelfViewModel.js');
const { ReaderViewModel } = load('features/reader/ReaderViewModel.js');
const { AppContainer } = load('app/AppContainer.js');
const origin = 'https://api.example.invalid';
const fileUrl = 'https://files.example.invalid/generated.pdf?ticket=synthetic';
const book = (format = BookFormat.PDF) => new Book('remote:1:hash', '测试书籍', '作者', format, '', '', false,
  '', 0.75, '#E8EEE7', undefined, new RemoteBookSource(origin, '1', 'hash'));
const localFile = () => new LocalBookFile('/sandbox/books/book.pdf', 100, 'PDF');
const ab = value => { const bytes = Buffer.from(value); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length); };
const pdf = Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog>> endobj\n%%EOF\n');
const json = (value, status = 200) => new HttpResponse(status, JSON.stringify(value));
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Only the SDK boundary is substituted. These checks exercise actual adapter source,
// desktop disk I/O and failure ordering, not the HarmonyOS filesystem/network service.
function native(relative, kits, timers = {}) {
  const source = fs.readFileSync(path.join('entry/src/main/ets', relative), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports, ArrayBuffer, Uint8Array, Map, Set, setTimeout, clearTimeout, ...timers,
    require: name => kits[name] ?? require(path.resolve(output, path.dirname(relative), name)) });
  return module.exports;
}
function nativeHttp(timers) {
  const tasks = [];
  const kit = { RequestMethod: HttpMethod, createHttp() {
    const result = deferred(), listeners = {};
    const task = { result, listeners, destroyed: 0,
      on: (name, callback) => { listeners[name] = callback; },
      requestInStream(url, options) { this.url = url; this.options = options; return result.promise; },
      emit: (name, value) => listeners[name]?.(value),
      destroy() { this.destroyed++; }
    };
    tasks.push(task); return task;
  } };
  const { HarmonyHttpTransport } = native('platform/network/HarmonyHttpTransport.ets', { '@kit.NetworkKit': { http: kit } }, timers);
  return { tasks, client: new HttpClient(new HarmonyHttpTransport()) };
}

test('native streaming exceeds the buffered 5 MiB limit with bounded chunks and actual byte progress', async () => {
  const f = nativeHttp(); let bytes = 0, largest = 0; const progress = [];
  const size = 6 * 1024 * 1024;
  const pending = f.client.streamTo(fileUrl, { write: chunk => { bytes += chunk.byteLength; largest = Math.max(largest, chunk.byteLength); } },
    { onProgress: (received, total) => progress.push([received, total]) });
  const task = f.tasks[0]; task.emit('headersReceive', { 'Content-Length': String(size) });
  const chunk = new ArrayBuffer(64 * 1024);
  for (let index = 0; index < size / chunk.byteLength; index++) task.emit('dataReceive', chunk);
  task.emit('dataEnd'); let finished = false; pending.then(() => { finished = true; });
  await turn(); assert.equal(finished, false); task.result.resolve(200);
  assert.equal((await pending).receivedBytes, size); assert.equal(bytes, size); assert.equal(largest, chunk.byteLength);
  assert.deepEqual(progress.at(-1), [size, size]); assert.equal(task.destroyed, 1);
  assert.equal(task.options.usingCache, false); assert.equal(task.options.maxLimit, undefined);
  assert.equal(task.options.readTimeout, 300000); assert.equal(task.options.header.cookie, undefined);
});

test('streaming handles status before dataEnd and cancellation ignores all late SDK callbacks', async () => {
  const f = nativeHttp(); let bytes = 0;
  const pending = f.client.streamTo(fileUrl, { write: chunk => { bytes += chunk.byteLength; } });
  const task = f.tasks[0]; task.result.resolve(200); await turn(); assert.equal(task.destroyed, 0);
  task.emit('dataReceive', ab('abc')); task.emit('dataEnd');
  assert.equal((await pending).receivedBytes, 3); assert.equal(task.destroyed, 1);
  const token = new CancellationToken();
  const cancel = f.client.streamTo(fileUrl, { write: () => { throw new Error('must not write'); } }, { cancellation: token });
  const canceled = assert.rejects(cancel, { code: 'HTTP_CANCELLED' }); const late = f.tasks[1];
  token.cancel(); token.cancel(); await canceled;
  late.emit('dataReceive', ab('late')); late.emit('dataEnd'); late.result.resolve(200); await turn();
  assert.equal(late.destroyed, 1); assert.equal(bytes, 3);
  await assert.rejects(f.client.streamTo(fileUrl, { write() {} }, { cancellation: token }), { code: 'HTTP_CANCELLED' });
  assert.equal(f.tasks.length, 2);
});

test('streaming rejects partial/error statuses, bad lengths, compression, oversize and unsafe redirect headers', async () => {
  for (const [headers, status, data, expected, options] of [
    [{}, 206, '', 'HTTP_STATUS'], [{}, 403, '', 'HTTP_STATUS'], [{}, 500, '', 'HTTP_STATUS'],
    [{ 'content-length': '4' }, 200, 'abc', 'HTTP_INVALID_RESPONSE'],
    [{ 'content-length': '0' }, 200, 'abc', 'HTTP_INVALID_RESPONSE'],
    [{ 'content-length': 'garbage' }, 200, '', 'HTTP_INVALID_RESPONSE'],
    [{ 'content-length': ['3', '4'] }, 200, 'abc', 'HTTP_INVALID_RESPONSE'],
    [{ 'content-encoding': 'gzip' }, 200, 'abc', 'HTTP_INVALID_RESPONSE'],
    [{ 'content-length': '4' }, 200, '', 'DOWNLOAD_TOO_LARGE', { maxBytes: 3 }],
    [{}, 200, 'abcd', 'DOWNLOAD_TOO_LARGE', { maxBytes: 3 }],
    [{ location: 'http://insecure.example.invalid/file' }, 200, '', 'HTTP_INVALID_RESPONSE']
  ]) {
    const f = nativeHttp(); const pending = f.client.streamTo(fileUrl, { write() {} }, options);
    const rejected = assert.rejects(pending, { code: expected }); const task = f.tasks[0];
    task.emit('headersReceive', headers); if (data) task.emit('dataReceive', ab(data));
    task.emit('dataEnd'); task.result.resolve(status); await rejected; assert.equal(task.destroyed, 1);
  }
});

test('stream sink failures and SDK timeouts are sanitized and file clients refuse account headers', async () => {
  const f = nativeHttp();
  const pending = f.client.streamTo(fileUrl, { write() { throw new AppError('FILE_WRITE', '空间不足'); } });
  const rejected = assert.rejects(pending, { code: 'FILE_WRITE', message: '空间不足' });
  f.tasks[0].emit('dataReceive', ab('a')); await rejected; assert.equal(f.tasks[0].destroyed, 1);
  const timeout = f.client.streamTo(fileUrl, { write() {} });
  const timedOut = assert.rejects(timeout, { code: 'HTTP_TIMEOUT' });
  f.tasks[1].result.reject({ code: 2300028, message: 'private address' }); await timedOut;
  assert.equal(f.tasks[1].destroyed, 1);
  for (const name of ['Authorization', 'Cookie', 'remix-userId', 'remix-userKey']) {
    const config = new HttpConfig(); config.headers = { [name]: 'synthetic' };
    const client = new HttpClient({ send: async () => { throw new Error('unexpected send'); }, stream: async () => { throw new Error('unexpected stream'); } }, config);
    await assert.rejects(client.streamTo(fileUrl, { write() {} }), { code: 'HTTP_INVALID_REQUEST' });
  }
});

test('native stream watchdog releases a stalled handle even if the SDK never signals completion', async () => {
  let timer, cleared = 0;
  const f = nativeHttp({ setTimeout: callback => { timer = callback; return 1; }, clearTimeout: () => { cleared++; } });
  const pending = f.client.streamTo(fileUrl, { write() {} });
  const rejected = assert.rejects(pending, { code: 'HTTP_TIMEOUT' });
  timer(); await rejected; assert.equal(cleared, 1); assert.equal(f.tasks[0].destroyed, 1);
  f.tasks[0].result.resolve(200); f.tasks[0].emit('dataEnd'); await turn(); assert.equal(cleared, 1);
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); }
  return (value ^ 0xffffffff) >>> 0;
}
function epub(entries = [ ['mimetype', 'application/epub+zip'], ['META-INF/container.xml', '<container/>'], ['package.opf', '<package/>'] ]) {
  const locals = [], central = []; let offset = 0;
  for (const [filename, body] of entries) {
    const name = Buffer.from(filename), data = Buffer.from(body), local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc32(data), 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, name, data); central.push(entry, name); offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function reader(data, hook = () => {}) {
  return { size: data.length, read: async (offset, length) => {
    hook(offset, length); assert.ok(length <= 65557); assert.ok(offset >= 0 && offset + length <= data.length);
    return new Uint8Array(data.subarray(offset, offset + length));
  } };
}

test('file validation detects PDF/EPUB from bytes, hides missing catalog format and rejects error pages or truncation', async () => {
  assert.equal(await BookFileValidator.validate(reader(pdf), BookFormat.Unknown), BookFormat.PDF);
  assert.equal(await BookFileValidator.validate(reader(epub()), BookFormat.Unknown), BookFormat.EPUB);
  const utf8 = epub(); utf8.writeUInt16LE(0x800, 6);
  utf8.writeUInt16LE(0x800, utf8.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 8);
  assert.equal(await BookFileValidator.validate(reader(utf8), BookFormat.EPUB), BookFormat.EPUB);
  await assert.rejects(BookFileValidator.validate(reader(pdf), BookFormat.EPUB), { code: 'DOWNLOAD_FORMAT_MISMATCH' });
  for (const data of [Buffer.alloc(0), Buffer.from('<html>challenge</html>'), Buffer.from('{"error":"quota"}'), pdf.subarray(0, pdf.length - 8), epub().subarray(0, -1),
    epub([['mimetype', 'application/epub+zip'], ['missing.xml', '<container/>'], ['package.opf', '<package/>']]),
    epub([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', '<container/>'], ['../package.opf', '<package/>']])]) {
    await assert.rejects(BookFileValidator.validate(reader(data), BookFormat.Unknown), { code: 'INVALID_BOOK_FILE' });
  }
  const token = new CancellationToken(); let reads = 0;
  await assert.rejects(BookFileValidator.validate(reader(epub(), () => { if (++reads === 2) token.cancel(); }), BookFormat.Unknown, token), { code: 'HTTP_CANCELLED' });
});

test('EPUB validation rejects inconsistent local headers, encrypted entries, duplicate paths and broken directory bounds', async () => {
  for (const mutate of [
    data => data.writeUInt16LE(1, 6),
    data => data.writeUInt32LE(0xffffffff, data.length - 6),
    data => { const offset = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); data[offset + 46] = 'x'.charCodeAt(0); },
    data => { const offset = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); data.writeUInt32LE(21, offset + 20); }
  ]) {
    const bytes = epub(); mutate(bytes);
    await assert.rejects(BookFileValidator.validate(reader(bytes), BookFormat.Unknown), { code: 'INVALID_BOOK_FILE' });
  }
  await assert.rejects(BookFileValidator.validate(reader(epub([['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<container/>'], ['META-INF/container.xml', '<other/>']])), BookFormat.EPUB), { code: 'INVALID_BOOK_FILE' });
});

function fileFixture(t) {
  const parent = path.resolve('.local/ci'); fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, 'download-'));
  const base = '/data/storage/el2/base/files'; const descriptors = new Set();
  const events = [], state = { shortWrite: 0, shortRead: 0, diskFull: false, failRename: false };
  const physical = logical => {
    assert.ok(logical.startsWith(base + '/')); const result = path.resolve(directory, logical.slice(base.length + 1));
    assert.ok(result.startsWith(directory + path.sep)); return result;
  };
  const close = file => { fs.closeSync(file.fd); descriptors.delete(file.fd); events.push('close'); };
  const kit = { OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4, READ_ONLY: 0 },
    access: async name => fs.existsSync(physical(name)),
    mkdir: async name => fs.mkdirSync(physical(name), { recursive: true }),
    stat: async name => fs.statSync(physical(name)),
    open: async name => { const fd = fs.openSync(physical(name), 'w+'); descriptors.add(fd); events.push('open'); return { fd }; },
    writeSync(fd, chunk) { if (state.diskFull) throw new Error('synthetic private path');
      events.push('write'); return fs.writeSync(fd, Buffer.from(chunk), 0, Math.min(state.shortWrite || chunk.byteLength, chunk.byteLength)); },
    fsync: async fd => { fs.fsyncSync(fd); events.push('fsync'); }, close: async file => close(file),
    createRandomAccessFile: async name => {
      const fd = fs.openSync(physical(name), 'r'); descriptors.add(fd); let position = 0;
      return { setFilePointer: offset => { position = offset; }, read: async buffer => {
        const count = fs.readSync(fd, Buffer.from(buffer), 0, Math.min(state.shortRead || buffer.byteLength, buffer.byteLength), position);
        position += count; return count;
      }, close: () => close({ fd }) };
    },
    rename: async (from, to) => { if (state.failRename) throw new Error('private path'); fs.renameSync(physical(from), physical(to)); events.push('rename'); },
    unlink: async name => { fs.unlinkSync(physical(name)); events.push('unlink'); },
    listFile: async name => fs.readdirSync(physical(name))
  };
  const { HarmonyBookFileStore } = native('platform/storage/HarmonyBookFileStore.ets', {
    '@kit.CoreFileKit': { fileIo: kit }, '@kit.AbilityKit': {}, '@kit.ArkTS': { util: { generateRandomUUID: randomUUID } }
  });
  const create = () => { const store = new HarmonyBookFileStore(); store.initialize({ filesDir: base }); return store; };
  t.after(() => {
    for (const fd of descriptors) fs.closeSync(fd);
    assert.equal(path.dirname(directory), parent); assert.match(path.basename(directory), /^download-/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { create, state, events, physical, base, descriptors };
}

test('native file store handles short writes/reads, flushes and atomically publishes a verified file', async t => {
  const f = fileFixture(t), store = f.create(); f.state.shortWrite = 7; f.state.shortRead = 3;
  const pending = await store.create(); pending.write(ab(pdf)); const file = await pending.complete(BookFormat.Unknown);
  assert.equal(file.format, 'PDF'); assert.equal(file.size, pdf.length); assert.equal(await store.verify(file), true);
  assert.deepEqual(fs.readFileSync(f.physical(file.uri)), pdf);
  assert.ok(f.events.indexOf('fsync') < f.events.indexOf('rename')); assert.equal(f.descriptors.size, 0);
  assert.equal(fs.readdirSync(path.dirname(f.physical(file.uri))).some(name => name.endsWith('.part')), false);
  assert.equal(book(BookFormat.Unknown).withLocalFile(file).formatLabel, 'PDF');
  const saved = book(BookFormat.Unknown).withLocalFile(file);
  const decoded = BookSnapshot.decode(BookSnapshot.encode(saved), saved.id);
  assert.equal(decoded.localFile.format, 'PDF'); store.release(file);
  const legacy = JSON.parse(BookSnapshot.encode(saved)); delete legacy.localFile.format;
  assert.equal(BookSnapshot.decode(JSON.stringify(legacy), saved.id).localFile.format, '');
  fs.truncateSync(f.physical(file.uri), 1); assert.equal(await store.verify(file), false);
});

test('native file store cleans invalid/canceled/failed transfers and refuses arbitrary file deletion', async t => {
  const f = fileFixture(t), store = f.create();
  for (const [data, fail, expected] of [[Buffer.from('<html>not a book</html>'), '', 'INVALID_BOOK_FILE'],
    [pdf, 'rename', 'FILE_WRITE'], [pdf, 'cancel', 'HTTP_CANCELLED'], [epub(), '', 'DOWNLOAD_FORMAT_MISMATCH']]) {
    const pending = await store.create(); pending.write(ab(data)); f.state.failRename = fail === 'rename';
    const token = new CancellationToken(); if (fail === 'cancel') token.cancel();
    await assert.rejects(pending.complete(BookFormat.PDF, token), { code: expected }); await pending.abort();
    assert.equal(f.descriptors.size, 0);
    assert.deepEqual(fs.readdirSync(f.physical(f.base + '/books')), []); f.state.failRename = false;
  }
  const pending = await store.create(); f.state.diskFull = true;
  assert.throws(() => pending.write(ab(pdf)), { code: 'FILE_WRITE' }); await pending.abort();
  await assert.rejects(store.discard(new LocalBookFile(f.base + '/books/../private.pdf', 1)), { code: 'FILE_STORAGE' });
});

test('startup recovery removes only owned abandoned files and preserves referenced, active and unrelated files', async t => {
  const f = fileFixture(t), store = f.create(); const published = await store.create(); published.write(ab(epub()));
  const retained = await published.complete(BookFormat.Unknown); store.release(retained);
  const orphan = await store.create(); orphan.write(ab(pdf)); const abandoned = await orphan.complete(BookFormat.PDF); store.release(abandoned);
  const active = await store.create(); active.write(ab(pdf));
  const unrelated = f.physical(f.base + '/books/other.pdf'); fs.writeFileSync(unrelated, 'keep');
  await store.recover([retained]); assert.equal(await store.verify(retained), true); assert.equal(await store.verify(abandoned), false);
  assert.ok(fs.existsSync(unrelated)); assert.ok(fs.readdirSync(path.dirname(unrelated)).some(name => name.endsWith('.part')));
  await active.abort();
  const crashed = await store.create(); crashed.write(ab(pdf));
  // A second store models a process restart; close handles before recovering its orphan part.
  for (const fd of f.descriptors) fs.closeSync(fd); f.descriptors.clear();
  await f.create().recover([retained]); assert.equal(fs.readdirSync(path.dirname(unrelated)).some(name => name.endsWith('.part')), false);
});

function memoryFiles() {
  const state = { created: 0, aborted: 0, completed: 0, discarded: [], released: [], recovered: [], ready: true };
  const files = { state,
    create: async () => { state.created++; return { write() {}, complete: async () => { state.completed++; return localFile(); }, abort: async () => { state.aborted++; } }; },
    verify: async () => state.ready, discard: async file => { state.discarded.push(file); },
    release: file => state.released.push(file), recover: async files => { state.recovered.push(files); }
  };
  return files;
}
async function authenticatedApp(transport, files = memoryFiles()) {
  const app = new AppContainer(transport, origin, undefined, undefined, undefined, files);
  await app.api.sessions.set('42', 'synthetic-key', new AccountSession('42', 'Reader')); return { app, files };
}

test('production downloader obtains a fresh link for each attempt and sends no credentials or cookies to file hosts', async () => {
  const calls = [], progress = []; let attempts = 0;
  const { app, files } = await authenticatedApp({ send: async (request, signal) => {
    calls.push(request); assert.equal(request.headers['remix-userkey'], 'synthetic-key'); assert.ok(signal);
    return json({ success: 1, file: { downloadLink: fileUrl } });
  }, stream: async (request, sink) => {
    attempts++; calls.push(request);
    for (const key of ['remix-userkey', 'remix-userid', 'cookie', 'authorization']) assert.equal(request.headers[key], undefined);
    assert.equal(request.headers['accept-encoding'], 'identity');
    if (attempts === 1) return new HttpStreamResponse(403, {}, 0);
    sink.headers({}); sink.write(ab('abc')); return new HttpStreamResponse(200, {}, 3);
  } });
  await assert.rejects(app.downloader.download(book(), () => {}, new CancellationToken()), { code: 'DOWNLOAD_LINK_EXPIRED' });
  assert.equal(files.state.aborted, 1); assert.equal(app.api.sessions.display.accountId, '42');
  const result = await app.downloader.download(book(), (...args) => progress.push(args), new CancellationToken());
  assert.equal(result.uri, localFile().uri); assert.equal(files.state.completed, 1); assert.deepEqual(progress, [[-1, 3, 0]]);
  assert.equal(calls.filter(request => request.url.endsWith('/file')).length, 2);
});

test('download quota/rate/auth failures stay distinct; ordinary access limits retain the secure session', async () => {
  for (const [response, code, keepSession] of [
    [json({ success: 0, error: 'Daily download limit reached' }), 'DOWNLOAD_LIMIT', true],
    [json({ success: 0, error: 'download quota exceeded' }, 403), 'DOWNLOAD_LIMIT', true],
    [new HttpResponse(429, 'private body'), 'DOWNLOAD_RATE_LIMIT', true],
    [new HttpResponse(403, '<html>challenge</html>'), 'HTTP_STATUS', true],
    [json({ success: 0, error: 'Please login' }), 'AUTH_REQUIRED', false]
  ]) {
    const { app, files } = await authenticatedApp({ send: async () => response });
    await assert.rejects(app.downloader.download(book(), () => {}), { code });
    assert.equal(app.api.sessions.display !== undefined, keepSession); assert.equal(files.state.created, 0);
  }
  const files = memoryFiles(), app = new AppContainer({ send: async () => { throw new Error('must require login first'); } }, origin, undefined, undefined, undefined, files);
  await assert.rejects(app.downloader.download(book(), () => {}), { code: 'AUTH_REQUIRED' }); assert.equal(files.state.created, 0);
  const unsupported = new Book('remote:2:hash', 'MOBI book', '', BookFormat.Unknown, '', '', false,
    '', 0.75, '#E8EEE7', undefined, new RemoteBookSource(origin, '2', 'hash', '', 'MOBI'));
  await assert.rejects(app.downloader.download(unsupported, () => {}), { code: 'UNSUPPORTED_BOOK_FORMAT' });
});

test('canceling during link lookup or file validation cannot publish a file or invalidate the session', async () => {
  const request = deferred(), started = deferred();
  const { app, files } = await authenticatedApp({ send: async () => { started.resolve(); return request.promise; } });
  const token = new CancellationToken(); const pending = app.downloader.download(book(), () => {}, token);
  const rejected = assert.rejects(pending, { code: 'HTTP_CANCELLED' }); await started.promise; token.cancel();
  request.resolve(json({ success: 1, downloadLink: fileUrl })); await rejected;
  assert.equal(files.state.created, 0); assert.equal(app.api.sessions.display.accountId, '42');
  const validating = deferred(), validateStarted = deferred(), token2 = new CancellationToken();
  files.create = async () => ({ write() {}, complete: async () => { validateStarted.resolve(); return validating.promise; }, abort: async () => { files.state.aborted++; } });
  const f = await authenticatedApp({ send: async () => json({ success: 1, downloadLink: fileUrl }), stream: async (_request, sink) => {
    sink.write(ab('abc')); return new HttpStreamResponse(200, {}, 3);
  } }, files);
  const late = f.app.downloader.download(book(), () => {}, token2); const canceled = assert.rejects(late, { code: 'HTTP_CANCELLED' });
  await validateStarted.promise; token2.cancel(); validating.resolve(localFile()); await canceled; assert.equal(files.state.aborted, 1);
});

function shelfFixture(downloader, files = memoryFiles()) {
  const original = book(), record = new ReadingRecord(original, 0.4, 'epubcfi(/6/2)', 100);
  const repository = new MemoryBookshelfRepository([original], [record]);
  const shelf = new BookshelfViewModel(repository, { importBook: async () => undefined }, downloader, files);
  return { original, record, repository, shelf, files };
}

test('reader opening a newer unavailable book clears pending state and ignores the older file verification', async () => {
  const files = memoryFiles(), verify = deferred(); files.verify = async () => verify.promise;
  const reader = new ReaderViewModel(new MemoryBookshelfRepository(), files);
  const old = reader.open(book().withLocalFile(localFile())); assert.equal(reader.busy, true);
  assert.equal(await reader.open(book()), false); assert.equal(reader.busy, false);
  verify.resolve(true); assert.equal(await old, false); assert.equal(reader.busy, false); assert.match(reader.message, /尚无本地文件/);
});
