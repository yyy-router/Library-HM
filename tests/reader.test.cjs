const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
global.Observed = target => target;
const output = path.resolve('.local/ci/logic/dist');
const load = file => require(path.join(output, file));
const { Book, BookFormat } = load('domain/model/Book.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { ReadingRecord } = load('domain/model/ReadingRecord.js');
const { PdfReadingPosition } = load('domain/model/PdfReadingPosition.js');
const { PdfDocumentState, PdfViewMode } = load('domain/service/PdfReader.js');
const { PdfBookLayout } = load('domain/model/PdfBookLayout.js');
const { PdfEdgeGesture } = load('domain/model/PdfEdgeGesture.js');
const { PdfPanPosition } = load('domain/model/PdfPanPosition.js');
const { PdfClarityMode } = load('domain/model/PdfClarity.js');
const { MemoryReaderSettings } = load('data/local/MemoryReaderSettings.js');
const { MemoryBookshelfRepository } = load('data/local/MemoryBookshelfRepository.js');
const { ReaderViewModel } = load('features/reader/ReaderViewModel.js');
const { AppError } = load('core/error/AppError.js');
const { PageBookmark } = load('domain/model/PageBookmark.js');
const { ReaderBookmarksViewModel } = load('features/reader/ReaderBookmarksViewModel.js');
const book = (id = 'pdf') => new Book(id, '测试 PDF', '', BookFormat.PDF, '', '', false)
  .withLocalFile(new LocalBookFile(`/sandbox/books/${id}.pdf`, 100, 'PDF'));
const files = { verify: async () => true };
const turn = () => new Promise(resolve => setImmediate(resolve));

function themeAbility(initialMode) {
  const values=new Map(), colorModes={COLOR_MODE_DARK:0,COLOR_MODE_LIGHT:1,COLOR_MODE_NOT_SET:-1};
  const config={colorMode:initialMode};
  const relative='entryability/EntryAbility.ets';
  const js=ts.transpileModule(fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const module={exports:{}};
  vm.runInNewContext(js,{module,exports:module.exports,AppStorage:{setOrCreate:(key,value)=>values.set(key,value)},
    require:name=>{
      if(name==='@kit.AbilityKit')return {ConfigurationConstant:{ColorMode:colorModes},UIAbility:class {context={config};}};
      if(name==='@kit.PerformanceAnalysisKit')return {hilog:{error:()=>{throw new Error('unexpected page load error');}}};
      return {initializeNativeStorage:()=>{},setReadingForeground:active=>values.set('readingForeground',active)};
    }});
  return {ability:new module.exports.default(),config,values,colorModes};
}

test('system color mode initializes before the reader mounts and updates in both directions without losing foreground events',()=>{
  for(const initial of [0,1]) {
    const f=themeAbility(initial);f.ability.onCreate();assert.equal(f.values.get('appDarkMode'),initial===0);
    f.ability.onConfigurationUpdate({colorMode:1});assert.equal(f.values.get('appDarkMode'),false);
    f.ability.onConfigurationUpdate({colorMode:0});assert.equal(f.values.get('appDarkMode'),true);
    f.ability.onBackground();assert.equal(f.values.get('appInForeground'),false);
    // A system change while suspended is also refreshed when the app returns.
    f.config.colorMode=1;f.ability.onForeground();
    assert.equal(f.values.get('appDarkMode'),false);assert.equal(f.values.get('appInForeground'),true);
  }
});

test('unrelated or unspecified configuration updates retain the last valid reading theme',()=>{
  const f=themeAbility(0);f.ability.onCreate();
  for(const config of [{},{fontSizeScale:1.2},{colorMode:-1}]) {
    f.ability.onConfigurationUpdate(config);assert.equal(f.values.get('appDarkMode'),true);
  }
  f.ability.onConfigurationUpdate({colorMode:1});
  f.ability.onConfigurationUpdate({});assert.equal(f.values.get('appDarkMode'),false);
});

test('reader document builder keeps the Index receiver when invoked by a child and reads current surface state', () => {
  // Exercise the actual binding expression; this checks JavaScript receiver semantics, not ArkUI rendering.
  const source=fs.readFileSync('entry/src/main/ets/pages/Index.ets','utf8');
  const start=source.search(/\bReaderPage\(\{/); assert.ok(start>=0);
  const parsed=ts.createSourceFile('reader-binding.ts',source.slice(start),ts.ScriptTarget.Latest,true);
  const properties=parsed.statements[0].expression.arguments[0].properties;
  const binding=properties.find(property=>property.name?.getText(parsed)==='document').initializer.getText(parsed);
  const script=ts.transpileModule(`function createBinding(){ return (${binding}); }`,{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const create=vm.runInNewContext(script+'\ncreateBinding');
  const seen=[];
  const owner={readerViewModel:{surfaceVersion:1},pdfViewport(){
    assert.equal(this,owner); seen.push(this.readerViewModel.surfaceVersion);
  }};
  const child={document:create.call(owner)};
  child.document(); assert.deepEqual(seen,[1]);
  owner.readerViewModel.surfaceVersion=2;
  child.document.call({}); assert.deepEqual(seen,[1,2]);
});

test('reader control predicates read live readiness and page boundaries after initial loading', () => {
  const source=fs.readFileSync('entry/src/main/ets/features/reader/ReaderPage.ets','utf8').replace('struct ReaderPage','class ReaderPage');
  const parsed=ts.createSourceFile('reader-controls.ts',source,ts.ScriptTarget.Latest,true);
  const expected=new Set(['上一页','下一页','跳转','−','＋','适应宽度','适应页面','阅读设置','书签']), found=[];
  function visit(node) {
    if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='action') {
      const label=node.arguments[0]?.text;
      if(expected.has(label)) {
        const expression=node.arguments[1].getText(parsed);
        const script=ts.transpileModule(`function create(){return (${expression});}`,{
          compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
        const model=new ReaderViewModel(new MemoryBookshelfRepository()); model.pageCount=10;
        const owner={viewModel:model};
        const predicate=vm.runInNewContext(script+'\ncreate').call(owner);
        assert.equal(typeof predicate,'function',`${label} captured an initial primitive`);
        assert.equal(predicate(),false);
        owner.viewModel.ready=true;
        assert.equal(predicate(),label!=='上一页');
        owner.viewModel.pageIndex=9;
        assert.equal(predicate(),label!=='下一页');
        found.push(label);
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(parsed); assert.deepEqual(new Set(found),expected);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
// A business-port double, not a PDF renderer. Native SDK calls are separately checked below.
function viewer(pages = 10, options = {}) {
  const state = { opens: [], jumps: [], scales: [], modes: [], columns: [], fits: 0, closes: 0 };
  return {
    state,
    open: async (file, initial, onPage, onZoom, mode=PdfViewMode.Pdf, columns=1) => {
      state.opens.push({ file, initial, mode, columns }); state.onPage = onPage; state.onZoom = onZoom;
      if (options.open) return options.open(onPage, onZoom);
      return new PdfDocumentState(pages, Math.min(initial, pages - 1), 1);
    },
    goToPage: page => { state.jumps.push(page); if (!options.delayed) state.onPage(page); return Promise.resolve(true); },
    setZoom: zoom => { state.scales.push(zoom); state.onZoom(zoom); },
    fitWidth: () => { state.fits++; state.onZoom(1); },
    setViewMode:(mode,columns)=>{ state.modes.push({mode,columns}); return 1; },
    setColumns:columns=>{state.columns.push(columns);return 1;},
    close: () => { state.closes++; },
    page: page => state.onPage(page), zoom: zoom => state.onZoom(zoom)
  };
}
async function fixture(pages = 10, options = {}, settings) {
  const selected = book(), shelf = new MemoryBookshelfRepository([selected]);
  const reader = new ReaderViewModel(shelf, files, settings), driver = viewer(pages, options);
  assert.equal(await reader.open(selected), true); await reader.attach(driver); await reader.flush();
  return { selected, shelf, reader, driver };
}

test('reader bookmarks support empty notes, edits and exact navigation through actual page events',async()=>{
  const f=await fixture();f.driver.page(5);f.reader.openBookmarks();await turn();
  const marks=f.reader.bookmarks;assert.equal(marks.loaded,true);assert.equal(marks.editorPageIndex,5);
  assert.equal(await marks.save(),true);assert.equal(marks.items[0].pageIndex,5);assert.equal(marks.items[0].note,'');
  marks.draft='  关键内容\n第二行  ';assert.equal(marks.dirty,true);assert.equal(await marks.save(),true);
  assert.equal(marks.items.length,1);assert.equal(marks.draft,'关键内容\n第二行');assert.equal(marks.dirty,false);
  const marked=marks.items[0];f.driver.page(1);assert.equal(await f.reader.goToBookmark(marked),true);
  await f.reader.flush();assert.equal(f.reader.pageIndex,5);assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:5:10');
  marks.close();await marks.open(f.selected.id,5,10);assert.equal(marks.draft,'关键内容\n第二行');
});

test('bookmark navigation rejects another book and stale pages without issuing invalid PDF commands',async()=>{
  const f=await fixture();await f.reader.bookmarks.open(f.selected.id,0,10);
  for(const mark of [new PageBookmark('another',1,'',100,100),new PageBookmark(f.selected.id,10,'',100,100),
    new PageBookmark(f.selected.id,-1,'',100,100)])assert.equal(await f.reader.goToBookmark(mark),false);
  assert.equal(f.driver.state.jumps.length,0);assert.equal(f.reader.pageIndex,0);
  f.driver.goToPage=()=>{throw new Error('native busy');};
  assert.equal(await f.reader.goToBookmark(new PageBookmark(f.selected.id,3,'',100,100)),false);
  assert.equal(f.reader.pageIndex,0);
});

test('bookmark reads fail independently of PDF reading and retry successfully',async()=>{
  const f=await fixture();let fail=true;const list=f.shelf.listPageBookmarks.bind(f.shelf);
  f.shelf.listPageBookmarks=async id=>{if(fail)throw new Error('/private/read');return list(id);};
  await f.reader.bookmarks.open(f.selected.id,0,10);
  assert.equal(f.reader.ready,true);assert.equal(f.reader.bookmarks.loaded,false);assert.match(f.reader.bookmarks.message,/读取失败/);
  assert.equal(await f.reader.bookmarks.save(),false);fail=false;await f.reader.bookmarks.load();assert.equal(f.reader.bookmarks.loaded,true);
});

test('failed bookmark writes and deletion preserve notes, drafts and list entries for retry',async()=>{
  const f=await fixture(),marks=f.reader.bookmarks;await marks.open(f.selected.id,2,10);
  marks.draft='原备注';await marks.save();const save=f.shelf.savePageBookmark.bind(f.shelf);
  f.shelf.savePageBookmark=async()=>{throw new Error('/private/failure');};marks.draft='未保存的修改';
  assert.equal(await marks.save(),false);assert.equal(marks.items[0].note,'原备注');assert.equal(marks.draft,'未保存的修改');
  assert.equal(marks.dirty,true);assert.doesNotMatch(marks.message,/private/);f.shelf.savePageBookmark=save;
  assert.equal(await marks.save(),true);assert.equal(marks.dirty,false);
  const remove=f.shelf.removePageBookmark.bind(f.shelf);f.shelf.removePageBookmark=async()=>{throw new Error('disk');};
  assert.equal(await marks.remove(marks.items[0]),false);assert.equal(marks.items.length,1);assert.equal(marks.draft,'未保存的修改');
  f.shelf.removePageBookmark=remove;assert.equal(await marks.remove(marks.items[0]),true);
  assert.equal(marks.items.length,0);assert.equal(marks.draft,'');
});

test('late bookmark list responses cannot populate the next book or a closed reader',async()=>{
  const f=await fixture(),marks=f.reader.bookmarks,gate=deferred();
  const list=f.shelf.listPageBookmarks.bind(f.shelf);f.shelf.listPageBookmarks=async id=>id===f.selected.id?gate.promise:list(id);
  const pending=marks.open(f.selected.id,1,10);await turn();
  const next=book('next-mark');await f.shelf.addBook(next);await marks.open(next.id,2,10);marks.draft='新书草稿';
  gate.resolve([new PageBookmark(f.selected.id,1,'旧书',100,100)]);await pending;
  assert.equal(marks.items.length,0);assert.equal(marks.draft,'新书草稿');assert.equal(marks.editorPageIndex,2);
  f.reader.dispose();assert.equal(marks.loaded,false);assert.equal(marks.draft,'');
});

test('pending bookmark saves keep their captured book, block duplicate writes and do not overwrite a newer session',async()=>{
  const f=await fixture(),marks=f.reader.bookmarks,gate=deferred();await marks.open(f.selected.id,3,10);
  const save=f.shelf.savePageBookmark.bind(f.shelf);let writes=0;
  f.shelf.savePageBookmark=async(...args)=>{writes++;await gate.promise;return save(...args);};
  marks.draft='旧书备注';const pending=marks.save();assert.equal(await marks.save(),false);await turn();
  const next=book('second-mark');await f.shelf.addBook(next);const opening=marks.open(next.id,1,10);
  gate.resolve();await pending;await opening;assert.equal(writes,1);assert.equal(marks.saving,false);assert.equal(marks.items.length,0);
  assert.equal((await f.shelf.listPageBookmarks(f.selected.id))[0].note,'旧书备注');assert.equal((await f.shelf.listPageBookmarks(next.id)).length,0);
});

test('bookmark close and reopen waits for prior saves and does not overwrite drafts edited while saving',async()=>{
  const f=await fixture(),marks=f.reader.bookmarks,gate=deferred();await marks.open(f.selected.id,0,10);
  const save=f.shelf.savePageBookmark.bind(f.shelf);f.shelf.savePageBookmark=async(...args)=>{await gate.promise;return save(...args);};
  marks.draft='保存中的备注';const pending=marks.save();marks.draft='更晚的草稿';gate.resolve();await pending;
  assert.equal(marks.draft,'更晚的草稿');assert.equal(marks.dirty,true);marks.discardDraft();assert.equal(marks.draft,'保存中的备注');
  marks.close();await marks.open(f.selected.id,0,10);assert.equal(marks.draft,'保存中的备注');assert.equal(marks.dirty,false);
});

test('bookmark controls refuse invalid page contexts and oversized notes without touching storage',async()=>{
  const f=await fixture(),marks=new ReaderBookmarksViewModel(f.shelf);
  await marks.open(f.selected.id,20,10);assert.equal(marks.loaded,false);assert.equal(await marks.save(),false);
  await marks.open(f.selected.id,0,10);marks.draft='多'.repeat(2001);assert.equal(await marks.save(),false);
  assert.equal((await f.shelf.listPageBookmarks(f.selected.id)).length,0);
  marks.draft='';await marks.save();marks.selectPage(-1);assert.equal(marks.editorPageIndex,0);
  marks.selectPage(10);assert.equal(marks.editorPageIndex,0);
});

test('PDF locators preserve zero-based pages and reject malformed or unsafe stored locations', () => {
  for (const [page, count, progress] of [[0, 10, 0.1], [9, 10, 1], [0, 1, 1]]) {
    const point = new PdfReadingPosition(page, count);
    assert.equal(point.progress, progress); assert.equal(PdfReadingPosition.parse(point.locator).pageIndex, page);
  }
  for (const value of ['', 'demo:30', 'page:2', 'pdf:v2:2:10', 'pdf:v1:-1:10', 'pdf:v1:10:10',
    'pdf:v1:1:0', 'pdf:v1:1.5:10', 'pdf:v1:1:9007199254740992', 'pdf:v1:1:10extra']) {
    assert.equal(PdfReadingPosition.parse(value), undefined, value);
  }
  for (const [page, count] of [[NaN,10], [0,Infinity], [0,0], [-1,10], [1.5,10]]) {
    assert.equal(new PdfReadingPosition(page,count).locator, '');
  }
});

test('PDF opens offline, saves actual page events and restores a real locator on reopen', async () => {
  const f = await fixture(); f.driver.page(4); await f.reader.flush();
  const record = await f.shelf.getReadingRecord(f.selected.id);
  assert.equal(record.locator, 'pdf:v1:4:10'); assert.equal(record.progress, 0.5);
  f.reader.dispose(); const resumed = new ReaderViewModel(f.shelf, files), driver = viewer();
  assert.equal(await resumed.open(f.selected), true); await resumed.attach(driver); await resumed.flush();
  assert.equal(driver.state.opens[0].initial, 4); assert.equal(resumed.pageIndex, 4); assert.equal(resumed.ready,true);
});

test('PDF ignores old percentage-only history and clamps a valid locator to the actual new page count', async () => {
  for (const [locator, expected] of [['demo:90',0],['pdf:v1:99:100',4]]) {
    const selected = book(), shelf = new MemoryBookshelfRepository([selected]);
    await shelf.saveReadingRecord(new ReadingRecord(selected,0.9,locator,100));
    const reader = new ReaderViewModel(shelf,files), driver = viewer(5);
    await reader.open(selected); await reader.attach(driver); await reader.flush();
    assert.equal(reader.pageIndex,expected); assert.equal((await shelf.getReadingRecord(selected.id)).locator,`pdf:v1:${expected}:5`);
  }
});

test('unverified files and EPUB do not attach a PDF renderer or fabricate reading records', async () => {
  const selected = book(), shelf = new MemoryBookshelfRepository([selected]);
  const reader = new ReaderViewModel(shelf,{ verify:async()=>false }), driver = viewer();
  assert.equal(await reader.open(selected),false); assert.equal(reader.invalidLocalFile.uri,selected.localFile.uri);
  await reader.attach(driver); assert.equal(driver.state.opens.length,0); assert.equal(driver.state.closes,1);
  const epub = selected.withLocalFile(new LocalBookFile('/sandbox/books/test.epub',100,'EPUB'));
  assert.equal(await reader.open(epub),false); assert.match(reader.message,/EPUB/);
  reader.progress=1; await reader.saveProgress(); assert.equal(await shelf.getReadingRecord(selected.id),undefined);
});

test('pre-load events and navigation commands cannot be mistaken for completed PDF page changes', async () => {
  const gate = deferred(), selected = book(), shelf = new MemoryBookshelfRepository([selected]);
  const reader = new ReaderViewModel(shelf,files), driver = viewer(10,{ delayed:true,open:async(onPage,onZoom)=>{
    onPage(8); onZoom(4); return gate.promise;
  }});
  await reader.open(selected); const loading = reader.attach(driver);
  reader.goToPage(5); await reader.saveProgress();
  assert.equal(await shelf.getReadingRecord(selected.id),undefined); assert.equal(driver.state.jumps.length,0);
  gate.resolve(new PdfDocumentState(10,0,1)); await loading; await reader.flush();
  reader.goToPage(5); await reader.flush();
  assert.deepEqual(driver.state.jumps,[4]); assert.equal((await shelf.getReadingRecord(selected.id)).locator,'pdf:v1:0:10');
  driver.page(4); await reader.flush(); assert.equal((await shelf.getReadingRecord(selected.id)).locator,'pdf:v1:4:10');
});

test('PDF page and zoom controls enforce boundaries without accepting invalid SDK events', async () => {
  const f=await fixture();
  for (const page of [0,-1,11,1.5,NaN,Infinity]) f.reader.goToPage(page);
  assert.equal(f.driver.state.jumps.length,0); assert.ok(f.reader.message);
  f.reader.goToPage(10); await f.reader.flush(); assert.equal(f.reader.progress,1);
  for (const page of [-1,10,NaN,1.5]) f.driver.page(page);
  assert.equal(f.reader.pageIndex,9);
  f.reader.changeZoom(100); f.reader.changeZoom(0.001); f.reader.changeZoom(NaN);
  assert.deepEqual(f.driver.state.scales,[5,0.5]);
  f.driver.zoom(NaN); f.driver.zoom(0); assert.equal(f.reader.zoom,0.5);
  f.reader.fitWidth(); assert.equal(f.reader.zoom,1); assert.equal(f.driver.state.fits,1);
});

test('rapid PDF navigation serializes writes and coalesces queued obsolete pages', async () => {
  const f=await fixture(), gate=deferred(), started=[];
  const save=f.shelf.saveReadingRecord.bind(f.shelf);
  f.shelf.saveReadingRecord=async record=>{ started.push(record.locator); if(started.length===1) await gate.promise; await save(record); };
  f.driver.page(1); await turn();
  f.driver.page(4); f.driver.page(6); f.driver.page(8);
  const flushed=f.reader.flush(); assert.deepEqual(started,['pdf:v1:1:10']);
  gate.resolve(); assert.equal(await flushed,true);
  assert.deepEqual(started,['pdf:v1:1:10','pdf:v1:8:10']);
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:8:10');
});

test('returning to the last saved PDF page while another page is writing still persists the return', async () => {
  const f=await fixture(), gate=deferred(); const save=f.shelf.saveReadingRecord.bind(f.shelf);
  let calls=0; f.shelf.saveReadingRecord=async record=>{ if(++calls===1) await gate.promise; await save(record); };
  f.driver.page(5); await turn(); f.driver.page(0); const pending=f.reader.flush();
  gate.resolve(); await pending;
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:0:10'); assert.equal(calls,2);
});

test('switching PDF books flushes the former book and isolates old page, scale and failure callbacks', async () => {
  const f=await fixture(), second=book('second'); await f.shelf.addBook(second);
  f.driver.page(6); const opening=f.reader.open(second); f.driver.page(9); f.driver.zoom(4);
  assert.equal(await opening,true); const next=viewer(20); await f.reader.attach(next); await f.reader.flush();
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:6:10');
  assert.equal((await f.shelf.getReadingRecord(second.id)).locator,'pdf:v1:0:20');
  assert.equal(f.reader.pageIndex,0); assert.equal(f.reader.zoom,1);
  f.reader.detach(f.driver); assert.equal(f.reader.ready,true); assert.equal(f.driver.state.closes,1);
});

test('closing or replacing a pending PDF load ignores its eventual state and releases the driver', async () => {
  for (const failure of [false,true]) {
    const selected=book(), shelf=new MemoryBookshelfRepository([selected]), reader=new ReaderViewModel(shelf,files);
    const gate=deferred(), driver=viewer(10,{open:()=>gate.promise});
    await reader.open(selected); const opening=reader.attach(driver); reader.dispose();
    failure ? gate.reject(new Error('late native failure')) : gate.resolve(new PdfDocumentState(10,9,2));
    await opening; assert.equal(reader.ready,false); assert.equal(reader.busy,false); assert.equal(reader.message,'');
    assert.equal(await shelf.getReadingRecord(selected.id),undefined); assert.ok(driver.state.closes>=1);
  }
});

test('parse failures preserve history and retry rebuilds the surface without resurrecting an old driver', async () => {
  const selected=book(), shelf=new MemoryBookshelfRepository([selected]);
  await shelf.saveReadingRecord(new ReadingRecord(selected,0.5,'pdf:v1:4:10',100));
  const reader=new ReaderViewModel(shelf,files), failed=viewer(10,{open:async()=>{throw new AppError('PDF_PROTECTED','需要密码');}});
  await reader.open(selected); await reader.attach(failed);
  assert.match(reader.message,/密码/); assert.equal(reader.ready,false); assert.equal((await shelf.getReadingRecord(selected.id)).updatedAt,100);
  const surface=reader.surfaceVersion; reader.retry(); assert.ok(reader.surfaceVersion>surface);
  const next=viewer(); await reader.attach(next); failed.page(9); await reader.flush();
  assert.equal(reader.pageIndex,4); assert.equal(reader.message,'');
});

test('failed PDF progress saves retain the old record and permit flush to retry', async () => {
  const f=await fixture(), save=f.shelf.saveReadingRecord.bind(f.shelf); let fail=true;
  f.shelf.saveReadingRecord=async record=>{ if(fail) throw new Error('disk full'); await save(record); };
  f.driver.page(7); await turn(); assert.equal(await f.reader.flush(),false); assert.equal(f.reader.saveFailed,true);
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:0:10');
  fail=false; assert.equal(await f.reader.flush(),true); assert.equal(f.reader.message,'');
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:7:10');
});

test('an old book save error cannot overwrite the currently opened PDF state', async () => {
  const f=await fixture(), gate=deferred(), nextBook=book('next'); await f.shelf.addBook(nextBook);
  const save=f.shelf.saveReadingRecord.bind(f.shelf);
  f.shelf.saveReadingRecord=async record=>{ if(record.book.id===f.selected.id) { await gate.promise; throw new Error('old failure'); } await save(record); };
  f.driver.page(3); await turn(); const opening=f.reader.open(nextBook); gate.resolve(); await opening;
  await f.reader.attach(viewer()); await f.reader.flush(); assert.equal(f.reader.message,''); assert.equal(f.reader.saveFailed,false);
});

test('an in-flight successful PDF save cannot clear a newer page navigation error', async () => {
  const f=await fixture(), gate=deferred(), save=f.shelf.saveReadingRecord.bind(f.shelf);
  f.shelf.saveReadingRecord=async record=>{ await gate.promise; await save(record); };
  f.driver.page(3); await turn(); f.reader.goToPage(999); const message=f.reader.message;
  gate.resolve(); await f.reader.flush(); assert.equal(f.reader.message,message); assert.match(message,/页码/);
});

test('invalid PDF renderer metadata never replaces an existing reading record', async () => {
  const selected=book(), shelf=new MemoryBookshelfRepository([selected]);
  await shelf.saveReadingRecord(new ReadingRecord(selected,0.4,'pdf:v1:3:10',100));
  for(const state of [new PdfDocumentState(0,0,1),new PdfDocumentState(10,10,1),new PdfDocumentState(NaN,0,1)]) {
    const reader=new ReaderViewModel(shelf,files), driver=viewer(10,{open:async()=>state});
    await reader.open(selected); await reader.attach(driver); await reader.flush();
    assert.equal(reader.ready,false); assert.match(reader.message,/页码/);
    assert.equal((await shelf.getReadingRecord(selected.id)).updatedAt,100); assert.equal(driver.state.closes,1);
  }
});

test('book columns adapt to the usable viewport and narrow windows retain a full single page',()=>{
  for(const [width,height,columns] of [[1200,600,2],[900,600,2],[899,600,1],[800,1100,1],[1200,1100,1],[NaN,600,1],[1200,0,1]]) {
    assert.equal(PdfBookLayout.columns(width,height),columns);
  }
});

test('reading settings switch views without reloading the file and persist the chosen mode',async()=>{
  const settings=new MemoryReaderSettings(),f=await fixture(10,{},settings);
  f.driver.page(7); await f.reader.flush(); f.reader.updateViewport(1200,600);
  assert.equal(await f.reader.setViewMode(PdfViewMode.Book),true);
  assert.equal(f.reader.pageIndex,7); assert.equal(f.reader.pageLabel,'7–8 / 10 页');
  assert.equal(await settings.getViewMode(),PdfViewMode.Book); assert.equal(f.driver.state.opens.length,1);
  assert.equal(await f.reader.setViewMode(PdfViewMode.Pdf),true);
  assert.equal(f.reader.pageIndex,7); assert.equal(f.reader.pageLabel,'8 / 10 页');
  assert.equal(await settings.getViewMode(),PdfViewMode.Pdf); assert.equal(f.driver.state.opens.length,1);
});

test('PDF toolbar defaults to hidden and persists across books and view modes without reloading or jumping',async()=>{
  const settings=new MemoryReaderSettings(),f=await fixture(10,{},settings);
  assert.equal(f.reader.showToolbar,false);f.driver.page(4);f.driver.zoom(2);
  const surface=f.reader.surfaceVersion;
  await f.reader.changeToolbarVisibility(true);
  assert.equal(f.reader.showToolbar,true);assert.equal(await settings.getPdfToolbarVisible(),true);
  assert.equal(f.reader.pageIndex,4);assert.equal(f.reader.zoom,2);assert.equal(f.reader.surfaceVersion,surface);
  assert.equal(f.driver.state.opens.length,1);assert.deepEqual(f.driver.state.jumps,[]);assert.deepEqual(f.driver.state.modes,[]);
  await f.reader.setViewMode(PdfViewMode.Book);assert.equal(f.reader.showToolbar,true);
  await f.reader.changeToolbarVisibility(false);assert.equal(f.reader.showToolbar,false);
  await f.reader.setViewMode(PdfViewMode.Pdf);assert.equal(f.reader.showToolbar,false);
  await f.reader.changeToolbarVisibility(true);assert.equal(await f.reader.prepareToClose(),true);f.reader.dispose();
  const other=book('toolbar-other');await f.shelf.addBook(other);await f.reader.open(other);await f.reader.attach(viewer());
  assert.equal(f.reader.showToolbar,true);await f.reader.changeToolbarVisibility(false);f.reader.dispose();
  const reopened=new ReaderViewModel(f.shelf,files,settings);await reopened.open(f.selected);await reopened.attach(viewer());
  assert.equal(reopened.showToolbar,false);assert.equal(reopened.pageIndex,4);reopened.dispose();
});

test('PDF toolbar preference failures roll back visibility and allow retry without clearing other setting errors',async()=>{
  const settings=new MemoryReaderSettings(),save=settings.savePdfToolbarVisible.bind(settings),f=await fixture(10,{},settings);
  settings.savePdfToolbarVisible=async()=>{throw new Error('/private/settings');};f.reader.settingsMessage='View mode was not saved';
  await f.reader.changeToolbarVisibility(true);
  assert.equal(f.reader.showToolbar,false);assert.equal(f.reader.settingsSaving,false);assert.match(f.reader.toolbarSettingsMessage,/保存失败/);
  assert.doesNotMatch(f.reader.toolbarSettingsMessage,/private/);assert.equal(f.reader.settingsMessage,'View mode was not saved');
  settings.savePdfToolbarVisible=save;await f.reader.changeToolbarVisibility(true);
  assert.equal(f.reader.showToolbar,true);assert.equal(f.reader.toolbarSettingsMessage,'');assert.equal(await settings.getPdfToolbarVisible(),true);
  f.reader.dispose();
});

test('PDF toolbar save failure recovers the saved value after an initial read failure',async()=>{
  const store=nativeReaderSettings();await store.settings.savePdfToolbarVisible(true);
  const read=store.settings.getPdfToolbarVisible.bind(store.settings);let reads=0;
  store.settings.getPdfToolbarVisible=async()=>{if(++reads===1)throw new Error('initial read');return read();};
  const f=await fixture(10,{},store.settings);assert.equal(f.reader.showToolbar,false);
  store.state.failFlush=true;await f.reader.changeToolbarVisibility(true);
  assert.equal(f.reader.showToolbar,true);assert.equal(store.state.disk.get('pdf_show_toolbar'),true);
  assert.equal(reads,2);assert.match(f.reader.toolbarSettingsMessage,/保存失败/);f.reader.dispose();
});

test('PDF toolbar stays hidden when both saving and recovery reading fail',async()=>{
  const settings=new MemoryReaderSettings();await settings.savePdfToolbarVisible(true);
  const f=await fixture(10,{},settings);
  settings.savePdfToolbarVisible=async()=>{throw new Error('save failed');};
  settings.getPdfToolbarVisible=async()=>{throw new Error('recovery read failed');};
  await f.reader.changeToolbarVisibility(false);
  assert.equal(f.reader.showToolbar,false);assert.equal(f.reader.settingsSaving,false);
  assert.match(f.reader.toolbarSettingsMessage,/保存失败/);f.reader.dispose();
});

test('a late PDF toolbar recovery read cannot change the next book or its error state', {timeout:5000},async()=>{
  const gate=deferred(),started=deferred(),settings=new MemoryReaderSettings(),f=await fixture(10,{},settings);
  let reads=0;settings.getPdfToolbarVisible=async()=>{if(++reads===1){started.resolve();return gate.promise;}return false;};
  settings.savePdfToolbarVisible=async()=>{throw new Error('save failed');};
  const writing=f.reader.changeToolbarVisibility(true);await started.promise;
  const next=book('recovery-next');await f.shelf.addBook(next);const opening=f.reader.open(next);
  gate.resolve(true);await writing;assert.equal(await opening,true);await f.reader.attach(viewer());
  assert.equal(f.reader.book.id,next.id);assert.equal(f.reader.showToolbar,false);
  assert.equal(f.reader.toolbarSettingsMessage,'');assert.equal(f.reader.settingsSaving,false);f.reader.dispose();
});

test('PDF reader closing waits for a toolbar recovery read after a failed save', {timeout:5000},async()=>{
  const gate=deferred(),started=deferred(),settings=new MemoryReaderSettings(),f=await fixture(10,{},settings);
  settings.savePdfToolbarVisible=async()=>{throw new Error('save failed');};
  settings.getPdfToolbarVisible=async()=>{started.resolve();return gate.promise;};
  const writing=f.reader.changeToolbarVisibility(true);await started.promise;
  let closed=false;const closing=f.reader.prepareToClose().then(result=>{closed=true;return result;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false);
  gate.resolve(true);await writing;assert.equal(await closing,true);assert.equal(f.reader.showToolbar,true);f.reader.dispose();
});

test('PDF toolbar reads can fail without blocking reading or resetting a saved view mode',async()=>{
  const f=await fixture(10,{}, {getViewMode:async()=>PdfViewMode.Book,saveViewMode:async()=>{},
    getPdfToolbarVisible:async()=>{throw new Error('/private/settings');}});
  assert.equal(f.reader.ready,true);assert.equal(f.reader.showToolbar,false);assert.equal(f.reader.viewMode,PdfViewMode.Book);
  assert.match(f.reader.toolbarSettingsMessage,/读取失败/);assert.doesNotMatch(f.reader.toolbarSettingsMessage,/private/);f.reader.dispose();
});

test('a pending PDF toolbar save blocks conflicting settings and completes before closing', {timeout:5000},async()=>{
  const gate=deferred(),settings=new MemoryReaderSettings(),save=settings.savePdfToolbarVisible.bind(settings);
  settings.savePdfToolbarVisible=async visible=>{await gate.promise;await save(visible);};
  const f=await fixture(10,{},settings),writing=f.reader.changeToolbarVisibility(true);
  assert.equal(f.reader.settingsSaving,true);await f.reader.changeToolbarVisibility(false);
  assert.equal(await f.reader.setViewMode(PdfViewMode.Book),false);assert.equal(f.reader.showToolbar,true);
  let closed=false;const closing=f.reader.prepareToClose().then(result=>{closed=result;return result;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false);
  gate.resolve();await writing;assert.equal(await closing,true);assert.equal(await settings.getPdfToolbarVisible(),true);
  await f.reader.changeToolbarVisibility(false);assert.equal(f.reader.showToolbar,true);f.reader.dispose();
});

test('late PDF toolbar reads cannot overwrite the next book', {timeout:5000},async()=>{
  const gate=deferred(),started=deferred(),settings=new MemoryReaderSettings();let calls=0;
  settings.getPdfToolbarVisible=async()=>{if(++calls===1){started.resolve();return gate.promise;}return false;};
  const first=book('toolbar-first'),second=book('toolbar-second'),shelf=new MemoryBookshelfRepository([first,second]);
  const reader=new ReaderViewModel(shelf,files,settings),opening=reader.open(first);await started.promise;
  assert.equal(await reader.open(second),true);gate.resolve(true);assert.equal(await opening,false);
  assert.equal(reader.book.id,second.id);assert.equal(reader.showToolbar,false);reader.dispose();
});

for(const fail of [false,true])test(`PDF toolbar save settles before the next book reads settings and isolates late errors: failure=${fail}`, {timeout:5000},async()=>{
  const gate=deferred(),settings=new MemoryReaderSettings(),save=settings.savePdfToolbarVisible.bind(settings);
  settings.savePdfToolbarVisible=async visible=>{await gate.promise;if(fail)throw new Error('late settings failure');await save(visible);};
  const f=await fixture(10,{},settings),writing=f.reader.changeToolbarVisibility(true),next=book('toolbar-next');await f.shelf.addBook(next);
  const opening=f.reader.open(next);gate.resolve();await writing;assert.equal(await opening,true);await f.reader.attach(viewer());
  assert.equal(f.reader.book.id,next.id);assert.equal(f.reader.showToolbar,!fail);assert.equal(f.reader.toolbarSettingsMessage,'');
  assert.equal(f.reader.settingsSaving,false);f.reader.dispose();
});

test('book turns advance by visible spreads and honor document ends',async()=>{
  const f=await fixture(5);f.reader.updateViewport(1200,600);await f.reader.setViewMode(PdfViewMode.Book);
  f.reader.turnPage(-1);assert.deepEqual(f.driver.state.jumps,[]);
  f.reader.turnPage(1);assert.equal(f.reader.pageIndex,2);assert.equal(f.reader.pageLabel,'3–4 / 5 页');
  f.reader.turnPage(1);assert.equal(f.reader.pageLabel,'5 / 5 页');assert.equal(f.reader.hasNextPage,false);
  f.reader.turnPage(1);assert.equal(f.reader.pageIndex,4);
  f.reader.turnPage(-1);assert.equal(f.reader.pageIndex,2);
  await f.reader.flush();assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:2:5');
});

test('double-page layout callbacks preserve a right-page anchor through rotation and view changes',async()=>{
  const f=await fixture(10,{delayed:true});f.reader.updateViewport(1200,600);await f.reader.setViewMode(PdfViewMode.Book);
  f.reader.goToPage(8);f.driver.page(6);await f.reader.flush();
  assert.equal(f.reader.pageIndex,7);assert.equal(f.reader.progress,0.8);
  f.driver.page(6);assert.equal(f.reader.pageIndex,7);
  f.reader.updateViewport(700,1100);f.driver.page(0);assert.equal(f.reader.pageIndex,7);
  f.driver.page(7);assert.equal(f.reader.pageLabel,'8 / 10 页');
  f.reader.updateViewport(1200,600);f.driver.page(6);await f.reader.flush();assert.equal(f.reader.pageIndex,7);
  await f.reader.setViewMode(PdfViewMode.Pdf);assert.equal(f.reader.pageIndex,7);
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:7:10');
});

test('saved view mode is supplied to the renderer and preference read failures retain PDF access',async()=>{
  const settings=new MemoryReaderSettings();await settings.saveViewMode(PdfViewMode.Book);
  const f=await fixture(10,{},settings);assert.equal(f.driver.state.opens[0].mode,PdfViewMode.Book);
  const fallback=await fixture(10,{}, {getViewMode:async()=>{throw new Error('settings read');},saveViewMode:async()=>{}});
  assert.equal(fallback.reader.ready,true);assert.equal(fallback.reader.viewMode,PdfViewMode.Pdf);assert.ok(fallback.reader.settingsMessage);
});

test('preference save failure retains the active view and allows selecting it again to retry',async()=>{
  let fail=true,saved=PdfViewMode.Pdf;
  const f=await fixture(10,{}, {getViewMode:async()=>saved,saveViewMode:async mode=>{if(fail)throw new Error('full');saved=mode;}});
  assert.equal(await f.reader.setViewMode(PdfViewMode.Book),true);assert.equal(f.reader.viewMode,PdfViewMode.Book);
  assert.ok(f.reader.settingsMessage);assert.equal(saved,PdfViewMode.Pdf);
  fail=false;await f.reader.setViewMode(PdfViewMode.Book);assert.equal(saved,PdfViewMode.Book);assert.equal(f.reader.settingsMessage,'');
});

test('a rejected native mode change does not publish a preference or change current page',async()=>{
  const settings=new MemoryReaderSettings(),f=await fixture(10,{},settings);
  f.driver.setViewMode=()=>{throw new Error('native busy');};
  assert.equal(await f.reader.setViewMode(PdfViewMode.Book),false);assert.equal(f.reader.viewMode,PdfViewMode.Pdf);
  assert.equal(await settings.getViewMode(),PdfViewMode.Pdf);assert.equal(f.reader.pageIndex,0);
});

test('late preference errors from a prior reader cannot overwrite a new book mode',async()=>{
  const gate=deferred(),f=await fixture(10,{}, {getViewMode:async()=>PdfViewMode.Pdf,saveViewMode:()=>gate.promise});
  const pending=f.reader.setViewMode(PdfViewMode.Book);assert.equal(f.reader.settingsSaving,true);
  assert.equal(await f.reader.setViewMode(PdfViewMode.Pdf),false);
  const next=book('settings-next');await f.shelf.addBook(next);await f.reader.open(next);await f.reader.attach(viewer());
  gate.reject(new Error('old preference write'));await pending;
  assert.equal(f.reader.settingsMessage,'');assert.equal(f.reader.viewMode,PdfViewMode.Pdf);assert.equal(f.reader.settingsSaving,false);
});

// Compile the production adapter, replacing only PDFKit and file-URI SDK boundaries.
function nativePdf(options={}) {
  const state={ releases:0,pages:[],zooms:[],fits:[],loads:[],drags:[],page:0,zoom:1,zoomReads:0,offsets:[] };
  class Controller {
    registerPageChangedListener(callback) { state.onPage=callback; }
    registerScaleChangedListener(callback) { state.onZoom=callback; }
    registerScrollListener(callback) { state.onScroll=callback; }
    async loadDocument(file) { state.loads.push(file); state.onPage(0); return options.load ? options.load() : options.result ?? 0; }
    getPageCount() { return options.count ?? 10; }
    getPageIndex() { return options.spreadIndex ? Math.floor(state.page/2)*2 : state.page; }
    getPageZoom() { state.zoomReads++;if(state.failZoom)throw new Error('/private/loading');return state.zoom; }
    setPageLayout(value) { state.layout=value; }
    setPageContinuous(value) { state.continuous=value; }
    setPageFit(value) { state.fits.push(value); if(value!==0)state.zoom=options.fitZoom?.(state.layout)??1; }
    getPageFit() { return state.fits.at(-1)??2; }
    enablePageDrag(vertical,horizontal) { state.drags.push([vertical,horizontal]); }
    goToPage(page) { if(state.failNavigation)throw new Error('/private/native-busy');state.pages.push(page); state.page=page; state.onPage(page); }
    setViewOffset(x,y,refresh) { if(state.failOffset)throw new Error('/private/offset-busy');state.offset={x,y,refresh};state.offsets.push(state.offset); }
    setPageZoom(zoom) { state.zooms.push(zoom); state.zoom=zoom; state.onZoom(zoom); }
    releaseDocument() { state.releases++; }
  }
  const kits={
    '@kit.PDFKit':{ pdfViewManager:{PdfController:Controller}, pdfService:{
      ParseResult:{PARSE_SUCCESS:0,PARSE_ERROR_PASSWORD:3,PARSE_ERROR_CERT:5},PageLayout:{LAYOUT_SINGLE:1,LAYOUT_DOUBLE:2},PageFit:{FIT_PAGE:1,FIT_WIDTH:2,FIT_NONE:0}} },
    '@kit.CoreFileKit':{fileUri:{FileUri:class { constructor(uri) { this.path=decodeURIComponent(uri.slice(7)); } }}}
  };
  const relative='platform/reader/HarmonyPdfReader.ets';
  const js=ts.transpileModule(fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const module={exports:{}}; vm.runInNewContext(js,{module,exports:module.exports,setTimeout,clearTimeout,
    require:name=>kits[name]??require(path.resolve(output,path.dirname(relative),name))});
  return { state,driver:new module.exports.HarmonyPdfReader() };
}

test('native PDF adapter loads a local path, restores page after parsing and enables native continuous view', async () => {
  const f=nativePdf(), pages=[],zooms=[];
  const result=await f.driver.open(new LocalBookFile('file:///sandbox/books/test%20file.pdf',100,'PDF'),4,page=>pages.push(page),zoom=>zooms.push(zoom));
  assert.equal(f.state.loads[0],'/sandbox/books/test file.pdf'); assert.equal(result.pageIndex,4); assert.equal(result.pageCount,10);
  assert.equal(f.state.layout,1); assert.equal(f.state.continuous,true); assert.deepEqual(pages,[]);
  assert.deepEqual(f.state.drags.at(-1),[false,false]);
  f.driver.goToPage(8); f.driver.goToPage(-1); f.driver.goToPage(10); f.driver.setZoom(999); f.driver.fitWidth();
  assert.deepEqual(pages,[8]); assert.deepEqual(zooms,[5,1]); assert.equal(f.state.fits.at(-1),2);
  f.driver.close(); f.driver.close(); f.state.onPage(3); f.state.onZoom(2);
  assert.deepEqual(pages,[8]); assert.deepEqual(zooms,[5,1]); assert.equal(f.state.releases,1);
  await assert.rejects(f.driver.open(book().localFile,0,()=>{},()=>{}),{code:'PDF_OPEN'});
});

for(const [result,code] of [[1,'PDF_PARSE'],[2,'PDF_PARSE'],[3,'PDF_PROTECTED'],[4,'PDF_PARSE'],[5,'PDF_PROTECTED']]) {
  test(`native PDF parse result ${result} is reported as ${code} and releases the document`,async()=>{
    const f=nativePdf({result}); await assert.rejects(f.driver.open(book().localFile,0,()=>{},()=>{}),{code});
    assert.equal(f.state.releases,1); f.driver.close(); assert.equal(f.state.releases,1);
  });
}

test('native PDF adapter defers release while loading and cleans up once a closed load settles', async()=>{
  const gate=deferred(),f=nativePdf({load:()=>gate.promise});
  const opening=f.driver.open(book().localFile,0,()=>{throw new Error('late page');},()=>{});
  f.driver.close(); assert.equal(f.state.releases,0); gate.resolve(0);
  await assert.rejects(opening,{code:'PDF_CLOSED'}); assert.equal(f.state.releases,1);
  f.driver.goToPage(2); assert.deepEqual(f.state.pages,[]);
});

test('native PDF adapter rejects empty documents and sanitizes SDK errors without leaking paths', async()=>{
  for(const options of [{count:0},{load:async()=>{throw new Error('/private/document.pdf: internal SDK failure');}}]) {
    const f=nativePdf(options); await assert.rejects(f.driver.open(book().localFile,0,()=>{},()=>{}),error=>{
      assert.doesNotMatch(error.message,/private|internal SDK/); return ['PDF_PARSE','PDF_OPEN'].includes(error.code);
    }); assert.equal(f.state.releases,1);
  }
});

test('native book mode uses noncontinuous full-page layouts and preserves focus when switching back',async()=>{
  const f=nativePdf(),pages=[];await f.driver.open(book().localFile,7,page=>pages.push(page),()=>{});
  f.driver.setViewMode(PdfViewMode.Book,2,7);
  assert.equal(f.state.layout,2);assert.equal(f.state.continuous,false);assert.equal(f.state.fits.at(-1),1);assert.equal(f.driver.isPageFitted(),true);
  assert.deepEqual(f.state.drags.at(-1),[false,false]);assert.equal(f.state.page,7);assert.deepEqual(pages,[]);
  f.driver.setColumns(1,7);assert.equal(f.state.layout,1);assert.equal(f.state.page,7);
  f.driver.setViewMode(PdfViewMode.Pdf,2,7);assert.equal(f.state.layout,1);assert.equal(f.state.continuous,true);assert.equal(f.state.fits.at(-1),2);
  assert.equal(f.state.loads.length,1);f.driver.close();assert.throws(()=>f.driver.setColumns(2),{code:'PDF_VIEW_MODE'});
});

test('continuous PDF geometry stays cached without publishing enhancement state or reconfiguring zoom and offsets',async()=>{
  const f=nativePdf(),pages=[],seen=[];f.driver.bindViewport(viewport=>seen.push(viewport));
  await f.driver.open(book().localFile,0,page=>pages.push(page),()=>{},PdfViewMode.Pdf);
  const controller=f.driver.controller,reads=f.state.zoomReads,fits=f.state.fits.length,drags=f.state.drags.length;
  for(let i=0;i<200;i++)f.state.onScroll({offsetX:0,offsetY:i/200,pdfWidth:1000,pdfHeight:1400+i,viewWidth:1000,viewHeight:800});
  f.state.onPage(2);
  assert.deepEqual(pages,[2]);assert.equal(seen.length,0);assert.equal(f.state.zoomReads,reads);
  assert.equal(f.state.fits.length,fits);assert.equal(f.state.drags.length,drags);assert.equal(f.state.offsets.length,0);
  f.driver.setViewMode(PdfViewMode.Book,1,2);
  f.state.onScroll({offsetX:0.25,offsetY:0.5,pdfWidth:1000,pdfHeight:1400,viewWidth:1000,viewHeight:800});
  assert.equal(seen.at(-1).pdfHeight,1400);assert.equal(f.driver.controller,controller);assert.equal(f.state.loads.length,1);
  f.driver.setViewMode(PdfViewMode.Pdf,1,2);seen.length=0;
  f.state.onScroll({offsetX:0,offsetY:0.5,pdfWidth:1000,pdfHeight:1500,viewWidth:1000,viewHeight:800});
  assert.equal(seen.length,0);f.driver.close();
});

test('continuous PDF pan owns the whole document offset and ignores rounded callbacks while moving',async()=>{
  const f=nativePdf(),seen=[];f.driver.bindViewport(viewport=>seen.push(viewport));
  await f.driver.open(book().localFile,3,()=>{},()=>{},PdfViewMode.Pdf);
  const viewport={offsetX:0,offsetY:0.25,pdfWidth:1000,pdfHeight:20000,viewWidth:1000,viewHeight:800};
  f.state.onScroll(viewport);const reads=f.state.zoomReads,loads=f.state.loads.length;
  f.driver.beginPan();f.driver.movePan(100,-1200);f.driver.finishPan();
  assert.equal(f.state.offset.x,0);assert.equal(f.state.offset.y,0.3125);assert.equal(f.state.offset.refresh,true);
  f.state.onScroll({...viewport,offsetY:0.3125});f.driver.beginPan();
  for(let i=1;i<=120;i++){
    f.driver.movePan(0,-i*10);
    f.state.onScroll({...viewport,offsetY:0.31+(i%2)/1000});
  }
  f.driver.finishPan();assert.equal(f.state.offset.y,0.375);
  assert.equal(f.state.zoomReads,reads);assert.equal(f.state.loads.length,loads);assert.equal(seen.length,0);
  assert.deepEqual(f.state.drags.at(-1),[false,false]);f.driver.close();
});

test('continuous PDF zoom and mode changes cancel late single-finger pan frames',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Pdf);
  const viewport={offsetX:0.5,offsetY:0.25,pdfWidth:3000,pdfHeight:30000,viewWidth:1000,viewHeight:800};
  f.state.onScroll(viewport);f.driver.beginPan();f.driver.movePan(-500,-600);
  f.state.onZoom(2);await new Promise(resolve=>setTimeout(resolve,16));assert.equal(f.state.offsets.length,0);
  f.state.onScroll(viewport);f.driver.beginPan();f.driver.movePan(0,-600);
  f.driver.setViewMode(PdfViewMode.Book);await new Promise(resolve=>setTimeout(resolve,16));assert.equal(f.state.offsets.length,0);
  f.driver.setViewMode(PdfViewMode.Pdf);f.state.onScroll(viewport);f.driver.beginPan();f.driver.movePan(0,-600);
  f.driver.close();await new Promise(resolve=>setTimeout(resolve,16));assert.equal(f.state.offsets.length,0);
});

for(const zoom of [0.75,1,2])test(`PDF toolbar height changes preserve manual zoom ${zoom}, responsive columns and the page anchor`,async()=>{
  const settings=new MemoryReaderSettings();await settings.saveViewMode(PdfViewMode.Book);
  const selected=book('toolbar-zoom'),shelf=new MemoryBookshelfRepository([selected]),reader=new ReaderViewModel(shelf,files,settings);
  const native=nativePdf({spreadIndex:true,fitZoom:layout=>layout===2?0.6:1});
  await reader.open(selected);reader.updateViewport(1000,820);await reader.attach(native.driver);await reader.goToPage(8);
  reader.changeZoom(zoom);assert.equal(reader.pageIndex,7);
  await reader.changeToolbarVisibility(true);reader.updateViewport(1000,762);
  assert.equal(reader.bookColumns,2);assert.equal(reader.zoom,zoom);assert.equal(reader.pageIndex,7);
  assert.equal(native.state.fits.at(-1),0);native.state.onPage(6);assert.equal(reader.pageIndex,7);
  await reader.changeToolbarVisibility(false);reader.updateViewport(1000,820);
  assert.equal(reader.bookColumns,1);assert.equal(reader.zoom,zoom);assert.equal(reader.pageIndex,7);
  assert.equal(native.state.loads.length,1);await reader.flush();
  assert.equal((await shelf.getReadingRecord(selected.id)).locator,'pdf:v1:7:10');reader.dispose();
});

test('column changes retain page-fit behavior and explicit fit clears a previous manual zoom',async()=>{
  const f=nativePdf({fitZoom:layout=>layout===2?0.6:1});
  await f.driver.open(book().localFile,7,()=>{},()=>{},PdfViewMode.Book,1);
  assert.equal(f.driver.setColumns(2,7),0.6);assert.equal(f.state.fits.at(-1),1);assert.equal(f.state.page,7);
  f.driver.setZoom(2);f.driver.fitWidth();assert.equal(f.driver.setColumns(1,7),1);assert.equal(f.state.fits.at(-1),1);
  f.driver.close();
});

test('column changes also preserve a manual pinch scale reported by the native component',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,7,()=>{},()=>{},PdfViewMode.Book,1);
  f.state.zoom=2.3;f.state.onZoom(2.3);
  assert.equal(f.driver.setColumns(2,7),2.3);assert.equal(f.state.page,7);assert.equal(f.state.fits.at(-1),0);f.driver.close();
});

test('a failed column change rolls back the layout without discarding manual zoom',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,7,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(2);
  f.state.failNavigation=true;assert.throws(()=>f.driver.setColumns(2,7),{code:'PDF_VIEW_MODE'});
  assert.equal(f.state.layout,1);assert.equal(f.state.zoom,2);assert.equal(f.state.fits.at(-1),0);f.driver.close();
});

test('native double-page opening reports the requested right-page focus inside its actual spread',async()=>{
  const f=nativePdf({spreadIndex:true});const state=await f.driver.open(book().localFile,7,()=>{},()=>{},PdfViewMode.Book,2);
  assert.equal(state.pageIndex,7);assert.equal(f.state.layout,2);assert.equal(f.state.continuous,false);
});

function nativeReaderSettings() {
  const state={cache:new Map(),disk:new Map(),opens:0,failOpen:false,failFlush:false};
  const store={get:async(key,fallback)=>state.cache.has(key)?state.cache.get(key):fallback,
    put:async(key,value)=>{state.cache.set(key,value);},flush:async()=>{
      if(state.failFlush)throw new Error('/private/settings');state.disk=new Map(state.cache);
    }};
  const kit={preferences:{getPreferences:async(_context,options)=>{
    state.opens++;assert.equal(options.name,'reader_settings');if(state.failOpen)throw new Error('/private/open');return store;
  }}};
  const relative='platform/storage/HarmonyReaderSettings.ets';
  const js=ts.transpileModule(fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const module={exports:{}};vm.runInNewContext(js,{module,exports:module.exports,
    require:name=>name==='@kit.ArkData'?kit:require(path.resolve(output,path.dirname(relative),name))});
  const settings=new module.exports.HarmonyReaderSettings();
  settings.initialize({getApplicationContext:()=>({})});return {state,settings};
}

test('native preferences serialize mode writes, flush them and read only the non-sensitive view key',async()=>{
  const f=nativeReaderSettings();assert.equal(await f.settings.getViewMode(),PdfViewMode.Pdf);
  await Promise.all([f.settings.saveViewMode(PdfViewMode.Book),f.settings.saveViewMode(PdfViewMode.Pdf)]);
  assert.equal(await f.settings.getViewMode(),PdfViewMode.Pdf);assert.equal(f.state.disk.get('pdf_view_mode'),PdfViewMode.Pdf);
  await f.settings.saveViewMode(PdfViewMode.Book);assert.equal(await f.settings.getViewMode(),PdfViewMode.Book);
  assert.deepEqual([...f.state.disk.keys()],['pdf_view_mode']);assert.equal(f.state.opens,1);
  f.state.cache.set('pdf_view_mode','invalid');assert.equal(await f.settings.getViewMode(),PdfViewMode.Pdf);
});

test('native preference failures restore the cache, retain persisted mode and permit retry',async()=>{
  const f=nativeReaderSettings();f.state.failOpen=true;await assert.rejects(f.settings.getViewMode(),{code:'READER_SETTINGS'});
  f.state.failOpen=false;await f.settings.saveViewMode(PdfViewMode.Pdf);f.state.failFlush=true;
  await assert.rejects(f.settings.saveViewMode(PdfViewMode.Book),error=>{assert.doesNotMatch(error.message,/private/);return error.code==='READER_SETTINGS';});
  assert.equal(await f.settings.getViewMode(),PdfViewMode.Pdf);assert.equal(f.state.disk.get('pdf_view_mode'),PdfViewMode.Pdf);
  f.state.failFlush=false;await f.settings.saveViewMode(PdfViewMode.Book);assert.equal(f.state.disk.get('pdf_view_mode'),PdfViewMode.Book);
  await assert.rejects(f.settings.saveViewMode('unsupported'),{code:'READER_SETTINGS'});
});

test('native PDF toolbar preferences default to hidden, persist separately and do not change EPUB settings',async()=>{
  const f=nativeReaderSettings();assert.equal(await f.settings.getPdfToolbarVisible(),false);
  await f.settings.saveViewMode(PdfViewMode.Book);await f.settings.saveEpubFontSize(24);await f.settings.saveEpubPageButtons(true);
  await Promise.all([f.settings.savePdfToolbarVisible(true),f.settings.savePdfToolbarVisible(false),f.settings.savePdfToolbarVisible(true)]);
  assert.equal(f.state.disk.get('pdf_show_toolbar'),true);f.state.cache=new Map(f.state.disk);
  assert.equal(await f.settings.getPdfToolbarVisible(),true);assert.equal(await f.settings.getViewMode(),PdfViewMode.Book);
  assert.equal(await f.settings.getEpubFontSize(),24);assert.equal(await f.settings.getEpubPageButtons(),true);
  f.state.cache.set('pdf_show_toolbar','true');assert.equal(await f.settings.getPdfToolbarVisible(),false);
});

test('native PDF toolbar flush failure restores cached visibility and supports retry',async()=>{
  const f=nativeReaderSettings();await f.settings.savePdfToolbarVisible(false);f.state.failFlush=true;
  await assert.rejects(f.settings.savePdfToolbarVisible(true),{code:'READER_SETTINGS'});
  assert.equal(f.state.disk.get('pdf_show_toolbar'),false);assert.equal(await f.settings.getPdfToolbarVisible(),false);
  f.state.failFlush=false;await f.settings.savePdfToolbarVisible(true);assert.equal(await f.settings.getPdfToolbarVisible(),true);
});

test('edge gestures reserve page panning until an extra horizontal pull after reaching the boundary',()=>{
  const gesture=new PdfEdgeGesture();
  gesture.start(false,false);gesture.update(-100,3,false);assert.equal(gesture.finish(false),0);
  gesture.start(false,false);gesture.update(-100,3,false);gesture.update(-160,3,true);gesture.update(-190,3,true);
  assert.equal(gesture.finish(true),0);
  gesture.start(false,false);gesture.update(-100,3,false);gesture.update(-160,3,true);gesture.update(-220,3,true);
  assert.equal(gesture.finish(true),1);
  gesture.start(true,true);gesture.update(70,2,true);assert.equal(gesture.finish(true),-1);
  gesture.start(true,true);gesture.update(70,160,true);assert.equal(gesture.finish(true),0);
});

test('zoomed PDF edge checks normalize offset over the scrollable range rather than the document width',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(3);
  f.state.onScroll({offsetX:0.5,offsetY:0,pdfWidth:3165,viewWidth:1736,pdfHeight:4474,viewHeight:2263});
  assert.equal(f.driver.canTurnAtEdge(1),false);assert.equal(f.driver.canTurnAtEdge(-1),false);
  f.state.onScroll({offsetX:0,offsetY:0,pdfWidth:3165,viewWidth:1736});
  assert.equal(f.driver.canTurnAtEdge(-1),true);assert.equal(f.driver.canTurnAtEdge(1),false);
  f.state.onScroll({offsetX:1,offsetY:0,pdfWidth:3165,viewWidth:1736});assert.equal(f.driver.canTurnAtEdge(1),true);
  f.state.onScroll({offsetX:0.5,offsetY:0,pdfWidth:1000,viewWidth:1736});
  assert.equal(f.driver.canTurnAtEdge(-1),true);assert.equal(f.driver.canTurnAtEdge(1),true);
});

test('portrait zooming out enables page turns even when PDFKit sends no new scroll event',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);
  f.driver.setZoom(0.5);assert.equal(f.driver.canTurnAtEdge(1),true);assert.equal(f.driver.canTurnAtEdge(-1),true);
  f.driver.setZoom(3);f.state.onScroll({offsetX:0.5,offsetY:0,pdfWidth:3165,viewWidth:1736});
  assert.equal(f.driver.canTurnAtEdge(1),false);
  f.driver.setZoom(1.25); // no scroll callback: the page is narrower than the viewport
  assert.equal(f.driver.canTurnAtEdge(1),true);assert.equal(f.driver.canTurnAtEdge(-1),true);
  f.driver.setZoom(4);assert.equal(f.driver.canTurnAtEdge(1),false);assert.equal(f.driver.canTurnAtEdge(-1),false);
});

test('viewport callbacks during a native page transition cannot throw SDK errors into the UI',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);
  f.state.failZoom=true;
  assert.doesNotThrow(()=>f.state.onScroll({offsetX:0,pdfWidth:1000,viewWidth:1700}));
  assert.equal(f.driver.canTurnAtEdge(1),true); // cached fit geometry remains available without asking a busy SDK
});

test('single-finger touch observation turns pages only after the edge and never converts a pinch into a turn',()=>{
  const g=new PdfEdgeGesture();
  g.touchStart(1,200,100,1,true,true);g.touchMove(1,120,102,1,true,true);
  assert.equal(g.touchFinish(1,110,102,true,true),1);
  g.touchStart(2,200,100,1,false,false);g.touchMove(2,120,100,1,false,false);
  g.touchMove(2,90,100,1,false,true);g.touchMove(2,20,100,1,false,true);
  assert.equal(g.touchFinish(2,10,100,false,true),1);
  g.touchStart(3,200,100,1,true,true);g.touchMove(3,100,100,2,true,true);
  assert.equal(g.touchFinish(3,20,100,true,true),0);
  g.touchStart(4,200,100,1,true,true);g.touchMove(4,120,230,1,true,true);
  assert.equal(g.touchFinish(4,100,250,true,true),0);
  g.touchStart(5,100,100,1,true,true);g.touchMove(9,200,100,1,true,true);
  assert.equal(g.touchFinish(9,200,100,true,true),0);g.cancelTouch();
  assert.equal(g.touchFinish(5,200,100,true,true),0);
});

test('high frequency pan observation reads cached PDF geometry without synchronous SDK polling or changing zoom',async()=>{
  const f=nativePdf(),zooms=[];await f.driver.open(book().localFile,0,()=>{},z=>zooms.push(z),PdfViewMode.Book,2);
  f.driver.setZoom(3);
  // Geometry changes calibrate its scale once; position-only callbacks and all pan frames stay cached.
  f.state.onScroll({offsetX:0.2,offsetY:0.3,pdfWidth:5000,viewWidth:2700});
  const reads=f.state.zoomReads,drags=f.state.drags.length;
  f.state.failZoom=true;
  for(let i=0;i<400;i++){
    f.state.onScroll({offsetX:0.2+i/1000,offsetY:0.3,pdfWidth:5000,viewWidth:2700});
    assert.equal(f.driver.canTurnAtEdge(1),false);assert.equal(f.driver.canTurnAtEdge(-1),false);
  }
  assert.equal(f.state.zoomReads,reads);assert.equal(f.state.drags.length,drags);assert.deepEqual(zooms,[3]);
});

test('duplicate scale notifications retain pan offsets and do not reset the native drag recognizer',async()=>{
  const f=nativePdf(),zooms=[];await f.driver.open(book().localFile,0,()=>{},z=>zooms.push(z),PdfViewMode.Book,2);
  f.driver.setZoom(3);const drags=f.state.drags.length;
  f.state.onScroll({offsetX:1,offsetY:0.4,pdfWidth:5000,viewWidth:2700});
  for(let i=0;i<100;i++)f.state.onZoom(3);
  assert.equal(f.driver.canTurnAtEdge(1),true);assert.equal(f.state.drags.length,drags);assert.deepEqual(zooms,[3]);
  f.driver.setZoom(2);assert.equal(f.state.drags.length,drags);assert.deepEqual(zooms,[3,2]);
});

test('manual page pans use absolute touch displacement and clamp both axes without feeding back rounded positions',()=>{
  const pan=new PdfPanPosition(0.5,0.25,5000,3000,2700,1600);
  assert.equal(pan.move(-460,-280),true);assert.ok(Math.abs(pan.offsetX-0.7)<1e-10);assert.ok(Math.abs(pan.offsetY-0.45)<1e-10);
  assert.equal(pan.move(-460,-280),false);pan.move(1e9,-1e9);assert.equal(pan.offsetX,0);assert.equal(pan.offsetY,1);
  pan.move(0,0);assert.equal(pan.offsetX,0.5);assert.equal(pan.offsetY,0.25);
  const fit=new PdfPanPosition(0.5,0.5,800,1000,2700,1600);assert.equal(fit.move(500,500),false);assert.equal(fit.hasMoved,false);
  assert.equal(new PdfPanPosition(0,0,NaN,1000,2700,1600).isValid(),false);
});

test('book panning has one owner, coalesces fast input and redraws sharply only at release',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,2);f.driver.setZoom(3);
  f.state.onScroll({offsetX:0.5,offsetY:0.25,pdfWidth:5000,pdfHeight:3000,viewWidth:2700,viewHeight:1600});f.driver.beginPan();
  for(let i=1;i<=100;i++)f.driver.movePan(-i*5,0);
  assert.equal(f.state.offsets.length,0);await new Promise(r=>setTimeout(r,20));assert.equal(f.state.offsets.length,1);
  assert.equal(f.state.offset.refresh,false);assert.ok(Math.abs(f.state.offset.x-(0.5+500/2300))<1e-10);
  f.state.onScroll({offsetX:0.1,offsetY:0.2,pdfWidth:5000,pdfHeight:3000,viewWidth:2700,viewHeight:1600});
  f.driver.movePan(-600,-140);f.driver.finishPan();const writes=f.state.offsets.length;
  assert.ok(Math.abs(f.state.offset.x-(0.5+600/2300))<1e-10);assert.ok(Math.abs(f.state.offset.y-0.35)<1e-10);
  assert.equal(f.state.offset.refresh,true);assert.deepEqual(f.state.drags.at(-1),[false,false]);assert.equal(f.state.zoom,3);
  await new Promise(r=>setTimeout(r,20));assert.equal(f.state.offsets.length,writes);
  // A programmatic offset does not have to produce another SDK scroll callback.
  f.driver.beginPan();f.driver.movePan(-230,0);f.driver.finishPan();
  assert.ok(Math.abs(f.state.offset.x-(0.5+600/2300+0.1))<1e-10);f.driver.close();
});

test('a viewport reported before its scale callback remains available to start manual panning',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,2);
  f.state.zoom=3;
  f.state.onScroll({offsetX:0.5,offsetY:0.25,pdfWidth:5000,pdfHeight:3000,viewWidth:2700,viewHeight:1600});
  f.state.onZoom(3);f.driver.beginPan();f.driver.movePan(-460,-280);f.driver.finishPan();
  assert.ok(Math.abs(f.state.offset.x-0.7)<1e-10);assert.ok(Math.abs(f.state.offset.y-0.45)<1e-10);f.driver.close();
});

test('pending pan frames are cancelled by pinch, closing and layout changes and taps do not reset the viewport',async()=>{
  for(const action of ['pinch','close','layout']){
    const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,2);f.driver.setZoom(3);
    const scroll={offsetX:0.5,offsetY:0.25,pdfWidth:5000,pdfHeight:3000,viewWidth:2700,viewHeight:1600};
    f.state.onScroll(scroll);f.driver.beginPan();f.driver.finishPan();assert.equal(f.state.offsets.length,0);
    f.driver.beginPan();f.driver.movePan(-300,0);
    if(action==='pinch')f.state.onZoom(4);else if(action==='close')f.driver.close();else f.driver.setColumns(1);
    await new Promise(r=>setTimeout(r,20));assert.equal(f.state.offsets.length,0);f.driver.close();
  }
});

test('native page transitions defer navigation until the outgoing page is hidden and cancel on close',async()=>{
  const f=nativePdf(),commits=[],presented=[];await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,2);
  f.driver.bindPageTransition((direction,commit)=>commits.push({direction,commit}),()=>presented.push(true));
  const pending=f.driver.goToPage(2);assert.equal(f.state.page,0);assert.equal(commits[0].direction,1);
  commits[0].commit();assert.equal(await pending,true);assert.equal(f.state.page,2);assert.equal(presented.length,1);
  const canceled=f.driver.goToPage(4);f.driver.close();assert.equal(await canceled,false);commits[1].commit();assert.equal(f.state.page,2);
});

test('deferred native navigation failures reject safely and never update reading position',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);
  let commit;f.driver.bindPageTransition((_direction,change)=>{commit=change;},()=>{});
  const pending=f.driver.goToPage(1);f.state.failNavigation=true;
  const rejected=assert.rejects(pending,error=>{assert.doesNotMatch(error.message,/private/);return error.code==='PDF_NAVIGATION';});
  commit();await rejected;assert.equal(f.state.page,0);
});

// Execute the actual component event methods with UI dependencies substituted; this is not ArkUI mounting.
function componentMethods(relative,names,globals={}) {
  const source=fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8').replace('struct ','class ');
  const parsed=ts.createSourceFile('component-methods.ts',source,ts.ScriptTarget.Latest,true);
  const owner=parsed.statements.find(node=>ts.isClassDeclaration(node));
  const methods=names.map(name=>{
    const method=owner.members.find(node=>node.name?.getText(parsed)===name);assert.ok(method,`${name} missing`);return method.getText(parsed);
  });
  const script=ts.transpileModule(`class Subject {${methods.join('\n')}}\nSubject`,{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  return vm.runInNewContext(script,globals);
}

test('continuous PDF touch events keep enhancement idle and release single-finger ownership for native pinch',()=>{
  const TouchType={Down:0,Up:1,Move:2,Cancel:3};
  const Subject=componentMethods('platform/reader/HarmonyPdfView.ets',['observeTouch','cancelGesture'],{PdfViewMode,PdfClarityMode,TouchType});
  const subject=new Subject();subject.viewMode=PdfViewMode.Pdf;subject.clarity=PdfClarityMode.Standard;
  let writes=0,cancelled=0,recognizerCalls=0;
  Object.defineProperty(subject,'claritySuspended',{set(){writes++;}});
  subject.reader={cancelPan(){cancelled++;}};subject.edgeGesture={cancelTouch(){cancelled++;}};
  const enabled=[];subject.panRecognizer={setEnabled(value){recognizerCalls++;enabled.push(value);}};
  subject.observeTouch({type:TouchType.Down,touches:[{}]});
  for(let i=0;i<100;i++)subject.observeTouch({type:TouchType.Move,touches:[{}]});
  assert.equal(writes,0);assert.equal(cancelled,0);assert.deepEqual(enabled,[true]);
  subject.observeTouch({type:TouchType.Down,touches:[{},{}]});
  assert.equal(writes,0);assert.equal(cancelled,2);assert.deepEqual(enabled,[true,false]);
  subject.viewMode=PdfViewMode.Book;subject.clarity=PdfClarityMode.Off;
  subject.observeTouch({type:TouchType.Down,touches:[{}]});assert.equal(writes,0);assert.equal(recognizerCalls,3);
  subject.clarity=PdfClarityMode.Standard;
  subject.observeTouch({type:TouchType.Move,touches:[{},{}]});assert.equal(writes,1);assert.equal(cancelled,4);
});

test('continuous PDF pan routes both axes without invoking book edge turns',()=>{
  const Subject=componentMethods('platform/reader/HarmonyPdfView.ets',['startPan','updatePan','endPan'],{PdfViewMode});
  const subject=new Subject(),moves=[];subject.viewMode=PdfViewMode.Pdf;subject.phase=0;subject.touchCount=1;
  let starts=0,ends=0;subject.reader={beginPan(){starts++;},movePan(x,y){moves.push([x,y]);},finishPan(){ends++;}};
  subject.getUIContext=()=>({vp2px:value=>value*2});
  subject.edgeGesture=new Proxy({},{get(){throw new Error('Continuous PDF must not run book edge navigation');}});
  subject.onTurn=()=>{throw new Error('Continuous PDF must scroll without book turns');};
  subject.startPan({offsetX:10,offsetY:-20});subject.updatePan({offsetX:15,offsetY:-25});subject.endPan({offsetX:20,offsetY:-30});
  assert.equal(starts,1);assert.equal(ends,1);assert.equal(subject.panIntercepted,false);
  assert.deepEqual(moves,[[20,-40],[30,-50],[40,-60]]);
});

test('PDF single-finger gesture has one recognizer and preserves unrelated gestures when reapplied',()=>{
  const source=fs.readFileSync('entry/src/main/ets/platform/reader/PdfPanGestureModifier.ets','utf8');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  let constructed=0;const module={exports:{}};
  class Pan {
    constructor(){constructed++;}
    tag(value){this.name=value;return this;}
    onActionStart(callback){this.start=callback;return this;}
    onActionUpdate(callback){this.update=callback;return this;}
    onActionEnd(callback){this.end=callback;return this;}
    onActionCancel(callback){this.cancel=callback;return this;}
  }
  vm.runInNewContext(js,{module,exports:module.exports,PanGestureHandler:Pan,PanDirection:{All:0},GesturePriority:{PRIORITY:1},GestureMask:{Normal:0}});
  const Modifier=module.exports.PdfPanGestureModifier,handlers=new Map([['unrelated',{}]]),calls=[];
  const event={removeGestureByTag:tag=>handlers.delete(tag),addGesture:handler=>handlers.set(handler.name,handler)};
  const modifier=()=>new Modifier(e=>calls.push(['start',e]),e=>calls.push(['move',e]),e=>calls.push(['end',e]),()=>calls.push(['cancel']));
  modifier().applyGesture(event);const pan=handlers.get('pdf-page-pan'),move={offsetX:0,offsetY:100};
  pan.start(move);pan.update(move);pan.end(move);pan.cancel();assert.equal(calls.length,4);
  modifier().applyGesture(event);modifier().applyGesture(event);assert.equal(handlers.has('unrelated'),true);
  assert.equal(handlers.size,2);assert.equal(constructed,3);
});

test('closing drains pages accepted during pending saves and seals callbacks before returning success',async()=>{
  const f=await fixture(),first=deferred(),last=deferred(),save=f.shelf.saveReadingRecord.bind(f.shelf);
  f.shelf.saveReadingRecord=async record=>{await(record.locator==='pdf:v1:2:10'?first.promise:last.promise);await save(record);};
  f.driver.page(2);await turn();
  let completed=false;const closing=f.reader.prepareToClose().then(result=>{completed=true;return result;});
  f.driver.page(3);first.resolve();await turn();assert.equal(completed,false);
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:2:10');
  last.resolve();assert.equal(await closing,true);
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:3:10');
  f.driver.page(8);assert.equal(f.reader.pageIndex,3);assert.equal(await f.reader.goToPage(9),false);
  f.reader.dispose();await f.reader.flush();
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:3:10');
});

for(const choice of ['continue','return'])test(`last accepted page save failure reaches the close choice and supports ${choice}`,async()=>{
  const f=await fixture(),first=deferred(),last=deferred(),save=f.shelf.saveReadingRecord.bind(f.shelf);
  f.shelf.saveReadingRecord=async record=>{await(record.locator==='pdf:v1:2:10'?first.promise:last.promise);await save(record);};
  const Subject=componentMethods('pages/Index.ets',['closeReader','finishCloseReader']);
  const subject=new Subject();subject.readerViewModel=f.reader;subject.readerOpenVersion=0;
  subject.epubVisible=false;subject.epubViewModel={dispose(){}};
  subject.readerClosing=false;subject.readerVisible=true;subject.bookshelfViewModel={load(){}};subject.readingTimeViewModel={load(){}};
  let alert;subject.getUIContext=()=>({showAlertDialog:value=>{alert=value;}});
  f.driver.page(2);await turn();const closing=subject.closeReader();f.driver.page(3);
  first.resolve();await turn();assert.equal(alert,undefined);assert.equal(subject.readerVisible,true);
  last.reject(new Error('synthetic final write failure'));await closing;
  assert.ok(alert);assert.equal(subject.readerVisible,true);assert.equal(f.reader.saveFailed,true);
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:2:10');
  if(choice==='continue') {
    alert.primaryButton.action();assert.equal(subject.readerClosing,false);
    f.shelf.saveReadingRecord=save;f.driver.page(4);assert.equal(await f.reader.flush(),true);
    assert.equal(f.reader.pageIndex,4);await subject.closeReader();assert.equal(subject.readerVisible,false);
  } else {
    alert.secondaryButton.action();assert.equal(subject.readerVisible,false);
    await f.reader.flush();assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:2:10');
  }
});

test('an old close cannot seal callbacks or report success after another book opens',async()=>{
  const f=await fixture(),gate=deferred(),save=f.shelf.saveReadingRecord.bind(f.shelf),next=book('new-reader');await f.shelf.addBook(next);
  f.shelf.saveReadingRecord=async record=>{await gate.promise;await save(record);};
  f.driver.page(3);await turn();const closing=f.reader.prepareToClose(),opening=f.reader.open(next);
  gate.resolve();assert.equal(await closing,false);assert.equal(await opening,true);
  const driver=viewer();await f.reader.attach(driver);driver.page(5);await f.reader.flush();assert.equal(f.reader.pageIndex,5);
  f.reader.dispose();
});

for(const unrelated of [false,true])test(`return to a saved page clears obsolete save failure and preserves other messages: ${unrelated}`,async()=>{
  const f=await fixture(),save=f.shelf.saveReadingRecord.bind(f.shelf);
  f.shelf.saveReadingRecord=async()=>{throw new Error('disk');};f.driver.page(7);await turn();assert.equal(await f.reader.flush(),false);
  f.shelf.saveReadingRecord=save;
  if(unrelated)await f.reader.goToPage(999);
  const message=f.reader.message;f.driver.page(0);
  assert.equal(await f.reader.flush(),true);assert.equal(f.reader.saveFailed,false);
  assert.equal(f.reader.message,unrelated?message:'');
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:0:10');
});

test('edge reversal does not count as an outward pull, while extra outward motion turns in both directions',()=>{
  for(const direction of [-1,1]) {
    const g=new PdfEdgeGesture();g.start(false,false);g.update(-direction*200,0,true);g.update(-direction*140,0,true);
    assert.equal(g.finish(true),0);
    g.start(false,false);g.update(-direction*200,0,true);g.update(-direction*260,0,true);assert.equal(g.finish(true),direction);
  }
});

test('zoomed manual panning cannot turn a page when an overshoot is pulled back inward',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(3);
  f.state.onScroll({offsetX:0.5,offsetY:0,pdfWidth:1000,pdfHeight:2000,viewWidth:800,viewHeight:1000});
  const g=new PdfEdgeGesture();f.driver.beginPan();g.touchStart(0,0,0,1,f.driver.canTurnAtEdge(-1),f.driver.canTurnAtEdge(1));
  for(const x of [-200,-140]){f.driver.movePan(x,0);g.touchMove(0,x,0,1,f.driver.canTurnAtEdge(-1),f.driver.canTurnAtEdge(1));}
  assert.equal(g.touchFinish(0,-140,0,f.driver.canTurnAtEdge(-1),f.driver.canTurnAtEdge(1)),0);f.driver.close();
});

test('zooming out rebases both pan axes without a scroll callback and retains vertical pan when width fits',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(3);
  f.state.onScroll({offsetX:0.5,offsetY:0.5,pdfWidth:3165,pdfHeight:6000,viewWidth:1736,viewHeight:1800});
  f.driver.setZoom(1.25);const reads=f.state.zoomReads;
  f.driver.beginPan();assert.equal(f.driver.canTurnAtEdge(-1),true);assert.equal(f.driver.canTurnAtEdge(1),true);
  f.driver.movePan(-100,-70);f.driver.finishPan();assert.equal(f.state.offset.x,0);assert.ok(Math.abs(f.state.offset.y-0.6)<1e-10);
  assert.equal(f.state.zoomReads,reads);assert.equal(f.state.zoom,1.25);
  f.driver.beginPan();f.driver.movePan(0,70);f.driver.finishPan();assert.ok(Math.abs(f.state.offset.y-0.5)<1e-10);f.driver.close();
});

test('zooming in without scroll updates scales pan geometry and SDK parameter reuse cannot mutate the cache',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(2);
  const scroll={offsetX:0.5,offsetY:0.25,pdfWidth:3000,pdfHeight:4000,viewWidth:1000,viewHeight:1200};f.state.onScroll(scroll);
  scroll.pdfWidth=9000;scroll.offsetX=0; // SDK owns this object; mutations without a callback are not new state.
  f.driver.setZoom(3);const reads=f.state.zoomReads;f.driver.beginPan();f.driver.movePan(-350,-480);f.driver.finishPan();
  assert.ok(Math.abs(f.state.offset.x-0.6)<1e-10);assert.ok(Math.abs(f.state.offset.y-0.35)<1e-10);assert.equal(f.state.zoomReads,reads);f.driver.close();
});

test('clarity geometry follows same-page zoom before any scroll or pan and never reuses another page snapshot',async()=>{
  const f=nativePdf(),seen=[];f.driver.bindViewport(viewport=>seen.push(viewport));
  await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(2);
  f.state.onScroll({offsetX:0.5,offsetY:0.5,pdfWidth:2000,pdfHeight:3000,viewWidth:1000,viewHeight:1200});
  assert.equal(f.driver.clarityViewport().isValid(),true);
  const reads=f.state.zoomReads;
  f.driver.setZoom(3);assert.equal(f.driver.clarityViewport().isValid(),true);
  assert.equal(seen.at(-1).pdfWidth,3000);assert.equal(seen.at(-1).pdfHeight,4500);
  assert.equal(f.state.zoomReads,reads);
  f.driver.beginPan();f.driver.movePan(-200,0);f.driver.finishPan();
  const restored=f.driver.clarityViewport();assert.equal(restored.pdfWidth,3000);assert.equal(restored.pdfHeight,4500);
  assert.ok(Math.abs(restored.offsetX-0.6)<1e-10);assert.equal(restored.isValid(),true);
  await f.driver.goToPage(1);assert.equal(f.driver.clarityViewport().isValid(),false);
  f.driver.setZoom(4);assert.equal(f.driver.clarityViewport().isValid(),false);
  f.driver.beginPan();f.driver.movePan(-100,0);f.driver.finishPan();assert.equal(f.driver.clarityViewport().isValid(),false);
  f.driver.close();const count=seen.length;f.state.onScroll({});assert.equal(seen.length,count);
});

test('native pinch callbacks update enhanced geometry in both directions and do not double-scale an earlier viewport',async()=>{
  const f=nativePdf(),seen=[];f.driver.bindViewport(viewport=>seen.push(viewport));
  await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,2);
  f.state.onScroll({offsetX:0.25,offsetY:0.5,pdfWidth:1000,pdfHeight:800,viewWidth:1000,viewHeight:800});
  const reads=f.state.zoomReads;
  for(const zoom of [1.2,1.8,2.5,1.5,0.75]){
    f.state.zoom=zoom;f.state.onZoom(zoom);
    assert.equal(seen.at(-1).pdfWidth,1000*zoom);assert.equal(seen.at(-1).pdfHeight,800*zoom);
    assert.equal(seen.at(-1).offsetX,0.25);assert.equal(f.state.zoomReads,reads);
  }
  f.state.zoom=2;
  f.state.onScroll({offsetX:0.5,offsetY:0.6,pdfWidth:2000,pdfHeight:1600,viewWidth:1000,viewHeight:800});
  f.state.onZoom(2);
  assert.equal(seen.at(-1).pdfWidth,2000);assert.equal(seen.at(-1).pdfHeight,1600);
  f.driver.close();
});
test('clarity viewport retains the native scale below page-fit zoom when no fresh scroll geometry is reported',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);
  const initial=f.state.zoom;f.driver.setZoom(initial*0.5);
  const viewport=f.driver.clarityViewport();assert.equal(viewport.isValid(),false);
  assert.equal(viewport.fitted,true);assert.equal(viewport.fitScale,0.5);f.driver.close();
});
test('enhanced pages receive coalesced pan offsets before pointer release without polling the controller',async()=>{
  const f=nativePdf();await f.driver.open(book().localFile,0,()=>{},()=>{},PdfViewMode.Book,1);f.driver.setZoom(3);
  f.state.onScroll({offsetX:0.5,offsetY:0.5,pdfWidth:2000,pdfHeight:3000,viewWidth:1000,viewHeight:1200});
  const seen=[];f.driver.bindViewport(viewport=>seen.push(viewport));const reads=f.state.zoomReads;
  f.driver.beginPan();f.driver.movePan(-100,-90);await new Promise(resolve=>setTimeout(resolve,20));
  assert.ok(seen.length>0);assert.ok(Math.abs(seen.at(-1).offsetX-0.6)<1e-10);
  assert.ok(Math.abs(seen.at(-1).offsetY-0.55)<1e-10);assert.equal(f.state.zoomReads,reads);
  f.driver.finishPan();f.driver.close();
});

async function nativeReaderFixture() {
  const selected=book(),shelf=new MemoryBookshelfRepository([selected]),settings=new MemoryReaderSettings();await settings.saveViewMode(PdfViewMode.Book);
  const f=nativePdf(),reader=new ReaderViewModel(shelf,files,settings);await reader.open(selected);await reader.attach(f.driver);await reader.flush();
  return {...f,reader,shelf,selected};
}

test('rotation cancels the pending jump distinctly and a later committed jump still succeeds',async()=>{
  const f=await nativeReaderFixture(),commits=[];f.reader.updateViewport(800,1200);
  f.driver.bindPageTransition((_direction,commit)=>commits.push(commit),()=>{});
  const pending=f.reader.goToPage(8);f.reader.updateViewport(1200,800);assert.equal(await pending,false);
  commits[0]();assert.equal(f.state.page,0);assert.equal(f.reader.pageIndex,0);
  const next=f.reader.goToPage(4);commits[1]();assert.equal(await next,true);await f.reader.flush();assert.equal(f.reader.pageIndex,3);f.reader.dispose();
});

test('offset failure after a successful bookmark jump keeps navigation successful and closes the dialog',async()=>{
  const f=await nativeReaderFixture();f.driver.setZoom(2);await f.reader.bookmarks.open(f.selected.id,0,10);
  const item=await f.shelf.savePageBookmark(f.selected.id,7,'Target');
  const Subject=componentMethods('features/reader/ReaderBookmarksDialog.ets',['jump']);
  const subject=new Subject();subject.reader=f.reader;subject.viewModel=f.reader.bookmarks;let closed=false;subject.onClose=()=>{closed=true;};
  f.state.failOffset=true;await subject.jump(item);await f.reader.flush();
  assert.equal(closed,true);assert.equal(f.reader.pageIndex,7);assert.equal(subject.viewModel.message,'');
  assert.equal((await f.shelf.getReadingRecord(f.selected.id)).locator,'pdf:v1:7:10');
  f.state.failOffset=false;f.state.onScroll({offsetX:0.5,offsetY:0,pdfWidth:3000,pdfHeight:4000,viewWidth:1000,viewHeight:1200});
  f.driver.beginPan();f.driver.movePan(-200,0);f.driver.finishPan();assert.equal(f.state.offset.x,0.6);f.reader.dispose();
});

test('invalid bookmark editing preserves a dirty draft before confirmation, while valid editing still confirms',async()=>{
  const f=await fixture(),marks=f.reader.bookmarks;
  const invalid=await f.shelf.savePageBookmark(f.selected.id,99,'Old note'),valid=await f.shelf.savePageBookmark(f.selected.id,2,'Existing');
  await marks.open(f.selected.id,0,10);marks.draft='Unsaved';
  const Subject=componentMethods('features/reader/ReaderBookmarksDialog.ets',['afterDiscard','edit']);
  const subject=new Subject();subject.viewModel=marks;subject.jumping=false;let alert;
  subject.getUIContext=()=>({showAlertDialog:value=>{alert=value;}});
  subject.edit(invalid);assert.equal(alert,undefined);assert.equal(marks.draft,'Unsaved');assert.equal(marks.editorPageIndex,0);
  assert.equal((await f.shelf.listPageBookmarks(f.selected.id))[1].note,'Old note');
  subject.edit(valid);assert.ok(alert);alert.primaryButton.action();assert.equal(marks.draft,'Unsaved');
  alert.secondaryButton.action();assert.equal(marks.editorPageIndex,2);assert.equal(marks.draft,'Existing');
});

for(const resize of [false,true])test(`bookmark close replays both viewport dimensions and preserves zoom for unchanged columns: ${resize}`,async()=>{
  const f=await nativeReaderFixture();f.reader.updateViewport(resize?1200:800,1100);f.driver.setZoom(3);
  const Subject=componentMethods('features/reader/ReaderPage.ets',['closeBookmarks']);
  const subject=new Subject();subject.viewModel=f.reader;subject.bookmarksController={close(){}};
  subject.viewportWidth=resize?1200:800;subject.viewportHeight=600;subject.closeBookmarks();
  assert.equal(f.reader.bookColumns,resize?2:1);if(!resize)assert.equal(f.reader.zoom,3);
  f.reader.dispose();
});
