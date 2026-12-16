const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { makeEpub, contents } = require('./helpers/epub-fixtures.cjs');
global.Observed = target => target;
const root = path.resolve('.local/ci/logic/dist');
const load = file => require(path.join(root, file));
const { EpubChapter, EpubTocItem } = load('domain/service/EpubReader.js');
const { EpubReadingPosition } = load('domain/model/EpubReadingPosition.js');
const { ReaderKitProgressIndex } = load('data/local/ReaderKitProgressIndex.js');
const { Book, BookFormat } = load('domain/model/Book.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { ReadingRecord } = load('domain/model/ReadingRecord.js');
const { MemoryBookshelfRepository } = load('data/local/MemoryBookshelfRepository.js');
const { MemoryReaderSettings } = load('data/local/MemoryReaderSettings.js');
const { EpubReaderViewModel } = load('features/reader/EpubReaderViewModel.js');
const { AppError } = load('core/error/AppError.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
function gate() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function publication() {
 const chapters=['OPS/text/first.xhtml','OPS/text/second.xhtml','OPS/text/第三章.xhtml'].map((id,i)=>new EpubChapter(id,'第 '+(i+1)+' 章',0));
 return {title:'测试图书',chapters,toc:chapters.map(chapter=>new EpubTocItem(chapter.title,chapter.path,'',0)),close(){}};
}
test('Reader Kit opaque DOM locators round-trip without filesystem paths or guessed page percentages', () => {
  const p = new EpubReadingPosition('chapter-三', '/body/section[3]/p[7]:25', 0.42);
  assert.equal(EpubReadingPosition.parse(p.locator).locator, p.locator);
  for (const value of ['pdf:v1:1:2', 'epub:v1:a:1:0', 'epub:readerkit:v1:c:%ZZ:0', 'epub:readerkit:v1:c:x:1000001']) assert.equal(EpubReadingPosition.parse(value),undefined);
  assert.equal(new EpubReadingPosition('x', '\u0000').isValid(),false);
});
const book = (id = 'epub') => new Book(id, '测试 EPUB', '', BookFormat.EPUB, '').withLocalFile(new LocalBookFile('/sandbox/books/test.epub', 100, 'EPUB'));
function driver() {
  return { position: undefined, closed: false,
    async initialize() {},
    async open(document, position, fontSize, changed, navigate) { this.document = document; this.position = position; this.changed = changed; this.link = navigate; return position; },
    async goTo(position) { this.position = position; return position; },
    turnPage(next) { this.lastTurn = next; },
    async capture() { return this.position; },
    async setFontSize(size) { this.size = size; return this.position; },
    emit(position) { this.position = position; this.changed(position); }, close() { this.closed = true; }
  };
}
async function reader(options = {}) {
  const b = book(), repository = options.repository ?? new MemoryBookshelfRepository([b]), settings = new MemoryReaderSettings();
  const model = new EpubReaderViewModel(repository, { verify: async () => true }, { open: async () => publication() }, settings);
  assert.equal(await model.open(b), true); const native = driver(); await model.attach(native); await model.flush();
  return { b, repository, settings, model, native };
}
test('EPUB reading saves actual chapter/anchor, restores it after reopening and persists font settings', async () => {
  const f = await reader(), actual = new EpubReadingPosition('OPS/text/second.xhtml', "/dom/3456", 0.61);
  f.native.emit(actual); await f.model.changeFontSize(24); assert.equal(await f.model.prepareToClose(), true);
  assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, actual.locator);
  assert.equal(f.model.chapterIndex, 1); assert.equal(f.model.progress, (1 + 0.61) / 3);
  f.model.dispose(); assert.equal(await f.model.open(f.b), true); const next = driver(); await f.model.attach(next);
  assert.equal(next.position.locator, actual.locator); assert.equal(f.model.fontSize, 24);
});
test('EPUB bookmarks save the displayed page start independently of history and jump after a font change', async () => {
  const f = await reader(), marks = f.model.bookmarks;
  const chapter = 'OPS/text/second.xhtml', start = '/body/p6:0', end = '/body/p12:34';
  const displayed = new EpubReadingPosition(chapter, end, 1, 4, start);
  f.native.emit(displayed);
  assert.equal(f.model.openBookmarks(), true);
  await tick();
  assert.equal(marks.loaded, true);
  marks.draft = 'Read again';
  assert.equal(await marks.save(), true);
  const saved = marks.items[0], anchor = EpubReadingPosition.parse(saved.locator);
  assert.equal(anchor.path, chapter);
  assert.equal(anchor.domPos, start);
  assert.equal(anchor.fraction, 0);
  await f.model.flush();
  assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, displayed.locator);
  assert.equal(f.model.progress, 2 / 3);

  marks.close();
  f.native.emit(new EpubReadingPosition(chapter, end, 1, 6, start));
  assert.equal(f.model.openBookmarks(), true);
  await tick();
  assert.equal(marks.draft, 'Read again');
  marks.draft = 'Updated';
  assert.equal(await marks.save(), true);
  assert.equal(marks.items.length, 1);
  assert.equal(marks.items[0].createdAt, saved.createdAt);

  f.model.dispose();
  await f.model.open(f.b);
  const native = driver();
  await f.model.attach(native);
  await f.model.changeFontSize(26);
  native.emit(new EpubReadingPosition('OPS/text/first.xhtml', '/body/p2:0', 0.2));
  assert.equal(f.model.openBookmarks(), true);
  await tick();
  let requested;
  native.goTo = async target => { requested = target; return displayed; };
  assert.equal(marks.items[0].note, 'Updated');
  assert.equal(await marks.jump(marks.items[0], mark => f.model.goToBookmark(mark)), true);
  assert.equal(requested.locator, saved.locator);
  assert.equal(f.model.fontSize, 26);
  assert.equal(await marks.remove(marks.items[0]), true);
  assert.deepEqual(await f.repository.listEpubBookmarks(f.b.id), []);
  f.model.dispose();
});

test('EPUB bookmark failures retain the draft and late saves cannot update a new dialog session', async () => {
  const f = await reader(), marks = f.model.bookmarks;
  const save = f.repository.saveEpubBookmark.bind(f.repository);
  f.native.emit(new EpubReadingPosition('OPS/text/first.xhtml', '/body/p2:0', 0.2));
  assert.equal(f.model.openBookmarks(), true);
  await tick();
  marks.draft = 'Keep this draft';
  f.repository.saveEpubBookmark = async () => { throw new Error('disk failure'); };
  assert.equal(await marks.save(), false);
  assert.equal(marks.draft, 'Keep this draft');
  assert.equal(marks.dirty, true);
  assert.match(marks.message, /保存失败/);
  assert.deepEqual(marks.items, []);

  const pending = gate(), started = gate(), other = book('other');
  await f.repository.addBook(other);
  f.repository.saveEpubBookmark = async (...args) => { started.resolve(); await pending.promise; return save(...args); };
  const write = marks.save();
  await started.promise;
  await f.model.open(other);
  const native = driver();
  await f.model.attach(native);
  native.emit(new EpubReadingPosition('OPS/text/second.xhtml', '/body/p5:0', 0.2));
  assert.equal(f.model.openBookmarks(), true);
  pending.resolve();
  assert.equal(await write, false);
  await tick();
  assert.equal(marks.loaded, true);
  assert.deepEqual(marks.items, []);
  assert.equal(marks.draft, '');
  assert.equal((await f.repository.listEpubBookmarks(f.b.id))[0].note, 'Keep this draft');
  f.model.dispose();
});
test('EPUB page buttons are hidden by default and the saved preference survives reopening without changing reading position',async()=>{
  const f=await reader(),position=new EpubReadingPosition('OPS/text/second.xhtml','/body/p30:2',0.4);
  assert.equal(f.model.showPageButtons,false);f.native.emit(position);await f.model.changePageButtons(true);
  assert.equal(await f.settings.getEpubPageButtons(),true);assert.equal(f.native.position.locator,position.locator);
  assert.equal(await f.model.prepareToClose(),true);f.model.dispose();await f.model.open(f.b);await f.model.attach(driver());
  assert.equal(f.model.showPageButtons,true);assert.equal((await f.repository.getReadingRecord(f.b.id)).locator,position.locator);
  await f.model.changePageButtons(false);assert.equal(await f.settings.getEpubPageButtons(),false);f.model.dispose();
});
test('failed page-button preference writes roll back the switch and allow retry',async()=>{
  const f=await reader(),save=f.settings.saveEpubPageButtons.bind(f.settings);
  f.settings.saveEpubPageButtons=async()=>{throw new Error('disk failure');};await f.model.changePageButtons(true);
  assert.equal(f.model.showPageButtons,false);assert.equal(f.model.settingsSaving,false);assert.match(f.model.settingsMessage,/保存失败/);
  f.settings.saveEpubPageButtons=save;await f.model.changePageButtons(true);assert.equal(f.model.showPageButtons,true);assert.equal(f.model.settingsMessage,'');f.model.dispose();
});
test('late page-button preference reads cannot replace the state of a newly opened book',async()=>{
  const pending=gate(),settings=new MemoryReaderSettings(),b=book(),repository=new MemoryBookshelfRepository([b,book('other')]);
  let reads=0;settings.getEpubPageButtons=()=>++reads===1?pending.promise:Promise.resolve(false);
  const model=new EpubReaderViewModel(repository,undefined,{open:publication},settings),first=model.open(b);
  while(reads<1)await tick();assert.equal(await model.open(book('other')),true);await model.attach(driver());
  pending.resolve(true);assert.equal(await first,false);assert.equal(model.book.id,'other');assert.equal(model.showPageButtons,false);model.dispose();
});
test('navigation waits for rendered position and does not save an uncommitted chapter command', async () => {
  const f = await reader(), pending = gate(), old = (await f.repository.getReadingRecord(f.b.id)).locator;
  f.native.goTo = () => pending.promise;
  const navigation = f.model.navigate('OPS/text/second.xhtml', 'p80'); await tick();
  assert.equal(f.model.chapterIndex, 0); assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, old);
  const actual = new EpubReadingPosition('OPS/text/second.xhtml', "/dom/8000", 0.5);
  f.native.position = actual; pending.resolve(actual); assert.equal(await navigation, true);
  await f.model.flush(); assert.equal(f.model.chapterIndex, 1);
});
test('invalid/missing local EPUB never attaches a renderer or overwrites prior history', async () => {
  const b = book(), repository = new MemoryBookshelfRepository([b]); let opened = 0, initialized = 0;
  const saved = new ReadingRecord(b, 0.4, new EpubReadingPosition('OPS/text/second.xhtml', '/body/p80:0', 0.2).locator, 1234);
  await repository.saveReadingRecord(saved);
  const model = new EpubReaderViewModel(repository, { verify: async () => false }, { open: async () => { opened++; throw new Error(); } });
  assert.equal(await model.open(b), false); assert.equal(opened, 0); assert.equal(model.invalidLocalFile, b.localFile);
  const rejected = driver(); rejected.initialize = async () => { initialized++; };
  await model.attach(rejected);
  assert.equal(initialized, 0); assert.equal(opened, 0); assert.equal(rejected.closed, true);
  assert.deepEqual(await repository.getReadingRecord(b.id), saved);
});
test('a delayed publication from an old book is closed and cannot replace the active book', async () => {
  const a = book('a'), b = book('b'), repository = new MemoryBookshelfRepository([a, b]), first = gate(); let count = 0;
  const doc = await publication(); let closed = 0; const close = doc.close.bind(doc); doc.close = () => { closed++; close(); };
  const model = new EpubReaderViewModel(repository, undefined, { open: () => ++count === 1 ? first.promise : publication() });
  assert.equal(await model.open(a),true); const old=model.attach(driver());await tick();
  assert.equal(await model.open(b),true);await model.attach(driver());first.resolve(doc);await old;
  assert.equal(model.book.id, 'b'); assert.equal(closed, 1);
});
test('close drains position writes accepted during pending saves and seals later renderer callbacks', async () => {
  const f = await reader(), pending = gate(), saved = f.repository.saveReadingRecord.bind(f.repository); let first = true;
  f.repository.saveReadingRecord = async record => { if (first) { first = false; await pending.promise; } await saved(record); };
  f.native.emit(new EpubReadingPosition('OPS/text/first.xhtml', "/dom/100", 0.1)); await tick();
  let complete = false; const close = f.model.prepareToClose().then(result => { complete = true; return result; });
  await tick(); const last = new EpubReadingPosition('OPS/text/first.xhtml', "/dom/200", 0.2); f.native.emit(last); pending.resolve();
  assert.equal(await close, true); assert.equal(complete, true); assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, last.locator);
  f.native.emit(new EpubReadingPosition('OPS/text/second.xhtml', "/dom/1", 0)); await tick(); assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, last.locator);
});
test('save failure keeps previous history, allows continuing and succeeds on retry', async () => {
  const f = await reader(), original = (await f.repository.getReadingRecord(f.b.id)).locator, save = f.repository.saveReadingRecord.bind(f.repository);
  f.repository.saveReadingRecord = async () => { throw new Error('storage unavailable'); };
  const next = new EpubReadingPosition('OPS/text/second.xhtml', "/dom/500", 0.2); f.native.emit(next);
  assert.equal(await f.model.prepareToClose(), false); assert.equal(f.model.saveFailed, true); assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, original);
  f.repository.saveReadingRecord = save; assert.equal(await f.model.prepareToClose(), true); assert.equal(f.model.saveFailed, false);
  assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, next.locator);
});
test('closing during navigation ignores late target positions and preserves the last accepted chapter', async () => {
  const f = await reader(), pending = gate(); f.native.goTo = () => pending.promise;
  const navigation = f.model.navigate('OPS/text/second.xhtml'); await tick();
  assert.equal(await f.model.prepareToClose(), true); const before = (await f.repository.getReadingRecord(f.b.id)).locator;
  pending.resolve(new EpubReadingPosition('OPS/text/second.xhtml', "/dom/500", 0.3)); assert.equal(await navigation, false);
  await tick(); assert.equal((await f.repository.getReadingRecord(f.b.id)).locator, before);
});

test('failed chapter rendering restores the original chapter and preserves a retryable error', async () => {
  const f = await reader(), previous = f.native.position;
  f.native.goTo = async position => {
    if (position.path.endsWith('second.xhtml')) throw new AppError('EPUB_CONTENT', 'invalid target');
    f.native.position = position; return position;
  };
  assert.equal(await f.model.navigate('OPS/text/second.xhtml'), false);
  assert.equal(f.model.ready, true); assert.equal(f.native.position.locator, previous.locator);
  assert.equal(f.model.message, 'invalid target'); assert.equal(f.model.chapterIndex, 0);
});
test('failure to capture the current SDK position prevents silent close and succeeds after retry', async () => {
  const f = await reader(), capture = f.native.capture;
  f.native.capture = async () => { throw new Error('web renderer unavailable'); };
  assert.equal(await f.model.prepareToClose(), false); assert.equal(f.model.saveFailed, true);
  f.native.capture = capture; assert.equal(await f.model.prepareToClose(), true); assert.equal(f.model.saveFailed, false);
});
test('a delayed font preference read cannot overwrite the newly opened book settings', async () => {
  const a = book('a'), b = book('b'), repository = new MemoryBookshelfRepository([a, b]), delayed = gate(); let calls = 0;
  const model = new EpubReaderViewModel(repository, undefined, { open: () => publication() }, {
    getEpubFontSize: () => ++calls === 1 ? delayed.promise : Promise.resolve(22)
  });
  const first = model.open(a); while (calls === 0) await tick();
  assert.equal(await model.open(b), true); delayed.resolve(32); assert.equal(await first, false);
  assert.equal(model.fontSize, 22); assert.equal(model.book.id, 'b');
});

test('the reading component initializes before EPUB parsing, and parsing does not block entering the loading page', async () => {
  const b=book(),repository=new MemoryBookshelfRepository([b]);let initialized=false,parsed=false;
  const model=new EpubReaderViewModel(repository,undefined,{open:async()=>{assert.equal(initialized,true);parsed=true;return publication();}});
  assert.equal(await model.open(b),true);assert.equal(parsed,false);
  const native=driver();native.initialize=async()=>{initialized=true;};await model.attach(native);
  assert.equal(parsed,true);assert.equal(model.ready,true);
});

function nativeModule(relative,kits,extra={}) {
  kits={...kits,'@kit.ReaderKit':{...kits['@kit.ReaderKit'],bookParser:{BookParserHandler:class{},...kits['@kit.ReaderKit']?.bookParser}}};
  const source=fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const module={exports:{}};
  vm.runInNewContext(js,{module,exports:module.exports,Uint8Array,ArrayBuffer,Map,Set,setTimeout,clearTimeout,...extra,
    require:name=>Object.hasOwn(kits,name)?kits[name]:name.startsWith('@kit.')?{}:require(path.resolve(root,path.dirname(relative),name))});
  return module.exports;
}
function kitFixture(options={}) {
  let cleanups=0;
  const Source=nativeModule('platform/reader/HarmonyReaderKitSource.ets',{'@kit.PerformanceAnalysisKit':{hilog:{info(){}}}});
  const parser={getBookInfo:()=>({bookTitle:'测试'}),getSpineList:()=>[
    {idRef:'',index:0,href:'text/one.xhtml',properties:''},{idRef:'',index:1,href:'text/two.xhtml',properties:''}],
    getCatalogList:()=>[{catalogId:1,catalogName:'第一章',idRef:'one',href:'text/one.xhtml',catalogLevel:0},
      {catalogId:2,catalogName:'子章节',idRef:'two',href:'text/two.xhtml#p20',catalogLevel:1}],
    getDomPosByCatalogHref:href=>href.includes('#')?'/body/p20:0':'',getSpineItemContent:async()=>options.content??'<html><body><p>Content</p></body></html>'};
  const document=new Source.HarmonyReaderKitDocument(parser,()=>{cleanups++;});
  const state={initializations:0,registered:0,calls:[],released:0,configs:[],listeners:new Map()},callWaiters=[];
  const controller={async init(){state.initializations++;await options.init?.promise;},registerBookParser(value){assert.equal(value,document.parser);state.registered++;},
    on(type,callback){state.listeners.set(type,callback);},off(type){state.listeners.delete(type);},
    setPageConfig(value){state.configs.push(value);},
    startPlay(index,domPos){state.calls.push({index,domPos});for(const waiter of callWaiters)if(state.calls.length>=waiter.count)waiter.resolve();if(options.syncThrow)throw new Error('synthetic');return options.request?.promise??Promise.resolve();},
    flipPage(next){state.lastTurn=next;},releaseBook(){state.released++;}};
  const kit={readerCore:{PageState:{PAGE_WAITING:1,PAGE_LOADING:2,PAGE_ON_SHOW:3,OPEN_BOOK_FAIL:4}}};
  const Native=nativeModule('platform/reader/HarmonyReaderKitReader.ets',{'@kit.ReaderKit':kit,'./HarmonyReaderKitSource':Source});
  const viewport=Object.assign(new Native.EpubViewport(),{width:2200,height:1400,density:2,foreground:'#252a34',background:'#ffffff'});
  const errors=[],errorReported=gate(),reader=new Native.HarmonyReaderKitReader(controller,{},viewport,message=>{errors.push(message);errorReported.resolve(message);}),changed=[];
  const emit=(index=0,domPos='/body/p1:0',offset=0.1,status=3,endDomPos='')=>state.listeners.get('pageShow')?.({state:status,resourceIndex:index,startDomPos:domPos,endDomPos,pageOffset:offset});
  const waitForCall=count=>{if(state.calls.length>=count)return Promise.resolve();const signal=gate();callWaiters.push({count,resolve:signal.resolve});return signal.promise;};
  return {reader,document,state,changed,emit,cleanups:()=>cleanups,viewport,errors,errorReported,waitForCall};
}
async function bounded(promise,label,timeout=2000) {
  let timer;
  try { return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(`Timed out waiting for ${label}`)),timeout);})]); }
  finally {clearTimeout(timer);}
}
function nativeCall(f,count,operation,timeout=2000) {
  const outcome=operation.then(()=>{throw new Error(`Native operation completed before call ${count}`);});
  return bounded(Promise.race([f.waitForCall(count),outcome]),`native call ${count}`,timeout);
}
async function openedKit(options) {
  const f=kitFixture(options),opening=f.reader.open(f.document,new EpubReadingPosition('spine:0'),20,p=>f.changed.push(p));
  try {await nativeCall(f,1,opening);f.emit();assert.equal((await opening).path,'spine:0');return f;}
  catch(error){f.reader.close();f.document.close();throw error;}
}
test('native Reader Kit does not accept loading notifications or SDK command completion as a rendered page',async()=>{
  const f=kitFixture(),opening=f.reader.open(f.document,new EpubReadingPosition('spine:0'),20,p=>f.changed.push(p));
  await nativeCall(f,1,opening);let complete=false;opening.then(()=>{complete=true;},()=>{});
  f.emit(0,'/body/p1:0',0.1,2);await tick();assert.equal(complete,false);assert.equal(await f.reader.capture(),undefined);
  f.emit();assert.equal((await opening).domPos,'/body/p1:0');assert.equal(f.state.initializations,1);assert.equal(f.state.registered,1);
  assert.equal(f.document.toc[1].domPos,'/body/p20:0');assert.deepEqual(Array.from(f.document.toc,item=>item.depth),[0,1]);f.reader.close();f.document.close();await tick();
});
test('native Reader Kit closes only after pending SDK work settles and then releases owned resources',async()=>{
  const pending=gate(),f=kitFixture({request:pending}),opening=f.reader.open(f.document,new EpubReadingPosition('spine:0'),20,()=>{});
  const outcome=assert.rejects(opening,{code:'EPUB_CLOSED'});
  await nativeCall(f,1,opening);f.reader.close();f.document.close();await tick();
  assert.equal(f.state.released,0);assert.equal(f.cleanups(),0);pending.resolve();await outcome;await tick();await tick();
  assert.equal(f.state.released,1);assert.equal(f.cleanups(),1);f.emit(1);assert.equal(await f.reader.capture(),undefined);
});
test('native Reader Kit synchronous navigation errors reject safely and retain the last actual position',async()=>{
  const f=await openedKit();f.reader.controller.startPlay=()=>{throw new Error('native request rejected');};
  await assert.rejects(f.reader.goTo(new EpubReadingPosition('spine:1')),{code:'EPUB_RENDER'});
  assert.equal((await f.reader.capture()).path,'spine:0');f.reader.close();f.document.close();await tick();
});
test('native Reader Kit typography repaginates from the actual DOM anchor and honors current viewport and colors',async()=>{
  const f=await openedKit(),change=f.reader.setFontSize(24);
  await nativeCall(f,2,change);assert.equal(f.state.calls.at(-1).domPos,'/body/p1:0');
  assert.equal(f.state.configs.at(-1).fontSize,24);f.emit(0,'/body/p1:0',0.1);assert.equal((await change).domPos,'/body/p1:0');
  f.reader.turnPage(true);assert.equal(f.state.lastTurn,true);f.reader.close();f.document.close();await tick();
});

test('Reader Kit pageOffset is an ordinal, never a progress ratio that wraps on the third page',async()=>{
  const f=await openedKit();
  for(const index of [1,2,3]){f.emit(0,'/body/p'+index+':0',index);const p=await f.reader.capture();assert.equal(p.pageIndex,index);assert.equal(p.fraction,0);}
  f.reader.close();f.document.close();await tick();
});
test('native page-button preferences default off and a failed flush cannot leak the new value or alter PDF/font settings',async()=>{
  const values=new Map([['pdf_view_mode','book'],['epub_font_size',24]]);let fail=true;
  const store={async get(key,fallback){return values.has(key)?values.get(key):fallback;},async put(key,value){values.set(key,value);},
    async flush(){if(fail)throw new Error('synthetic storage failure');}};
  const Native=nativeModule('platform/storage/HarmonyReaderSettings.ets',{'@kit.ArkData':{preferences:{getPreferences:async()=>store}}});
  const settings=new Native.HarmonyReaderSettings();settings.initialize({getApplicationContext:()=>({})});
  assert.equal(await settings.getEpubPageButtons(),false);await assert.rejects(settings.saveEpubPageButtons(true),{code:'READER_SETTINGS'});
  assert.equal(await settings.getEpubPageButtons(),false);assert.equal(values.get('pdf_view_mode'),'book');assert.equal(await settings.getEpubFontSize(),24);
  fail=false;await settings.saveEpubPageButtons(true);assert.equal(await settings.getEpubPageButtons(),true);
});
test('book progress uses chapter byte weights while restoration remains based on actual DOM positions',async()=>{
  const b=book(),repository=new MemoryBookshelfRepository([b]);
  const doc=await publication();doc.chapters[0]=new EpubChapter(doc.chapters[0].path,'前言',100);
  doc.chapters[1]=new EpubChapter(doc.chapters[1].path,'正文',800);doc.chapters[2]=new EpubChapter(doc.chapters[2].path,'附录',100);
  const model=new EpubReaderViewModel(repository,undefined,{open:async()=>doc});await model.open(b);const native=driver();await model.attach(native);
  native.emit(new EpubReadingPosition(doc.chapters[1].path,'/body/p8:30',0,4));await model.flush();
  assert.equal(model.progress,0.1);assert.equal(model.pageIndex,4);assert.equal(model.hasPreviousPage,true);assert.match((await repository.getReadingRecord(b.id)).locator,/%2Fbody%2Fp8%3A30/);
  native.emit(new EpubReadingPosition(doc.chapters[1].path,'/body/p12:0',0,5));assert.equal(model.pageIndex,5);assert.equal(model.progress,0.1);
});
test('untitled front matter displays the book title while named content retains the original TOC title',async()=>{
  const b=book(),doc=await publication();doc.chapters[0]=new EpubChapter(doc.chapters[0].path,'',100);
  const model=new EpubReaderViewModel(new MemoryBookshelfRepository([b]),undefined,{open:async()=>doc});
  await model.open(b);const native=driver();await model.attach(native);assert.equal(model.chapterTitle,doc.title);
  native.emit(new EpubReadingPosition(doc.chapters[1].path,'/body/p1:0',0,0));assert.equal(model.chapterTitle,doc.chapters[1].title);
  await model.flush();model.dispose();
});

function sourceFixture({parseError=false}={}) {
  const original='/sandbox/books/book.epub',bytes=makeEpub(),files=new Map([[original,Buffer.from(bytes)]]),dirs=new Set(['/sandbox','/sandbox/books']);
  const operations={parsed:[],removed:[],copied:[]};let sequence=0;
  const parser={getBookInfo:()=>({bookTitle:'自生成测试书'}),getSpineList:()=>[
    {idRef:'',index:0,href:'OPS/text/first.xhtml',properties:''},{idRef:'',index:1,href:'OPS/text/second.xhtml',properties:''}],
    getCatalogList:()=>[{catalogId:0,catalogName:'第一章',resourceFile:'OPS/text/first.xhtml',href:'OPS/text/first.xhtml'}],getDomPosByCatalogHref:()=>'',
    getSpineItemContent:async index=>index===0?'<html><head></head><body><img src="cover.jpg" style="width:100%;height:100%" /></body></html>':'<html><head></head><body><p>原始正文</p></body></html>',
    getResourceContent:()=>new Uint8Array([1,2,3]).buffer,getAbsoluteResourcePath:index=>'/sandbox/native/'+index+'.xhtml'};
  const io={async access(p){return dirs.has(p)||files.has(p);},async mkdir(p){if(dirs.has(p))throw new Error('already exists');dirs.add(p);},
    async listFile(p){return [...dirs].filter(v=>v.startsWith(p+'/')&&!v.slice(p.length+1).includes('/')).map(v=>v.slice(p.length+1));},
    async stat(p){if(!files.has(p))throw new Error('missing');return{size:files.get(p).length,isFile:()=>true};},
    async copyFile(from,to){assert.equal(from,original);operations.copied.push(to);files.set(to,Buffer.from(files.get(from)));},
    async rmdir(p){assert.match(p,/^\/sandbox\/epub-reader-cache\/reader-[a-f0-9-]{36}$/);operations.removed.push(p);for(const f of files.keys())if(f.startsWith(p+'/'))files.delete(f);dirs.delete(p);},
    OpenMode:{READ_ONLY:0},async createRandomAccessFile(p){let pointer=0,closed=false;return{setFilePointer(n){assert.equal(closed,false);pointer=n;},async read(buffer){const input=files.get(p).subarray(pointer,pointer+buffer.byteLength);new Uint8Array(buffer).set(input);pointer+=input.length;return input.length;},close(){closed=true;}};}};
  const Native=nativeModule('platform/reader/HarmonyReaderKitSource.ets',{
    '@kit.CoreFileKit':{fileIo:io},'@kit.ReaderKit':{bookParser:{async getDefaultHandler(p){operations.parsed.push(p);assert.ok(files.has(p));if(parseError)throw new Error('parse failed');return parser;}}},
    '@kit.ArkTS':{util:{generateRandomUUID:()=>`00000000-0000-4000-8000-${String(++sequence).padStart(12,'0')}`}}
  });
  const source=new Native.HarmonyReaderKitSource();
  return{source,files,dirs,operations,original,bytes,Native,initialize(){source.initialize({filesDir:'/sandbox',cacheDir:'/unused'});},local:new LocalBookFile(original,bytes.length,'EPUB')};
}
test('native EPUB source parses an isolated complete copy, retains the original, and delays cleanup until the renderer releases it',async()=>{
  const f=sourceFixture();f.initialize();const doc=await f.source.open(f.local);assert.equal(doc.chapters[0].path,'spine:0');assert.ok(doc.chapters[0].size>100);
  assert.equal(doc.chapters[0].title,'第一章');assert.equal(doc.chapters[1].title,'');assert.equal(doc.toc.length,1);
  assert.equal(f.operations.parsed.length,1);assert.notEqual(f.operations.parsed[0],f.original);assert.deepEqual(f.files.get(f.original),f.bytes);
  const release=doc.hold();doc.close();assert.equal(f.operations.removed.length,0);release();await tick();assert.equal(f.operations.removed.length,1);assert.deepEqual(f.files.get(f.original),f.bytes);
});
test('native image-page adaptation preserves cover proportions without altering body nodes or duplicating styles',()=>{
  const {fitEpubImagePage}=sourceFixture().Native;
  const cover='<html><head><title>封面</title></head><body><div><img src="cover.jpg" width="100%" height="100%" /></div></body></html>';
  const fitted=fitEpubImagePage(cover);assert.match(fitted,/object-fit:contain!important/);assert.match(fitted,/object-position:center/);
  assert.equal(fitted.match(/<body>[\s\S]*<\/body>/)[0],cover.match(/<body>[\s\S]*<\/body>/)[0]);assert.equal(fitEpubImagePage(fitted),fitted);
  const vector='<html><head></head><body><svg viewBox="0 0 600 900" preserveAspectRatio="none"><image href="cover.jpg" preserveAspectRatio="none" /></svg></body></html>';
  assert.equal((fitEpubImagePage(vector).match(/preserveAspectRatio="xMidYMid meet"/g)||[]).length,2);
});
test('cover fitting leaves text, captions, multi-image layouts and non-HTML payloads unchanged',()=>{
  const {fitEpubImagePage}=sourceFixture().Native;
  for(const body of ['<p>正文</p><img src="image.jpg"/>','<img src="a.jpg"/><img src="b.jpg"/>','<p>无图正文</p>','<script>run()</script><img src="x.jpg"/>']){
    const html='<html><head></head><body>'+body+'</body></html>';assert.equal(fitEpubImagePage(html),html);
  }
  assert.equal(fitEpubImagePage('{"content":"opaque"}'),'{"content":"opaque"}');
});
test('native image-page parser adapts only returned cover markup and delegates resources and original text unchanged',async()=>{
  const f=sourceFixture();f.initialize();const doc=await f.source.open(f.local);
  assert.match(await doc.parser.getSpineItemContent(0),/object-fit:contain/);
  assert.equal(await doc.parser.getSpineItemContent(1),'<html><head></head><body><p>原始正文</p></body></html>');
  assert.equal(doc.parser.getAbsoluteResourcePath(0),'/sandbox/native/0.xhtml');assert.deepEqual(new Uint8Array(doc.parser.getResourceContent(0,'cover.jpg')),new Uint8Array([1,2,3]));
  assert.deepEqual(f.files.get(f.original),f.bytes);doc.close();await tick();
});
test('native parser errors only discard the session copy and cannot delete the registered book file',async()=>{
  const f=sourceFixture({parseError:true});f.initialize();await assert.rejects(f.source.open(f.local),{code:'EPUB_PARSE'});await tick();
  assert.equal(f.operations.removed.length,1);assert.deepEqual(f.files.get(f.original),f.bytes);
});
test('native EPUB startup cleans only owned stale sessions once, and cannot remove an active session on reinitialization',async()=>{
  const f=sourceFixture(),root='/sandbox/epub-reader-cache',stale=root+'/reader-99999999-9999-4999-8999-999999999999';
  f.dirs.add(root);f.dirs.add(stale);f.dirs.add(root+'/unrelated');f.files.set(stale+'/book.epub',Buffer.from('old'));
  f.initialize();const doc=await f.source.open(f.local);assert.deepEqual(f.operations.removed,[stale]);assert.equal(f.dirs.has(root+'/unrelated'),true);
  f.initialize();await tick();assert.equal(f.operations.removed.length,1);doc.close();await tick();assert.equal(f.operations.removed.length,2);
});
test('native EPUB preflight refuses symlink entries before copying or invoking the parser',async()=>{
  const f=sourceFixture(),bytes=Buffer.from(f.bytes),central=bytes.readUInt32LE(bytes.length-6);
  bytes.writeUInt32LE((0xa000<<16)>>>0,central+46+Buffer.byteLength('mimetype')+38);f.files.set(f.original,bytes);f.initialize();
  await assert.rejects(f.source.open(f.local),{code:'EPUB_FILE'});assert.equal(f.operations.copied.length,0);assert.equal(f.operations.parsed.length,0);
});

test('CustomDialogController builders reference CustomDialog declarations, preventing plain class calls at runtime',()=>{
  const base='entry/src/main/ets';let checked=0;
  function walk(directory){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    const file=path.join(directory,entry.name);if(entry.isDirectory()){walk(file);continue;}if(!file.endsWith('.ets'))continue;
    const source=fs.readFileSync(file,'utf8');if(!source.includes('new CustomDialogController('))continue;
    const imports=new Map();for(const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g))
      for(const item of match[1].split(',')){const parts=item.trim().split(/\s+as\s+/);imports.set(parts.at(-1),{name:parts[0],target:match[2]});}
    for(const match of source.matchAll(/builder:\s*([A-Z]\w*)\s*\(/g)){
      const imported=imports.get(match[1]);assert.ok(imported,`${file}: unresolved dialog builder ${match[1]}`);
      const declaration=fs.readFileSync(path.resolve(path.dirname(file),imported.target+'.ets'),'utf8');
      assert.match(declaration,new RegExp('@CustomDialog\\s+(?:export\\s+)?struct\\s+'+imported.name+'\\b'),`${match[1]} must be a CustomDialog`);checked++;
    }
  }}walk(base);assert.ok(checked>=5);
});

test('accepted EPUB locators round-trip at the encoded length boundary and reject oversized or malformed anchors',()=>{
  const start='中'.repeat(5550),base=new EpubReadingPosition('spine:0',start);
  const exact=new EpubReadingPosition('spine:0',start+'x'.repeat(EpubReadingPosition.MAX_LOCATOR_LENGTH-base.locator.length));
  assert.equal(exact.locator.length,EpubReadingPosition.MAX_LOCATOR_LENGTH);assert.equal(exact.isValid(),true);
  assert.equal(EpubReadingPosition.parse(exact.locator).locator,exact.locator);
  const over=new EpubReadingPosition(exact.path,exact.domPos+'x');assert.ok(over.domPos.length<8192);
  assert.equal(over.isValid(),false);assert.equal(EpubReadingPosition.parse(over.locator),undefined);
  assert.equal(new EpubReadingPosition('spine:0','中'.repeat(6000)).isValid(),false);
  assert.equal(new EpubReadingPosition('spine:0','\ud800').isValid(),false);
  for(const anchor of ['ascii:0','字'.repeat(4000),'😀'.repeat(1000)]){
    const position=new EpubReadingPosition('spine:0',anchor,0.42);assert.equal(position.isValid(),true);
    assert.equal(EpubReadingPosition.parse(position.locator).locator,position.locator);
  }
});

test('closing waits for an accepted font layout and its preference write before sealing the reader',async()=>{
  const f=await reader(),layout=gate(),storage=gate(),sizes=[],save=f.settings.saveEpubFontSize.bind(f.settings);
  const actual=new EpubReadingPosition('OPS/text/second.xhtml','/body/p44:2',0.3);
  f.native.setFontSize=()=>layout.promise;f.settings.saveEpubFontSize=async size=>{sizes.push(size);await storage.promise;await save(size);};
  const change=f.model.changeFontSize(22);let closed=false;
  const closing=f.model.prepareToClose().then(value=>{closed=true;return value;});await tick();
  assert.equal(closed,false);assert.deepEqual(sizes,[]);await f.model.changeFontSize(26);
  f.native.position=actual;layout.resolve(actual);await tick();assert.equal(f.model.fontSize,22);assert.deepEqual(sizes,[22]);assert.equal(closed,false);
  storage.resolve();await change;assert.equal(await closing,true);assert.equal(await f.settings.getEpubFontSize(),22);
  assert.equal((await f.repository.getReadingRecord(f.b.id)).locator,actual.locator);
  f.model.dispose();assert.equal(await f.model.open(f.b),true);await f.model.attach(driver());
  assert.equal(f.model.fontSize,22);assert.equal(f.model.chapterIndex,1);f.model.dispose();
});
test('a failed font preference can be retried without another layout and close requires acknowledging the unsaved size',async()=>{
  const f=await reader(),save=f.settings.saveEpubFontSize.bind(f.settings);let failed=true,layouts=0;
  f.native.setFontSize=async()=>{layouts++;return f.native.position;};
  f.settings.saveEpubFontSize=async size=>{if(failed)throw new Error('disk failure');await save(size);};
  await f.model.changeFontSize(22);assert.equal(f.model.fontSize,22);assert.equal(f.model.fontSaveFailed,true);
  assert.equal(await f.settings.getEpubFontSize(),20);assert.match(f.model.settingsMessage,/保存失败/);
  assert.equal(await f.model.prepareToClose(),false);assert.equal(f.model.ready,true);assert.equal(f.model.saveFailed,false);
  failed=false;await f.model.retryFontSave();assert.equal(layouts,1);assert.equal(await f.settings.getEpubFontSize(),22);
  assert.equal(f.model.fontSaveFailed,false);assert.equal(f.model.settingsMessage,'');assert.equal(await f.model.prepareToClose(),true);f.model.dispose();
});
test('a late font preference failure cannot alter a newly opened book or its settings state',async()=>{
  const f=await reader(),pending=gate();f.settings.saveEpubFontSize=()=>pending.promise;
  const old=f.model.changeFontSize(22);await tick();assert.equal(f.model.fontSize,22);
  const other=book('other');await f.repository.addBook(other);assert.equal(await f.model.open(other),true);await f.model.attach(driver());
  pending.reject(new Error('old preference failure'));await old;
  assert.equal(f.model.book.id,'other');assert.equal(f.model.ready,true);assert.equal(f.model.fontSaveFailed,false);
  assert.equal(f.model.settingsMessage,'');assert.equal(f.model.settingsSaving,false);f.model.dispose();
});
test('layout recovery is available while ready and reopens from the accepted locator without erasing history',async()=>{
  const f=await reader(),actual=new EpubReadingPosition('OPS/text/second.xhtml','/body/p44:2',0.3);
  f.native.emit(actual);await f.model.flush();const saved=await f.repository.getReadingRecord(f.b.id),surface=f.model.surfaceVersion;
  f.model.reportRenderFailure('阅读布局调整失败，请重新打开。');assert.equal(f.model.ready,true);assert.equal(f.model.renderFailed,true);
  f.model.retry();assert.equal(f.model.ready,false);assert.equal(f.model.renderFailed,false);assert.equal(f.native.closed,true);
  assert.equal(f.model.surfaceVersion,surface+1);assert.deepEqual(await f.repository.getReadingRecord(f.b.id),saved);
  const next=driver();await f.model.attach(next);assert.equal(f.model.ready,true);assert.equal(next.position.locator,actual.locator);
  assert.equal(f.model.renderFailed,false);assert.equal(f.model.message,'');f.model.dispose();
});
test('a successful native page clears a render error without hiding a concurrent progress save failure',async()=>{
  const f=await reader();f.repository.saveReadingRecord=async()=>{throw new Error('write failure');};
  const position=new EpubReadingPosition('OPS/text/second.xhtml','/body/p44:2',0.3);f.native.emit(position);await f.model.flush();
  assert.equal(f.model.saveFailed,true);f.model.reportRenderFailure('layout failure');assert.equal(f.model.renderFailed,true);
  f.native.emit(position);assert.equal(f.model.renderFailed,false);assert.equal(f.model.saveFailed,true);assert.match(f.model.message,/阅读进度保存失败/);f.model.dispose();
});

test('native page loading failures outside a pending play are reported and preserve the accepted position',async t=>{
  const f=await openedKit();t.after(()=>{f.reader.close();f.document.close();});const before=await f.reader.capture();
  f.reader.turnPage(true);f.emit(1,'/body/invalid:0',0,4);
  assert.equal(f.errors.length,1);assert.match(f.errors[0],/排版失败/);assert.equal((await f.reader.capture()).locator,before.locator);
  f.reader.close();f.emit(1,'/body/invalid:0',0,4);assert.equal(f.errors.length,1);
});
test('a pending native navigation still rejects its caller instead of reporting a duplicate global error',async t=>{
  const f=await openedKit();t.after(()=>{f.reader.close();f.document.close();});const before=await f.reader.capture();
  const moving=f.reader.goTo(new EpubReadingPosition('spine:1')),rejected=assert.rejects(moving,{code:'EPUB_RENDER'});
  await nativeCall(f,2,moving);f.emit(1,'/body/invalid:0',0,4);await rejected;
  assert.equal(f.errors.length,0);assert.equal((await f.reader.capture()).locator,before.locator);
});
test('viewport and theme updates during first-page loading apply once from the first accepted anchor',async t=>{
  const f=kitFixture();t.after(()=>{f.reader.close();f.document.close();});
  const opening=f.reader.open(f.document,new EpubReadingPosition('spine:0'),20,p=>f.changed.push(p));await nativeCall(f,1,opening);
  f.reader.updateViewport({...f.viewport,width:1400,height:2200});
  f.reader.updateViewport({...f.viewport,width:1400,height:2200,dark:true,foreground:'#dddddd',background:'#111111'});
  assert.equal(f.state.configs.length,1);f.emit(0,'/body/p7:3',6);await opening;
  await nativeCall(f,2,new Promise(()=>{}));const config=f.state.configs.at(-1);
  assert.equal(config.viewPortWidth,1400);assert.equal(config.viewPortHeight,2200);assert.equal(config.nightMode,true);
  assert.equal(config.fontColor,'#dddddd');assert.equal(f.state.calls.at(-1).domPos,'/body/p7:3');
  f.emit(0,'/body/p7:3',4);await f.reader.work;await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(f.state.calls.length,2);assert.equal(f.state.configs.length,2);assert.equal((await f.reader.capture()).domPos,'/body/p7:3');
});
test('viewport changes before initialization are used for the initial layout without a redundant replay',async t=>{
  const init=gate(),f=kitFixture({init});t.after(()=>{f.reader.close();f.document.close();});
  const opening=f.reader.open(f.document,new EpubReadingPosition('spine:0'),20,()=>{});
  f.reader.updateViewport({...f.viewport,width:1200,height:2000,dark:true});init.resolve();await nativeCall(f,1,opening);
  assert.equal(f.state.configs[0].viewPortWidth,1200);assert.equal(f.state.configs[0].nightMode,true);
  f.emit();await opening;await new Promise(resolve=>setTimeout(resolve,150));assert.equal(f.state.calls.length,1);
});
test('viewport layout errors report recovery while keeping the document and last locator',async t=>{
  const f=await openedKit();t.after(()=>{f.reader.close();f.document.close();});const before=await f.reader.capture();
  f.reader.controller.setPageConfig=()=>{throw new Error('native layout failure');};
  f.reader.updateViewport({...f.viewport,dark:true});await bounded(f.errorReported.promise,'layout failure');
  assert.match(f.errors[0],/重新打开/);assert.equal((await f.reader.capture()).locator,before.locator);assert.equal(f.state.released,0);
});
test('native call waits surface early initialization and font failures and bound a missing signal',async t=>{
  const init=gate(),f=kitFixture({init});t.after(()=>{f.reader.close();f.document.close();});
  const opening=f.reader.open(f.document,new EpubReadingPosition('spine:0'),20,()=>{});
  const rejected=assert.rejects(nativeCall(f,1,opening),{code:'EPUB_INIT'});init.reject(new Error('initialization failure'));await rejected;
  const opened=await openedKit();t.after(()=>{opened.reader.close();opened.document.close();});
  opened.reader.controller.setPageConfig=()=>{throw new Error('font layout failure');};const change=opened.reader.setFontSize(24);
  await assert.rejects(nativeCall(opened,2,change),{code:'EPUB_LAYOUT'});
  await assert.rejects(nativeCall(f,1,new Promise(()=>{}),10),/Timed out waiting for native call 1/);
});
test('generated EPUB 2 NCX declares the package identifier and required navigation metadata',()=>{
  const files=contents(2),opf=files.get('OPS/package.opf'),ncx=files.get('OPS/toc.ncx');
  const id=/<package[^>]*unique-identifier="([^"]+)"/.exec(opf)[1];
  const identifier=new RegExp(`<dc:identifier id="${id}">([^<]+)</dc:identifier>`).exec(opf)[1];
  assert.equal(/<meta name="dtb:uid" content="([^"]+)"/.exec(ncx)[1],identifier);
  assert.match(ncx,/<head>.*<\/head><docTitle><text>[^<]+<\/text><\/docTitle><navMap>/);
  for(const name of ['depth','totalPageCount','maxPageNumber'])assert.match(ncx,new RegExp(`<meta name="dtb:${name}" content="\\d+"`));
  assert.equal((ncx.match(/<navPoint /g)||[]).length,4);assert.deepEqual(Array.from(ncx.matchAll(/playOrder="(\d+)"/g),match=>Number(match[1])),[1,2,3,4]);
});
const html=body=>'<html><head><title>Ignored metadata</title></head><body>'+body+'</body></html>';
test('quoted body delimiters preserve paragraph paths and final-text completion',()=>{
 for(const tag of ['<body title="a>b">',"<BODY title='a>b' data-label=\"c>d\">",'<body title="a\'b>c">']){
  const index=ReaderKitProgressIndex.create('<html>'+tag+'<p>text</p><p>tail</p></body></html>');
  assert.ok(index,tag);assert.equal(index.fraction('0=0#3;@;0'),0.5,tag);
  assert.equal(index.fraction('1=0#3;@;0'),1,tag);
 }
});

test('body boundaries keep original UTF-16 offsets when Unicode lowercasing expands characters',()=>{
 for(const content of [html('<p>A\u0130B</p>'),'<HTML><HEAD><TITLE>\u0130</TITLE></HEAD><BoDy><p>A\u0130B</p></bOdY></HTML>']){
  const index=ReaderKitProgressIndex.create(content);assert.ok(index);
  assert.equal(index.fraction('0=0#0;@;0'),1/3);assert.equal(index.fraction('0=0#2;@;0'),1);
 }
});

test('incomplete body tags and unterminated quoted attributes cannot manufacture completion',()=>{
 for(const content of ['<body title="a>b><p>text</p></body>',"<body title='a>b><p>text</p></body>",'<body><p>text</p>',
  '<body><p>text</p></body-extra>'])assert.equal(ReaderKitProgressIndex.create(content),undefined,content);
});

test('EPUB progress advances through displayed content and reaches one only at its final character',()=>{
 const index=ReaderKitProgressIndex.create(html('<h1>Title</h1><p>1234567890</p>'));
 assert.equal(index.fraction('0=0#4;@;0'),1/3);
 assert.equal(index.fraction('1=0#3;@;0'),9/15);
 assert.ok(index.fraction('1=0#8;@;0')<1);assert.equal(index.fraction('1=0#9;@;0'),1);
});
test('a single long final paragraph is not complete merely because its DOM node or final spine is visible',()=>{
 const index=ReaderKitProgressIndex.create(html('<p>'+'x'.repeat(5000)+'</p>'));
 assert.equal(index.fraction('0=0#999;@;0'),0.2);assert.equal(index.fraction('0=0#4999;@;0'),1);
});
test('progress counts nested text, links, XML entities and UTF-16 offsets without retaining the book text',()=>{
 const index=ReaderKitProgressIndex.create(html('<p><a id="note"></a>A&amp;中&#x1f600;</p>'));
 assert.equal(index.fraction('0=1#1;@;0'),2/5);assert.equal(index.fraction('0=1#4;@;0'),1);
 assert.equal(index.fraction('0=1#6;@;0'),undefined);
});
test('image-only resources are completed when their atomic content is displayed',()=>{
 const index=ReaderKitProgressIndex.create(html('<div><img src="cover.jpg" /></div>'));
 assert.equal(index.fraction('0=0#0;@;0'),1);assert.equal(index.fraction('0=0#1;@;0'),undefined);
});
test('malformed, unsupported or oversized content and unknown native anchors cannot manufacture completion',()=>{
 for(const value of ['plain text',html('<p>unclosed'),html('<p>&unknown;</p>'),html('<p>x</p>').repeat(400000)])assert.equal(ReaderKitProgressIndex.create(value),undefined);
 const index=ReaderKitProgressIndex.create(html('<p>text</p>'));
 for(const anchor of ['',undefined,'/body/p1:4','99=0#0;@;0','0=0#9007199254740993;@;0','0=0#3;@;future'])assert.equal(index.fraction(anchor),undefined);
});
test('hidden inline content and trailing whitespace do not prevent completion of actual text',()=>{
 const index=ReaderKitProgressIndex.create(html('\n <p>text</p>\n<div hidden="hidden">not rendered</div>\n'));
 assert.equal(index.fraction('1=0#3;@;0'),1);
 const visible=ReaderKitProgressIndex.create(html('<p>text</p><p data-hidden="false" title="some hidden value">still visible</p>'));
 assert.ok(visible.fraction('0=0#3;@;0')<1);assert.equal(visible.fraction('1=0#12;@;0'),1);
});
test('DOM sibling indexes include formatting whitespace, matching a long final notes resource',()=>{
 const body='\n<h1>Notes</h1>\n'+Array.from({length:42},(_,i)=>'<p><a>'+i+'</a>'+'x'.repeat(37)+'</p>\n').join('');
 const index=ReaderKitProgressIndex.create(html(body));assert.ok(index.fraction('3=1#20;@;0')>0);
 assert.ok(index.fraction('83=1#36;@;0')<1);assert.equal(index.fraction('85=1#36;@;0'),1);
});
test('native displayed end anchors update progress and completion restores the actually displayed final character',async()=>{
 const f=kitFixture({content:html('<p>abcdefghij</p>')});await f.document.parser.getSpineItemContent(1);
 const opening=f.reader.open(f.document,new EpubReadingPosition('spine:1'),20,p=>f.changed.push(p));
 await nativeCall(f,1,opening);f.emit(1,'0=0#0;@;0',0,2,'0=0#9;@;0');await tick();assert.equal(await f.reader.capture(),undefined);
 f.emit(1,'0=0#0;@;0',0,3,'0=0#3;@;0');assert.equal((await opening).fraction,0.4);
 f.emit(1,'0=0#4;@;0',1,3,'0=0#9;@;0');const last=await f.reader.capture();assert.equal(last.fraction,1);assert.equal(last.domPos,'0=0#9;@;0');
 assert.equal(last.startDomPos,'0=0#4;@;0');
 f.emit(1,'0=0#0;@;0',0,3,'0=0#3;@;0');assert.equal((await f.reader.capture()).fraction,0.4);
 f.reader.close();f.document.close();await tick();
});
test('native progress reaches completion with quoted body delimiters and Unicode text',async()=>{
 const content='<html><head><title>\u0130</title></head><body title="a>b"><p>abcde\u0130ghij</p></body></html>';
 const f=kitFixture({content});await f.document.parser.getSpineItemContent(1);
 const opening=f.reader.open(f.document,new EpubReadingPosition('spine:1'),20,p=>f.changed.push(p));
 try{
  await nativeCall(f,1,opening);f.emit(1,'0=0#0;@;0',0,3,'0=0#3;@;0');assert.equal((await opening).fraction,0.4);
  f.emit(1,'0=0#4;@;0',1,3,'0=0#9;@;0');const last=await f.reader.capture();
  assert.equal(last.fraction,1);assert.equal(last.domPos,'0=0#9;@;0');
 }finally{f.reader.close();f.document.close();await tick();}
});

test('finished EPUB progress is persisted, restored and moves back when an earlier page is displayed',async()=>{
 const f=await reader(),path=f.native.document.chapters.at(-1).path;
 f.native.emit(new EpubReadingPosition(path,'last-page-anchor',1,4));assert.equal(f.model.progress,1);assert.equal(await f.model.prepareToClose(),true);
 assert.equal((await f.repository.getReadingRecord(f.b.id)).progress,1);f.model.dispose();await f.model.open(f.b);const reopened=driver();await f.model.attach(reopened);
 assert.equal(f.model.progress,1);reopened.emit(new EpubReadingPosition(path,'earlier-page-anchor',0.5,2));await f.model.flush();
 assert.ok(f.model.progress<1);assert.ok((await f.repository.getReadingRecord(f.b.id)).progress<1);f.model.dispose();
});
test('a corrected completion percentage is saved even when its rounded locator already matches the old record',async()=>{
 const f=await reader(),path=f.native.document.chapters.at(-1).path;
 const near=new EpubReadingPosition(path,'same-anchor',0.9999999,2),last=new EpubReadingPosition(path,'same-anchor',1,2);
 assert.equal(near.locator,last.locator);f.native.emit(near);await f.model.flush();assert.ok((await f.repository.getReadingRecord(f.b.id)).progress<1);
 f.native.emit(last);await f.model.flush();assert.equal((await f.repository.getReadingRecord(f.b.id)).progress,1);f.model.dispose();
});
