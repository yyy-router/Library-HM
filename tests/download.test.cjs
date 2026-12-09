const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { randomUUID } = require('node:crypto');
const { deflateRawSync } = require('node:zlib');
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
  const token = new CancellationToken(); let canceledWrites = 0;
  const cancel = f.client.streamTo(fileUrl, { write: () => { canceledWrites++; throw new Error('must not write'); } }, { cancellation: token });
  const canceled = assert.rejects(cancel, { code: 'HTTP_CANCELLED' }); const late = f.tasks[1];
  token.cancel(); token.cancel(); await canceled;
  late.emit('dataReceive', ab('late')); late.emit('dataEnd'); late.result.resolve(200); await turn();
  assert.equal(late.destroyed, 1); assert.equal(bytes, 3);
  assert.equal(canceledWrites, 0);
  await assert.rejects(f.client.streamTo(fileUrl, { write() {} }, { cancellation: token }), { code: 'HTTP_CANCELLED' });
  assert.equal(f.tasks.length, 2);
});

test('streaming honors explicit read timeouts separately from the transfer deadline', async () => {
  for (const [options, read, transfer, deadline] of [
    [{}, 300000, 300000, 300000],
    [{ readTimeoutMs: 1000 }, 1000, 300000, 12000],
    [{ readTimeoutMs: 9000, transferTimeoutMs: 40000 }, 9000, 40000, 20000],
    [{ readTimeoutMs: 60000, transferTimeoutMs: 1000 }, 60000, 1000, 1000]
  ]) {
    let timer, delay;
    const f = nativeHttp({ setTimeout: (callback, ms) => { timer = callback; delay = ms; return 1; }, clearTimeout() {} });
    const pending = f.client.streamTo(fileUrl, { write() {} }, options);
    assert.equal(f.tasks[0].options.readTimeout, read); assert.equal(delay, deadline);
    // Inspect the public port as well as native SDK options to keep both policies explicit.
    let prepared;
    await new HttpClient({ stream: async request => { prepared = request; return new HttpStreamResponse(200, {}, 0); } })
      .streamTo(fileUrl, { write() {} }, options);
    assert.equal(prepared.readTimeoutMs, read); assert.equal(prepared.transferTimeoutMs, transfer);
    const rejected = assert.rejects(pending, { code: 'HTTP_TIMEOUT' }); timer(); await rejected;
  }
});

test('stream response headers reject conflicts across every case variant independent of insertion order', async () => {
  for (const headers of [
    { 'Content-Length': '3', 'content-length': '4' }, { 'content-length': '4', 'Content-Length': '3' },
    { 'Content-Length': ['3', '3'], 'content-length': '4' },
    { 'Content-Length': '3', 'content-length': '3', 'CONTENT-LENGTH': '4' },
    { location: 'https://example.invalid/a', Location: 'http://insecure.example.invalid/b' }
  ]) {
    const f = nativeHttp(), pending = f.client.streamTo(fileUrl, { write() {} });
    const rejected = assert.rejects(pending, { code: 'HTTP_INVALID_RESPONSE' });
    f.tasks[0].emit('headersReceive', headers); await rejected; assert.equal(f.tasks[0].destroyed, 1);
  }
  for (const headers of [{ 'cOnTeNt-LeNgTh': '3' }, { 'Content-Length': ['3', '3'], 'content-length': '3' }]) {
    const f = nativeHttp(), pending = f.client.streamTo(fileUrl, { write() {} });
    f.tasks[0].emit('headersReceive', headers); f.tasks[0].emit('dataReceive', ab('abc'));
    f.tasks[0].emit('dataEnd'); f.tasks[0].result.resolve(200); assert.equal((await pending).receivedBytes, 3);
  }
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
function epub(entries = [ ['mimetype', 'application/epub+zip'], ['META-INF/container.xml', '<container/>'], ['package.opf', '<package/>'] ], options = {}) {
  const locals = [], central = []; let offset = 0;
  for (const [filename, body] of entries) {
    const name = Buffer.from(filename), data = Buffer.from(body), local = Buffer.alloc(30), entry = Buffer.alloc(46);
    const method = filename !== 'mimetype' && options.deflate ? 8 : 0;
    const payload = method === 8 ? deflateRawSync(data) : data;
    const descriptor = filename !== 'mimetype' && options.descriptor;
    const extended = filename !== 'mimetype' && options.zip64Entries;
    const offsetOnly = options.zip64OffsetsOnly;
    const localExtra = extended ? Buffer.alloc(20) : Buffer.alloc(0);
    const centralExtra = extended ? Buffer.alloc(28) : offsetOnly ? Buffer.alloc(12) : Buffer.alloc(0);
    if (extended) {
      localExtra.writeUInt16LE(1); localExtra.writeUInt16LE(16,2);
      localExtra.writeBigUInt64LE(BigInt(descriptor ? 0 : data.length),4);
      localExtra.writeBigUInt64LE(BigInt(descriptor ? 0 : payload.length),12);
      centralExtra.writeUInt16LE(1); centralExtra.writeUInt16LE(24,2);
      centralExtra.writeBigUInt64LE(BigInt(data.length),4); centralExtra.writeBigUInt64LE(BigInt(payload.length),12);
      centralExtra.writeBigUInt64LE(BigInt(offset),20);
    } else if (offsetOnly) {
      centralExtra.writeUInt16LE(1); centralExtra.writeUInt16LE(8,2); centralExtra.writeBigUInt64LE(BigInt(offset),4);
    }
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14);
    local.writeUInt16LE(extended ? 45 : 20,4); local.writeUInt16LE(descriptor ? 8 : 0,6); local.writeUInt16LE(method,8);
    local.writeUInt32LE(extended ? 0xffffffff : descriptor ? 0 : payload.length, 18);
    local.writeUInt32LE(extended ? 0xffffffff : descriptor ? 0 : data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(localExtra.length,28);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(extended || offsetOnly ? 45 : 20,6); entry.writeUInt16LE(descriptor ? 8 : 0,8); entry.writeUInt16LE(method,10);
    entry.writeUInt32LE(crc32(data), 16); entry.writeUInt32LE(extended ? 0xffffffff : payload.length, 20);
    entry.writeUInt32LE(extended ? 0xffffffff : data.length, 24); entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(centralExtra.length,30); entry.writeUInt32LE(extended || offsetOnly ? 0xffffffff : offset, 42);
    const trailer = descriptor ? Buffer.alloc(extended ? 24 : 16) : Buffer.alloc(0);
    if (descriptor) {
      trailer.writeUInt32LE(0x08074b50); trailer.writeUInt32LE(crc32(data),4);
      if (extended) { trailer.writeBigUInt64LE(BigInt(payload.length),8); trailer.writeBigUInt64LE(BigInt(data.length),16); }
      else { trailer.writeUInt32LE(payload.length,8); trailer.writeUInt32LE(data.length,12); }
    }
    locals.push(local, name, localExtra, payload, trailer); central.push(entry, name, centralExtra);
    offset += local.length + name.length + localExtra.length + payload.length + trailer.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function withZip64Directory(bytes, sentinels = false, commentLength = 0) {
  const end = Buffer.from(bytes.subarray(-22)), record = Buffer.alloc(56), locator = Buffer.alloc(20);
  record.writeUInt32LE(0x06064b50); record.writeBigUInt64LE(44n,4); record.writeUInt16LE(45,12); record.writeUInt16LE(45,14);
  record.writeBigUInt64LE(BigInt(end.readUInt16LE(8)),24); record.writeBigUInt64LE(BigInt(end.readUInt16LE(10)),32);
  record.writeBigUInt64LE(BigInt(end.readUInt32LE(12)),40); record.writeBigUInt64LE(BigInt(end.readUInt32LE(16)),48);
  locator.writeUInt32LE(0x07064b50); locator.writeBigUInt64LE(BigInt(bytes.length-22),8); locator.writeUInt32LE(1,16);
  if (sentinels) { end.writeUInt16LE(0xffff,8); end.writeUInt16LE(0xffff,10); end.writeUInt32LE(0xffffffff,12); end.writeUInt32LE(0xffffffff,16); }
  end.writeUInt16LE(commentLength,20);
  return Buffer.concat([bytes.subarray(0,-22),record,locator,end,Buffer.alloc(commentLength)]);
}
function centralEntries(bytes) {
  const result = []; let position = bytes.readUInt32LE(bytes.length-6);
  for (let index = 0; index < bytes.readUInt16LE(bytes.length-12); index++) {
    result.push(position); position += 46 + bytes.readUInt16LE(position+28) + bytes.readUInt16LE(position+30) + bytes.readUInt16LE(position+32);
  }
  return result;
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

test('EPUB sizes agree for stored and non-descriptor entries while valid streamed entries remain accepted', async () => {
  for (const options of [{}, { deflate: true }]) {
    const original = epub(undefined, options), at = centralEntries(original)[1];
    const local = original.readUInt32LE(at+42);
    for (const mutate of [
      bytes => bytes.writeUInt32LE(1,at+20),
      bytes => { bytes.writeUInt32LE(1,at+20); bytes.writeUInt32LE(1,at+24); },
      bytes => bytes.writeUInt32LE(1,local+18), bytes => bytes.writeUInt32LE(1,local+22)
    ]) {
      const bytes = Buffer.from(original); mutate(bytes);
      await assert.rejects(BookFileValidator.validate(reader(bytes),BookFormat.EPUB),{code:'INVALID_BOOK_FILE'});
    }
    assert.equal(await BookFileValidator.validate(reader(original),BookFormat.EPUB),BookFormat.EPUB);
    assert.equal(await BookFileValidator.validate(reader(epub(undefined,{...options,descriptor:true})),BookFormat.EPUB),BookFormat.EPUB);
  }
});

test('EPUB validation rejects nested local records even when all size fields and CRC headers agree', async () => {
  const bytes = epub(), [_, outer, inner] = centralEntries(bytes);
  const local = bytes.readUInt32LE(outer+42), dataStart = local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
  const directory = bytes.readUInt32LE(bytes.length-6), size = directory-dataStart, crc = crc32(bytes.subarray(dataStart,directory));
  bytes.writeUInt32LE(size,outer+20); bytes.writeUInt32LE(size,outer+24); bytes.writeUInt32LE(crc,outer+16);
  bytes.writeUInt32LE(size,local+18); bytes.writeUInt32LE(size,local+22); bytes.writeUInt32LE(crc,local+14);
  assert.ok(bytes.readUInt32LE(inner+42)>dataStart);
  await assert.rejects(BookFileValidator.validate(reader(bytes),BookFormat.EPUB),{code:'INVALID_BOOK_FILE'});
  assert.equal(await BookFileValidator.validate(reader(epub()),BookFormat.EPUB),BookFormat.EPUB);
});

test('ZIP64 directories, offset-only extras and local sizes resolve within application limits', async () => {
  for (const options of [{},{zip64OffsetsOnly:true},{zip64Entries:true},{zip64Entries:true,deflate:true},
    {zip64Entries:true,descriptor:true},{zip64Entries:true,descriptor:true,deflate:true}]) {
    const classic = epub(undefined,options);
    assert.equal(await BookFileValidator.validate(reader(classic),BookFormat.EPUB),BookFormat.EPUB);
    for (const sentinels of [false,true]) {
      assert.equal(await BookFileValidator.validate(reader(withZip64Directory(classic,sentinels)),BookFormat.EPUB),BookFormat.EPUB);
    }
  }
  assert.equal(await BookFileValidator.validate(reader(withZip64Directory(epub(),true,65535)),BookFormat.EPUB),BookFormat.EPUB);
});

test('ZIP64 rejects unsafe values, missing or contradictory extra fields and inconsistent end records', async () => {
  const original = withZip64Directory(epub(),true), recordOffset = original.length-98, locatorOffset = original.length-42;
  for (const mutate of [
    bytes => bytes.writeBigUInt64LE(9007199254740992n,locatorOffset+8),
    bytes => bytes.writeUInt32LE(2,locatorOffset+16),
    bytes => bytes.writeBigUInt64LE(43n,recordOffset+4),
    bytes => bytes.writeBigUInt64LE(4n,recordOffset+32),
    bytes => bytes.writeUInt32LE(1,recordOffset+16),
    bytes => bytes.writeUInt16LE(4,bytes.length-12),
    bytes => bytes.writeBigUInt64LE(1n,recordOffset+48)
  ]) {
    const bytes = Buffer.from(original); mutate(bytes);
    await assert.rejects(BookFileValidator.validate(reader(bytes),BookFormat.EPUB),{code:'INVALID_BOOK_FILE'});
  }
  const extended = epub(undefined,{zip64Entries:true}), at = centralEntries(extended)[1];
  const extra = at+46+extended.readUInt16LE(at+28);
  const local = Number(extended.readBigUInt64LE(extra+20));
  for (const mutate of [
    bytes => bytes.writeUInt16LE(2,extra), bytes => bytes.writeUInt16LE(65535,extra+2),
    bytes => bytes.writeBigUInt64LE(9007199254740992n,extra+4),
    bytes => bytes.writeBigUInt64LE(1n,extra+4),
    bytes => bytes.writeUInt32LE(1,local+18)
  ]) {
    const bytes = Buffer.from(extended); mutate(bytes);
    await assert.rejects(BookFileValidator.validate(reader(bytes),BookFormat.EPUB),{code:'INVALID_BOOK_FILE'});
  }
});

test('production download validates and persists actual disk bytes before a restarted shelf can open them offline', async t => {
  const f = fileFixture(t), store = f.create(), repository = new MemoryBookshelfRepository([book(BookFormat.Unknown)]);
  const transport = { send: async request => {
    assert.ok(request.url.endsWith('/file')); return json({ success: 1, file: { downloadLink: fileUrl } });
  }, stream: async (_request, sink) => {
    sink.headers({ 'content-length': String(pdf.length) });
    for (let index = 0; index < pdf.length; index += 11) sink.write(ab(pdf.subarray(index, index + 11)));
    return new HttpStreamResponse(200, { 'content-length': String(pdf.length) }, pdf.length);
  } };
  const app = new AppContainer(transport, origin, undefined, undefined, repository, store);
  await app.api.sessions.set('42', 'synthetic-key', new AccountSession('42', 'Reader'));
  const shelf = new BookshelfViewModel(repository, app.importer, app.downloader, store); await shelf.load();
  await shelf.downloadBook(book(BookFormat.Unknown)); assert.equal(shelf.books[0].hasLocalFile(), true);
  const snapshot = BookSnapshot.encode((await repository.listBooks())[0]);
  await app.account.signOut();
  const restoredBook = BookSnapshot.decode(snapshot, book().id);
  const restoredRepository = new MemoryBookshelfRepository([restoredBook]);
  const restoredStore = f.create();
  const restoredShelf = new BookshelfViewModel(restoredRepository, app.importer, app.downloader, restoredStore);
  await restoredShelf.load(); assert.equal(restoredShelf.entries[0].download.state, DownloadState.Downloaded);
  assert.deepEqual(fs.readFileSync(f.physical(restoredShelf.books[0].localUri)), pdf);
  assert.equal(await new ReaderViewModel(restoredRepository, restoredStore).open(restoredShelf.books[0]), true);
  fs.unlinkSync(f.physical(restoredBook.localUri)); await restoredShelf.load();
  assert.equal(restoredShelf.entries[0].download.state, DownloadState.NotDownloaded);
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

test('bookshelf blocks duplicates and reading while saving; only verified, registered files become downloaded', async () => {
  const transfer = deferred(), registration = deferred(), saving = deferred(); let calls = 0;
  const f = shelfFixture({ download: async (_book, progress) => { calls++; progress(-1, 100, 0); return transfer.promise; } });
  await f.shelf.load(); const realSave = f.repository.saveLocalFile.bind(f.repository);
  f.repository.saveLocalFile = async (...args) => { saving.resolve(); await registration.promise; return realSave(...args); };
  const pending = f.shelf.downloadBook(f.original); await f.shelf.downloadBook(f.original);
  assert.equal(calls, 1); assert.equal(f.shelf.entries[0].download.progress, -1); assert.equal(f.shelf.entries[0].download.receivedBytes, 100);
  transfer.resolve(localFile()); await saving.promise;
  assert.equal(f.shelf.entries[0].download.state, DownloadState.Saving); assert.equal(f.shelf.books[0].hasLocalFile(), false);
  f.shelf.cancelDownload(f.original); assert.equal(f.shelf.entries[0].download.state, DownloadState.Saving);
  registration.resolve(); await pending;
  assert.equal(f.shelf.entries[0].download.state, DownloadState.Downloaded); assert.equal(f.shelf.books[0].hasLocalFile(), true);
  assert.equal((await f.repository.listHistory())[0].progress, 0.4); assert.equal(f.files.state.discarded.length, 0);
});

test('cancel waits for cleanup, preserves history and isolates late progress from a subsequent retry', async () => {
  const transfers = [deferred(), deferred()]; const callbacks = []; let index = 0;
  const f = shelfFixture({ download: async (_book, progress) => { callbacks.push(progress); return transfers[index++].promise; } });
  await f.shelf.load(); const first = f.shelf.downloadBook(f.original); f.shelf.cancelDownload(f.original);
  await f.shelf.downloadBook(f.original); assert.equal(index, 1); assert.equal(f.shelf.entries[0].download.state, DownloadState.Canceling);
  transfers[0].resolve(localFile()); await first; assert.equal(f.files.state.discarded.length, 1);
  assert.equal(f.shelf.entries[0].download.state, DownloadState.NotDownloaded);
  const second = f.shelf.downloadBook(f.original); callbacks[0](0.9, 90, 100); callbacks[1](0.2, 20, 100);
  assert.equal(f.shelf.entries[0].download.progress, 0.2); assert.equal(f.shelf.books[0].hasLocalFile(), false);
  transfers[1].resolve(localFile()); await second; assert.equal((await f.repository.listHistory())[0].progress, 0.4);
});

test('database registration failure cleans a new orphan but a committed or uncertain file is not deleted', async () => {
  for (const mode of ['failed', 'committed', 'uncertain']) {
    const f = shelfFixture({ download: async () => localFile() }); await f.shelf.load();
    const save = f.repository.saveLocalFile.bind(f.repository);
    f.repository.saveLocalFile = async (...args) => {
      if (mode !== 'failed') await save(...args);
      if (mode === 'uncertain') f.repository.listBooks = async () => { throw new Error('unreadable'); };
      throw new AppError('DATABASE_WRITE', '数据库写入失败');
    };
    await f.shelf.downloadBook(f.original);
    assert.equal(f.files.state.discarded.length, mode === 'failed' ? 1 : 0);
    assert.equal(f.shelf.books[0].hasLocalFile(), mode === 'committed');
    assert.equal(f.shelf.entries[0].download.state, mode === 'committed' ? DownloadState.Downloaded : DownloadState.Failed);
  }
});

test('missing files restore as bookmarks without losing history; failed database reads never trigger orphan cleanup', async () => {
  const f = shelfFixture({ download: async () => localFile() });
  await f.repository.saveLocalFile(f.original.id, localFile()); f.files.state.ready = false;
  await f.shelf.load(); assert.equal(f.shelf.books[0].hasLocalFile(), false); assert.equal(f.shelf.history[0].progress, 0.4);
  assert.match(f.shelf.message, /丢失/); assert.equal(f.files.state.recovered.length, 1);
  assert.equal((await f.repository.listBooks())[0].hasLocalFile(), true);
  f.repository.listBooks = async () => { throw new AppError('DATABASE_READ', '数据库读取失败'); };
  await f.shelf.load(); assert.equal(f.files.state.recovered.length, 1); assert.equal(f.shelf.loadFailed, true);
  const reader = new ReaderViewModel(f.repository, f.files);
  assert.equal(await reader.open(f.original.withLocalFile(localFile())), false); assert.match(reader.message, /丢失/);
});

test('a concurrent reload cannot replace a completed download with an older bookmark snapshot', async () => {
  const transfer = deferred(), reading = deferred(), readStarted = deferred();
  const f = shelfFixture({ download: async () => transfer.promise }); await f.shelf.load();
  const pending = f.shelf.downloadBook(f.original); const list = f.repository.listBooks.bind(f.repository); let once = true;
  f.repository.listBooks = async () => { if (once) { once = false; const old = await list(); readStarted.resolve(); await reading.promise; return old; } return list(); };
  const reload = f.shelf.load(); await readStarted.promise; transfer.resolve(localFile()); await pending;
  reading.resolve(); await reload; assert.equal(f.shelf.books[0].hasLocalFile(), true);
});

test('reader opening a newer unavailable book clears pending state and ignores the older file verification', async () => {
  const files = memoryFiles(), verify = deferred(); files.verify = async () => verify.promise;
  const reader = new ReaderViewModel(new MemoryBookshelfRepository(), files);
  const old = reader.open(book().withLocalFile(localFile())); assert.equal(reader.busy, true);
  assert.equal(await reader.open(book()), false); assert.equal(reader.busy, false);
  verify.resolve(true); assert.equal(await old, false); assert.equal(reader.busy, false); assert.match(reader.message, /尚无本地文件/);
});

test('failed reader file checks invalidate only the stale local file and immediately allow a new download', async () => {
  const next = new LocalBookFile('/sandbox/books/replacement.pdf',200,'PDF'); let requests = 0;
  const f = shelfFixture({ download: async () => { requests++; f.files.state.ready = true; return next; } });
  await f.repository.saveLocalFile(f.original.id,localFile()); await f.shelf.load();
  const model = f.shelf.itemFor(f.original.id), rowKey = f.shelf.rows(3)[0].id;
  f.files.state.ready = false;
  const reader = new ReaderViewModel(f.repository,f.files);
  assert.equal(await reader.open(model.book),false); assert.equal(reader.invalidLocalFile.uri,localFile().uri);
  f.shelf.invalidateLocalFile(f.original.id,reader.invalidLocalFile);
  assert.equal(f.shelf.books[0].hasLocalFile(),false); assert.equal(f.shelf.history[0].progress,0.4);
  assert.equal(f.shelf.entries[0].download.state,DownloadState.NotDownloaded);
  assert.equal(f.shelf.itemFor(f.original.id),model); assert.equal(f.shelf.rows(3)[0].id,rowKey);
  assert.equal((await f.repository.listBooks())[0].localFile.uri,localFile().uri,'invalidation must not erase persisted metadata or history');
  await f.shelf.downloadBook(model.book);
  assert.equal(requests,1); assert.equal(model.book.localFile.uri,next.uri); assert.equal(model.download.state,DownloadState.Downloaded);
  f.shelf.invalidateLocalFile(f.original.id,localFile());
  assert.equal(model.book.localFile.uri,next.uri,'a late invalidation must not remove the replacement file');
  assert.equal(await reader.open(model.book),true); assert.equal(reader.invalidLocalFile,undefined);
  assert.equal((await f.repository.listHistory())[0].progress,0.4);
});

test('reader failure results distinguish missing files from history errors and ignore stale failed verification', async () => {
  const f = shelfFixture({ download: async () => localFile() });
  await f.repository.saveLocalFile(f.original.id,localFile()); await f.shelf.load();
  f.repository.getReadingRecord = async () => { throw new Error('history unavailable'); };
  const reader = new ReaderViewModel(f.repository,f.files);
  assert.equal(await reader.open(f.shelf.books[0]),false); assert.equal(reader.invalidLocalFile,undefined);
  assert.equal(f.shelf.books[0].hasLocalFile(),true);
  const oldCheck = deferred(); let checks = 0;
  f.files.verify = async () => ++checks === 1 ? oldCheck.promise : true;
  f.repository.getReadingRecord = async () => undefined;
  const stale = reader.open(f.shelf.books[0]); const newer = selected => new Book('new-book','另一册','',BookFormat.PDF,'','',false).withLocalFile(selected);
  assert.equal(await reader.open(newer(new LocalBookFile('/sandbox/books/new.pdf',300,'PDF'))),true);
  oldCheck.resolve(false); assert.equal(await stale,false); assert.equal(reader.invalidLocalFile,undefined);
  assert.equal(reader.book.id,'new-book'); assert.equal(reader.message,'');
});

test('download changes preserve row keys and card identity while later reading reorders the existing cards', async t => {
  let now = 1000; t.mock.method(Date, 'now', () => now);
  const transfer = deferred(), registration = deferred(), saving = deferred(); let report;
  const f = shelfFixture({ download: async (_book, progress) => { report = progress; return transfer.promise; } });
  const other = new Book('unrelated', '另一本书', '作者', BookFormat.PDF, '', '', false);
  await f.repository.addBook(other); await f.shelf.load();
  const rowKeys = f.shelf.rows(3).map(row => row.id), item = f.shelf.itemFor(f.original.id);
  const cardRow = f.shelf.cardRows(3)[0];
  const sibling = f.shelf.itemFor(other.id), siblingDownload = sibling.download;
  const save = f.repository.saveLocalFile.bind(f.repository);
  f.repository.saveLocalFile = async (...args) => { saving.resolve(); await registration.promise; return save(...args); };
  const pending = f.shelf.downloadBook(f.original);
  for (const [progress, received, total] of [[-1, 65536, 0], [-1, 524288, 0], [0.4, 40, 100], [1, 100, 100]]) {
    now += 200; report(progress, received, total);
    assert.deepEqual(f.shelf.rows(3).map(row => row.id), rowKeys);
    assert.equal(f.shelf.itemFor(f.original.id), item);
    assert.equal(f.shelf.cardRows(3)[0].id, cardRow.id);
    assert.equal(f.shelf.cardRows(3)[0].items[0], cardRow.items[0]);
    assert.equal(item.book, f.original, 'progress must not replace the cover book');
    assert.equal(item.download.progress, progress); assert.equal(item.download.receivedBytes, received);
    assert.equal(f.shelf.itemFor(other.id), sibling); assert.equal(sibling.download, siblingDownload);
  }
  transfer.resolve(localFile()); await saving.promise;
  assert.equal(item.download.state, DownloadState.Saving);
  assert.deepEqual(f.shelf.rows(3).map(row => row.id), rowKeys);
  registration.resolve(); await pending;
  assert.equal(f.shelf.itemFor(f.original.id), item); assert.equal(item.download.state, DownloadState.Downloaded);
  assert.equal(item.book.hasLocalFile(), true); assert.equal(item.book.localFile.uri, localFile().uri);
  assert.deepEqual(f.shelf.rows(3).map(row => row.id), rowKeys);
  await f.repository.saveReadingRecord(new ReadingRecord(item.book, 0.7, 'epubcfi(/6/4)', 200));
  await f.shelf.load(); assert.equal(f.shelf.itemFor(f.original.id), item); assert.equal(item.progress, 0.7);
  assert.deepEqual(f.shelf.rows(3).map(row => row.id), [JSON.stringify([f.original.id,other.id])]);
  assert.deepEqual(f.shelf.cardRows(3)[0].items, [item,sibling]);
});

test('cancel/retry, regrouping and metadata reload keep live card state without freezing stable-key nodes', async () => {
  const transfer = deferred();
  const f = shelfFixture({ download: async () => transfer.promise }); await f.shelf.load();
  const item = f.shelf.itemFor(f.original.id), keys = f.shelf.rows(3).map(row => row.id);
  const pending = f.shelf.downloadBook(f.original); f.shelf.cancelDownload(f.original);
  assert.equal(item.download.state, DownloadState.Canceling); assert.deepEqual(f.shelf.rows(3).map(row => row.id), keys);
  transfer.reject(new AppError('HTTP_CANCELLED', '取消')); await pending;
  assert.equal(item.download.state, DownloadState.NotDownloaded); assert.equal(f.shelf.itemFor(f.original.id), item);
  f.shelf.setQuery('no-match'); assert.equal(f.shelf.entries.length, 0);
  f.shelf.setQuery(''); assert.equal(f.shelf.itemFor(f.original.id), item);
  assert.equal(f.shelf.rows(2)[0].entries[0].book.id, f.original.id);
  assert.equal(f.shelf.cardRows(2)[0].items[0], item);
  const richer = new Book(f.original.id, f.original.title, f.original.author, f.original.format, '补齐的简介', '', false,
    '', 0.75, '#E8EEE7', undefined, f.original.source);
  await f.repository.enrichBook(richer); await f.shelf.load();
  assert.equal(f.shelf.itemFor(f.original.id), item); assert.equal(item.book.description, '补齐的简介');
  assert.deepEqual(f.shelf.rows(3).map(row => row.id), keys);
  f.shelf = new BookshelfViewModel(f.repository, { importBook: async () => undefined }, { download: async () => { throw new Error('synthetic'); } }, f.files);
  await f.shelf.load(); const failedItem = f.shelf.itemFor(f.original.id);
  await f.shelf.downloadBook(f.original); assert.equal(failedItem.download.state, DownloadState.Failed);
  assert.equal(f.shelf.itemFor(f.original.id), failedItem); assert.deepEqual(f.shelf.rows(3).map(row => row.id), keys);
});

test('removal cancels an active download, waits for cleanup and cannot be undone by late progress', async () => {
  const transfer = deferred(), cleanup = deferred(), cleaning = deferred(); let report, signal, calls = 0;
  const f = shelfFixture({ download: async (_book, callback, token) => { calls++; report = callback; signal = token; return transfer.promise; } });
  await f.shelf.load();
  const discard = f.files.discard.bind(f.files);
  f.files.discard = async file => { cleaning.resolve(); await cleanup.promise; await discard(file); };
  const download = f.shelf.downloadBook(f.original), removal = f.shelf.removeBook(f.original);
  assert.equal(signal.cancelled, true); assert.equal(f.shelf.removingBookId, f.original.id);
  assert.equal(await f.shelf.removeBook(f.original), false);
  await f.shelf.downloadBook(f.original); assert.equal(calls, 1);
  transfer.resolve(localFile()); await cleaning.promise;
  assert.equal((await f.repository.listBooks()).length, 1); assert.equal((await f.repository.listHistory()).length, 1);
  cleanup.resolve(); await download; assert.equal(await removal, true);
  report(0.8, 80, 100); assert.equal(f.shelf.entries.length, 0); assert.equal(f.shelf.history.length, 0);
  assert.equal((await f.repository.listBooks()).length, 0); assert.equal(f.files.state.discarded.length, 1);
  assert.equal(f.shelf.removingBookId, '');
});

test('removal waits for saving to commit before deleting its newly registered file', async () => {
  const saving = deferred(), release = deferred(); let token;
  const f = shelfFixture({ download: async (_book, _report, signal) => { token = signal; return localFile(); } });
  await f.shelf.load(); const save = f.repository.saveLocalFile.bind(f.repository);
  f.repository.saveLocalFile = async (...args) => { saving.resolve(); await release.promise; return save(...args); };
  const downloading = f.shelf.downloadBook(f.original); await saving.promise;
  const removal = f.shelf.removeBook(f.original); assert.equal(token.cancelled, false);
  assert.equal((await f.repository.listBooks()).length, 1); release.resolve(); await downloading;
  assert.equal(await removal, true); assert.equal(f.files.state.discarded[0].uri, localFile().uri);
  assert.equal(f.shelf.books.length, 0); assert.equal((await f.repository.listHistory()).length, 0);
});

test('failed removal retains files and history, clears busy state and allows retry', async () => {
  const f = shelfFixture({ download: async () => localFile() });
  await f.repository.saveLocalFile(f.original.id, localFile()); await f.shelf.load();
  const remove = f.repository.removeBook.bind(f.repository);
  f.repository.removeBook = async () => { throw new AppError('DATABASE_WRITE', '无法删除书籍'); };
  assert.equal(await f.shelf.removeBook(f.original), false); assert.equal(f.shelf.books.length, 1);
  assert.equal(f.shelf.history.length, 1); assert.equal(f.files.state.discarded.length, 0); assert.equal(f.shelf.removingBookId, '');
  f.repository.removeBook = remove; assert.equal(await f.shelf.removeBook(f.original), true);
  assert.equal(f.files.state.discarded.length, 1); assert.equal(f.shelf.books.length, 0);
});

test('uncertain deletion never removes a file without confirmed database state', async () => {
  const f = shelfFixture({ download: async () => localFile() });
  await f.repository.saveLocalFile(f.original.id, localFile()); await f.shelf.load();
  const remove = f.repository.removeBook.bind(f.repository), list = f.repository.listBooks.bind(f.repository);
  f.repository.removeBook = async id => { await remove(id); f.repository.listBooks = async () => { throw new Error('unreadable'); }; throw new Error('uncertain'); };
  assert.equal(await f.shelf.removeBook(f.original), false); assert.equal(f.files.state.discarded.length, 0);
  f.repository.listBooks = list; await f.shelf.load(); assert.equal(f.shelf.books.length, 0);
});

test('confirmed deletion with failed disk cleanup retains only an orphan until startup recovery', async t => {
  const f = fileFixture(t), store = f.create(), pending = await store.create(); pending.write(ab(pdf));
  const file = await pending.complete(BookFormat.PDF); store.release(file);
  const saved = book().withLocalFile(file), repository = new MemoryBookshelfRepository([saved]);
  const removeFile = store.discard.bind(store); store.discard = async () => { throw new AppError('FILE_CLEANUP', '无法删除文件'); };
  const shelf = new BookshelfViewModel(repository, { importBook: async () => undefined }, { download: async () => file }, store);
  await shelf.load(); assert.equal(await shelf.removeBook(saved), true); assert.equal(shelf.books.length, 0);
  assert.match(shelf.message, /下次启动/); assert.equal(await store.verify(file), true);
  store.discard = removeFile; await f.create().recover([]); assert.equal(await store.verify(file), false);
});

test('removing one of two references cannot delete the other collection’s local file', async () => {
  const f = shelfFixture({ download: async () => localFile() });
  await f.repository.saveLocalFile(f.original.id, localFile());
  const other = new Book('other-reference', '另一本书', '', BookFormat.PDF, '', '', false).withLocalFile(localFile());
  await f.repository.addBook(other); await f.shelf.load(); assert.equal(await f.shelf.removeBook(f.original), true);
  assert.equal(f.files.state.discarded.length, 0); assert.equal(f.shelf.books[0].hasLocalFile(), true);
  assert.equal(await f.shelf.removeBook(other), true); assert.equal(f.files.state.discarded.length, 1);
});
