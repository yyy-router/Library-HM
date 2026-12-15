const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createHash, randomUUID } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const { makeEpub } = require('./helpers/epub-fixtures.cjs');
global.Observed = value => value;
const output = path.resolve('.local/ci/logic/dist');
const load = name => require(path.join(output, name));
const { Book, BookFormat } = load('domain/model/Book.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { RemoteBookSource } = load('domain/model/RemoteBookSource.js');
const { ReadingRecord } = load('domain/model/ReadingRecord.js');
const { BookSnapshot } = load('data/local/BookSnapshot.js');
const { MemoryBookshelfRepository } = load('data/local/MemoryBookshelfRepository.js');
const { BookshelfViewModel } = load('features/bookshelf/BookshelfViewModel.js');
const { BookCoverViewModel } = load('shared/components/BookCoverViewModel.js');
const { EpubImportMetadata } = load('data/local/EpubImportMetadata.js');
const pdf = Buffer.from('%PDF-1.7\n' + 'a'.repeat(600000) + '\n%%EOF\n');
const cover = 'data:image/jpeg;base64,/9j/2Q==';
const metadata = { title: '', author: '', cover: '', aspectRatio: 0.75 };
const ab = bytes => Uint8Array.from(bytes).buffer;

function native(relative, kits) {
  const source = fs.readFileSync(path.join('entry/src/main/ets', relative), 'utf8').replace(/^@Concurrent\r?$/gm, '');
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, ArrayBuffer, Uint8Array, Map, Set, Date,
    require: name => kits[name] ?? require(path.resolve(output, path.dirname(relative), name)) });
  return module.exports;
}

// Executes the actual native adapters with desktop file I/O and SDK substitutes.
// It verifies ownership and failure ordering, not the system picker UI or PDF raster quality.
function fixture(t, bytes = pdf) {
  const parent = path.resolve('.local/ci'); fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, 'local-import-'));
  const base = '/sandbox/files', uri = 'file://selected/original';
  const inputPath = path.join(directory, 'original'); fs.writeFileSync(inputPath, bytes);
  const fds = new Map(), events = [], state = { cancelled: false, pickerError: false, diskFull: false, readFail: false,
    size: undefined, changedSize: false, originalStats: 0, copied: 0, name: '本地图书.pdf', largest: 0, selections: 0 };
  const physical = value => {
    if (value === uri) return inputPath;
    assert.ok(value.startsWith(base + '/'));
    const target = path.resolve(directory, 'sandbox', value.slice(base.length + 1));
    assert.ok(target.startsWith(path.join(directory, 'sandbox') + path.sep)); return target;
  };
  const close = file => { fs.closeSync(file.fd); fds.delete(file.fd); };
  const io = { OpenMode: { READ_ONLY: 0, CREATE: 1, READ_WRITE: 2, TRUNC: 4 },
    access: async value => fs.existsSync(physical(value)), mkdir: async value => fs.mkdirSync(physical(value), { recursive: true }),
    open: async (value, mode) => { const fd = fs.openSync(physical(value), mode === 0 ? 'r' : 'w+'); fds.set(fd, { source: value === uri, position: 0 }); return { fd }; },
    stat: async value => {
      const result = typeof value === 'number' ? fs.fstatSync(value) : fs.statSync(physical(value));
      if (typeof value === 'number' && fds.get(value).source) {
        state.originalStats++; result.size = state.size ?? result.size;
        if (state.changedSize && state.originalStats > 1) result.size++;
      }
      return result;
    },
    read: async (fd, buffer) => {
      if (state.readFail) throw new Error('private file URI');
      const info = fds.get(fd); state.largest = Math.max(state.largest, buffer.byteLength);
      const count = fs.readSync(fd, Buffer.from(buffer), 0, Math.min(buffer.byteLength, 32767), info.position);
      info.position += count; return count;
    },
    writeSync(fd, buffer) {
      if (state.diskFull) throw new Error('private sandbox path');
      const count = fs.writeSync(fd, Buffer.from(buffer), 0, Math.min(buffer.byteLength, 8191)); state.copied += count; return count;
    },
    fsync: async fd => { fs.fsyncSync(fd); events.push('fsync'); }, close: async file => close(file),
    rename: async (from, to) => { fs.renameSync(physical(from), physical(to)); events.push('publish'); },
    unlink: async value => { fs.unlinkSync(physical(value)); events.push('discard'); },
    listFile: async value => fs.readdirSync(physical(value)),
    createRandomAccessFile: async value => {
      const fd = fs.openSync(physical(value), 'r'); fds.set(fd, {}); let position = 0;
      return { setFilePointer: value => { position = value; }, read: async buffer => {
        const count = fs.readSync(fd, Buffer.from(buffer), 0, buffer.byteLength, position); position += count; return count;
      }, close: () => close({ fd }) };
    }
  };
  const core = { fileIo: io, fileUri: { FileUri: class { get name() { return state.name; } } }, picker: {
    DocumentSelectOptions: class {}, DocumentViewPicker: class {
      constructor(context) { assert.equal(context.filesDir, base); }
      async select(options) { state.selections++; assert.equal(options.maxSelectNumber, 1); assert.match(options.fileSuffixFilters[0], /\.pdf,\.epub/);
        if (state.pickerError) throw new Error('private picker failure'); return state.cancelled ? [] : [uri]; }
    }
  } };
  const kits = { '@kit.CoreFileKit': core, '@kit.ArkTS': { util: { generateRandomUUID: randomUUID } },
    '@kit.CryptoArchitectureKit': { cryptoFramework: { createMd(algorithm) { assert.equal(algorithm, 'SHA256'); const hash = createHash('sha256');
      return { update: async blob => hash.update(blob.data), digest: async () => ({ data: new Uint8Array(hash.digest()) }) }; } } },
    './HarmonyImportMetadata': { readImportedMetadata: async () => ({ ...metadata }) } };
  const { HarmonyBookFileStore } = native('platform/storage/HarmonyBookFileStore.ets', kits);
  const store = new HarmonyBookFileStore(); store.initialize({ filesDir: base });
  const { HarmonyFileImporter } = native('platform/storage/HarmonyFileImporter.ets', kits);
  const importer = new HarmonyFileImporter(store); importer.initialize({ filesDir: base });
  const names = () => fs.existsSync(path.join(directory, 'sandbox', 'books')) ? fs.readdirSync(path.join(directory, 'sandbox', 'books')) : [];
  t.after(() => {
    for (const fd of fds.keys()) fs.closeSync(fd);
    assert.equal(path.dirname(directory), parent); assert.match(path.basename(directory), /^local-import-/);
    fs.rmSync(directory, { force: true, recursive: true });
  });
  return { importer, store, state, events, fds, names, physical, bytes, uri, kits, base };
}

test('picker import copies bounded chunks, hashes actual bytes and publishes a verified private PDF', async t => {
  const f = fixture(t), progress = [];
  const book = await f.importer.importBook(value => progress.push(value));
  assert.equal(book.id, 'local:sha256:' + createHash('sha256').update(pdf).digest('hex'));
  assert.equal(book.title, '本地图书'); assert.equal(book.format, BookFormat.PDF); assert.equal(book.source, undefined);
  assert.equal(book.hasLocalFile(), true); assert.notEqual(book.localUri, f.uri);
  assert.deepEqual(fs.readFileSync(f.physical(book.localUri)), pdf); assert.deepEqual(fs.readFileSync(f.physical(f.uri)), pdf);
  assert.ok(f.state.largest <= 256 * 1024); assert.equal(f.state.copied, pdf.length); assert.equal(f.fds.size, 0);
  assert.equal(progress.at(-1), 1); assert.ok(f.events.indexOf('fsync') < f.events.indexOf('publish'));
  await f.store.recover([]); assert.equal(f.names().length, 1, 'active imports survive startup recovery before registration');
});

test('EPUB detection uses file bytes even when the selected filename says PDF', async t => {
  const bytes = makeEpub(), f = fixture(t, bytes), book = await f.importer.importBook();
  assert.equal(book.format, BookFormat.EPUB); assert.match(book.localUri, /\.epub$/); assert.equal(f.fds.size, 0);
});

test('cancelled picker creates no file and picker failures are distinct from cancellation', async t => {
  const f = fixture(t); f.state.cancelled = true;
  assert.equal(await f.importer.importBook(), undefined); assert.equal(f.names().length, 0);
  f.state.cancelled = false; f.state.pickerError = true;
  await assert.rejects(f.importer.importBook(), { code: 'IMPORT_FAILED' }); assert.equal(f.names().length, 0);
});

for (const failure of ['diskFull', 'readFail', 'changedSize', 'truncated', 'empty', 'oversized']) {
  test('import failure cleans its private copy and keeps the original: ' + failure, async t => {
    const bytes = failure === 'truncated' ? Buffer.from('%PDF-1.7 invalid') : failure === 'empty' ? Buffer.alloc(0) : pdf;
    const f = fixture(t, bytes);
    if (failure === 'oversized') f.state.size = 1024 ** 3 + 1; else f.state[failure] = true;
    await assert.rejects(f.importer.importBook()); assert.equal(f.names().length, 0); assert.equal(f.fds.size, 0);
    assert.deepEqual(fs.readFileSync(f.physical(f.uri)), bytes);
  });
}

test('duplicate content keeps the existing file, activity order, card and reading history', async t => {
  const f = fixture(t), repository = new MemoryBookshelfRepository(), model = new BookshelfViewModel(repository, f.importer, {}, f.store);
  await model.load(); await model.importBook(); const original = model.books[0], card = model.itemFor(original.id);
  await repository.saveReadingRecord(new ReadingRecord(original, 0.5, 'pdf:v1:4:10', 1000));
  await repository.addBook(new Book('other', 'Other', '', BookFormat.PDF, '', '', false)); await model.load();
  const before = model.books.map(book => book.id); f.state.name = '另一个名字.pdf';
  await model.importBook(); assert.deepEqual(model.books.map(book => book.id), before); assert.equal(f.names().length, 1);
  assert.equal(model.books.find(book => book.id === original.id).localUri, original.localUri);
  assert.equal(model.itemFor(original.id), card); assert.equal((await repository.getReadingRecord(original.id)).progress, 0.5);
  assert.match(model.message, /已在书架/); assert.equal(model.busy, false); assert.equal(model.importing, false);
});

test('reimport repairs a missing local file and preserves the book identity and locator', async t => {
  const f = fixture(t), repository = new MemoryBookshelfRepository(), model = new BookshelfViewModel(repository, f.importer, {}, f.store);
  await model.load(); await model.importBook(); const book = model.books[0];
  await repository.saveReadingRecord(new ReadingRecord(book, 0.5, 'pdf:v1:4:10', 1000));
  fs.unlinkSync(f.physical(book.localUri)); await model.load(); assert.equal(model.books[0].hasLocalFile(), false);
  await model.downloadBook(model.books[0]); assert.equal(model.books[0].id, book.id); assert.equal(model.books[0].hasLocalFile(), true);
  assert.notEqual(model.books[0].localUri, book.localUri); assert.equal(f.names().length, 1);
  assert.equal((await repository.getReadingRecord(book.id)).locator, 'pdf:v1:4:10');
});

function pause() {
  let resolve;
  const promise = new Promise(finish => { resolve = finish; });
  return { promise, resolve };
}

const shelfFile = name => new LocalBookFile('/sandbox/books/' + name + '.pdf', 100, 'PDF');
const localBook = (id, filename = id) => new Book(id, id, '', BookFormat.PDF, '').withLocalFile(shelfFile(filename));
const remoteBook = () => new Book('remote', 'Remote', '', BookFormat.PDF, '', '', false, '', 0.75, '#E8EEE7', undefined,
  new RemoteBookSource('https://example.invalid', '42', 'fixture-hash'));

test('a download completed while discarding a duplicate import stays readable on the shelf', async () => {
  const existing = localBook('existing'), remote = remoteBook();
  const duplicate = localBook(existing.id, 'copy'), downloaded = shelfFile('downloaded');
  const repository = new MemoryBookshelfRepository([existing, remote]);
  const transfer = pause(), discarding = pause(), finishDiscard = pause();
  const files = { recover: async () => {}, verify: async () => true, release() {},
    async discard(file) { assert.equal(file.uri, duplicate.localUri); discarding.resolve(); await finishDiscard.promise; } };
  const model = new BookshelfViewModel(repository, { importBook: async () => duplicate }, { download: () => transfer.promise }, files);
  await model.load();
  const card = model.itemFor(remote.id);
  const downloading = model.downloadBook(remote);
  const importing = model.importBook();
  await discarding.promise;
  transfer.resolve(downloaded);
  await downloading;
  finishDiscard.resolve();
  await importing;
  assert.equal(model.itemFor(remote.id), card);
  assert.equal(card.book.localUri, downloaded.uri);
  assert.equal(model.itemFor(existing.id).book.localUri, existing.localUri);
});

for (const acknowledgementFailed of [false, true]) {
  test('import checks missing files and keeps downloads completed during verification, acknowledgement failed=' + acknowledgementFailed, async () => {
    const missing = localBook('missing'), incoming = localBook('new-book'), remote = remoteBook();
    const downloaded = shelfFile('downloaded');
    const repository = new MemoryBookshelfRepository([missing, remote]);
    const addBook = repository.addBook.bind(repository);
    if (acknowledgementFailed) repository.addBook = async book => {
      await addBook(book);
      throw new Error('database acknowledgement failed');
    };
    const transfer = pause(), checking = pause(), finishCheck = pause();
    let importChecking = false, blocked = false;
    const files = { recover: async () => {}, discard: async () => {}, release() {}, async verify(file) {
      if (file.uri !== missing.localUri) return true;
      if (importChecking && !blocked) {
        blocked = true;
        checking.resolve();
        await finishCheck.promise;
      }
      return false;
    } };
    const model = new BookshelfViewModel(repository, { importBook: async () => incoming }, { download: () => transfer.promise }, files);
    await model.load();
    assert.equal(model.itemFor(missing.id).book.hasLocalFile(), false);
    const downloading = model.downloadBook(remote);
    importChecking = true;
    const importing = model.importBook();
    const checkedBeforePublication = await Promise.race([checking.promise.then(() => true), importing.then(() => false)]);
    transfer.resolve(downloaded);
    await downloading;
    finishCheck.resolve();
    await importing;
    assert.equal(checkedBeforePublication, true);
    assert.equal(model.itemFor(missing.id).book.hasLocalFile(), false);
    assert.equal(model.itemFor(incoming.id).book.localUri, incoming.localUri);
    assert.equal(model.itemFor(remote.id).book.localUri, downloaded.uri);
  });
}

for (const scenario of ['reject', 'committed-error', 'unknown']) {
  test('database registration failure only deletes copies confirmed unreferenced: ' + scenario, async t => {
    const f = fixture(t), repository = new MemoryBookshelfRepository(); const add = repository.addBook.bind(repository), list = repository.listBooks.bind(repository);
    const model = new BookshelfViewModel(repository, f.importer, {}, f.store); await model.load();
    let failed = false;
    repository.addBook = async book => { if (scenario === 'committed-error') await add(book); failed = true; throw new Error('database failed'); };
    repository.listBooks = async () => { if (failed && scenario === 'unknown') throw new Error('unreadable'); return list(); };
    await model.importBook(); assert.equal(f.names().length, scenario === 'reject' ? 0 : 1);
    assert.equal((await list()).length, scenario === 'committed-error' ? 1 : 0);
    assert.equal(model.importing, false); assert.equal(model.busy, false); assert.match(model.message, /失败/);
    if (scenario === 'committed-error') assert.equal(model.books[0].hasLocalFile(), true);
  });
}

test('import progress cannot reenter or overwrite the UI after completion', async () => {
  const repository = new MemoryBookshelfRepository(); let progress, release, calls = 0;
  const model = new BookshelfViewModel(repository, { importBook: async report => { calls++; progress = report; await new Promise(resolve => { release = resolve; }); } }, {});
  const importing = model.importBook(); await Promise.resolve(); progress(0.4); assert.equal(model.importProgress, 0.4);
  await model.importBook(); assert.equal(calls, 1); release(); await importing; progress(0.9); assert.equal(model.importProgress, -1);
  const oldProgress = progress, next = model.importBook(); await Promise.resolve(); progress(0.2); oldProgress(0.9);
  assert.equal(model.importProgress, 0.2); release(); await next;
});

test('unready production imports cannot create a fake readable book', async () => {
  const repository = new MemoryBookshelfRepository();
  const model = new BookshelfViewModel(repository, { importBook: async () => new Book('local:invalid', 'Unready', '', BookFormat.PDF, '', '', false) }, {});
  await model.importBook(); assert.equal((await repository.listBooks()).length, 0); assert.match(model.message, /未完整保存/); assert.equal(model.busy, false);
});

test('a stale action for a deleted local book cannot launch the file picker', async () => {
  let selections = 0;
  const model = new BookshelfViewModel(new MemoryBookshelfRepository(), { importBook: async () => { selections++; } }, {});
  await model.downloadBook(new Book('local:deleted', 'Deleted', '', BookFormat.PDF, '', '', false));
  assert.equal(selections, 0);
});

test('EPUB metadata recognizes EPUB 2/3 covers, namespaces and Unicode without resolving external paths', () => {
  assert.equal(EpubImportMetadata.packagePath('<container><rootfile full-path="OPS/书籍.opf"/></container>'), 'OPS/书籍.opf');
  const data = '<metadata><dc:title><![CDATA[书名 & 标题]]></dc:title><dc:creator>作者 &#x4E09; &amp; 四</dc:creator><meta name="cover" content="cover1"/></metadata>';
  const epub2 = EpubImportMetadata.parse('<package>' + data + '<manifest><item href="../images/封面.jpg" id="cover1" media-type="image/jpeg"/></manifest></package>', 'OPS/book.opf');
  assert.equal(epub2.title, '书名 & 标题'); assert.equal(epub2.author, '作者 三 & 四'); assert.equal(epub2.coverPath, 'images/封面.jpg');
  const epub3 = EpubImportMetadata.parse('<package>' + data + '<manifest><item media-type="image/png" properties="cover-image" href="cover.png"/></manifest></package>', 'OPS/book.opf');
  assert.equal(epub3.coverPath, 'OPS/cover.png');
  for (const href of ['../../../outside', 'https://example.invalid/a.jpg', '/etc/x', '%2e%2e/%2e%2e/x', 'a\\b', '%00evil', 'file:///x']) assert.equal(EpubImportMetadata.resolve('OPS/book.opf', href), '');
  assert.throws(() => EpubImportMetadata.packagePath('<!DOCTYPE x [<!ENTITY y SYSTEM "file:///x">]><container/>'));
  assert.throws(() => EpubImportMetadata.parse('x'.repeat(512 * 1024 + 1), 'book.opf'));
});

test('OPF comments and CDATA cannot replace the actual metadata and cover manifest', () => {
  const opf = '<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<!-- <metadata><dc:title>Old draft</dc:title></metadata> -->' +
    '<!-- <manifest><item properties="cover-image" media-type="image/jpeg" href="old.jpg"/></manifest> -->' +
    '<opf:metadata><extra><![CDATA[<manifest><item/></manifest>]]></extra>' +
    '<dc:title>New <!-- draft --> <em>title</em><![CDATA[ <final>]]></dc:title><dc:creator>A &amp; B</dc:creator></opf:metadata>' +
    '<opf:manifest><opf:item properties="image cover-image" media-type="image/jpeg" href="covers/new.jpg"/></opf:manifest></opf:package>';
  const info = EpubImportMetadata.parse(opf, 'OPS/book.opf');
  assert.equal(info.title, 'New title <final>');
  assert.equal(info.author, 'A & B');
  assert.equal(info.coverPath, 'OPS/covers/new.jpg');
});

test('incomplete OPF markup is rejected so the importer can fall back to the filename', () => {
  for (const opf of ['<package><metadata></package>', '<package><metadata><meta name /></metadata></package>',
    '<package><metadata><!-- incomplete comment</metadata></package>']) {
    assert.throws(() => EpubImportMetadata.parse(opf, 'OPS/book.opf'), /Invalid metadata XML/);
  }
});

test('local thumbnails survive metadata round-trip and avoid network cover requests', async () => {
  const file = new LocalBookFile('/sandbox/books/book.pdf', 100, 'PDF');
  const book = new Book('local:sha256:a', '本地图书', '', BookFormat.PDF, '', file.uri, false, '', 0.75, '#E8EEE7', file, undefined, cover);
  const restored = BookSnapshot.decode(BookSnapshot.encode(book), book.id);
  assert.equal(restored.localCover, cover); assert.equal(restored.withLocalFile(file).localCover, cover); assert.equal(restored.asBookmark().localCover, cover);
  const model = new BookCoverViewModel(); model.update(restored, { getCached() { throw new Error('network not allowed'); }, load() { throw new Error('network not allowed'); } });
  assert.equal(model.image, cover); model.update(new Book('different', 'Other', '', BookFormat.PDF, ''), undefined); assert.equal(model.image, '');
  const legacy = JSON.parse(BookSnapshot.encode(book)); delete legacy.localCover;
  assert.equal(BookSnapshot.decode(JSON.stringify(legacy), book.id).localCover, '');
  for (const value of ['https://example.invalid/cover', 'file:///private', 'data:image/svg+xml;base64,AAA=', cover + 'a'.repeat(131072)]) {
    legacy.localCover = value; assert.throws(() => BookSnapshot.decode(JSON.stringify(legacy), book.id), { code: 'BOOKSHELF_DATA' });
  }
});

function metadataAdapter(f, options = {}) {
  const events = [], tasks = [];
  const pixel = () => ({ release: async () => { events.push('pixel-release'); if (options.pixelReleaseFailure) throw new Error('pixel release failed'); } });
  const kits = { ...f.kits,
    '@kit.ArkTS': { taskpool: {
      Task: class { constructor(fn, ...args) { this.fn = fn; this.args = args; } },
      execute: async task => { tasks.push(task.args); if (options.taskFailure) throw new Error('task failure'); return task.fn(...task.args); }
    }, util: { TextDecoder: class { constructor(label, options) { this.decoder = new TextDecoder(label, options); } decodeToString(bytes) { return this.decoder.decode(bytes); } },
      Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } } } },
    '@kit.BasicServicesKit': { zlib: { ReturnStatus: { STREAM_END: 1 }, CompressFlushMode: { FINISH: 4 },
      createZip: async () => {
        let finished;
        return { inflateInit2: async (_stream, bits) => { assert.equal(bits, -15); return 0; },
          inflate: async stream => { const input = Buffer.from(stream.nextIn), bytes = inflateRawSync(input, { maxOutputLength: stream.nextOut.byteLength });
            finished = { nextOut: ab(bytes), totalIn: input.length, totalOut: bytes.length }; return 1; },
          getZStream: async () => finished,
          inflateEnd: async () => { events.push('inflate-end'); return 0; } };
      } } },
    '@kit.ImageKit': { image: {
      createImagePacker: () => ({ packToData: async () => { if (options.imageFailure) throw new Error('codec failed'); return ab([255, 216, 255, 217]); },
        release: async () => { events.push('packer-release'); if (options.packerReleaseFailure) throw new Error('packer release failed'); } }),
      createImageSource: () => ({ getImageInfo: async () => ({ size: { width: 600, height: 900 } }),
        createPixelMap: async config => { assert.equal(config.desiredSize.height, 320); return pixel(); },
        release: async () => { events.push('source-release'); if (options.sourceReleaseFailure) throw new Error('source release failed'); } }) } },
    '@kit.PDFKit': { pdfService: { ParseResult: { PARSE_SUCCESS: 0 }, PdfMatrix: class {}, PdfDocument: class {
      loadDocument(path) { assert.ok(path.startsWith(f.base + '/books/')); return 0; }
      getPageCount() { return 1; } getMetadata() { return { title: 'Native title', author: 'Native author' }; }
      getPage() { return { getWidth: () => 600, getHeight: () => 900,
        getAreaPixelMap(matrix, width, height) { assert.equal(matrix.width, width); assert.equal(matrix.height, height); assert.equal(height, 320); return pixel(); },
        release() { events.push('page-release'); } }; }
      releaseDocument() { events.push('document-release'); }
    } } }
  };
  kits['./HarmonyBookMetadata'] = native('platform/storage/HarmonyBookMetadata.ets', kits);
  return { ...native('platform/storage/HarmonyImportMetadata.ets', kits), events, tasks };
}

for (const imageFailure of [false, true]) {
  test('PDF metadata uses an independent background document and releases all resources: imageFailure=' + imageFailure, async t => {
    const f = fixture(t), book = await f.importer.importBook(), adapter = metadataAdapter(f, { imageFailure });
    const info = await adapter.readImportedMetadata(book.localFile);
    assert.equal(info.title, 'Native title'); assert.equal(info.author, 'Native author');
    assert.equal(info.cover, imageFailure ? '' : cover);
    for (const event of ['pixel-release', 'page-release', 'document-release', 'packer-release']) assert.equal(adapter.events.filter(value => value === event).length, 1);
    assert.deepEqual(Array.from(adapter.tasks[0]), [book.localUri, 'PDF']);
    assert.deepEqual(fs.readFileSync(f.physical(f.uri)), pdf);
  });
}

for (const version of [2, 3]) {
  test('bounded native EPUB metadata reads compressed Unicode OPF and cover without Reader Kit: EPUB ' + version, async t => {
    const bytes = makeEpub(version, files => {
      files.set('META-INF/container.xml', '<container><rootfile full-path="OPS/书籍.opf"/></container>');
      files.set('OPS/书籍.opf', '<package><metadata><dc:title>本地 EPUB</dc:title><dc:creator>作者</dc:creator><meta name="cover" content="cover1"/></metadata><manifest>' +
        '<item id="cover1" href="images/封面.jpg" media-type="image/jpeg"' + (version === 3 ? ' properties="cover-image"' : '') + '/></manifest></package>');
      files.set('OPS/images/封面.jpg', 'image codec fixture');
    });
    const f = fixture(t, bytes), book = await f.importer.importBook(), adapter = metadataAdapter(f);
    const info = await adapter.readImportedMetadata(book.localFile);
    assert.equal(info.title, '本地 EPUB'); assert.equal(info.author, '作者'); assert.equal(info.cover, cover);
    assert.equal(adapter.events.filter(value => value === 'inflate-end').length, 3);
    assert.equal(f.fds.size, 0); assert.equal(info.aspectRatio, 600 / 900);
  });
}

test('optional EPUB metadata and taskpool failures retain a readable file with filename fallback', async t => {
  const bytes = makeEpub(3, files => files.set('OPS/package.opf', '<!DOCTYPE x [<!ENTITY y SYSTEM "file:///private">]><package/>'));
  const f = fixture(t, bytes), book = await f.importer.importBook();
  for (const options of [{}, { taskFailure: true }]) {
    const info = await metadataAdapter(f, options).readImportedMetadata(book.localFile);
    assert.equal(info.title, ''); assert.equal(info.cover, ''); assert.equal(await f.store.verify(book.localFile), true); assert.equal(f.fds.size, 0);
  }
});

for (const resource of ['pixel', 'packer', 'source']) {
  test('asynchronous image release failures are contained and finish remaining cleanup: ' + resource, async t => {
    const bytes = resource === 'source' ? makeEpub(3, files => {
      files.set('OPS/package.opf', '<package><metadata><dc:title>EPUB title</dc:title></metadata><manifest><item properties="cover-image" href="cover.jpg" media-type="image/jpeg"/></manifest></package>');
      files.set('OPS/cover.jpg', 'image codec fixture');
    }) : pdf;
    const f = fixture(t, bytes), book = await f.importer.importBook();
    const options = { [resource + 'ReleaseFailure']: true, ...(resource === 'source' ? { pixelReleaseFailure: true } : {}) };
    const adapter = metadataAdapter(f, options), info = await adapter.readImportedMetadata(book.localFile);
    assert.equal(info.title, resource === 'source' ? 'EPUB title' : 'Native title');
    assert.ok(adapter.events.includes('pixel-release')); assert.ok(adapter.events.includes('packer-release'));
    assert.ok(adapter.events.includes(resource === 'source' ? 'source-release' : 'document-release'));
    assert.equal(f.fds.size, 0); assert.equal(await f.store.verify(book.localFile), true);
  });
}
