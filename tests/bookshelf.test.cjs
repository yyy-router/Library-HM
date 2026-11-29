const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
global.Observed = target => target;
const output = path.join(process.cwd(), '.local/ci/logic/dist');
const load = file => require(path.join(output, file));
const { PersistentBookshelfRepository } = load('data/local/PersistentBookshelfRepository.js');
const { BookSnapshot } = load('data/local/BookSnapshot.js');
const { MemoryBookshelfRepository } = load('data/local/MemoryBookshelfRepository.js');
const { HomeViewModel } = load('features/home/HomeViewModel.js');
const { BookDetailsViewModel } = load('features/details/BookDetailsViewModel.js');
const { BookDetails } = load('domain/model/BookDetails.js');
const { Book, BookFormat } = load('domain/model/Book.js');
const { RemoteBookSource } = load('domain/model/RemoteBookSource.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { ReadingRecord } = load('domain/model/ReadingRecord.js');
const { AppContainer } = load('app/AppContainer.js');
const { MemorySessionVault } = load('core/security/SessionVault.js');
const origin = 'https://example.invalid';
const book = (id = '1', hash = 'hash-a') => new Book(`remote:${id}:${hash}`, '测试书目', '作者',
  BookFormat.Unknown, '简介', '', false, '', 0.75, '#E8EEE7', undefined,
  new RemoteBookSource(origin, id, hash, 'https://covers.example.invalid/a.jpg', ''));
const catalog = { getPopular: async () => [book()], getRecommended: async () => [book()],
  search: async () => [book()], getDetails: async selected => new BookDetails(selected) };
const account = { getSession: async () => undefined, signOut: async () => {} };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Runs the real adapter SQL against desktop SQLite. Only HarmonyOS SDK calls are substituted;
// these checks do not claim to run the HarmonyOS database service or ArkUI.
function fixture(t) {
  const parent = path.resolve('.local/ci'); fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, 'bookshelf-'));
  const filename = path.join(directory, 'bookshelf.db');
  const state = { stores: [], failOpen: false, failSql: '', failRead: false, failValue: false, closedResults: 0 };
  const kit = { SecurityLevel: { S1: 1 }, getRdbStore: async (_context, config) => {
    if (state.failOpen) throw new Error('synthetic-private-path');
    assert.equal(config.name, 'bookshelf.db'); assert.equal(config.securityLevel, 1);
    const db = new DatabaseSync(filename);
    const store = {
      db, closed: false,
      get version() { return db.prepare('PRAGMA user_version').get().user_version; },
      set version(value) { db.exec(`PRAGMA user_version = ${value}`); },
      beginTransaction() { db.exec('BEGIN'); }, commit() { db.exec('COMMIT'); }, rollBack() { db.exec('ROLLBACK'); },
      executeSql: async (sql, args = []) => {
        if (state.failSql && sql.includes(state.failSql)) throw new Error('synthetic-private-path');
        db.prepare(sql).run(...args);
      },
      querySql: async (sql, args) => {
        if (state.failRead) throw new Error('synthetic-private-path');
        const statement = db.prepare(sql), rows = statement.all(...args);
        const names = statement.columns().map(column => column.name); let index = -1;
        return { columnNames: names, goToNextRow: () => ++index < rows.length,
          getValue: column => { if (state.failValue) throw new Error('synthetic-private-path'); return rows[index][names[column]]; },
          close: () => state.closedResults++ };
      },
      close() { if (!this.closed) { db.close(); this.closed = true; } }
    };
    state.stores.push(store); return store;
  } };
  const source = fs.readFileSync('entry/src/main/ets/platform/storage/HarmonyBookshelfDatabase.ets', 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports, require: name =>
    name === '@kit.ArkData' ? { relationalStore: kit } : name === '@kit.AbilityKit' ? {} :
      require(path.resolve(output, 'platform/storage', name)) });
  const createDatabase = () => {
    const database = new module.exports.HarmonyBookshelfDatabase();
    database.initialize({ getApplicationContext: () => ({}) }); return database;
  };
  const close = () => state.stores.forEach(store => store.close());
  t.after(() => {
    close();
    assert.equal(path.dirname(directory), parent); assert.match(path.basename(directory), /^bookshelf-/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { state, createDatabase, close, filename,
    createRepository: (clock = () => 1000) => new PersistentBookshelfRepository(createDatabase(), clock) };
}

test('persistent shelf restores ordered public metadata after closing and reopening SQLite', async t => {
  const f = fixture(t); let now = 100;
  const shelf = f.createRepository(() => now);
  await shelf.addBook(book('a')); now = 200; await shelf.addBook(book('b'));
  await shelf.addBook(book('c'));
  f.close();
  const restored = await f.createRepository().listBooks();
  assert.deepEqual(Array.from(restored, item => item.source.id), ['c', 'b', 'a']);
  assert.equal(restored[0].source.origin, origin); assert.equal(restored[0].source.hash, 'hash-a');
  assert.equal(restored[0].source.coverUrl, book().source.coverUrl);
  assert.equal(restored[0].description, '简介'); assert.equal(restored[0].formatLabel, '');
  assert.equal(restored[0].hasLocalFile(), false);
});

test('concurrent duplicate saves and sparse versus enriched results preserve the original file, order and history', async t => {
  const f = fixture(t), database = f.createDatabase();
  const shelf = new PersistentBookshelfRepository(database, () => 10);
  const other = new PersistentBookshelfRepository(database, () => 100);
  const first = book('a', '');
  await shelf.addBook(first);
  const file = new LocalBookFile('/data/books/a.epub', 123);
  const ready = await shelf.saveLocalFile(first.id, file);
  await shelf.saveReadingRecord(new ReadingRecord(ready, 0.42, 'epub:chapter-2#p1', 300));
  await shelf.addBook(book('b'));
  await Promise.all(Array.from({ length: 8 }, (_, index) => (index % 2 ? shelf : other).addBook(book('a', 'filled-hash'))));
  f.close();
  const reopened = f.createRepository(), books = await reopened.listBooks();
  assert.deepEqual(Array.from(books, item => item.source.id), ['b', 'a']);
  assert.equal(books[1].id, first.id); assert.equal(books[1].localFile.uri, file.uri);
  assert.equal(books[1].localFile.size, 123); assert.equal(books[1].hasLocalFile(), true);
  const record = await reopened.getReadingRecord(first.id);
  assert.equal(record.progress, 0.42); assert.equal(record.locator, 'epub:chapter-2#p1');
  assert.equal(record.book.localFile.uri, file.uri);
});

test('reading history persists actual locations, joins current book metadata and rejects unready or demo progress', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const first = book('a'), second = book('b');
  await shelf.addBook(first); await shelf.addBook(second);
  await assert.rejects(shelf.saveReadingRecord(new ReadingRecord(first, 0.2, 'pdf:2', 100)), { code: 'INVALID_READING_RECORD' });
  const ready = await shelf.saveLocalFile(first.id, new LocalBookFile('/data/a.pdf', 100));
  for (const record of [new ReadingRecord(ready, 0.2, 'demo:20', 100), new ReadingRecord(ready, NaN, 'pdf:2', 100),
    new ReadingRecord(ready, 0.2, '', 100), new ReadingRecord(ready, 0.2, 'pdf:2', NaN)]) {
    await assert.rejects(shelf.saveReadingRecord(record), { code: 'INVALID_READING_RECORD' });
  }
  await shelf.saveReadingRecord(new ReadingRecord(ready, 0.2, 'pdf:2', 100));
  const readySecond = await shelf.saveLocalFile(second.id, new LocalBookFile('/data/b.epub', 200));
  await shelf.saveReadingRecord(new ReadingRecord(readySecond, 0.8, 'epub:8', 200));
  await shelf.saveLocalFile(first.id, new LocalBookFile('/data/replaced-a.pdf', 300));
  f.close();
  const reopened = f.createRepository(), history = await reopened.listHistory();
  assert.deepEqual(Array.from(history, item => item.progress), [0.8, 0.2]);
  assert.equal(history[1].book.localFile.uri, '/data/replaced-a.pdf');
  assert.equal(await reopened.getReadingRecord('missing'), undefined);
});

test('failed writes preserve persisted books, file and history, then allow queued operations to retry', async t => {
  const f = fixture(t), shelf = f.createRepository();
  await shelf.addBook(book());
  const file = new LocalBookFile('/data/a.pdf', 100);
  const ready = await shelf.saveLocalFile(book().id, file);
  await shelf.saveReadingRecord(new ReadingRecord(ready, 0.2, 'pdf:2', 100));
  for (const [sql, operation] of [
    ['INSERT OR IGNORE', () => shelf.addBook(book('new'))],
    ['UPDATE shelf_books', () => shelf.saveLocalFile(book().id, new LocalBookFile('/data/other.pdf', 200))],
    ['INSERT OR REPLACE', () => shelf.saveReadingRecord(new ReadingRecord(ready, 0.9, 'pdf:9', 200))]
  ]) {
    f.state.failSql = sql;
    await assert.rejects(operation(), error => error.code === 'BOOKSHELF_STORAGE' && !error.message.includes('private-path'));
    f.state.failSql = '';
    assert.equal((await shelf.listBooks()).length, 1);
    assert.equal((await shelf.listBooks())[0].localFile.uri, file.uri);
    assert.equal((await shelf.getReadingRecord(book().id)).progress, 0.2);
  }
  await shelf.addBook(book('new')); assert.equal((await shelf.listBooks()).length, 2);
});

test('database initialization retries safely and rolls back a partial schema without deleting data', async t => {
  const f = fixture(t), shelf = f.createRepository();
  f.state.failOpen = true;
  await assert.rejects(shelf.listBooks(), { code: 'BOOKSHELF_STORAGE' });
  f.state.failOpen = false; f.state.failSql = 'CREATE TABLE IF NOT EXISTS shelf_history';
  await assert.rejects(shelf.listBooks(), { code: 'BOOKSHELF_STORAGE' });
  f.state.failSql = '';
  await shelf.addBook(book()); assert.equal((await shelf.listBooks()).length, 1);
  assert.equal(f.state.stores.at(-1).version, 1);
});

test('unsupported schema and corrupt metadata are reported without clearing the database; result sets always close', async t => {
  const f = fixture(t), shelf = f.createRepository(); await shelf.addBook(book());
  f.state.failValue = true;
  const before = f.state.closedResults;
  await assert.rejects(shelf.listBooks(), { code: 'BOOKSHELF_STORAGE' });
  assert.equal(f.state.closedResults, before + 1); f.state.failValue = false;
  const db = f.state.stores.at(-1).db;
  db.prepare('UPDATE shelf_books SET metadata = ?').run('{broken');
  await assert.rejects(shelf.listBooks(), { code: 'BOOKSHELF_DATA' });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM shelf_books').get().count, 1);
  db.exec('PRAGMA user_version = 2'); f.close();
  await assert.rejects(f.createRepository().listBooks(), { code: 'BOOKSHELF_STORAGE' });
  const reopened = new DatabaseSync(f.filename);
  try { assert.equal(reopened.prepare('SELECT metadata FROM shelf_books').get().metadata, '{broken'); }
  finally { reopened.close(); }
});

test('book snapshots whitelist metadata and reject invalid local file shapes instead of inventing readiness', () => {
  const selected = book(); selected.unexpectedCredential = 'synthetic-sensitive-value';
  const encoded = BookSnapshot.encode(selected);
  assert.equal(encoded.includes('synthetic-sensitive-value'), false);
  const invalid = JSON.parse(encoded); invalid.localUri = 'https://example.invalid/book';
  assert.throws(() => BookSnapshot.decode(JSON.stringify(invalid), selected.id), { code: 'BOOKSHELF_DATA' });
  assert.throws(() => BookSnapshot.decode(encoded, 'different-id'), { code: 'BOOKSHELF_DATA' });
});

test('native composition repository injection keeps collections independent of account logout', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const app = new AppContainer(undefined, origin, new MemorySessionVault(), undefined, shelf);
  assert.equal(app.bookshelf, shelf); await app.bookshelf.addBook(book());
  await app.account.signOut(); f.close();
  assert.equal((await f.createRepository().listBooks()).length, 1);
});
