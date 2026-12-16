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
const { DemoBookshelfRepository } = load('data/demo/DemoRepositories.js');
const { HomeViewModel, RecommendationState } = load('features/home/HomeViewModel.js');
const { BookSearchPage } = load('domain/model/BookSearchPage.js');
const { BookDetailsViewModel } = load('features/details/BookDetailsViewModel.js');
const { BookDetails } = load('domain/model/BookDetails.js');
const { Book, BookFormat } = load('domain/model/Book.js');
const { RemoteBookSource } = load('domain/model/RemoteBookSource.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { ReadingRecord } = load('domain/model/ReadingRecord.js');
const { ReaderViewModel } = load('features/reader/ReaderViewModel.js');
const { BookshelfViewModel } = load('features/bookshelf/BookshelfViewModel.js');
const { ShelfSort, ShelfFilter } = load('domain/model/ShelfEntry.js');
const { PdfDocumentState } = load('domain/service/PdfReader.js');
const { EpubReaderViewModel } = load('features/reader/EpubReaderViewModel.js');
const { EpubChapter } = load('domain/service/EpubReader.js');
const { EpubReadingPosition } = load('domain/model/EpubReadingPosition.js');
const { AppContainer } = load('app/AppContainer.js');
const { MemorySessionVault } = load('core/security/SessionVault.js');
const origin = 'https://example.invalid';
const book = (id = '1', hash = 'hash-a') => new Book(`remote:${id}:${hash}`, '测试书目', '作者',
  BookFormat.Unknown, '简介', '', false, '', 0.75, '#E8EEE7', undefined,
  new RemoteBookSource(origin, id, hash, 'https://covers.example.invalid/a.jpg', ''));
const catalog = { getPopular: async () => [book()], getRecommended: async () => [book()],
  search: async () => new BookSearchPage([book()], 1, false), getDetails: async selected => new BookDetails(selected) };
const account = { getSession: async () => undefined, signOut: async () => {} };
const sparseBook = (id = '1', hash = '') => new Book(`remote:${id}:${hash}`, 'Stored title', '', BookFormat.Unknown,
  '', '', false, '', 0.75, '#E8EEE7', undefined, new RemoteBookSource(origin, id, hash));
const completeBook = (id = '1', hash = 'filled-hash', description = 'Full description') =>
  new Book(`remote:${id}:${hash}`, 'Incoming title', 'Author', BookFormat.PDF, description, '', false,
    '', 0.75, '#E8EEE7', undefined, new RemoteBookSource(origin, id, hash, 'https://covers.example.invalid/full.jpg', 'PDF'));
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

const activityBook=(id,title=id,format=BookFormat.PDF)=>new Book('activity:'+id,title,'',format,'','',false)
  .withLocalFile(new LocalBookFile('/sandbox/books/'+id+'.'+format.toLowerCase(),100,format));
const shelfView=repository=>new BookshelfViewModel(repository,{importBook:async()=>undefined},{});
const bookIds=books=>Array.from(books,item=>item.id);

test('local import persists thumbnails and duplicate/repair operations preserve SQLite activity and history', async t => {
  const f = fixture(t), repository = f.createRepository();
  const cover = 'data:image/jpeg;base64,/9j/2Q==';
  const local = path => new Book('local:sha256:fixed', 'Imported', 'Author', BookFormat.PDF, '', path, false,
    '', 0.75, '#E8EEE7', new LocalBookFile(path, 100, 'PDF'), undefined, cover);
  let selected = local('/sandbox/books/first.pdf'); const removed = [];
  const files = { verify: async file => file.uri !== '/sandbox/books/missing.pdf', discard: async file => removed.push(file.uri), release() {} };
  const model = new BookshelfViewModel(repository, { importBook: async () => selected }, {}, files);
  await model.importBook(); const imported = model.books[0];
  await repository.saveReadingRecord(new ReadingRecord(imported, 0.6, 'pdf:v1:5:10', 1000));
  await repository.addBook(activityBook('newer')); const order = bookIds(await repository.listBooks());
  selected = local('/sandbox/books/duplicate.pdf'); await model.importBook();
  assert.deepEqual(bookIds(model.books), order); assert.deepEqual(removed, ['/sandbox/books/duplicate.pdf']);
  assert.equal((await repository.getReadingRecord(imported.id)).locator, 'pdf:v1:5:10');
  await repository.saveLocalFile(imported.id, new LocalBookFile('/sandbox/books/missing.pdf', 100, 'PDF'));
  selected = local('/sandbox/books/repaired.pdf'); await model.importBook();
  assert.deepEqual(bookIds(model.books), order); assert.equal(model.books[1].localUri, selected.localUri);
  f.close(); const reopened = f.createRepository();
  assert.equal((await reopened.listBooks())[1].localCover, cover);
  assert.equal((await reopened.getReadingRecord(imported.id)).progress, 0.6);
});

test('default bookshelf interleaves new collections and actual reading, retains card identities and survives reopening',async t=>{
  const f=fixture(t);let now=2000;const shelf=f.createRepository(()=>now),model=shelfView(shelf);
  const a=activityBook('a','Gamma'),b=activityBook('b','Alpha'),c=activityBook('c','Beta');
  await shelf.addBook(a);await shelf.saveReadingRecord(new ReadingRecord(a,0.1,'pdf:v1:0:10',9000));await model.load();
  const card=model.itemFor(a.id);assert.equal(model.entries[0].book.id,a.id);assert.equal(model.lastReadBookId,a.id);
  now=1000;await shelf.addBook(b);await model.load();assert.deepEqual(model.entries.map(e=>e.book.id),[b.id,a.id]);
  assert.equal(model.lastReadBookId,a.id);await shelf.addBook(c);await model.load();
  assert.deepEqual(model.entries.map(e=>e.book.id),[c.id,b.id,a.id]);
  await shelf.saveReadingRecord(new ReadingRecord(b,0.8,'pdf:v1:7:10',8000));await model.load();
  assert.deepEqual(model.entries.map(e=>e.book.id),[b.id,c.id,a.id]);assert.equal(model.lastReadBookId,b.id);
  await shelf.saveReadingRecord(new ReadingRecord(a,0.2,'pdf:v1:1:10',5));await model.load();
  assert.deepEqual(model.entries.map(e=>e.book.id),[a.id,b.id,c.id]);assert.equal(model.lastReadBookId,a.id);
  assert.equal(model.itemFor(a.id),card);model.setSort(ShelfSort.Title);
  assert.deepEqual(model.entries.map(e=>e.book.id),[b.id,c.id,a.id]);model.setSort(ShelfSort.Progress);
  assert.deepEqual(model.entries.map(e=>e.book.id),[b.id,a.id,c.id]);model.setSort(ShelfSort.Recent);
  model.setFilter(ShelfFilter.Reading);assert.deepEqual(model.entries.map(e=>e.book.id),[a.id,b.id]);
  model.setQuery('Gamma');assert.deepEqual(model.entries.map(e=>e.book.id),[a.id]);
  model.setQuery('');model.setFilter(ShelfFilter.All);f.close();
  const reopened=shelfView(f.createRepository());await reopened.load();
  assert.deepEqual(reopened.entries.map(e=>e.book.id),[a.id,b.id,c.id]);assert.equal(reopened.lastReadBookId,a.id);
});

test('duplicate collection, enrichment, downloads, bookmarks and refreshes leave activity order unchanged',async t=>{
  const f=fixture(t),shelf=f.createRepository(),a=sparseBook('activity-a'),b=book('activity-b');
  await shelf.addBook(a);const ready=await shelf.saveLocalFile(a.id,new LocalBookFile('/sandbox/a.pdf',100,'PDF'));
  await shelf.saveReadingRecord(new ReadingRecord(ready,0.2,'pdf:v1:1:10',1000));await shelf.addBook(b);
  const sql=f.state.stores[0].db,snapshot=()=>sql.prepare('SELECT * FROM shelf_activity ORDER BY activity_id').all(),before=snapshot();
  await shelf.addBook(completeBook('activity-a'));await shelf.enrichBook(completeBook('activity-a'));
  await shelf.saveLocalFile(a.id,new LocalBookFile('/sandbox/replaced.pdf',200,'PDF'));await shelf.savePageBookmark(a.id,1,'note');
  await shelf.getReadingRecord(a.id);await shelf.listHistory();await shelfView(shelf).load();
  await assert.rejects(shelf.saveReadingRecord(new ReadingRecord(ready,0.5,'demo:page',2000)),{code:'INVALID_READING_RECORD'});
  assert.deepEqual(snapshot(),before);assert.deepEqual(bookIds(await shelf.listBooks()),[b.id,a.id]);
});

test('activity trigger failures atomically retain books, reading history and ordering and allow retry',async t=>{
  const f=fixture(t),shelf=f.createRepository(),a=activityBook('atomic-a'),b=activityBook('atomic-b');
  await shelf.addBook(a);await shelf.saveReadingRecord(new ReadingRecord(a,0.1,'pdf:v1:0:10',1000));
  const sql=f.state.stores[0].db,before=sql.prepare('SELECT * FROM shelf_activity').all();
  sql.exec("CREATE TRIGGER fail_activity BEFORE INSERT ON shelf_activity BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  await assert.rejects(shelf.addBook(b),{code:'BOOKSHELF_STORAGE'});
  await assert.rejects(shelf.saveReadingRecord(new ReadingRecord(a,0.2,'pdf:v1:1:10',2000)),{code:'BOOKSHELF_STORAGE'});
  assert.deepEqual(bookIds(await shelf.listBooks()),[a.id]);assert.equal((await shelf.getReadingRecord(a.id)).progress,0.1);
  assert.deepEqual(sql.prepare('SELECT * FROM shelf_activity').all(),before);
  sql.exec('DROP TRIGGER fail_activity');await shelf.addBook(b);await shelf.saveReadingRecord(new ReadingRecord(a,0.2,'pdf:v1:1:10',2000));
  assert.deepEqual(bookIds(await shelf.listBooks()),[a.id,b.id]);
});

test('schema 3 activity migration rolls back on failure and preserves books, file metadata, notes and reading durations',async t=>{
  const f=fixture(t);let now=1000;const shelf=f.createRepository(()=>now);
  const a=activityBook('migrate-a'),b=activityBook('migrate-b'),c=activityBook('migrate-c');
  await shelf.addBook(a);now=2000;await shelf.addBook(b);now=2500;await shelf.addBook(c);
  await shelf.saveReadingRecord(new ReadingRecord(a,0.2,'pdf:v1:1:10',3000));
  await shelf.saveReadingRecord(new ReadingRecord(b,0.1,'pdf:v1:0:10',500));await shelf.savePageBookmark(a.id,1,'keep');
  const sql=f.state.stores[0].db;
  sql.prepare('INSERT INTO reading_time_records VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('duration','2026-01-01',a.id,a.title,'','PDF','','',1000,2000,1000);
  const snapshot=db=>({books:db.prepare('SELECT rowid, * FROM shelf_books ORDER BY book_id').all(),
    history:db.prepare('SELECT * FROM shelf_history ORDER BY book_id').all(),notes:db.prepare('SELECT * FROM page_bookmarks').all(),
    durations:db.prepare('SELECT * FROM reading_time_records').all()});
  const before=snapshot(sql);
  sql.exec('DROP TRIGGER shelf_books_activity_insert; DROP TRIGGER shelf_history_activity_insert; DROP TRIGGER shelf_books_delete_activity; DROP TABLE shelf_activity; PRAGMA user_version = 3');f.close();
  f.state.failSql='CREATE TRIGGER IF NOT EXISTS shelf_history_activity_insert';
  await assert.rejects(f.createRepository().listBooks(),{code:'BOOKSHELF_STORAGE'});
  const check=new DatabaseSync(f.filename);
  try{assert.equal(check.prepare('PRAGMA user_version').get().user_version,3);assert.deepEqual(snapshot(check),before);
    assert.equal(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='shelf_activity'").get().n,0);}finally{check.close();}
  f.state.failSql='';const restored=f.createRepository();assert.deepEqual(bookIds(await restored.listBooks()),[a.id,c.id,b.id]);
  assert.equal(f.state.stores.at(-1).version,5);assert.deepEqual(snapshot(f.state.stores.at(-1).db),before);
  now=1;const d=activityBook('migrate-d');await restored.addBook(d);assert.equal((await restored.listBooks())[0].id,d.id);
  await restored.saveReadingRecord(new ReadingRecord(b,0.3,'pdf:v1:2:10',1));assert.equal((await restored.listBooks())[0].id,b.id);
});

test('EPUB bookmark migration rolls back and preserves existing reading data and PDF bookmarks', async t => {
  const f = fixture(t);
  let now = 1000;
  const shelf = f.createRepository(() => now);
  const pdf = activityBook('existing-pdf'), epub = activityBook('existing-epub', 'EPUB', BookFormat.EPUB);
  const locator = new EpubReadingPosition('spine:1', '/body/p3:0').locator;
  const history = new EpubReadingPosition('spine:1', '/body/p9:22', 0.8).locator;
  await shelf.addBook(pdf);
  await shelf.addBook(epub);
  await shelf.savePageBookmark(pdf.id, 1, 'existing PDF note');
  await shelf.saveReadingRecord(new ReadingRecord(epub, 0.8, history, now));
  const sql = f.state.stores[0].db;
  sql.prepare('INSERT INTO reading_time_records VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('duration', '2026-01-01', epub.id, epub.title, '', 'EPUB', '', '', 1000, 2000, 1000);
  const snapshot = db => ['shelf_books', 'shelf_history', 'page_bookmarks', 'shelf_activity', 'reading_time_records']
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const before = snapshot(sql);
  sql.exec('DROP TRIGGER shelf_books_delete_epub_bookmarks; DROP TABLE epub_bookmarks; PRAGMA user_version = 4');
  f.close();

  f.state.failSql = 'CREATE TRIGGER IF NOT EXISTS shelf_books_delete_epub_bookmarks';
  await assert.rejects(f.createRepository().listBooks(), { code: 'BOOKSHELF_STORAGE' });
  const check = new DatabaseSync(f.filename);
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 4);
    assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='epub_bookmarks'").get(), undefined);
    assert.deepEqual(snapshot(check), before);
  } finally { check.close(); }

  f.state.failSql = '';
  const migrated = f.createRepository(() => now);
  assert.equal((await migrated.listEpubBookmarks(epub.id)).length, 0);
  assert.equal(f.state.stores.at(-1).version, 5);
  for (const [bookId, anchor, note] of [[pdf.id, locator, ''], [epub.id, 'pdf:v1:0:2', ''],
    [epub.id, history, ''], [epub.id, locator, 'a'.repeat(2001)]]) {
    await assert.rejects(migrated.saveEpubBookmark(bookId, anchor, 'Chapter', note), { code: 'INVALID_BOOKMARK' });
  }
  const first = await migrated.saveEpubBookmark(epub.id, locator, 'Chapter', 'first note');
  now = 2000;
  const edited = await migrated.saveEpubBookmark(epub.id, locator, 'Chapter', ' edited note ');
  assert.equal(edited.createdAt, first.createdAt);
  assert.equal(edited.updatedAt, now);
  assert.deepEqual(snapshot(f.state.stores.at(-1).db), before);
  f.close();

  const reopened = f.createRepository();
  assert.deepEqual(Array.from(await reopened.listEpubBookmarks(epub.id), mark => mark.note), ['edited note']);
  await reopened.removeEpubBookmark(epub.id, locator);
  assert.equal((await reopened.listEpubBookmarks(epub.id)).length, 0);
  await reopened.saveEpubBookmark(epub.id, locator, 'Chapter', '');
  await reopened.removeBook(epub.id);
  assert.equal(f.state.stores.at(-1).db.prepare('SELECT COUNT(*) AS n FROM epub_bookmarks').get().n, 0);
  assert.equal(f.state.stores.at(-1).db.prepare('SELECT COUNT(*) AS n FROM reading_time_records').get().n, 1);
  await assert.rejects(reopened.saveEpubBookmark(epub.id, locator, 'Chapter', ''), { code: 'INVALID_BOOKMARK' });
  assert.equal((await reopened.listPageBookmarks(pdf.id))[0].note, 'existing PDF note');
});

test('deleting activity is atomic with collection and history deletion and recollection starts fresh',async t=>{
  const f=fixture(t),shelf=f.createRepository(),a=activityBook('delete-a'),b=activityBook('delete-b');
  await shelf.addBook(a);await shelf.addBook(b);await shelf.saveReadingRecord(new ReadingRecord(a,0.1,'pdf:v1:0:10',1000));
  await shelf.savePageBookmark(a.id,0,'keep');const sql=f.state.stores[0].db;
  sql.exec("CREATE TRIGGER fail_activity_delete BEFORE DELETE ON shelf_activity BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  await assert.rejects(shelf.removeBook(a.id),{code:'BOOKSHELF_STORAGE'});
  assert.deepEqual(bookIds(await shelf.listBooks()),[a.id,b.id]);assert.ok(await shelf.getReadingRecord(a.id));
  assert.equal((await shelf.listPageBookmarks(a.id))[0].note,'keep');
  sql.exec('DROP TRIGGER fail_activity_delete');await shelf.removeBook(a.id);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM shelf_activity WHERE book_id = ?').get(a.id).n,0);
  await assert.rejects(shelf.saveReadingRecord(new ReadingRecord(a,0.2,'pdf:v1:1:10',2000)),{code:'INVALID_READING_RECORD'});
  await shelf.addBook(a);assert.deepEqual(bookIds(await shelf.listBooks()),[a.id,b.id]);
  assert.equal(await shelf.getReadingRecord(a.id),undefined);assert.equal((await shelf.listPageBookmarks(a.id)).length,0);
});

for(const kind of ['memory','demo'])test(`${kind} bookshelf uses operation order for collection and reading even with identical or decreasing timestamps`,async()=>{
  const shelf=kind==='memory'?new MemoryBookshelfRepository():new DemoBookshelfRepository(false);
  for(const initial of await shelf.listBooks())await shelf.removeBook(initial.id);
  const a=activityBook('memory-a'),b=activityBook('memory-b');
  await shelf.addBook(a);await shelf.saveReadingRecord(new ReadingRecord(a,0.1,'pdf:v1:0:10',1000));await shelf.addBook(b);
  assert.deepEqual(bookIds(await shelf.listBooks()),[b.id,a.id]);await shelf.addBook(a);assert.deepEqual(bookIds(await shelf.listBooks()),[b.id,a.id]);
  await shelf.saveReadingRecord(new ReadingRecord(a,0.2,'pdf:v1:1:10',1));assert.deepEqual(bookIds(await shelf.listBooks()),[a.id,b.id]);
  await shelf.saveReadingRecord(new ReadingRecord(b,0.1,'pdf:v1:0:10',1));assert.deepEqual(bookIds(await shelf.listBooks()),[b.id,a.id]);
  assert.deepEqual((await shelf.listHistory()).map(record=>record.book.id),[b.id,a.id]);
});

for(const format of [BookFormat.PDF,BookFormat.EPUB])test(`${format} reopening the same position moves a book to the top only after successful display`,async t=>{
  const f=fixture(t),shelf=f.createRepository(),selected=activityBook('reopen-'+format,'Reader',format),other=activityBook('new-'+format);
  const position=new EpubReadingPosition('chapter','0=0#0;@;0',0.3,0),locator=format===BookFormat.PDF?'pdf:v1:2:10':position.locator;
  await shelf.addBook(selected);await shelf.saveReadingRecord(new ReadingRecord(selected,0.3,locator,1000));await shelf.addBook(other);
  const model=format===BookFormat.PDF?new ReaderViewModel(shelf,{verify:async()=>true}):
    new EpubReaderViewModel(shelf,{verify:async()=>true},{open:async()=>({title:'Synthetic',chapters:[new EpubChapter('chapter','Chapter',100)],toc:[],close(){}})});
  t.after(()=>model.dispose());assert.equal(await model.open(selected),true);
  await model.attach({async initialize(){},open:async()=>{throw new Error('synthetic render failure');},close(){}});
  assert.equal(model.ready,false);assert.deepEqual(bookIds(await shelf.listBooks()),[other.id,selected.id]);
  assert.equal(await model.open(selected),true);const pending=deferred();
  const attaching=model.attach({async initialize(){},open:()=>pending.promise,capture:async()=>position,close(){}});
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(bookIds(await shelf.listBooks()),[other.id,selected.id]);
  pending.resolve(format===BookFormat.PDF?new PdfDocumentState(10,2,1):position);await attaching;await model.saveProgress();
  assert.deepEqual(bookIds(await shelf.listBooks()),[selected.id,other.id]);assert.equal((await shelf.getReadingRecord(selected.id)).locator,locator);
  const sql=f.state.stores[0].db,before=sql.prepare('SELECT * FROM shelf_activity ORDER BY activity_id').all();
  await model.saveProgress();assert.deepEqual(sql.prepare('SELECT * FROM shelf_activity ORDER BY activity_id').all(),before);
});

test('page bookmarks persist notes across SQLite reopen, sort by page and update without duplicates or history changes',async t=>{
  const f=fixture(t);let now=100;const shelf=f.createRepository(()=>now);
  const selected=book('bookmark').withLocalFile(new LocalBookFile('/sandbox/books/mark.pdf',100,'PDF'));
  const other=book('other').withLocalFile(new LocalBookFile('/sandbox/books/other.pdf',100,'PDF'));
  await shelf.addBook(selected);await shelf.addBook(other);
  await shelf.saveReadingRecord(new ReadingRecord(selected,0.25,'pdf:v1:4:20',50));
  const first=await shelf.savePageBookmark(selected.id,12,'  重点\n带有引号的备注 \' ?; DROP TABLE shelf_books; --  ');
  now=200;await shelf.savePageBookmark(selected.id,2,'');await shelf.savePageBookmark(other.id,12,'另一本书');
  now=300;const updated=await shelf.savePageBookmark(selected.id,12,'新的备注');
  assert.equal(first.createdAt,100);assert.equal(updated.createdAt,100);assert.equal(updated.updatedAt,300);
  assert.equal((await shelf.listPageBookmarks(selected.id)).length,2);
  assert.equal((await shelf.getReadingRecord(selected.id)).locator,'pdf:v1:4:20');
  f.close();const restored=f.createRepository(),marks=await restored.listPageBookmarks(selected.id);
  assert.deepEqual(Array.from(marks,item=>item.pageIndex),[2,12]);assert.deepEqual(Array.from(marks,item=>item.note),['','新的备注']);
  assert.equal((await restored.listPageBookmarks(other.id))[0].note,'另一本书');assert.equal((await restored.listBooks()).length,2);
  await restored.removePageBookmark(selected.id,2);await restored.removePageBookmark(selected.id,2);
  assert.equal((await restored.listPageBookmarks(selected.id)).length,1);
  f.close();assert.equal((await f.createRepository().listPageBookmarks(selected.id))[0].pageIndex,12);
});

test('bookmark database upgrade preserves schema 1 books and history and rolls back failed migration',async t=>{
  const f=fixture(t),shelf=f.createRepository();
  const selected=book().withLocalFile(new LocalBookFile('/sandbox/books/old.pdf',100,'PDF'));
  await shelf.addBook(selected);await shelf.saveReadingRecord(new ReadingRecord(selected,0.5,'pdf:v1:4:10',100));
  f.state.stores[0].db.exec('DROP TRIGGER shelf_books_delete_bookmarks; DROP TABLE page_bookmarks; PRAGMA user_version = 1');f.close();
  f.state.failSql='CREATE TRIGGER IF NOT EXISTS shelf_books_delete_bookmarks';
  await assert.rejects(f.createRepository().listBooks(),{code:'BOOKSHELF_STORAGE'});
  const unchanged=new DatabaseSync(f.filename);
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get().user_version,1);
    assert.equal(unchanged.prepare('SELECT COUNT(*) AS n FROM shelf_books').get().n,1);
    assert.equal(unchanged.prepare('SELECT locator FROM shelf_history').get().locator,'pdf:v1:4:10');
    assert.equal(unchanged.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='page_bookmarks'").get().n,0);
  }finally{unchanged.close();}
  f.state.failSql='';const upgraded=f.createRepository();
  assert.equal((await upgraded.listBooks()).length,1);assert.equal((await upgraded.listHistory())[0].progress,0.5);
  assert.equal(f.state.stores.at(-1).version,5);assert.equal((await upgraded.listPageBookmarks(selected.id)).length,0);
  await upgraded.savePageBookmark(selected.id,4,'升级后备注');
  f.close();assert.equal((await f.createRepository().listPageBookmarks(selected.id))[0].note,'升级后备注');
});

test('removing a book atomically removes its bookmarks and history and retains other books marks',async t=>{
  const f=fixture(t),shelf=f.createRepository();
  const a=book('a').withLocalFile(new LocalBookFile('/sandbox/books/a.pdf',100,'PDF'));
  const b=book('b').withLocalFile(new LocalBookFile('/sandbox/books/b.pdf',100,'PDF'));
  await shelf.addBook(a);await shelf.addBook(b);await shelf.savePageBookmark(a.id,0,'A');await shelf.savePageBookmark(b.id,0,'B');
  await shelf.saveReadingRecord(new ReadingRecord(a,0.1,'pdf:v1:0:10',100));
  const sql=f.state.stores[0].db;
  sql.exec("CREATE TRIGGER fail_mark_delete BEFORE DELETE ON page_bookmarks BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  await assert.rejects(shelf.removeBook(a.id),{code:'BOOKSHELF_STORAGE'});
  assert.equal((await shelf.listBooks()).length,2);assert.equal((await shelf.listPageBookmarks(a.id))[0].note,'A');
  assert.equal((await shelf.getReadingRecord(a.id)).locator,'pdf:v1:0:10');
  sql.exec('DROP TRIGGER fail_mark_delete');await shelf.removeBook(a.id);
  assert.equal((await shelf.listPageBookmarks(a.id)).length,0);assert.equal(await shelf.getReadingRecord(a.id),undefined);
  assert.equal((await shelf.listPageBookmarks(b.id))[0].note,'B');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM page_bookmarks').get().n,1);
  await shelf.addBook(a);assert.equal((await shelf.listPageBookmarks(a.id)).length,0);
});

test('a late bookmark save cannot create an orphan after a concurrent book deletion',async t=>{
  const f=fixture(t),database=f.createDatabase(),other=f.createRepository();let once=true;
  const selected=book().withLocalFile(new LocalBookFile('/sandbox/books/late.pdf',100,'PDF'));
  const execute=database.execute.bind(database);
  database.execute=async(sql,args)=>{
    if(once&&sql.startsWith('INSERT INTO page_bookmarks')){once=false;await other.removeBook(selected.id);}
    return execute(sql,args);
  };
  const shelf=new PersistentBookshelfRepository(database);await shelf.addBook(selected);
  await assert.rejects(shelf.savePageBookmark(selected.id,3,'迟到的备注'),{code:'INVALID_BOOKMARK'});
  assert.equal(f.state.stores[0].db.prepare('SELECT COUNT(*) AS n FROM page_bookmarks').get().n,0);
});

test('bookmark storage failures retain committed notes and support retry without exposing private details',async t=>{
  const f=fixture(t),shelf=f.createRepository();const selected=book().withLocalFile(new LocalBookFile('/sandbox/books/failure.pdf',100,'PDF'));
  await shelf.addBook(selected);await shelf.savePageBookmark(selected.id,1,'保留的备注');
  f.state.failSql='INSERT INTO page_bookmarks';
  await assert.rejects(shelf.savePageBookmark(selected.id,1,'失败的修改'),{code:'BOOKSHELF_STORAGE'});
  assert.equal((await shelf.listPageBookmarks(selected.id))[0].note,'保留的备注');
  f.state.failSql='DELETE FROM page_bookmarks';await assert.rejects(shelf.removePageBookmark(selected.id,1),{code:'BOOKSHELF_STORAGE'});
  assert.equal((await shelf.listPageBookmarks(selected.id)).length,1);
  f.state.failSql='';await shelf.savePageBookmark(selected.id,1,'重试的备注');
  assert.equal((await shelf.listPageBookmarks(selected.id))[0].note,'重试的备注');
});

test('invalid bookmark pages, oversized notes and corrupt stored marks are rejected without clearing records',async t=>{
  const f=fixture(t),shelf=f.createRepository();const selected=book().withLocalFile(new LocalBookFile('/sandbox/books/limits.pdf',100,'PDF'));
  await shelf.addBook(selected);await shelf.savePageBookmark(selected.id,0,'原备注');
  for(const page of [-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])await assert.rejects(shelf.savePageBookmark(selected.id,page,''),{code:'INVALID_BOOKMARK'});
  await assert.rejects(shelf.savePageBookmark(selected.id,1,'长'.repeat(2001)),{code:'INVALID_BOOKMARK'});
  await assert.rejects(shelf.savePageBookmark('missing',1,''),{code:'INVALID_BOOKMARK'});
  assert.equal((await shelf.listPageBookmarks(selected.id)).length,1);
  f.state.stores[0].db.prepare('UPDATE page_bookmarks SET created_at = ?').run('broken');
  await assert.rejects(shelf.listPageBookmarks(selected.id),{code:'BOOKMARK_DATA'});
  assert.equal(f.state.stores[0].db.prepare('SELECT COUNT(*) AS n FROM page_bookmarks').get().n,1);
});

for(const kind of ['memory','demo'])test(`${kind} page bookmarks deduplicate, retain note edits and disappear with their book`,async()=>{
  const shelf=kind==='memory'?new MemoryBookshelfRepository():new DemoBookshelfRepository(false);
  const selected=book('notes').withLocalFile(new LocalBookFile('/sandbox/books/memory.pdf',100,'PDF'));await shelf.addBook(selected);
  await shelf.savePageBookmark(selected.id,5,'第一次');await shelf.savePageBookmark(selected.id,5,'第二次');
  await shelf.savePageBookmark(selected.id,1,'');const items=await shelf.listPageBookmarks(selected.id);
  assert.deepEqual(items.map(item=>item.pageIndex),[1,5]);assert.equal(items[1].note,'第二次');
  items.length=0;assert.equal((await shelf.listPageBookmarks(selected.id)).length,2);
  await shelf.removePageBookmark(selected.id,1);assert.equal((await shelf.listPageBookmarks(selected.id)).length,1);
  await shelf.removeBook(selected.id);assert.equal((await shelf.listPageBookmarks(selected.id)).length,0);
  await assert.rejects(shelf.savePageBookmark(selected.id,3,'late'),{code:'INVALID_BOOKMARK'});
});

test('actual PDF page events persist through SQLite reopen and immediately update shelf progress', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const selected = book().withLocalFile(new LocalBookFile('/sandbox/books/read.pdf',100,'PDF'));
  await shelf.addBook(selected);
  const files = { verify: async () => true };
  let pageListener;
  const driver = { open:async(_file,initial,onPage)=>{ pageListener=onPage; return {pageCount:20,pageIndex:initial,zoom:1}; },
    goToPage:page=>{pageListener(page);return Promise.resolve(true);}, setZoom(){},fitWidth(){},close(){} };
  const reader = new ReaderViewModel(shelf,files);
  await reader.open(selected); await reader.attach(driver); reader.goToPage(8); await reader.flush(); reader.dispose();
  assert.equal((await shelf.listHistory())[0].progress,0.4);
  f.close(); const restored=f.createRepository(), next=new ReaderViewModel(restored,files);
  const stored=(await restored.listBooks())[0]; assert.equal(await next.open(stored),true);
  let requested;
  await next.attach({ ...driver,open:async(_file,initial)=>{ requested=initial; return {pageCount:20,pageIndex:initial,zoom:1}; } });
  await next.flush(); assert.equal(requested,7); assert.equal(next.pageIndex,7);
  assert.equal((await restored.getReadingRecord(stored.id)).locator,'pdf:v1:7:20');
});

test('deleting a persisted collection atomically removes history, survives reopen and allows collecting again', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const selected = book('remove').withLocalFile(new LocalBookFile('/sandbox/books/remove.pdf', 100, 'PDF'));
  const kept = book('keep').withLocalFile(new LocalBookFile('/sandbox/books/keep.pdf', 200, 'PDF'));
  await shelf.addBook(selected); await shelf.addBook(kept);
  await shelf.saveReadingRecord(new ReadingRecord(selected, 0.4, 'page:2', 100));
  await shelf.saveReadingRecord(new ReadingRecord(kept, 0.7, 'page:7', 200));
  const removed = await shelf.removeBook(selected.id);
  assert.equal(removed.localFile.uri, selected.localFile.uri);
  assert.equal((await shelf.listBooks()).length, 1); assert.equal((await shelf.listHistory()).length, 1);
  assert.equal((await shelf.getReadingRecord(kept.id)).locator, 'page:7');
  assert.equal(await shelf.getReadingRecord(selected.id), undefined);
  assert.equal(f.state.stores[0].db.prepare('SELECT COUNT(*) AS n FROM shelf_history').get().n, 1);
  assert.equal(await shelf.removeBook(selected.id), undefined);
  f.close(); const restored = f.createRepository(); assert.equal((await restored.listBooks()).length, 1);
  assert.equal((await restored.getReadingRecord(kept.id)).progress, 0.7);
  assert.equal(await restored.getReadingRecord(selected.id), undefined);
  await restored.addBook(book('remove', 'new-hash'));
  assert.equal((await restored.listBooks()).length, 2); assert.equal((await restored.listHistory()).length, 1);
});

test('history deletion failure rolls back the collection delete and permits a safe retry', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const selected = book().withLocalFile(new LocalBookFile('/sandbox/books/local.pdf', 100)); await shelf.addBook(selected);
  await shelf.saveReadingRecord(new ReadingRecord(selected, 0.4, 'page:2', 100));
  const sql = f.state.stores[0].db;
  sql.exec("CREATE TRIGGER fail_history_delete BEFORE DELETE ON shelf_history BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  await assert.rejects(shelf.removeBook(selected.id), { code: 'BOOKSHELF_STORAGE' });
  assert.equal((await shelf.listBooks())[0].localFile.uri, selected.localFile.uri);
  assert.equal((await shelf.listHistory())[0].progress, 0.4);
  sql.exec('DROP TRIGGER fail_history_delete'); await shelf.removeBook(selected.id);
  assert.equal((await shelf.listBooks()).length, 0); assert.equal((await shelf.listHistory()).length, 0);
});

test('existing schema 1 gains deletion cleanup without clearing collections or history', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const selected = book().withLocalFile(new LocalBookFile('/sandbox/books/local.pdf', 100)); await shelf.addBook(selected);
  await shelf.saveReadingRecord(new ReadingRecord(selected, 0.4, 'page:2', 100));
  f.state.stores[0].db.exec('DROP TRIGGER shelf_books_delete_history; PRAGMA user_version = 1'); f.close();
  const upgraded = f.createRepository(); assert.equal((await upgraded.listBooks()).length, 1);
  assert.equal((await upgraded.listHistory()).length, 1); await upgraded.removeBook(selected.id);
  assert.equal(f.state.stores.at(-1).db.prepare('SELECT COUNT(*) AS n FROM shelf_history').get().n, 0);
});

test('deletion retries a concurrent file registration and returns the latest file for cleanup', async t => {
  const f = fixture(t), database = f.createDatabase(), other = f.createRepository();
  const selected = book().withLocalFile(new LocalBookFile('/sandbox/books/old.pdf', 100));
  const next = new LocalBookFile('/sandbox/books/new.pdf', 200); let once = true;
  const execute = database.execute.bind(database);
  database.execute = async (sql, args) => {
    if (once && sql.startsWith('DELETE FROM shelf_books')) { once = false; await other.saveLocalFile(selected.id, next); }
    return execute(sql, args);
  };
  const shelf = new PersistentBookshelfRepository(database); await shelf.addBook(selected);
  const removed = await shelf.removeBook(selected.id); assert.equal(removed.localFile.uri, next.uri);
  assert.equal((await shelf.listBooks()).length, 0);
});

test('a delayed reading update cannot recreate history after another connection deletes the collection', async t => {
  const f = fixture(t), database = f.createDatabase(), other = f.createRepository();
  const selected = book().withLocalFile(new LocalBookFile('/sandbox/books/local.pdf', 100)); let once = true;
  const execute = database.execute.bind(database);
  database.execute = async (sql, args) => {
    if (once && sql.startsWith('INSERT OR REPLACE INTO shelf_history')) { once = false; await other.removeBook(selected.id); }
    return execute(sql, args);
  };
  const shelf = new PersistentBookshelfRepository(database); await shelf.addBook(selected);
  await assert.rejects(shelf.saveReadingRecord(new ReadingRecord(selected, 0.4, 'page:2', 100)), { code: 'INVALID_READING_RECORD' });
  assert.equal(f.state.stores[0].db.prepare('SELECT COUNT(*) AS n FROM shelf_history').get().n, 0);
});

test('home refresh releases collected state after removal and a fresh collection carries no deleted history', async () => {
  const shelf = new MemoryBookshelfRepository([book()]); const home = new HomeViewModel(catalog, shelf, account);
  await home.refreshShelf(); assert.equal(home.isCollected(book()), true);
  await shelf.removeBook(book().id); await home.refreshShelf(); assert.equal(home.isCollected(book()), false);
  await home.addToShelf(book()); assert.equal(home.isCollected(book()), true); assert.equal((await shelf.listHistory()).length, 0);
});

for (const kind of ['memory','demo']) {
  test(`${kind} shelf rejects late history after deletion and keeps normal history writes`, async () => {
    const shelf = kind === 'memory' ? new MemoryBookshelfRepository([book()]) : new DemoBookshelfRepository(false);
    const original = (await shelf.listBooks())[0], record = new ReadingRecord(original,0.25,'page:2',100);
    await shelf.saveReadingRecord(record); assert.equal((await shelf.getReadingRecord(original.id)).progress,0.25);
    await shelf.removeBook(original.id);
    await assert.rejects(shelf.saveReadingRecord(record),{code:'INVALID_READING_RECORD'});
    assert.equal(await shelf.getReadingRecord(original.id),undefined);
    assert.equal((await shelf.listHistory()).some(item => item.book.id === original.id),false);
    await shelf.addBook(original.asBookmark()); assert.equal(await shelf.getReadingRecord(original.id),undefined);
    await shelf.saveReadingRecord(new ReadingRecord(original,0.75,'page:7',200));
    assert.equal((await shelf.getReadingRecord(original.id)).progress,0.75);
  });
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
  assert.equal(books[1].source.hash, 'filled-hash');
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
  assert.equal(f.state.stores.at(-1).version, 5);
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
  db.exec('PRAGMA user_version = 6'); f.close();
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

test('home detects existing collections across lists without another collection or scroll revision', async t => {
  const f = fixture(t), shelf = f.createRepository(); await shelf.addBook(book('1', ''));
  let writes = 0;
  const facade = { listBooks: () => shelf.listBooks(), enrichBook: selected => shelf.enrichBook(selected),
    addBook: async selected => { writes++; await shelf.addBook(selected); } };
  const home = new HomeViewModel(catalog, facade, account);
  await home.refreshShelf(); await home.loadSession(); await home.search();
  assert.equal(home.isCollected(home.results[0]), true);
  assert.equal(home.isCollected(home.recommendations[0]), true);
  const revisions = [home.discoveryRevision, home.searchResultRevision];
  await home.addToShelf(home.results[0]); assert.equal(writes, 0);
  assert.equal(home.message, '');
  home.session = { userId: '42' }; await home.loadRecommendations();
  assert.equal(home.isCollected(home.recommendations[0]), true);
  await home.signOut(); assert.equal(home.isCollected(book()), true);
  const before = [home.discoveryRevision, home.searchResultRevision];
  await home.refreshShelf(); assert.deepEqual([home.discoveryRevision, home.searchResultRevision], before);
  assert.equal(revisions[1], 1);
});

test('a detail save becomes collected on home refresh and remains collected after repository recreation', async t => {
  const f = fixture(t), shelf = f.createRepository(), home = new HomeViewModel(catalog, shelf, account);
  await home.refreshShelf(); assert.equal(home.isCollected(book()), false);
  const details = new BookDetailsViewModel(catalog, shelf); await details.open(book()); await details.save();
  await home.refreshShelf(); assert.equal(home.isCollected(book()), true);
  const sparseDetails = new BookDetailsViewModel(catalog, shelf);
  await sparseDetails.open(book('1', '')); assert.equal(sparseDetails.saved, true);
  f.close();
  const restored = new HomeViewModel(catalog, f.createRepository(), account);
  await restored.refreshShelf(); assert.equal(restored.isCollected(book()), true);
});

test('collection read or write failures never report success or mark a book collected and remain retryable', async () => {
  const storage = new MemoryBookshelfRepository(); let failRead = true, failWrite = false, writes = 0;
  const shelf = { listBooks: async () => { if (failRead) throw new Error('synthetic-failure'); return storage.listBooks(); },
    addBook: async selected => { writes++; if (failWrite) throw new Error('synthetic-failure'); await storage.addBook(selected); } };
  const home = new HomeViewModel(catalog, shelf, account);
  await home.addToShelf(book()); assert.equal(writes, 0); assert.equal(home.shelfReady, false);
  assert.match(home.shelfMessage, /重试/); assert.equal(home.message, ''); assert.equal(home.isCollected(book()), false);
  failRead = false; await home.refreshShelf(); failWrite = true;
  await home.addToShelf(book()); assert.match(home.message, /失败/); assert.equal(home.messageExpiresAt, 0);
  assert.equal(home.isCollected(book()), false);
  failWrite = false; await home.addToShelf(book()); assert.equal(home.isCollected(book()), true);
  await home.addToShelf(book()); assert.equal(writes, 2);
});

test('late shelf reads cannot clear a new collection or override a newer refresh', async () => {
  const pending = deferred(); let reads = 0, adds = 0;
  const home = new HomeViewModel(catalog, { listBooks: () => ++reads === 1 ? Promise.resolve([]) :
    pending.promise, addBook: async () => { adds++; } }, account);
  await home.refreshShelf();
  const stale = home.refreshShelf(); await home.addToShelf(book());
  pending.resolve([]); await stale; assert.equal(home.isCollected(book()), true); assert.equal(adds, 1);
  const first = deferred(), second = deferred(); reads = 0;
  const another = new HomeViewModel(catalog, { listBooks: () => ++reads === 1 ? first.promise : second.promise }, account);
  const old = another.refreshShelf(), latest = another.refreshShelf();
  second.resolve([book()]); await latest; first.reject(new Error('synthetic-failure')); await old;
  assert.equal(another.shelfReady, true); assert.equal(another.isCollected(book()), true); assert.equal(another.shelfMessage, '');
});

test('native composition repository injection keeps collections independent of account logout', async t => {
  const f = fixture(t), shelf = f.createRepository();
  const app = new AppContainer(undefined, origin, new MemorySessionVault(), undefined, shelf);
  assert.equal(app.bookshelf, shelf); await app.bookshelf.addBook(book());
  await app.account.signOut(); f.close();
  assert.equal((await f.createRepository().listBooks()).length, 1);
});

test('collection order survives clock rollback and duplicate enrichment without changing the original ordinal', async t => {
  const f = fixture(t); let now = 2000;
  const shelf = f.createRepository(() => now);
  await shelf.addBook(sparseBook('a')); now = 1000; await shelf.addBook(book('b')); await shelf.addBook(book('c'));
  const before = f.state.stores.at(-1).db.prepare('SELECT rowid, collected_at FROM shelf_books WHERE collection_key = ?').get(sparseBook('a').collectionKey);
  assert.ok(before);
  now = 5000; await shelf.addBook(completeBook('a'));
  f.close();
  const restored = await f.createRepository().listBooks();
  assert.deepEqual(Array.from(restored, item => item.source.id), ['c', 'b', 'a']);
  const after = f.state.stores.at(-1).db.prepare('SELECT rowid, collected_at FROM shelf_books WHERE collection_key = ?').get(sparseBook('a').collectionKey);
  assert.deepEqual(after, before);
});

test('legacy mirror metadata keeps its database key, row order, file, history and bookmarks after mirror enrichment', async t => {
  const f=fixture(t),shelf=f.createRepository();await shelf.listBooks();
  const original=new Book('legacy-book-id','Legacy title','',BookFormat.PDF,'','',false,'',0.75,'',undefined,
    new RemoteBookSource('https://z-lib.gd','77','','','PDF')).withLocalFile(new LocalBookFile('/data/original.pdf',123,'PDF'));
  const snapshot=JSON.parse(BookSnapshot.encode(original));delete snapshot.source.sourceId;
  f.state.stores.at(-1).db.prepare('INSERT INTO shelf_books VALUES (?, ?, ?, ?)').run(original.id,'remote:77',JSON.stringify(snapshot),1234);
  await shelf.saveReadingRecord(new ReadingRecord(original,0.4,'pdf:v1:3:10',2345));await shelf.savePageBookmark(original.id,3,'Keep my note');
  const before=f.state.stores.at(-1).db.prepare('SELECT rowid, collected_at FROM shelf_books WHERE book_id = ?').get(original.id);
  const incoming=new Book('new-mirror-book-id','Other title','Filled author',BookFormat.PDF,'','',false,'',0.75,'',undefined,
    new RemoteBookSource('https://z-lib.by','77','new-hash','','PDF'));
  await shelf.addBook(incoming);f.close();const reopened=f.createRepository(),books=await reopened.listBooks();
  assert.equal(books.length,1);assert.equal(books[0].id,original.id);assert.equal(books[0].title,'Legacy title');
  assert.equal(books[0].source.sourceId,'zlibrary');assert.equal(books[0].source.origin,'https://z-lib.gd');assert.equal(books[0].source.hash,'new-hash');
  assert.equal(books[0].collectionKey,'remote:77');assert.equal(books[0].localFile.uri,original.localFile.uri);
  assert.equal((await reopened.getReadingRecord(original.id)).locator,'pdf:v1:3:10');assert.equal((await reopened.listPageBookmarks(original.id))[0].note,'Keep my note');
  assert.deepEqual(f.state.stores.at(-1).db.prepare('SELECT rowid, collected_at FROM shelf_books WHERE book_id = ?').get(original.id),before);
});

test('snapshot limits count UTF-8, JSON escaping and duplicated key columns before writing', () => {
  const selected = description => new Book('size', 'Title', 'Author', BookFormat.EPUB, description, '', false);
  assert.doesNotThrow(() => BookSnapshot.encode(selected('a'.repeat(400000))));
  for (const text of ['中'.repeat(400000), '😀'.repeat(300000), '"'.repeat(600000), '\ud800'.repeat(200000)]) {
    assert.throws(() => BookSnapshot.encode(selected(text)), { code: 'BOOK_TOO_LARGE' });
  }
  const largeKey = new Book('k'.repeat(400000), 'Title', 'Author', BookFormat.EPUB, '', '', false);
  assert.ok(Buffer.byteLength(JSON.stringify(new BookSnapshot(largeKey)), 'utf8') < BookSnapshot.MAX_RECORD_BYTES);
  assert.throws(() => BookSnapshot.encode(largeKey), { code: 'BOOK_TOO_LARGE' });
});

test('oversized inserts, enrichment and file registration preserve existing rows and history, then allow a retry', async t => {
  const f = fixture(t), shelf = f.createRepository(), selected = sparseBook();
  await shelf.addBook(selected);
  const ready = await shelf.saveLocalFile(selected.id, new LocalBookFile('/data/original.pdf', 123));
  await shelf.saveReadingRecord(new ReadingRecord(ready, 0.3, 'pdf:3', 100));
  const db = f.state.stores.at(-1).db;
  const before = db.prepare('SELECT rowid, * FROM shelf_books').get();
  const description = '中'.repeat(750000);
  await assert.rejects(shelf.addBook(completeBook('new', 'new-hash', description)), { code: 'BOOK_TOO_LARGE' });
  await assert.rejects(shelf.enrichBook(completeBook('1', 'filled', description)), { code: 'BOOK_TOO_LARGE' });
  await assert.rejects(shelf.saveLocalFile(selected.id, new LocalBookFile('/data/' + 'a'.repeat(600000), 321)),
    { code: 'BOOK_TOO_LARGE' });
  const home = new HomeViewModel(catalog, shelf, account);
  await home.addToShelf(completeBook('new', 'new-hash', description));
  assert.match(home.message, /信息过大/); assert.equal(home.isCollected(completeBook('new')), false);
  assert.deepEqual(db.prepare('SELECT rowid, * FROM shelf_books').get(), before);
  assert.equal((await shelf.getReadingRecord(selected.id)).progress, 0.3);
  await shelf.enrichBook(completeBook());
  assert.equal((await shelf.listBooks())[0].source.hash, 'filled-hash');
  assert.equal((await shelf.listBooks())[0].localFile.uri, '/data/original.pdf');
});

test('readable legacy snapshots above the new write limit are retained instead of treated as an empty shelf', async t => {
  const f = fixture(t), shelf = f.createRepository(); await shelf.listBooks();
  const selected = new Book('legacy', 'Legacy', 'Author', BookFormat.EPUB, '中'.repeat(400000), '', false);
  const encoded = JSON.stringify(new BookSnapshot(selected));
  assert.ok(Buffer.byteLength(encoded, 'utf8') > BookSnapshot.MAX_RECORD_BYTES);
  assert.ok(Buffer.byteLength(encoded, 'utf8') < 2 * 1024 * 1024);
  f.state.stores.at(-1).db.prepare('INSERT INTO shelf_books VALUES (?, ?, ?, ?)').run(selected.id, selected.collectionKey, encoded, 100);
  assert.equal((await shelf.listBooks())[0].description.length, 400000);
});

test('enrichment fills only missing fields and preserves identity, ordinal, file and history across restart', async t => {
  const f = fixture(t), shelf = f.createRepository(), selected = sparseBook();
  await shelf.addBook(selected); await shelf.addBook(book('b'));
  const ready = await shelf.saveLocalFile(selected.id, new LocalBookFile('/data/saved.pdf', 321));
  await shelf.saveReadingRecord(new ReadingRecord(ready, 0.6, 'pdf:6', 123));
  const ordinal = f.state.stores.at(-1).db.prepare('SELECT rowid, collected_at FROM shelf_books WHERE book_id = ?').get(selected.id);
  assert.equal(await shelf.enrichBook(completeBook('missing')), undefined);
  await shelf.enrichBook(completeBook());
  await shelf.addBook(completeBook('1', 'different-hash', 'Different description'));
  const foreign = completeBook(); foreign.source = new RemoteBookSource('https://other.example.invalid', '1', 'foreign-hash');
  await shelf.enrichBook(foreign);
  f.close();
  const restored = await f.createRepository().listBooks(), saved = restored.find(item => item.id === selected.id);
  assert.equal(restored.length, 2); assert.equal(saved.title, 'Stored title');
  assert.equal(saved.author, 'Author'); assert.equal(saved.description, 'Full description'); assert.equal(saved.format, BookFormat.PDF);
  assert.equal(saved.source.hash, 'filled-hash'); assert.equal(saved.source.extension, 'PDF');
  assert.equal(saved.source.coverUrl, completeBook().source.coverUrl); assert.equal(saved.source.origin, origin);
  assert.equal(saved.localFile.uri, '/data/saved.pdf'); assert.equal(saved.localFile.size, 321);
  assert.deepEqual(f.state.stores.at(-1).db.prepare('SELECT rowid, collected_at FROM shelf_books WHERE book_id = ?').get(selected.id), ordinal);
  const record = await f.createRepository().getReadingRecord(selected.id);
  assert.equal(record.locator, 'pdf:6'); assert.equal(record.progress, 0.6);
  assert.equal(new AppContainer(undefined, origin).api.bookPath(saved), '/eapi/book/1/filled-hash');
});

test('popular, personal recommendations and search automatically repair an already collected sparse book', async t => {
  const f = fixture(t), shelf = f.createRepository();
  for (const route of ['popular', 'recommended', 'search']) {
    const selected = sparseBook(route); await shelf.addBook(selected);
    const complete = completeBook(route);
    const home = new HomeViewModel({ getPopular: async () => [complete], getRecommended: async () => [complete],
      search: async () => new BookSearchPage([complete], 1, false) }, shelf, account);
    if (route === 'recommended') home.session = { userId: '42' };
    if (route === 'search') await home.search(); else await home.loadRecommendations();
    assert.equal(home.isCollected(complete), true); assert.equal(home.shelfMessage, '');
    const stored = (await shelf.listBooks()).find(item => item.collectionKey === selected.collectionKey);
    assert.equal(stored.id, selected.id); assert.equal(stored.source.hash, 'filled-hash');
    const count = (await shelf.listBooks()).length, revisions = [home.discoveryRevision, home.searchResultRevision];
    await home.addToShelf(complete);
    assert.equal((await shelf.listBooks()).length, count); assert.equal(home.message, '');
    assert.deepEqual([home.discoveryRevision, home.searchResultRevision], revisions);
  }
});

test('metadata write failures keep successful discovery visible and are retried through shelf refresh', async t => {
  const f = fixture(t), shelf = f.createRepository(); await shelf.addBook(sparseBook());
  const home = new HomeViewModel({ getPopular: async () => [completeBook()] }, shelf, account);
  f.state.failSql = 'UPDATE shelf_books'; await home.loadRecommendations();
  assert.equal(home.recommendationState, RecommendationState.Ready); assert.equal(home.recommendations.length, 1);
  assert.equal(home.shelfReady, true); assert.equal(home.isCollected(completeBook()), true); assert.match(home.shelfMessage, /更新失败/);
  assert.equal((await shelf.listBooks())[0].source.hash, '');
  f.state.failSql = ''; await home.refreshShelf();
  assert.equal(home.shelfMessage, ''); assert.equal((await shelf.listBooks())[0].source.hash, 'filled-hash');
});

test('details repair both incoming source metadata and full description after the request completes', async t => {
  const f = fixture(t), shelf = f.createRepository(); await shelf.addBook(sparseBook());
  const content = deferred();
  const details = new BookDetailsViewModel({ getDetails: selected => selected.source.id === '1' ?
    content.promise : Promise.resolve(new BookDetails(selected)) }, shelf);
  const opening = details.open(sparseBook('1', 'filled-hash'));
  content.resolve(new BookDetails(completeBook())); await opening;
  assert.equal(details.saved, true); assert.equal(details.shelfReady, true); assert.equal(details.shelfMessage, '');
  const stored = (await shelf.listBooks())[0];
  assert.equal(stored.source.hash, 'filled-hash'); assert.equal(stored.description, 'Full description');
  assert.equal(stored.id, sparseBook().id);
  f.state.failSql = 'UPDATE shelf_books'; await shelf.addBook(sparseBook('failed'));
  await details.open(completeBook('failed')); assert.equal(details.saved, true); assert.equal(details.shelfReady, false);
  assert.match(details.shelfMessage, /更新失败/);
  f.state.failSql = ''; await details.refreshShelf(); assert.equal(details.shelfReady, true); assert.equal(details.shelfMessage, '');
});

test('late detail enrichment failures do not overwrite the next selection', async () => {
  const pending = deferred(), started = deferred();
  const storage = new MemoryBookshelfRepository([sparseBook('a')]);
  const shelf = { listBooks: () => storage.listBooks(), enrichBook: () => { started.resolve(); return pending.promise; } };
  const details = new BookDetailsViewModel({ getDetails: async selected => new BookDetails(selected) }, shelf);
  const old = details.open(completeBook('a')); await started.promise;
  await details.open(completeBook('b')); pending.reject(new Error('synthetic-failure')); await old;
  assert.equal(details.book.source.id, 'b'); assert.equal(details.saved, false); assert.equal(details.shelfReady, true);
  assert.equal(details.shelfMessage, '');
});

test('concurrent metadata enrichment and file registration preserve each other in both execution orders', async t => {
  const f = fixture(t), database = f.createDatabase(), shelf = new PersistentBookshelfRepository(database);
  for (const first of ['metadata', 'file']) {
    const selected = sparseBook(first); await shelf.addBook(selected);
    await shelf.saveLocalFile(selected.id, new LocalBookFile('/data/old.pdf', 100));
    const reached = deferred(), resume = deferred(); let paused = false;
    const delayed = new PersistentBookshelfRepository({ query: (sql, args) => database.query(sql, args),
      execute: async (sql, args) => {
        if (!paused && sql.startsWith('UPDATE shelf_books')) { paused = true; reached.resolve(); await resume.promise; }
        await database.execute(sql, args);
      } });
    const file = new LocalBookFile('/data/new.pdf', 200);
    const pending = first === 'metadata' ? delayed.enrichBook(completeBook(first)) : delayed.saveLocalFile(selected.id, file);
    await reached.promise;
    if (first === 'metadata') await shelf.saveLocalFile(selected.id, file); else await shelf.enrichBook(completeBook(first));
    resume.resolve(); await pending;
    const stored = (await shelf.listBooks()).find(item => item.id === selected.id);
    assert.equal(stored.localFile.uri, file.uri); assert.equal(stored.localFile.size, file.size);
    assert.equal(stored.source.hash, 'filled-hash'); assert.equal(stored.description, 'Full description');
  }
});
