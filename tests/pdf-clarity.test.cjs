const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
global.Observed = target => target;
const output = path.resolve('.local/ci/logic/dist');
const load = file => require(path.join(output, file));
const { PdfClarityMode: Mode, PdfClaritySize: Size, PdfClarityImage: Frame, PdfClarityViewport: Viewport } = load('domain/model/PdfClarity.js');
const { PdfUnsharpMask: Usm } = require('./reference/pdf-unsharp-mask.cjs');
const { PdfScanEnhancer: Scan } = require('./reference/pdf-scan-enhancer.cjs');
const { PdfClaritySession: Session } = load('data/local/PdfClaritySession.js');
const { MemoryReaderSettings } = load('data/local/MemoryReaderSettings.js');
const { ReaderViewModel } = load('features/reader/ReaderViewModel.js');
const { MemoryBookshelfRepository } = load('data/local/MemoryBookshelfRepository.js');
const { Book, BookFormat } = load('domain/model/Book.js');
const { LocalBookFile } = load('domain/model/LocalBookFile.js');
const { PdfDocumentState, PdfViewMode } = load('domain/service/PdfReader.js');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function native(relative, sdk, globals = {}, rewrite = source => source) {
  const js = ts.transpileModule(rewrite(fs.readFileSync(path.join('entry/src/main/ets', relative), 'utf8')), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports, Concurrent: fn => fn, ...globals,
    require: name => sdk[name] ?? require(path.resolve(output, path.dirname(relative), name)) });
  return module.exports;
}
function reference(input, width, height, amount, radius = 1, maxChange = 255) {
  // Independent convolution against an immutable source, including clamped borders.
  const result = input.slice(), kernel = radius === 1 ? [1, 2, 1] : radius === 2 ? [1, 4, 6, 4, 1] : [1, 6, 15, 20, 15, 6, 1];
  const divisor = kernel.reduce((sum, value) => sum + value, 0) ** 2;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    if (input[at + 3] !== 255) continue;
    for (let channel = 0; channel < 3; channel++) {
      let blur = 0;
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        const sample = (Math.max(0, Math.min(height - 1, y + dy)) * width + Math.max(0, Math.min(width - 1, x + dx))) * 4;
        blur += input[sample + channel] * kernel[dy + radius] * kernel[dx + radius] / divisor;
      }
      const diff = input[at + channel] - blur;
      const delta = Math.max(-maxChange, Math.min(maxChange, amount * diff));
      if (Math.abs(diff) >= 2) result[at + channel] = Math.max(0, Math.min(255, Math.round(input[at + channel] + delta)));
    }
  }
  return result;
}

test('bounded in-place USM matches immutable convolution for single-pixel, narrow and multichannel pages', () => {
  for (const [width, height] of [[1, 1], [1, 7], [8, 1], [2, 2], [13, 9]]) for (const amount of [0, 0.65, 1, 1.5]) {
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, index) => index % 4 === 3 ? 255 : (index * 83 + 47) % 256);
    const expected = reference(pixels, width, height, amount);
    Usm.apply(pixels, width, height, amount); assert.deepEqual(pixels, expected);
  }
});
test('USM preserves flat tones, alpha and nearly uniform noise while increasing text-edge contrast', () => {
  const pixels = Uint8Array.from([128, 80, 0, 255, 129, 80, 0, 255, 128, 80, 0, 255]);
  const unchanged = pixels.slice(); Usm.apply(pixels, 3, 1, 1); assert.deepEqual(pixels, unchanged);
  const edge = Uint8Array.from([150, 120, 90, 255, 100, 80, 60, 255, 150, 120, 90, 255]);
  Usm.apply(edge, 3, 1, 1); assert.ok(edge[4] < 100); assert.ok(edge[0] > 150);
  for (const alpha of [0, 128, 254]) {
    const translucent = Uint8Array.from([20, 40, 60, alpha, 200, 180, 160, alpha]);
    const before = translucent.slice(); Usm.apply(translucent, 2, 1, 1); assert.deepEqual(translucent, before);
  }
});
test('USM rejects invalid buffers, unbounded dimensions and unsupported strengths before processing', () => {
  for (const [width, height, amount] of [[0, 1, 1], [1.5, 1, 1], [3073, 1, 1], [3072, 3072, 1], [1, 1, NaN], [1, 1, -1], [1, 1, 2]]) {
    assert.throws(() => Usm.apply(new Uint8Array(4), width, height, amount));
  }
  assert.throws(() => Usm.apply(new Uint8Array(5), 1, 1, 1));
  for (const radius of [0, 1.5, 4, NaN]) assert.throws(() => Usm.apply(new Uint8Array(4), 1, 1, 1, radius));
  for (const limit of [-1, Infinity, 256]) assert.throws(() => Usm.apply(new Uint8Array(4), 1, 1, 1, 1, limit));
});
test('wider USM kernels match independent convolution at short-image boundaries and cap halo changes', () => {
  for (const [width, height] of [[1, 1], [1, 9], [8, 1], [2, 2], [3, 4], [15, 13]]) for (const radius of [2, 3]) {
    const input = Uint8Array.from({ length: width * height * 4 }, (_, index) => index % 4 === 3 ? 255 : (index * 67 + 23) % 256);
    const actual = input.slice(), expected = reference(input, width, height, 1.5, radius, 24);
    Usm.apply(actual, width, height, 1.5, radius, 24); assert.deepEqual(actual, expected);
    for (let index = 0; index < input.length; index++) assert.ok(Math.abs(actual[index] - input[index]) <= 24);
  }
});
test('monochrome fast path remains pixel-identical to independent RGB convolution including transparent borders', () => {
  for (const [width, height] of [[1, 1], [1, 9], [9, 1], [2, 3], [17, 19]]) for (const radius of [1, 2, 3]) {
    const pixels = new Uint8Array(width * height * 4);
    for (let index = 0; index < width * height; index++) {
      const value = (index * 47 + 29) % 256; pixels.set([value, value, value, index % 5 === 0 ? 128 : 255], index * 4);
    }
    const expected = reference(pixels, width, height, 1.5, radius, 24);
    Usm.apply(pixels, width, height, 1.5, radius, 24); assert.deepEqual(pixels, expected);
  }
});
test('cooperative cancellation stops filtering before later rows and rejects an already cancelled scan before mutation', () => {
  const width = 64, height = 160, pixels = Uint8Array.from({ length: width * height * 4 }, (_, index) =>
    index % 4 === 3 ? 255 : Math.floor(index / 4) % 3 * 75 + 30);
  const original = pixels.slice(); let polls = 0;
  assert.throws(() => Usm.apply(pixels, width, height, 1.5, 3, 24, () => ++polls > 5), /cancelled/);
  assert.deepEqual(pixels.slice((height - 16) * width * 4), original.slice((height - 16) * width * 4));
  const sample = scanSample(), before = sample.pixels.slice();
  assert.throws(() => Scan.apply(sample.pixels, sample.width, sample.height, Mode.Standard, () => true), /cancelled/);
  assert.deepEqual(sample.pixels, before);
});

function scanSample(paper = 235, ink = 156) {
  const width = 128, height = 96, pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = x >= 24 && x < 56 && y >= 24 && y < 72;
    const distance = inside ? Math.min(x - 24, 55 - x, y - 24, 71 - y) : 0;
    const value = inside ? Math.round(paper - (paper - ink) * Math.min(1, (distance + 1) / 4)) : paper;
    const index = (y * width + x) * 4;
    pixels[index] = value; pixels[index + 1] = value; pixels[index + 2] = value; pixels[index + 3] = 255;
  }
  return { pixels, width, height, paperAt: 0, inkAt: (45 * width + 40) * 4 };
}
test('standard scan enhancement increases pale-text contrast beyond the original subtle USM and the light preset', () => {
  const sample = scanSample(), original = sample.pixels, old = original.slice(), light = original.slice(), standard = original.slice();
  Usm.apply(old, sample.width, sample.height, 1);
  Scan.apply(light, sample.width, sample.height, Mode.Light); Scan.apply(standard, sample.width, sample.height, Mode.Standard);
  const contrast = pixels => pixels[sample.paperAt] - pixels[sample.inkAt];
  assert.equal(contrast(old), contrast(original));
  assert.ok(contrast(standard) >= contrast(old) * 1.6);
  assert.ok(contrast(standard) > contrast(light)); assert.ok(standard[sample.inkAt] <= original[sample.inkAt] - 30);
  for (let index = 3; index < original.length; index += 4) assert.equal(standard[index], original[index]);
});
test('contrast estimation ignores sparse dark outliers and preserves bright paper with existing black ink', () => {
  const first = scanSample(), second = scanSample(); second.pixels.set([0, 0, 0, 255], second.width * 4);
  Scan.apply(first.pixels, first.width, first.height, Mode.Standard); Scan.apply(second.pixels, second.width, second.height, Mode.Standard);
  assert.equal(first.pixels[first.inkAt], second.pixels[second.inkAt]);
  const highContrast = scanSample(255, 0); Scan.apply(highContrast.pixels, highContrast.width, highContrast.height, Mode.Standard);
  assert.equal(highContrast.pixels[highContrast.inkAt], 0); assert.equal(highContrast.pixels[0], 255);
});
test('uniform, dark and saturated-color page interiors are not forced through paper whitening', () => {
  const dark = scanSample(30, 180); Scan.apply(dark.pixels, dark.width, dark.height, Mode.Standard);
  assert.equal(dark.pixels[0], 30); assert.equal(dark.pixels[dark.inkAt], 180);
  for (const color of [[128, 128, 128, 255], [210, 80, 30, 255], [180, 180, 180, 128]]) {
    const pixels = Uint8Array.from({ length: 32 * 32 * 4 }, (_, index) => color[index % 4]), original = pixels.slice();
    Scan.apply(pixels, 32, 32, Mode.Standard); assert.deepEqual(pixels, original);
  }
  const colored = scanSample();
  for (let y = 40; y < 56; y++) for (let x = 72; x < 88; x++) colored.pixels.set([210, 80, 30, 255], (y * colored.width + x) * 4);
  Scan.apply(colored.pixels, colored.width, colored.height, Mode.Standard);
  assert.deepEqual([...colored.pixels.slice((48 * colored.width + 80) * 4, (48 * colored.width + 80) * 4 + 4)], [210, 80, 30, 255]);
});
test('scan enhancement is channel-order independent and disabled or invalid modes cannot alter input', () => {
  const first = scanSample(), second = scanSample();
  first.pixels.set([235, 220, 225, 255], 0); second.pixels.set([225, 220, 235, 255], 0);
  Scan.apply(first.pixels, first.width, first.height, Mode.Standard); Scan.apply(second.pixels, second.width, second.height, Mode.Standard);
  for (let index = 0; index < first.pixels.length; index += 4) {
    assert.equal(first.pixels[index], second.pixels[index + 2]); assert.equal(first.pixels[index + 2], second.pixels[index]);
    assert.equal(first.pixels[index + 1], second.pixels[index + 1]);
  }
  const sample = scanSample(), original = sample.pixels.slice(); Scan.apply(sample.pixels, sample.width, sample.height, Mode.Off);
  assert.deepEqual(sample.pixels, original); assert.throws(() => Scan.apply(sample.pixels, sample.width, sample.height, 'invalid'));
  assert.throws(() => Scan.apply(sample.pixels, 3, 3, Mode.Standard)); assert.deepEqual(sample.pixels, original);
});
test('raster sizes preserve aspect ratio within one pixel and cap both area and longest side', () => {
  for (const [pw, ph, tw, th] of [[600, 800, 2000, 3000], [800, 600, 9000, 9000], [1, 10000, 6000, 9000], [800, 600, 80, 60]]) {
    const size = new Size(pw, ph, tw, th);
    assert.ok(size.width * size.height <= Size.MAX_PIXELS); assert.ok(Math.max(size.width, size.height) <= Size.MAX_SIDE);
    assert.ok(size.width <= tw && size.height <= th); assert.ok(Math.abs(size.width - size.height * pw / ph) <= 1 + pw / ph);
  }
  for (const value of [0, -1, Infinity, NaN]) assert.throws(() => new Size(600, 800, value, 800));
});
const frame = (text = 'AAAA', bytes = 600 * 800 * 4) => new Frame(`bitmap:${text}`, 600, 800, 600, 800, bytes);
test('a stale enhancement cannot enter the cache after page change, mode change or close', async () => {
  const session = new Session(), gate = deferred(), version = session.invalidate();
  const pending = session.load(version, 'old', () => gate.promise);
  session.clear(); gate.resolve(frame()); assert.equal(await pending, undefined); assert.equal(session.cachedCount, 0);
  let calls = 0;
  assert.equal(await session.load(version, 'old', async () => { calls++; return frame(); }), undefined); assert.equal(calls, 0);
});
test('page cache uses four-page LRU and a bitmap-memory limit and can retry failed renders', async () => {
  const session = new Session(), version = session.invalidate(); let renders = 0;
  const render = async () => { renders++; return frame(); };
  await session.load(version, 'a', render); await session.load(version, 'b', render); await session.load(version, 'a', render);
  await session.load(version, 'c', render); await session.load(version, 'd', render); await session.load(version, 'e', render);
  assert.equal(renders, 5); assert.equal(session.cachedCount, 4);
  await session.load(version, 'b', render); assert.equal(renders, 6);
  const huge = frame('huge', 49 * 1024 * 1024);
  await assert.rejects(session.load(version, 'huge', async () => huge));
  assert.ok(session.cachedBytes <= 48 * 1024 * 1024); assert.equal(session.cachedCount, 4);
  await assert.rejects(session.load(version, 'retry', async () => { throw new Error('render failed'); }));
  assert.ok(await session.load(version, 'retry', render));
  session.clear(); assert.equal(session.cachedBytes, 0);
});
test('concurrent same-key requests share one render and one cache allocation', async () => {
  const session = new Session(), version = session.invalidate(), a = deferred(), b = deferred();
  const first = session.load(version, 'same', () => a.promise), second = session.load(version, 'same', () => b.promise);
  a.resolve(frame('AAAA')); await first; b.resolve(frame('AAAAAAAA')); await second;
  assert.equal(session.cachedCount, 1); assert.equal(session.cachedBytes, frame().byteLength);
});

function nativeSettings() {
  const state = { cache: new Map(), disk: new Map(), fail: false };
  const store = { get: async (key, fallback) => state.cache.get(key) ?? fallback,
    put: async (key, value) => { state.cache.set(key, value); },
    flush: async () => { if (state.fail) throw new Error('/private/preferences'); state.disk = new Map(state.cache); } };
  const { HarmonyReaderSettings } = native('platform/storage/HarmonyReaderSettings.ets', {
    '@kit.ArkData': { preferences: { getPreferences: async () => store } }
  });
  const settings = new HarmonyReaderSettings(); settings.initialize({ getApplicationContext: () => ({}) });
  return { state, settings };
}
test('clarity preferences default off, isolate keys, validate values and roll back after flush failure', async () => {
  const f = nativeSettings(); assert.equal(await f.settings.getPdfClarity(), Mode.Off);
  await f.settings.savePdfClarity(Mode.Light); f.state.fail = true;
  await assert.rejects(f.settings.savePdfClarity(Mode.Standard));
  assert.equal(await f.settings.getPdfClarity(), Mode.Light); assert.equal(f.state.disk.get('pdf_clarity'), Mode.Light);
  f.state.fail = false; await f.settings.savePdfClarity(Mode.Standard); assert.equal(f.state.disk.get('pdf_clarity'), Mode.Standard);
  assert.deepEqual([...f.state.disk.keys()], ['pdf_clarity']);
  await assert.rejects(f.settings.savePdfClarity('unknown')); f.state.cache.set('pdf_clarity', 'future-mode');
  assert.equal(await f.settings.getPdfClarity(), Mode.Off);
});
async function fixture(settings = new MemoryReaderSettings()) {
  const book = new Book('scan', 'Scanned book', '', BookFormat.PDF, '').withLocalFile(new LocalBookFile('/sandbox/scan.pdf', 100, 'PDF'));
  const shelf = new MemoryBookshelfRepository([book]);
  const reader = new ReaderViewModel(shelf, { verify: async () => true }, settings);
  const driver = { open: async () => new PdfDocumentState(10, 3, 2), close() {}, setViewMode: () => 2 };
  await reader.open(book); await reader.attach(driver); await reader.flush();
  return { reader, driver, book, shelf, settings };
}
test('clarity is opt-in in book mode and persists without changing page, zoom, document or progress', async () => {
  const f = await fixture(); assert.equal(f.reader.clarity, Mode.Off);
  await f.reader.changeClarity(Mode.Standard); assert.equal(f.reader.clarity, Mode.Off);
  await f.reader.setViewMode(PdfViewMode.Book); const record = await f.shelf.getReadingRecord(f.book.id);
  await f.reader.changeClarity(Mode.Light); assert.equal(f.reader.clarity, Mode.Light);
  assert.equal(f.reader.pageIndex, 3); assert.equal(f.reader.zoom, 2); assert.equal(await f.shelf.getReadingRecord(f.book.id), record);
  assert.equal(await f.reader.prepareToClose(), true); f.reader.dispose();
  await f.reader.open(f.book); assert.equal(f.reader.clarity, Mode.Light);
});
test('failed preference writes read back committed state, keep errors sanitized and allow retry', async () => {
  const f = await fixture(); await f.reader.setViewMode(PdfViewMode.Book);
  const save = f.settings.savePdfClarity.bind(f.settings);
  f.settings.savePdfClarity = async () => { throw new Error('/private/settings'); };
  await f.reader.changeClarity(Mode.Standard); assert.equal(f.reader.clarity, Mode.Off);
  assert.ok(f.reader.claritySettingsMessage); assert.doesNotMatch(f.reader.claritySettingsMessage, /private/);
  f.settings.savePdfClarity = save; await f.reader.changeClarity(Mode.Standard);
  assert.equal(f.reader.clarity, Mode.Standard); assert.equal(f.reader.claritySettingsMessage, '');
});

for (const previous of [Mode.Off, Mode.Light, Mode.Standard]) {
  test(`unconfirmed clarity write failure keeps enhancement active from ${previous}`, async () => {
    const f = await fixture(); await f.reader.setViewMode(PdfViewMode.Book); await f.reader.changeClarity(previous);
    const selected = previous === Mode.Light ? Mode.Standard : Mode.Light;
    f.settings.savePdfClarity = async () => { throw new Error('/private/write'); };
    f.settings.getPdfClarity = async () => { throw new Error('/private/read'); };
    await f.reader.changeClarity(selected);
    assert.equal(f.reader.clarity, previous === Mode.Off ? selected : previous);
    assert.ok(f.reader.claritySettingsMessage); assert.doesNotMatch(f.reader.claritySettingsMessage, /private/);
    f.reader.dispose();
  });
}

test('explicit clarity Off remains Off when both persistence and recovery fail', async () => {
  const f = await fixture(); await f.reader.setViewMode(PdfViewMode.Book); await f.reader.changeClarity(Mode.Light);
  f.settings.savePdfClarity = async () => { throw new Error('write'); };
  f.settings.getPdfClarity = async () => { throw new Error('read'); };
  await f.reader.changeClarity(Mode.Off);
  assert.equal(f.reader.clarity, Mode.Off); assert.ok(f.reader.claritySettingsMessage); f.reader.dispose();
});

for (const saved of [Mode.Off, Mode.Light, Mode.Standard]) {
  test(`failed clarity write still respects confirmed saved mode ${saved}`, async () => {
    const f = await fixture(); await f.reader.setViewMode(PdfViewMode.Book); await f.reader.changeClarity(Mode.Light);
    f.settings.savePdfClarity = async () => { throw new Error('write'); };
    f.settings.getPdfClarity = async () => saved;
    await f.reader.changeClarity(Mode.Standard);
    assert.equal(f.reader.clarity, saved); assert.ok(f.reader.claritySettingsMessage); f.reader.dispose();
  });
}
test('close drains the clarity setting write and reopening cannot be overwritten by its late failure', async () => {
  const f = await fixture(), gate = deferred(); await f.reader.setViewMode(PdfViewMode.Book);
  f.settings.savePdfClarity = () => gate.promise;
  const writing = f.reader.changeClarity(Mode.Standard); let closed = false;
  const closing = f.reader.prepareToClose().then(value => { closed = true; return value; });
  await turn(); assert.equal(closed, false);
  const opening = f.reader.open(f.book); gate.reject(new Error('old settings failure'));
  await writing; assert.equal(await closing, false); assert.equal(await opening, true);
  assert.equal(f.reader.clarity, Mode.Off); assert.equal(f.reader.claritySettingsMessage, '');
});

function layer(render) {
  const timers = new Map(), calls = [], traces = []; let timerId = 0, viewId = 0;
  const { HarmonyPdfClarityLayer } = native('platform/reader/HarmonyPdfClarityLayer.ets', {
    './HarmonyPdfClarityRenderer': { HarmonyPdfClarityRenderer: class { cancel() {} release() {} async render(...args) {
      calls.push(args); return render ? render(...args) : frame(String(calls.length));
    } } }, './HarmonyPdfClarityBitmaps': { pdfClarityBitmaps: { retain() {}, release() {}, traceId: () => 7 } },
    './HarmonyPdfClarityTrace': { HarmonyPdfClarityTrace: { now: () => 1000, nextView: () => ++viewId,
      view: (...args) => traces.push(args) } },
    '../../shared/theme/ReaderTheme': { ReaderTheme: { SURFACE: 'surface' } }
  }, { Component: target => target, State() {}, Prop() {}, Watch: () => () => {}, StorageProp: () => () => {}, Color: { Transparent: 'transparent' },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; }, clearTimeout(id) { timers.delete(id); }
  }, source => {
    // Exercise lifecycle/placement decisions with SDK boundaries replaced; ArkUI mounting is outside this test.
    source = source.replace('struct HarmonyPdfClarityLayer', 'class HarmonyPdfClarityLayer');
    const parsed = ts.createSourceFile('layer.ts', source, ts.ScriptTarget.Latest, true);
    const component = parsed.statements.find(node => ts.isClassDeclaration(node));
    const build = component.members.find(node => node.name?.getText(parsed) === 'build');
    return source.slice(0, build.getStart(parsed)) + 'build() {}' + source.slice(build.end);
  });
  const component = new HarmonyPdfClarityLayer(); component.fileUri = '/sandbox/scan.pdf'; component.mode = Mode.Light;
  component.pageCount = 5; component.pageIndex = 3; component.columns = 2; component.areaWidth = 1000; component.areaHeight = 800;
  component.viewport = new Viewport(0, 0, 0, 0, 0, 0, true); component.aboutToAppear();
  return { component, calls, traces, async run(delay = 40) {
    for (const [id, timer] of [...timers]) if (timer.delay <= delay) { timers.delete(id); timer.callback(); }
    await turn();
  } };
}
function showsEnhanced(component) {
  const text = fs.readFileSync('entry/src/main/ets/platform/reader/HarmonyPdfClarityLayer.ets', 'utf8')
    .replace('struct HarmonyPdfClarityLayer', 'class HarmonyPdfClarityLayer');
  const parsed = ts.createSourceFile('layer.ts', text, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isClassDeclaration(node));
  const build = declaration.members.find(node => node.name?.getText(parsed) === 'build');
  let predicate;
  function visit(node) { if (predicate) return; if (ts.isIfStatement(node)) predicate = node.expression.getText(parsed); else ts.forEachChild(node, visit); }
  visit(build.body); assert.ok(predicate);
  return vm.runInNewContext(`(function() { return (${predicate}); })`).call(component);
}
test('enhancement layer renders the actual page group and ignores late frames after a view closes', async () => {
  const f = layer(); await f.run(); assert.deepEqual(f.calls.map(args => args[1]), [2, 3]); assert.equal(f.component.frames.length, 2);
  const gate = deferred(), pending = layer(() => gate.promise); await pending.run();
  pending.component.aboutToDisappear(); gate.resolve(frame()); await turn();
  assert.equal(pending.component.frames.length, 0); assert.equal(pending.component.session.cachedCount, 0);
});
test('touch defers new work and unconfirmed first geometry waits; enhancement failures can retry', async () => {
  const f = layer(); f.component.suspended = true; f.component.changed(); await f.run(); assert.equal(f.calls.length, 0);
  f.component.suspended = false; f.component.viewport = new Viewport(); f.component.changed(); await f.run(); assert.equal(f.calls.length, 0);
  let fail = true; const g = layer(async () => { if (fail) throw new Error('render'); return frame(); });
  await g.run(); assert.equal(g.component.failed, true); assert.equal(g.component.frames.length, 0); assert.equal(g.component.working, false);
  fail = false; g.component.mode = Mode.Off; g.component.changed(); g.component.mode = Mode.Light; g.component.changed(); await g.run();
  assert.equal(g.component.failed, false); assert.equal(g.component.frames.length, 2);
});
test('enhancement placement fits the spread or uses normalized native pan offsets without stretching page aspect ratios', async () => {
  const f = layer(); await f.run(); const c = f.component;
  assert.equal(c.displayWidth(), 1000); assert.ok(Math.abs(c.displayHeight() - 2000 / 3) < 1e-8);
  assert.equal(c.pageOffset(true), 0); assert.ok(Math.abs(c.pageOffset(false) - 200 / 3) < 1e-8);
  c.viewport = new Viewport(0.25, 0.75, 2000, 1600, 1000, 800);
  assert.equal(c.displayWidth(), 2000); assert.equal(c.displayHeight(), 1600);
  assert.equal(c.pageOffset(true), -250); assert.equal(c.pageOffset(false), -600);
  c.aboutToDisappear();
});
test('enhancement fallback preserves a manually reduced native fit scale instead of fitting the page again', async () => {
  const f = layer(); await f.run(); const c = f.component;
  c.viewport = new Viewport(0, 0, 0, 0, 0, 0, true, 0.5);
  assert.equal(c.displayWidth(), 500); assert.ok(Math.abs(c.displayHeight() - 1000 / 3) < 1e-8);
  assert.equal(c.pageOffset(true), 250); assert.ok(Math.abs(c.pageOffset(false) - 700 / 3) < 1e-8);
  c.aboutToDisappear();
});

for (const columns of [1, 2]) test(`enhancement follows pinch scale from a confirmed fit without scroll geometry: ${columns} column(s)`, async () => {
  const f = layer(); const c = f.component; c.columns = columns; c.changed(); await f.run();
  const visible = [...c.frames], width = c.imageWidth(visible[0]), height = c.imageHeight(visible[0]), calls = f.calls.length;
  c.suspended = true;
  for (const scale of [1.5, 2, 0.5, 1.25]) {
    c.viewport = new Viewport(0, 0, 0, 0, 0, 0, scale <= 1, scale); c.changed();
    assert.equal(c.hasEnhancedPage(), true); assert.equal(showsEnhanced(c), true);
    assert.ok(Math.abs(c.imageWidth(visible[0]) - width * scale) < 1e-8);
    assert.ok(Math.abs(c.imageHeight(visible[0]) - height * scale) < 1e-8);
    assert.equal(c.frames[0], visible[0]);
    await f.run(); assert.equal(f.calls.length, calls);
  }
  assert.ok(c.renderWidth() >= c.displayWidth() / columns);
  c.suspended = false; c.changed(); await f.run();
  assert.ok(f.calls.length > calls); c.aboutToDisappear();
});

test('temporary missing geometry retains same-page placement without treating an unknown scale as page-fit', async () => {
  const f = layer(); await f.run(); const c = f.component;
  c.viewport = new Viewport(0.25, 0.5, 2000, 1600, 1000, 800, false, 2); c.changed();
  c.suspended = true; c.viewport = new Viewport(0, 0, 0, 0, 0, 0, false, 3); c.changed();
  assert.equal(c.displayWidth(), 3000); assert.equal(c.displayHeight(), 2400);
  assert.equal(c.pageOffset(true), -500); assert.equal(c.pageOffset(false), -800);
  c.viewport = new Viewport(); c.changed();
  assert.equal(c.displayWidth(), 3000); assert.equal(c.viewport.fitScale, 0);
  c.pageIndex = 0; c.changed();
  assert.equal(c.hasEnhancedPage(), false); assert.equal(c.lastViewport, undefined); c.aboutToDisappear();
});
test('portrait enhancement uses the native page box at the same aspect ratio and preserves pan while zoomed', async () => {
  const f = layer(); const c = f.component; c.columns = 1; c.changed(); await f.run();
  c.areaWidth = 1400; c.areaHeight = 1800; c.viewport = new Viewport(0, 0, 1200, 1600, 1400, 1800, true);
  const image = c.frames[0];
  assert.equal(c.imageWidth(image), 1200); assert.equal(c.imageHeight(image), 1600);
  assert.equal(c.pageOffset(true) + c.imageLeft(0), 100); assert.equal(c.pageOffset(false) + c.imageTop(image), 100);
  assert.equal(c.imageWidth(image) / c.imageHeight(image), image.pageWidth / image.pageHeight);
  c.viewport = new Viewport(0.3, 0.6, 2400, 3200, 1400, 1800);
  assert.equal(c.imageWidth(image), 2400); assert.equal(c.imageHeight(image), 3200);
  assert.equal(c.pageOffset(true), -300); assert.equal(c.pageOffset(false), -840);
  c.aboutToDisappear();
});
test('same-page scroll callbacks and touch suspension preserve in-flight work and show it immediately after release', async () => {
  const gate = deferred(), f = layer(() => gate.promise); await f.run(); assert.equal(f.calls.length, 1);
  const c = f.component;
  for (let step = 0; step < 10; step++) {
    c.viewport = new Viewport(step / 10, step / 10, 1000, 800, 800, 600); c.changed();
  }
  c.suspended = true; c.changed(); assert.equal(f.calls[0][5](), true);
  gate.resolve(frame()); await turn(); assert.equal(c.frames.length, 2);
  c.suspended = false; c.changed(); assert.equal(c.frames.length, 2); await f.run(); assert.equal(f.calls.length, 2);
  c.aboutToDisappear();
});
test('returning to a cached page displays enhancement synchronously without another debounce or worker', async () => {
  const f = layer(), c = f.component; c.columns = 1; c.changed(); await f.run();
  c.pageIndex = 4; c.changed(); await f.run(); assert.equal(f.calls.length, 2);
  c.pageIndex = 3; c.changed(); assert.equal(c.frames.length, 1); assert.equal(f.calls.length, 2);
  await f.run(); assert.equal(f.calls.length, 2); c.aboutToDisappear();
});

test('shrinking to sufficient frames clears a queued resolution upgrade instead of rendering again', async () => {
  let sequence = 0;
  const f = layer(async (_uri, _page, width, height) => new Frame(`bitmap:timer-${++sequence}`,600,800,width,height)), c = f.component;
  c.columns = 1; c.areaWidth = 768; c.areaHeight = 1024;
  c.viewport = new Viewport(0,0,768,1024,768,1024,true,1); c.changed(); await f.run();
  const visible = c.frames[0], revision = c.session.currentRevision;
  c.viewport = new Viewport(0,0,1536,2048,768,1024,false,2); c.changed(); assert.ok(c.timer >= 0);
  const queuedRevision = c.session.currentRevision; assert.ok(queuedRevision > revision);
  c.viewport = new Viewport(0,0,384,512,768,1024,true,0.5); c.changed();
  assert.equal(c.timer,-1); assert.equal(c.session.currentRevision,queuedRevision);
  await f.run(); assert.equal(f.calls.length,1); assert.equal(c.frames[0],visible); c.aboutToDisappear();
});

test('sufficient frames preserve a useful upgrade that has already started', async () => {
  const gate = deferred(); let sequence = 0;
  const f = layer(async (_uri, _page, width, height) => {
    if (++sequence > 1) await gate.promise;
    return new Frame(`bitmap:upgrade-${sequence}`,600,800,width,height);
  }), c = f.component;
  c.columns = 1; c.areaWidth = 768; c.areaHeight = 1024;
  c.viewport = new Viewport(0,0,768,1024,768,1024,true,1); c.changed(); await f.run(); const visible = c.frames[0];
  c.viewport = new Viewport(0,0,1536,2048,768,1024,false,2); c.changed(); await f.run();
  assert.equal(c.working,true); assert.equal(f.calls.length,2); const revision = c.session.currentRevision;
  c.viewport = new Viewport(0,0,768,1024,768,1024,true,1); c.changed();
  assert.equal(c.session.currentRevision,revision); assert.equal(c.working,true); assert.equal(f.calls[1][5](),true);
  assert.equal(c.frames[0],visible); gate.resolve(); await turn();
  assert.equal(c.working,false); assert.equal(c.frames[0].pixelWidth,1536); assert.equal(f.calls.length,2); c.aboutToDisappear();
});
test('adequate-resolution enhancement is reused when zooming beyond the raster cap or reducing zoom', async () => {
  const f = layer(async () => new Frame('bitmap:AAAA', 600, 800, 1536, 2048)), c = f.component;
  c.columns = 1; c.changed(); await f.run(); const image = c.frames[0];
  c.viewport = new Viewport(0.5, 0.5, 6000, 8000, 1000, 800); c.changed();
  assert.equal(c.frames[0], image); await f.run(); assert.equal(f.calls.length, 1);
  c.viewport = new Viewport(0, 0, 600, 800, 1000, 800, true); c.changed(); await f.run();
  assert.equal(c.frames[0], image); assert.equal(f.calls.length, 1); c.aboutToDisappear();
});
test('repeated viewport callbacks do not automatically retry failed enhancements', async () => {
  const f = layer(async () => { throw new Error('codec'); }); await f.run(); assert.equal(f.component.failed, true);
  for (let index = 0; index < 3; index++) { f.component.changed(); await f.run(); }
  assert.equal(f.calls.length, 1); assert.equal(f.component.failed, true); f.component.aboutToDisappear();
});
test('press, drag and page-animation deferral keep the enhanced image mounted', async () => {
  const f = layer(); await f.run(); const c = f.component, selected = c.frames[0];
  assert.equal(showsEnhanced(c), true);
  c.suspended = true; c.changed();
  assert.equal(showsEnhanced(c), true); assert.equal(c.frames[0], selected);
  c.viewport = new Viewport(0.25, 0.5, 1000, 800, 800, 600); c.changed();
  assert.equal(showsEnhanced(c), true); assert.equal(c.pageOffset(true), -50); assert.equal(c.pageOffset(false), -100);
  c.suspended = false; c.changed(); await f.run(); assert.equal(f.calls.length, 2); c.aboutToDisappear();
});
test('higher-resolution updates retain the current enhanced page through processing and failure', async () => {
  let phase = 'initial'; const gate = deferred();
  const f = layer(async () => { if (phase === 'update') return gate.promise; return frame(); });
  const c = f.component; c.columns = 1; c.changed(); await f.run(); const selected = c.frames[0];
  phase = 'update'; c.viewport = new Viewport(0.25, 0.5, 2000, 2800, 1000, 800); c.changed();
  assert.equal(c.frames[0], selected); assert.equal(showsEnhanced(c), true);
  await f.run(); assert.equal(c.working, true); assert.equal(showsEnhanced(c), true);
  gate.reject(new Error('update failed')); await turn();
  assert.equal(c.frames[0], selected); assert.equal(c.failed, true); assert.equal(showsEnhanced(c), true);
  c.aboutToDisappear();
});
test('missing zoom geometry retains the last enhanced placement without exposing the native page', async () => {
  const f = layer(), c = f.component; c.columns = 1; c.changed(); await f.run();
  c.viewport = new Viewport(0.25, 0.5, 1000, 1400, 800, 600); c.changed();
  const width = c.displayWidth(), height = c.displayHeight(), x = c.pageOffset(true), y = c.pageOffset(false);
  c.viewport = new Viewport(); c.changed();
  assert.equal(showsEnhanced(c), true); assert.equal(c.displayWidth(), width); assert.equal(c.displayHeight(), height);
  assert.equal(c.pageOffset(true), x); assert.equal(c.pageOffset(false), y); c.aboutToDisappear();
});
test('loading and failure keep an opaque enhancement surface, and only disabling enhancement exposes the native view', async () => {
  const gate = deferred(), f = layer(() => gate.promise), c = f.component;
  await f.run(); assert.equal(c.coverColor(), 'surface'); assert.equal(showsEnhanced(c), false);
  gate.reject(new Error('first page failed')); await turn(); assert.equal(c.failed, true); assert.equal(c.coverColor(), 'surface');
  c.pageIndex = 4; c.changed(); assert.equal(c.coverColor(), 'surface'); assert.equal(c.frames.length, 0);
  c.mode = Mode.Off; c.changed(); assert.equal(c.coverColor(), 'transparent'); assert.equal(showsEnhanced(c), false);
  c.aboutToDisappear();
});

test('idle prefetch warms the next two pages without changing the visible frame, and the next page is an immediate cache hit', async () => {
  const f = layer(), c = f.component; c.columns = 1; c.pageIndex = 0; c.changed(); await f.run();
  const visible = c.frames[0]; assert.deepEqual(f.calls.map(args => args[1]), [0]);
  await f.run(299); assert.equal(f.calls.length, 1);
  await f.run(300); assert.deepEqual(f.calls.map(args => args[1]), [0, 1, 2]);
  assert.equal(c.frames[0], visible); assert.equal(c.working, false); assert.equal(c.failed, false);
  const next = c.session.get(`1:${c.renderWidth()}:${c.renderHeight()}:${c.mode}`);
  c.pageIndex = 1; c.changed(); assert.equal(c.frames[0], next); assert.equal(f.calls.length, 3);
  await f.run(); assert.equal(f.calls.length, 3); c.aboutToDisappear();
});

test('double-page prefetch warms the next complete spread without starting another render on entry', async () => {
  const f = layer(), c = f.component; c.pageIndex = 0; c.pageCount = 8; c.changed(); await f.run();
  await f.run(300); assert.deepEqual(f.calls.map(args => args[1]), [0, 1, 2, 3]);
  c.pageIndex = 2; c.changed(); assert.equal(c.frames.length, 2); assert.equal(f.calls.length, 4);
  await f.run(); assert.equal(f.calls.length, 4); c.aboutToDisappear();
});

test('touch postpones idle prefetch and foreground resume restarts it without recomputing the current page', async () => {
  const f = layer(), c = f.component; c.columns = 1; c.pageIndex = 0; c.changed(); await f.run();
  c.suspended = true; c.changed(); await f.run(300); assert.equal(f.calls.length, 1);
  c.suspended = false; c.changed(); c.foreground = false; c.foregroundChanged();
  await f.run(300); assert.equal(f.calls.length, 1); assert.equal(c.frames.length, 1);
  c.foreground = true; c.foregroundChanged(); await f.run(300);
  assert.deepEqual(f.calls.map(args => args[1]), [0, 1, 2]); c.aboutToDisappear();
});

for (const action of ['background', 'close', 'disable', 'switch']) {
  test(`late prefetch is discarded after ${action} and never replaces the current page`, async () => {
    const gate = deferred(), f = layer(async (_uri, page) => page === 1 ? gate.promise : frame()), c = f.component;
    c.columns = 1; c.pageIndex = 0; c.changed(); await f.run(); const visible = c.frames[0];
    await f.run(300); assert.deepEqual(f.calls.map(args => args[1]), [0, 1]);
    if (action === 'background') { c.foreground = false; c.foregroundChanged(); }
    else if (action === 'close') c.aboutToDisappear();
    else if (action === 'disable') { c.mode = Mode.Off; c.changed(); }
    else { c.fileUri = '/sandbox/another.pdf'; c.changed(); }
    assert.equal(f.calls[1][5](), false); gate.resolve(frame()); await turn();
    assert.equal(f.calls.length, 2); assert.equal(c.failed, false);
    assert.equal(c.frames.length, action === 'background' ? 1 : 0);
    if (action === 'background') assert.equal(c.frames[0], visible);
    c.aboutToDisappear(); assert.equal(c.session.cachedCount, 0);
  });
}

test('a failed prefetch preserves the visible frame and is not repeatedly retried by viewport updates', async () => {
  const f = layer(async (_uri, page) => { if (page === 1) throw new Error('prefetch'); return frame(); }), c = f.component;
  c.columns = 1; c.pageIndex = 0; c.changed(); await f.run(); const visible = c.frames[0];
  await f.run(300); assert.equal(f.calls.length, 2); assert.equal(c.failed, false); assert.equal(c.frames[0], visible);
  c.changed(); await f.run(300); assert.equal(f.calls.length, 2); c.aboutToDisappear();
});

test('view timing distinguishes cold work from cached frames and waits for both current images to be ready', async () => {
  const f = layer(), c = f.component; await f.run();
  const initial = c.traceView; c.imageReady(c.frames[0]);
  assert.equal(f.traces.filter(trace => trace[1] === 'view-ready').length, 0);
  c.imageReady(c.frames[1]); c.imageReady(c.frames[1]);
  assert.equal(f.traces.filter(trace => trace[1] === 'view-ready' && trace[0] === initial).length, 1);
  assert.equal(f.traces.find(trace => trace[1] === 'frames-ready')[4], 0);
  await f.run(300); const old = c.frames[0]; c.pageIndex = 4; c.changed();
  c.imageReady(old); assert.equal(c.traceComplete, false); c.imageReady(c.frames[0]);
  assert.equal(c.traceComplete, true); assert.equal(f.traces.filter(trace => trace[1] === 'frames-ready').at(-1)[4], 1);
  assert.equal(f.traces.filter(trace => trace[1] === 'view-ready').length, 2); c.aboutToDisappear();
});
