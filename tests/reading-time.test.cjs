const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
global.Observed=value=>value;
const output=path.resolve('.local/ci/logic/dist'),load=file=>require(path.join(output,file));
const {Book,BookFormat}=load('domain/model/Book.js');
const {LocalBookFile}=load('domain/model/LocalBookFile.js');
const {ReadingTimeRecord}=load('domain/model/ReadingTimeRecord.js');
const {ReadingRecord}=load('domain/model/ReadingRecord.js');
const {ReadingTimeTracker}=load('domain/service/ReadingTimeTracker.js');
const {MemoryReadingTimeRepository}=load('data/local/MemoryReadingTimeRepository.js');
const {PersistentReadingTimeRepository}=load('data/local/PersistentReadingTimeRepository.js');
const {PersistentBookshelfRepository}=load('data/local/PersistentBookshelfRepository.js');
const {MemoryBookshelfRepository}=load('data/local/MemoryBookshelfRepository.js');
const {ReadingTimeViewModel}=load('features/statistics/ReadingTimeViewModel.js');
const {ReaderViewModel}=load('features/reader/ReaderViewModel.js');
const {EpubReaderViewModel}=load('features/reader/EpubReaderViewModel.js');
const {PdfDocumentState}=load('domain/service/PdfReader.js');
const {EpubChapter}=load('domain/service/EpubReader.js');
const {EpubReadingPosition}=load('domain/model/EpubReadingPosition.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
const book=(id='pdf',format=BookFormat.PDF)=>new Book(id,'测试书籍 '+id,'作者',format,'').withLocalFile(new LocalBookFile('/sandbox/'+id,100,format));
function fixture(t,repository=new MemoryReadingTimeRepository()){
 const state={mono:1000,wall:new Date(2026,11,7,10).getTime(),sequence:0,callbacks:new Map()};let timerId=0;
 const clock={now:()=>state.mono,wallNow:()=>state.wall,newId:()=>`reading-${++state.sequence}`};
 const timer={every(callback,ms){assert.equal(ms,15000);state.callbacks.set(++timerId,callback);return timerId;},cancel:id=>state.callbacks.delete(id)};
 const tracker=new ReadingTimeTracker(repository,clock,timer);
 const advance=(ms,wall=ms)=>{state.mono+=ms;state.wall+=wall;};
 t.after(async()=>{tracker.setForeground(false);await tracker.flush();});
 return{state,clock,tracker,repository,advance};
}
async function epubFixture(t){
 const f=fixture(t),selected=book('epub',BookFormat.EPUB),shelf=new MemoryBookshelfRepository([selected]);
 const first=new EpubReadingPosition('one','0=0#0;@;0',0.1,0),second=new EpubReadingPosition('two','0=0#0;@;0',0.1,0);
 const document={title:'Synthetic',chapters:[new EpubChapter('one','One',100),new EpubChapter('two','Two',100)],toc:[],close(){}};
 const driver={async initialize(){},async open(document,anchor,font,changed){this.changed=changed;return first;},
  capture:async()=>first,async goTo(){return second;},close(){}};
 const model=new EpubReaderViewModel(shelf,{verify:async()=>true},{open:async()=>document},undefined,f.tracker);
 f.tracker.setForeground(true);assert.equal(await model.open(selected),true);await model.attach(driver);assert.equal(model.ready,true);
 t.after(()=>model.dispose());
 return{...f,model,driver,first,second,shelf,selected};
}
function nativeModule(relative,kits,extra={}){
 const source=fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const module={exports:{}};vm.runInNewContext(js,{module,exports:module.exports,Date,...extra,
  require:name=>Object.hasOwn(kits,name)?kits[name]:require(path.resolve(output,path.dirname(relative),name))});
 return module.exports;
}
function database(t){
 const parent=path.resolve('.local/ci/test-databases');fs.mkdirSync(parent,{recursive:true});
 const directory=fs.mkdtempSync(path.join(parent,'reading-time-')),filename=path.join(directory,'bookshelf.db');
 const state={stores:[],failSql:'',failRead:false};
 const kit={SecurityLevel:{S1:1},getRdbStore:async()=>{
  const db=new DatabaseSync(filename),store={db,closed:false,
   get version(){return db.prepare('PRAGMA user_version').get().user_version;},set version(v){db.exec(`PRAGMA user_version = ${v}`);},
   beginTransaction(){db.exec('BEGIN');},commit(){db.exec('COMMIT');},rollBack(){db.exec('ROLLBACK');},
   async executeSql(sql,args=[]){if(state.failSql&&sql.includes(state.failSql))throw new Error('synthetic disk error');db.prepare(sql).run(...args);},
   async querySql(sql,args=[]){if(state.failRead)throw new Error('synthetic read error');const statement=db.prepare(sql),rows=statement.all(...args),names=statement.columns().map(c=>c.name);let i=-1;
    return{columnNames:names,goToNextRow:()=>++i<rows.length,getValue:j=>rows[i][names[j]],close(){}};},
   close(){if(!this.closed){db.close();this.closed=true;}}};
  state.stores.push(store);return store;
 }};
 const {HarmonyBookshelfDatabase}=nativeModule('platform/storage/HarmonyBookshelfDatabase.ets',{'@kit.ArkData':{relationalStore:kit}});
 const open=()=>{const store=new HarmonyBookshelfDatabase();store.initialize({getApplicationContext:()=>({})});return store;};
 const close=()=>state.stores.forEach(store=>store.close());
 t.after(()=>{close();assert.equal(path.dirname(directory),parent);assert.match(path.basename(directory),/^reading-time-/);fs.rmSync(directory,{recursive:true,force:true});});
 return{state,filename,open,close};
}

test('reading time ignores foreground without a ready reader and never writes zero-length sessions',async t=>{
 const f=fixture(t);f.tracker.setForeground(true);f.advance(60000);await f.tracker.flush();
 const token=f.tracker.begin(book());f.tracker.end(token);await f.tracker.flush();
 assert.equal(f.tracker.totalMs,0);assert.deepEqual(await f.repository.listRecords(),[]);assert.equal(f.state.callbacks.size,0);
});

test('periodic checkpoints update one complete dated record rather than adding duplicate durations',async t=>{
 const f=fixture(t);f.tracker.setForeground(true);const selected=book(),token=f.tracker.begin(selected);
 f.advance(15000);f.state.callbacks.values().next().value();await f.tracker.flush();
 f.advance(15000);await f.tracker.flush();f.tracker.end(token);await f.tracker.flush();
 const records=await f.repository.listRecords();assert.equal(records.length,1);
 assert.equal(records[0].date,'2026-12-07');assert.equal(records[0].title,selected.title);assert.equal(records[0].author,selected.author);
 assert.equal(records[0].bookId,selected.id);assert.equal(records[0].durationMs,30000);assert.equal(records[0].endedAt-records[0].startedAt,30000);
 assert.equal(f.tracker.totalMs,30000);assert.equal(await f.repository.getTotalMs(),30000);
});

test('foreground resumes start a new reading period and duplicate background events do not double-count',async t=>{
 const f=fixture(t);f.tracker.setForeground(true);f.tracker.begin(book());f.advance(20000);
 f.tracker.setForeground(false);f.tracker.setForeground(false);f.advance(3600000);await f.tracker.flush();
 assert.equal(f.tracker.totalMs,20000);assert.equal(f.state.callbacks.size,0);
 f.tracker.setForeground(true);f.tracker.setForeground(true);f.advance(10000);f.tracker.setForeground(false);await f.tracker.flush();
 assert.equal(f.tracker.totalMs,30000);assert.equal((await f.repository.listRecords()).length,2);
});

test('switching PDF and EPUB ownership prevents an old reader callback from stopping the new reader',async t=>{
 const f=fixture(t);f.tracker.setForeground(true);const old=f.tracker.begin(book('one'));f.advance(10000);
 const next=f.tracker.begin(book('two',BookFormat.EPUB));f.tracker.end(old);f.advance(20000);f.tracker.end(next);await f.tracker.flush();
 const records=await f.repository.listRecords();assert.deepEqual(records.map(r=>[r.bookId,r.durationMs]),[['one',10000],['two',20000]]);
});

test('a midnight crossing splits reading duration into the correct local calendar dates',async t=>{
 const f=fixture(t);f.state.wall=new Date(2026,11,7,23,59,50).getTime();f.tracker.setForeground(true);f.tracker.begin(book());
 f.advance(30000);await f.tracker.flush();const records=await f.repository.listRecords();
 assert.deepEqual(records.map(r=>[r.date,r.durationMs]),[['2026-12-07',10000],['2026-12-08',20000]]);
 assert.equal(records[0].endedAt,records[1].startedAt);assert.equal(f.tracker.totalMs,30000);
});

test('wall-clock jumps split segments without manufacturing extra reading hours',async t=>{
 const f=fixture(t);f.tracker.setForeground(true);f.tracker.begin(book());f.advance(10000,7200000);await f.tracker.flush();
 f.advance(5000,-7200000);await f.tracker.flush();f.advance(5000);await f.tracker.flush();
 assert.equal(f.tracker.totalMs,20000);assert.equal(await f.repository.getTotalMs(),20000);
 assert.ok((await f.repository.listRecords()).every(record=>record.endedAt>=record.startedAt));
});

test('small wall-clock corrections split overlapping intervals without dropping monotonic time',async t=>{
 for(const correction of [1,500,1000]){
  const f=fixture(t),started=f.state.wall;f.tracker.setForeground(true);f.tracker.begin(book());
  f.advance(100,100-correction);await f.tracker.flush();f.advance(100);await f.tracker.flush();
  const records=await f.repository.listRecords();assert.equal(records.length,2);
  assert.deepEqual(records.map(record=>[record.startedAt,record.endedAt,record.durationMs]),
   [[started,started+100,100],[started+100-correction,started+200-correction,100]]);
  assert.equal(f.tracker.totalMs,200);assert.equal(await f.repository.getTotalMs(),200);assert.equal(f.tracker.clockFailed,false);
  f.advance(100);await f.tracker.flush();const next=await f.repository.listRecords();
  assert.equal(next.length,2);assert.equal(next[1].id,records[1].id);assert.equal(next[1].durationMs,200);
  assert.equal(f.tracker.totalMs,300);assert.equal(await f.repository.getTotalMs(),300);
 }
});

test('a backwards monotonic sample cannot subtract duration or charge its backwards interval',async t=>{
 const f=fixture(t);f.tracker.setForeground(true);f.tracker.begin(book());f.advance(10000);await f.tracker.flush();
 f.state.mono-=5000;await f.tracker.flush();f.advance(6000);await f.tracker.flush();assert.equal(f.tracker.totalMs,16000);
});

test('clock retry after closing a reader validates recovery without starting or backfilling reading time',async t=>{
 const f=fixture(t),model=new ReadingTimeViewModel(f.tracker),now=f.clock.now;let failure=true,invalid=false;
 f.clock.now=()=>{if(failure)throw new Error('synthetic clock error');return invalid?NaN:now();};
 f.tracker.setForeground(true);const token=f.tracker.begin(book());f.advance(10000);f.tracker.end(token);await f.tracker.flush();
 await model.load();assert.equal(f.tracker.clockFailed,true);assert.match(model.message,/计时暂不可用/);
 failure=false;invalid=true;await model.load();assert.equal(f.tracker.clockFailed,true);assert.equal(f.state.callbacks.size,0);
 invalid=false;await model.load();assert.equal(f.tracker.clockFailed,false);assert.equal(model.message,'');
 assert.equal(f.state.callbacks.size,0);assert.equal(f.tracker.totalMs,0);assert.deepEqual(await f.repository.listRecords(),[]);
 f.advance(60000);await model.load();assert.equal(f.tracker.totalMs,0);assert.equal(f.state.callbacks.size,0);
 const resumed=f.tracker.begin(book());f.advance(1000);f.tracker.end(resumed);await model.load();
 assert.equal(f.tracker.totalMs,1000);assert.equal(await f.repository.getTotalMs(),1000);model.dispose();
});

test('clock retry in the background leaves a retained reader paused until foreground resumes',async t=>{
 const f=fixture(t),model=new ReadingTimeViewModel(f.tracker),wallNow=f.clock.wallNow;let failure=false;
 f.clock.wallNow=()=>{if(failure)throw new Error('synthetic clock error');return wallNow();};
 f.tracker.setForeground(true);const token=f.tracker.begin(book());f.advance(10000);await f.tracker.flush();
 failure=true;f.tracker.setForeground(false);await f.tracker.flush();assert.equal(f.tracker.clockFailed,true);
 failure=false;await model.load();assert.equal(f.tracker.clockFailed,false);assert.equal(f.state.callbacks.size,0);
 f.advance(60000);await model.load();assert.equal(f.tracker.totalMs,10000);
 f.tracker.setForeground(true);f.advance(1000);f.tracker.end(token);await model.load();
 assert.equal(f.tracker.totalMs,11000);assert.equal(await f.repository.getTotalMs(),11000);model.dispose();
});

test('recovering an idle clock still retries pending persistence and keeps save errors actionable',async t=>{
 const repository=new MemoryReadingTimeRepository(),save=repository.save.bind(repository);let saveFailure=true,clockFailure=false;
 repository.save=async record=>{if(saveFailure)throw new Error('synthetic save error');await save(record);};
 const f=fixture(t,repository),model=new ReadingTimeViewModel(f.tracker),now=f.clock.now;
 f.clock.now=()=>{if(clockFailure)throw new Error('synthetic clock error');return now();};
 f.tracker.setForeground(true);const token=f.tracker.begin(book());f.advance(10000);await f.tracker.flush();
 clockFailure=true;await f.tracker.flush();f.tracker.end(token);await f.tracker.flush();assert.equal(f.tracker.clockFailed,true);
 clockFailure=false;await model.load();assert.equal(f.tracker.clockFailed,false);assert.equal(f.tracker.saveFailed,true);
 assert.match(model.message,/尚未保存/);assert.equal(f.tracker.unsavedCount,1);assert.equal(f.tracker.totalMs,10000);
 saveFailure=false;await model.load();assert.equal(model.message,'');assert.equal(f.tracker.unsavedCount,0);
 assert.equal(await repository.getTotalMs(),10000);assert.equal(f.state.callbacks.size,0);model.dispose();
});

test('failed initial reads retain pending records and show unavailable rather than a false zero',async t=>{
 const repository=new MemoryReadingTimeRepository(),selected=book();
 await repository.save(ReadingTimeRecord.begin('old','2026-12-06',selected,new Date(2026,11,6,10).getTime(),3600000));
 const read=repository.getTotalMs.bind(repository);let fail=true,writes=0;
 repository.getTotalMs=async()=>{if(fail)throw new Error('read failed');return read();};const save=repository.save.bind(repository);
 repository.save=async record=>{writes++;await save(record);};
 const f=fixture(t,repository),model=new ReadingTimeViewModel(f.tracker);f.tracker.setForeground(true);f.tracker.begin(selected);f.advance(60000);
 await model.load();assert.equal(model.label,'累计阅读 — 小时');assert.match(model.message,/读取失败/);assert.equal(writes,0);
 fail=false;await model.load();assert.equal(model.label,'累计阅读 1.02 小时');assert.equal(f.tracker.totalMs,3660000);assert.equal(model.message,'');model.dispose();
});

test('a committed write with an uncertain result retries idempotently and retains all elapsed time',async t=>{
 const repository=new MemoryReadingTimeRepository(),save=repository.save.bind(repository);let fail=true;
 repository.save=async record=>{await save(record);if(fail)throw new Error('uncertain commit');};
 const f=fixture(t,repository);f.tracker.setForeground(true);f.tracker.begin(book());f.advance(15000);await f.tracker.flush();
 assert.equal(f.tracker.saveFailed,true);assert.equal(f.tracker.unsavedCount,1);
 fail=false;f.advance(5000);await f.tracker.flush();assert.equal(f.tracker.saveFailed,false);assert.equal(f.tracker.unsavedCount,0);
 assert.equal((await repository.listRecords()).length,1);assert.equal(await repository.getTotalMs(),20000);assert.equal(f.tracker.totalMs,20000);
});

test('a late save cannot remove a newer snapshot waiting to be persisted', {timeout:5000},async t=>{
 const repository=new MemoryReadingTimeRepository(),save=repository.save.bind(repository),pending=gate(),started=gate();let first=true;
 repository.save=async record=>{if(first){first=false;started.resolve();await pending.promise;}await save(record);};
 const f=fixture(t,repository);f.tracker.setForeground(true);f.tracker.begin(book());f.advance(2000);const firstFlush=f.tracker.flush();await started.promise;
 f.advance(3000);const later=f.tracker.flush();pending.resolve();await firstFlush;await later;
 assert.equal(f.tracker.totalMs,5000);assert.equal(await repository.getTotalMs(),5000);assert.equal(f.tracker.unsavedCount,0);
});

test('hour formatting keeps fractions and stops observing a disposed bookshelf view',async t=>{
 const f=fixture(t),model=new ReadingTimeViewModel(f.tracker);await model.load();assert.equal(model.label,'累计阅读 0.00 小时');
 f.tracker.setForeground(true);f.tracker.begin(book());f.advance(5400000);await f.tracker.flush();assert.equal(model.label,'累计阅读 1.50 小时');
 model.dispose();f.advance(3600000);await f.tracker.flush();assert.equal(model.label,'累计阅读 1.50 小时');
});

test('SQLite checkpoints survive reopening, ignore stale snapshots and retain a book snapshot after deletion',async t=>{
 const f=database(t),db=f.open(),repository=new PersistentReadingTimeRepository(db),shelf=new PersistentBookshelfRepository(db);
 const selected=book('archive');await shelf.addBook(selected);
 const initial=ReadingTimeRecord.begin('session-one','2026-12-07',selected,new Date(2026,11,7,10).getTime(),10000);
 await repository.save(initial);await repository.save(initial.extend(initial.endedAt+20000,20000));await repository.save(initial);
 assert.equal(await repository.getTotalMs(),30000);assert.equal((await repository.listRecords()).length,1);
 await shelf.removeBook(selected.id);assert.equal((await shelf.listBooks()).length,0);f.close();
 const reopened=new PersistentReadingTimeRepository(f.open()),records=await reopened.listRecords();
 assert.equal(await reopened.getTotalMs(),30000);assert.equal(records[0].bookId,selected.id);assert.equal(records[0].title,selected.title);
 const collision=ReadingTimeRecord.begin('session-one','2026-12-07',book('other'),initial.startedAt,50000);
 await assert.rejects(reopened.save(collision),{code:'READING_TIME_STORAGE'});assert.equal(await reopened.getTotalMs(),30000);
});

test('SQLite reading-time migration is atomic and preserves schema 2 books, progress and bookmarks',async t=>{
 const f=database(t),db=f.open(),shelf=new PersistentBookshelfRepository(db),selected=book('migration');
 await shelf.addBook(selected);await shelf.saveReadingRecord(new ReadingRecord(selected,0.5,'pdf:v1:4:10',123));
 await shelf.savePageBookmark(selected.id,4,'retain this note');
 f.state.stores[0].db.exec('DROP TABLE reading_time_records; PRAGMA user_version = 2');f.close();
 f.state.failSql='CREATE TABLE IF NOT EXISTS reading_time_records';
 await assert.rejects(new PersistentReadingTimeRepository(f.open()).getTotalMs(),{code:'BOOKSHELF_STORAGE'});
 const check=new DatabaseSync(f.filename);
 try{assert.equal(check.prepare('PRAGMA user_version').get().user_version,2);assert.equal(check.prepare('SELECT COUNT(*) AS n FROM shelf_books').get().n,1);
  assert.equal(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='reading_time_records'").get().n,0);}finally{check.close();}
 f.state.failSql='';const migrated=f.open();assert.equal(await new PersistentReadingTimeRepository(migrated).getTotalMs(),0);
 const original=new PersistentBookshelfRepository(migrated);assert.equal((await original.getReadingRecord(selected.id)).locator,'pdf:v1:4:10');
 assert.equal((await original.listPageBookmarks(selected.id))[0].note,'retain this note');assert.equal(f.state.stores.at(-1).version,3);
});

test('corrupt reading durations and future schemas report errors without clearing historical rows',async t=>{
 const f=database(t),repository=new PersistentReadingTimeRepository(f.open());
 const record=ReadingTimeRecord.begin('valid','2026-12-07',book(),new Date(2026,11,7,10).getTime(),10000);await repository.save(record);
 const sql=f.state.stores[0].db;sql.prepare('UPDATE reading_time_records SET duration_ms = ?').run('corrupt');
 await assert.rejects(repository.getTotalMs(),{code:'READING_TIME_STORAGE'});await assert.rejects(repository.listRecords(),{code:'READING_TIME_STORAGE'});
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM reading_time_records').get().n,1);
 sql.exec('PRAGMA user_version = 4');f.close();await assert.rejects(new PersistentReadingTimeRepository(f.open()).getTotalMs(),{code:'BOOKSHELF_STORAGE'});
 const check=new DatabaseSync(f.filename);try{assert.equal(check.prepare('SELECT COUNT(*) AS n FROM reading_time_records').get().n,1);}finally{check.close();}
});

test('native reading clock uses active monotonic uptime and independent UUID record identities',()=>{
 const calls=[],kits={'@kit.BasicServicesKit':{systemDateTime:{TimeType:{ACTIVE:1},getUptime:(...args)=>{calls.push(args);return 123456;}}},
  '@kit.ArkTS':{util:{generateRandomUUID:()=> 'synthetic-uuid'}}};
 const {HarmonyReadingClock}=nativeModule('platform/time/HarmonyReadingClock.ets',kits),clock=new HarmonyReadingClock();
 assert.equal(clock.now(),123456);assert.deepEqual(calls,[[1,false]]);assert.equal(clock.newId(),'synthetic-uuid');assert.ok(clock.wallNow()>0);
});

test('PDF counting starts only after parsing succeeds and ends when the reader is disposed',async t=>{
 const f=fixture(t),selected=book(),shelf=new MemoryBookshelfRepository([selected]),opened=gate();
 const model=new ReaderViewModel(shelf,{verify:async()=>true},undefined,f.tracker),driver={open:()=>opened.promise,close(){}};
 f.tracker.setForeground(true);await model.open(selected);const loading=model.attach(driver);f.advance(30000);await f.tracker.flush();
 assert.equal(f.tracker.totalMs,0);opened.resolve(new PdfDocumentState(10,0,1));await loading;
 f.advance(20000);model.dispose();await f.tracker.flush();assert.equal(f.tracker.totalMs,20000);
 assert.equal((await f.repository.listRecords())[0].format,BookFormat.PDF);
});

test('EPUB counting excludes parsing and rendering failures, and resumes after an actual page is accepted',async t=>{
 const f=fixture(t),selected=book('epub',BookFormat.EPUB),shelf=new MemoryBookshelfRepository([selected]),parsed=gate();
 const position=new EpubReadingPosition('chapter','0=0#0;@;0',0.1,0);
 const source={open:()=>parsed.promise},driver={async initialize(){},async open(document,anchor,font,changed){this.changed=changed;return position;},
  capture:async()=>position,close(){}};
 const model=new EpubReaderViewModel(shelf,{verify:async()=>true},source,undefined,f.tracker);
 f.tracker.setForeground(true);await model.open(selected);const loading=model.attach(driver);await tick();f.advance(30000);await f.tracker.flush();
 assert.equal(f.tracker.totalMs,0);parsed.resolve({title:'Test',chapters:[new EpubChapter('chapter','Original chapter',100)],toc:[],close(){}});await loading;
 f.advance(10000);model.reportRenderFailure('render failed');f.advance(30000);await f.tracker.flush();assert.equal(f.tracker.totalMs,10000);
 driver.changed(position);f.advance(20000);model.dispose();await f.tracker.flush();assert.equal(f.tracker.totalMs,30000);
 assert.ok((await f.repository.listRecords()).every(record=>record.format===BookFormat.EPUB));
});

test('EPUB navigation saves its old position without counting the wait for a rendered target page',async t=>{
 const f=await epubFixture(t),target=gate();f.driver.goTo=()=>target.promise;
 f.advance(10000);const navigation=f.model.navigate(f.second.path);await tick();assert.equal(f.model.navigating,true);
 f.advance(30000);await f.tracker.flush();assert.equal(f.tracker.totalMs,10000);
 assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,f.first.locator);
 target.resolve(f.second);assert.equal(await navigation,true);f.advance(5000);f.model.dispose();await f.tracker.flush();
 assert.equal(f.tracker.totalMs,15000);assert.equal(await f.repository.getTotalMs(),15000);
 assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,f.second.locator);
});

test('EPUB failed navigation resumes timing only after the original page is rendered again',async t=>{
 const f=await epubFixture(t),restore=gate();let calls=0;
 f.driver.goTo=async()=>{if(++calls===1)throw new Error('synthetic navigation failure');return restore.promise;};
 f.advance(10000);const navigation=f.model.navigate(f.second.path);await tick();assert.equal(calls,2);assert.equal(f.model.ready,false);
 f.advance(30000);await f.tracker.flush();assert.equal(f.tracker.totalMs,10000);
 restore.resolve(f.first);assert.equal(await navigation,false);assert.equal(f.model.ready,true);
 f.advance(5000);f.model.dispose();await f.tracker.flush();assert.equal(f.tracker.totalMs,15000);
});

test('EPUB background captures preserve rendering failures and cannot resume timing without a shown page',async t=>{
 const f=await epubFixture(t);f.advance(10000);f.model.reportRenderFailure('synthetic rendering failure');
 f.tracker.setForeground(false);assert.equal(await f.model.flush(),true);
 assert.equal(f.model.renderFailed,true);assert.equal(f.model.message,'synthetic rendering failure');
 assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,f.first.locator);
 f.tracker.setForeground(true);f.advance(30000);await f.tracker.flush();assert.equal(f.tracker.totalMs,10000);
 f.driver.changed(f.first);assert.equal(f.model.renderFailed,false);assert.equal(f.model.message,'');
 f.advance(5000);f.model.dispose();await f.tracker.flush();assert.equal(f.tracker.totalMs,15000);
});

test('sample reading-time storage size remains small while keeping all 10000 historical records',async t=>{
 const f=database(t),repository=new PersistentReadingTimeRepository(f.open());await repository.getTotalMs();
 const sql=f.state.stores[0].db,before=fs.statSync(f.filename).size;
 const insert=sql.prepare('INSERT INTO reading_time_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
 const started=new Date(2026,11,7,10).getTime();sql.exec('BEGIN');
 try{for(let i=0;i<10000;i++)insert.run('sample-'+i,'2026-12-07','book-'+(i%20),'样本书籍：完整日期与阅读历史','测试作者','EPUB','zlibrary','42',started+i*1000,started+i*1000+60000,60000);sql.exec('COMMIT');}
 catch(error){sql.exec('ROLLBACK');throw error;}
 assert.equal(await repository.getTotalMs(),600000000);assert.equal((await repository.listRecords()).length,10000);
 const bytes=fs.statSync(f.filename).size-before;assert.ok(bytes>0&&bytes<20*1024*1024);
 t.diagnostic(JSON.stringify({records:10000,incrementalBytes:bytes,averageBytes:bytes/10000,includesTwoIndexes:true}));
});
