const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const output = path.resolve('.local/ci/logic/dist');
const load = file => require(path.join(output, file));
const { PdfClarityMode: Mode, PdfClaritySize: Size, PdfClarityImage: Frame } = load('domain/model/PdfClarity.js');
const { PdfClaritySession: Session } = load('data/local/PdfClaritySession.js');
const { PdfScanEnhancer: Scan } = require('./reference/pdf-scan-enhancer.cjs');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
function native(relative, sdk, globals = {}, rewrite = source => source) {
  const js = ts.transpileModule(rewrite(fs.readFileSync(path.join('entry/src/main/ets', relative), 'utf8')), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports, ...globals,
    require: name => sdk[name] ?? require(path.resolve(output, path.dirname(relative), name)) });
  return module.exports;
}

// Production engine and host controller; only PDFKit/ImageKit and thread transport are doubles.
function rig(options = {}) {
  const state = { documents: 0, loads: [], docReleases: 0, originals: [], bitmaps: [], workers: [], messages: [], replies: [], running: 0, maxRunning: 0,
    traces: [], clock: 0, pages: [] };
  const traceModule = { HarmonyPdfClarityTrace: { now: () => ++state.clock,
    job: (...args) => state.traces.push(args) } };
  const pdfKit = { pdfService: { ParseResult: { PARSE_SUCCESS: 0 }, PdfMatrix: class {}, PdfDocument: class {
    constructor() { state.documents++; }
    loadDocument(file) { state.loads.push(file); return options.parseFail ? 1 : 0; }
    getPageCount() { return 10; }
    getPage(pageIndex) { const page = { released: false,
      getWidth() { if(options.pageSizeFail) throw new Error('/private/page'); return options.pageWidth ?? 2; },
      getHeight: () => options.pageHeight ?? 2,
      release() { assert.equal(this.released,false); this.released = true; },
      getAreaPixelMap(matrix, width, height) {
        if(options.rasterFail) throw new Error('/private/raster');
        state.matrix = { ...matrix }; state.size = { width, height }; state.pageIndex = pageIndex;
        const original = { released: false,
          async getImageInfo() { return { size: { width, height }, pixelFormat: options.format ?? 3, alphaType: 1 }; },
          async readPixels(area) {
            state.read = area; const pixels = new Uint8Array(area.pixels); pixels.fill(180);
            pixels.set([150, 140, 130, 0, 100, 90, 80, 0, 150, 140, 130, 0, 100, 90, 80, 0]);
            options.afterRead?.(); if (options.rasterGate) await options.rasterGate.promise;
          }, async release() { assert.equal(this.released, false); this.released = true; }
        }; state.originals.push(original); return original;
      } }; state.pages.push(page); return page; }
    releaseDocument() { state.docReleases++; }
  } } };
  const imageKit = { image: { AlphaType: { OPAQUE: 1 }, PixelMapFormat: { RGBA_8888: 3, BGRA_8888: 4 },
    async createPixelMap(buffer, initialization) {
      if (options.createFail) throw new Error('/private/image');
      const bitmap = { pixels: new Uint8Array(buffer), initialization, released: false, detached: false, owner: 'worker',
        getPixelBytesNumber() { return options.huge ? 17 * 1024 * 1024 : buffer.byteLength; },
        setTransferDetached(detached) { this.detached = detached; },
        async release() { assert.equal(this.released, false); this.released = true; this.releasedBy = this.owner; }
      }; state.bitmaps.push(bitmap); return bitmap;
    }, createImagePacker() { throw new Error('Encoding must not enter the direct-bitmap pipeline'); }
  } };
  const { HarmonyPdfClarityEngine } = native('platform/reader/HarmonyPdfClarityEngine.ets', {
    '@kit.PDFKit': pdfKit, '@kit.ImageKit': imageKit, './HarmonyPdfClarityTrace': traceModule,
    './HarmonyPdfClarityValidation': { verifyNativeClarity: () => 0 },
    'libpdf_clarity.so': { default: { enhance(buffer, width, height, mode, signal, simd) {
      state.nativeCall = { width, height, mode, signal, simd };
      if (options.nativeFail) throw new Error('/private/native failure');
      Scan.apply(new Uint8Array(buffer), width, height, mode === 2 ? Mode.Standard : Mode.Light,
        () => Atomics.load(new Int32Array(signal), 0) !== 0);
      state.clock += 2;
      return { contrastMs: 1, sharpenMs: 1, simd: true };
    } } }
  });
  const storeModule = native('platform/reader/HarmonyPdfClarityBitmaps.ets', {});
  const store = storeModule.pdfClarityBitmaps;
  class ThreadWorker {
    constructor(script) {
      assert.equal(script, 'entry/ets/platform/reader/PdfClarityWorker.ets');
      this.engine = new HarmonyPdfClarityEngine(); this.pending = Promise.resolve(); this.terminated = false; state.workers.push(this);
    }
    postMessage(command) {
      state.messages.push(command);
      if(command.kind === 'release' && options.releaseSendFailures > 0) {
        options.releaseSendFailures--; throw new Error('/private/release-send');
      }
      this.owner = command.owner;
      this.pending = this.pending.then(async () => {
        state.maxRunning = Math.max(state.maxRunning, ++state.running);
        try {
          if (options.gate) await options.gate.promise;
          let reply;
          if (command.kind === 'release') { this.engine.release(command.owner); reply = { id: command.id, ok: true, code: '' }; }
          else reply = await this.engine.render(command);
          state.replies.push(reply);
          if (reply.bitmap) { assert.equal(reply.bitmap.detached, true); reply.bitmap.owner = 'ui'; }
          this.onmessage({ data: reply });
        } finally { state.running--; }
      }).catch(() => this.onerror?.({}));
    }
    terminate() {
      // Thread shutdown frees its current document, independent of the last posted command owner.
      this.terminated = true; this.engine.release(this.engine.owner); this.onexit?.(0);
    }
  }
  const rendererModule = native('platform/reader/HarmonyPdfClarityRenderer.ets', {
    '@kit.ArkTS': { worker: { ThreadWorker } }, './HarmonyPdfClarityBitmaps': storeModule, './HarmonyPdfClarityTrace': traceModule,
    '@kit.CoreFileKit': { fileUri: { FileUri: class { constructor(uri) { this.path = uri.slice(7); } } } }
  });
  return { state, options, store, storeModule, traceModule, rendererModule, HarmonyPdfClarityEngine,
    renderer: new rendererModule.HarmonyPdfClarityRenderer(), async flush() { for (let index = 0; index < 5; index++) await turn(); } };
}

for (const format of [3, 4]) test(`worker returns a detached ${format} PixelMap directly and reuses one PDF document across pages`, async () => {
  const f = rig({ format });
  const first = await f.renderer.render('file:///sandbox/a.pdf', 0, 2, 2, Mode.Standard, () => true);
  const bitmap = f.store.get(first); assert.ok(bitmap); assert.equal(bitmap.released, false); assert.equal(bitmap.owner, 'ui');
  assert.equal(bitmap.pixels[3], 255); assert.ok(bitmap.pixels[0] > 150); assert.ok(bitmap.pixels[4] < 100);
  assert.equal(first.byteLength, 16); assert.equal(f.state.loads[0], '/sandbox/a.pdf');
  assert.equal(f.state.originals[0].released, true); assert.equal(f.state.docReleases, 0);
  assert.equal(f.state.pages[0].released,true);
  const second = await f.renderer.render('/sandbox/a.pdf', 1, 2, 2, Mode.Standard, () => true);
  assert.equal(f.state.loads.length, 1);
  assert.equal(f.state.traces.filter(trace => trace[1] === 'parse').at(-1)[3], 1);
  assert.notEqual(first.source, second.source); assert.ok(first.source.startsWith('bitmap:'));
  assert.equal(f.state.pages.length,2); assert.ok(f.state.pages.every(page => page.released));
  f.store.release(first); f.store.release(second); await f.renderer.release();
  assert.equal(f.store.count, 0); assert.equal(bitmap.releasedBy, 'ui'); assert.equal(f.state.docReleases, 1);
  assert.equal(f.state.workers.length, 1); assert.equal(f.state.workers[0].terminated, true);
});
for (const [width, height] of [[1200, 1600], [300, 400], [12000, 16000]]) test(`direct bitmap preserves complete-page raster geometry at ${width}x${height}`, async () => {
  const f = rig({ pageWidth: 600, pageHeight: 800 }), size = new Size(600, 800, width, height);
  const frame = await f.renderer.render('/sandbox/a.pdf', 0, width, height, Mode.Light, () => true);
  assert.equal(f.state.matrix.width, size.width); assert.equal(f.state.matrix.height, size.height);
  assert.equal(frame.pixelWidth, size.width); assert.equal(frame.pixelHeight, size.height);
  assert.equal(frame.pageWidth, 600); assert.equal(frame.pageHeight, 800);
  f.store.release(frame); await f.renderer.release();
});
for (const options of [{ parseFail: true }, { format: 99 }, { createFail: true }, { huge: true },
  { pageSizeFail: true }, { rasterFail: true }, { nativeFail: true }]) {
  test(`worker failure releases every untransferred bitmap and permits closing: ${JSON.stringify(options)}`, async () => {
    const f = rig(options); await assert.rejects(f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true));
    assert.equal(f.store.count, 0); assert.ok(f.state.originals.every(bitmap => bitmap.released));
    assert.ok(f.state.bitmaps.every(bitmap => bitmap.released && bitmap.owner === 'worker'));
    assert.ok(f.state.pages.every(page => page.released));
    await f.renderer.release(); assert.equal(f.state.docReleases, 1);
  });
}
test('switching owners releases the previous document and a late old-owner close cannot release the new book', async () => {
  const f = rig(), next = new f.rendererModule.HarmonyPdfClarityRenderer();
  const first = await f.renderer.render('/sandbox/old.pdf', 0, 2, 2, Mode.Light, () => true);
  const second = await next.render('/sandbox/new.pdf', 0, 2, 2, Mode.Light, () => true);
  assert.equal(f.state.docReleases, 1); await f.renderer.release(); assert.equal(f.state.docReleases, 1);
  assert.equal(f.state.workers[0].terminated, false);
  f.store.release(first); f.store.release(second); await next.release(); assert.equal(f.state.docReleases, 2);
});

test('last-owner release send failure terminates the idle Worker and an explicit render can restart', async () => {
  const f = rig({releaseSendFailures:1});
  const first = await f.renderer.render('/sandbox/a.pdf',0,2,2,Mode.Light,() => true);
  await f.renderer.release(); assert.equal(f.state.workers[0].terminated,true); assert.equal(f.state.docReleases,1);
  f.store.release(first); await f.renderer.release(); assert.equal(f.state.docReleases,1);
  const second = await f.renderer.render('/sandbox/a.pdf',1,2,2,Mode.Light,() => true);
  assert.equal(f.state.workers.length,2); f.store.release(second); await f.renderer.release();
  assert.equal(f.state.docReleases,2);
});

test('release send failure with another owner can be retried without closing the other document', async () => {
  const f = rig({releaseSendFailures:1}), next = new f.rendererModule.HarmonyPdfClarityRenderer();
  const first = await f.renderer.render('/sandbox/a.pdf',0,2,2,Mode.Light,() => true);
  const second = await next.render('/sandbox/b.pdf',0,2,2,Mode.Light,() => true);
  const owner = f.state.messages[0].owner; await f.renderer.release();
  assert.equal(f.state.workers[0].terminated,false); assert.equal(f.state.docReleases,1);
  await f.renderer.release();
  assert.equal(f.state.messages.filter(message => message.kind === 'release' && message.owner === owner).length,2);
  assert.equal(f.state.docReleases,1);
  f.store.release(first); f.store.release(second); await next.release(); assert.equal(f.state.docReleases,2);
});

test('the next owner operation retries pending document cleanup before opening another book', async () => {
  const f = rig({releaseSendFailures:1}), next = new f.rendererModule.HarmonyPdfClarityRenderer();
  const first = await f.renderer.render('/sandbox/a.pdf',0,2,2,Mode.Light,() => true);
  await assert.rejects(next.render('/sandbox/b.pdf',0,2,2,Mode.Light,() => false));
  const owner = f.state.messages[0].owner; await f.renderer.release();
  assert.equal(f.state.docReleases,0); assert.equal(f.state.workers[0].terminated,false);
  const second = await next.render('/sandbox/b.pdf',0,2,2,Mode.Light,() => true);
  assert.equal(f.state.messages.filter(message => message.kind === 'release' && message.owner === owner).length,2);
  assert.equal(f.state.docReleases,1); assert.equal(f.state.workers.length,1);
  f.store.release(first); f.store.release(second); await next.release(); assert.equal(f.state.docReleases,2);
});

test('concurrent owner releases each receive an acknowledgment before the Worker terminates', async () => {
  const f = rig(), next = new f.rendererModule.HarmonyPdfClarityRenderer();
  const first = await f.renderer.render('/sandbox/a.pdf',0,2,2,Mode.Light,() => true);
  const second = await next.render('/sandbox/b.pdf',0,2,2,Mode.Light,() => true);
  const gate = deferred(); f.options.gate = gate;
  const previousRelease = f.renderer.release(); await turn();
  const currentRelease = next.release(); gate.resolve(); await Promise.all([previousRelease,currentRelease]);
  const releases = f.state.messages.filter(message => message.kind === 'release');
  assert.equal(releases.length,2);
  assert.ok(releases.every(message => f.state.replies.some(reply => reply.id === message.id && reply.ok)));
  assert.equal(f.state.docReleases,2); assert.equal(f.state.workers[0].terminated,true);
  f.store.release(first); f.store.release(second);
});

test('a failed release with all owners closing resets the Worker holding the latest document', async () => {
  const f = rig({releaseSendFailures:1}), next = new f.rendererModule.HarmonyPdfClarityRenderer();
  const first = await f.renderer.render('/sandbox/a.pdf',0,2,2,Mode.Light,() => true);
  const second = await next.render('/sandbox/b.pdf',0,2,2,Mode.Light,() => true);
  await Promise.all([f.renderer.release(),next.release()]);
  assert.equal(f.state.docReleases,2); assert.equal(f.state.workers[0].terminated,true);
  f.store.release(first); f.store.release(second);
});
test('cancellation before execution skips PDF work and cancellation after reading skips PixelMap creation', async () => {
  const gate = deferred(), f = rig({ gate });
  const active = f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true);
  const queued = f.renderer.render('/sandbox/b.pdf', 0, 2, 2, Mode.Light, () => true);
  const failures = [assert.rejects(active, /cancelled/), assert.rejects(queued, /cancelled/)];
  await turn(); f.renderer.cancel(); gate.resolve(); await Promise.all(failures); assert.equal(f.state.documents, 0);
  let first = true; f.options.afterRead = () => { if (first) { first = false; f.renderer.cancel(); } };
  await assert.rejects(f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true), /cancelled/);
  assert.equal(f.state.bitmaps.length, 0); assert.equal(f.state.originals[0].released, true);
  const resumed = await f.renderer.render('/sandbox/a.pdf', 1, 2, 2, Mode.Light, () => true);
  assert.equal(f.state.documents, 1); assert.equal(f.state.maxRunning, 1);
  f.store.release(resumed); await f.renderer.release();
});
test('late transferred results are released by the host without entering the bitmap cache', async () => {
  const gate = deferred(), f = rig({ rasterGate: gate }); let current = true;
  const pending = f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => current);
  const failed = assert.rejects(pending, /cancelled/); await turn(); current = false; gate.resolve(); await failed;
  assert.equal(f.store.count, 0); assert.equal(f.state.bitmaps[0].releasedBy, 'ui'); await f.renderer.release();
});
test('cache, layer and mounted Image keep independent bitmap references until the last owner disappears', async () => {
  const f = rig(), session = new Session(frame => f.store.retain(frame), frame => f.store.release(frame));
  const revision = session.invalidate();
  const frame = await session.load(revision, 'page', () => f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true));
  const { HarmonyPdfClarityImage } = native('platform/reader/HarmonyPdfClarityImage.ets', {
    './HarmonyPdfClarityBitmaps': f.storeModule, './HarmonyPdfClarityTrace': f.traceModule
  }, { Component: target => target, State() {}, Prop() {} }, source => source.replace('struct HarmonyPdfClarityImage', 'class HarmonyPdfClarityImage'));
  const view = new HarmonyPdfClarityImage(); view.frame = frame; view.aboutToAppear();
  const bitmap = view.bitmap; assert.equal(bitmap, f.store.get(frame));
  session.clear(); session.release(frame); await f.renderer.release(); assert.equal(bitmap.released, false);
  view.aboutToDisappear(); assert.equal(bitmap.released, true); assert.equal(f.store.count, 0);
});
test('foreground load and prefetch share one resource while eviction respects display leases', async () => {
  const counts = new Map(), gate = deferred(); let renders = 0;
  const retain = frame => counts.set(frame, (counts.get(frame) ?? 0) + 1);
  const release = frame => { const value = counts.get(frame); assert.ok(value > 0); counts.set(frame, value - 1); };
  const session = new Session(retain, release), revision = session.invalidate();
  const value = new Frame('bitmap:test', 600, 800); counts.set(value, 1);
  const render = () => { renders++; return gate.promise; };
  const preload = session.preload(revision, 'a', render), first = session.load(revision, 'a', render), second = session.load(revision, 'a', render);
  gate.resolve(value); await preload; const a = await first, b = await second;
  assert.equal(renders, 1); assert.equal(counts.get(value), 3);
  session.clear(); assert.equal(counts.get(value), 2); session.release(a); session.release(b); assert.equal(counts.get(value), 0);
});
test('stale, invalid and over-budget resource results are disposed rather than cached', async () => {
  const released = [], session = new Session(() => {}, frame => released.push(frame)), gate = deferred();
  const revision = session.invalidate(), pending = session.preload(revision, 'late', () => gate.promise);
  session.clear(); const late = new Frame('bitmap:late', 600, 800); gate.resolve(late); await pending;
  assert.deepEqual(released, [late]); assert.equal(session.cachedCount, 0);
  const invalid = new Frame('invalid', 600, 800), current = session.currentRevision;
  await assert.rejects(session.load(current, 'invalid', async () => invalid)); assert.equal(released.at(-1), invalid);
  for (let index = 0; index < 4; index++) await session.preload(current, String(index), async () =>
    new Frame(`bitmap:${index}`, 600, 800, 600, 800, 17 * 1024 * 1024));
  assert.equal(session.cachedCount, 2); assert.equal(session.cachedBytes, 34 * 1024 * 1024); session.clear();
});
test('Worker source is packaged explicitly and no image encoder is present in the processing engine', () => {
  const json5 = require('json5');
  const profile = json5.parse(fs.readFileSync('entry/build-profile.json5', 'utf8'));
  assert.ok(profile.buildOption.sourceOption.workers.includes('./src/main/ets/platform/reader/PdfClarityWorker.ets'));
  const engine = fs.readFileSync('entry/src/main/ets/platform/reader/HarmonyPdfClarityEngine.ets', 'utf8');
  assert.doesNotMatch(engine, /createImagePacker|Base64|data:image/);
});

test('a fatal Worker rejects the pending job, disposes orphan replies and can restart on an explicit retry', async () => {
  const gate = deferred(), f = rig({ gate });
  const pending = f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true);
  const rejected = assert.rejects(pending, /worker failed/); await turn();
  const previous = f.state.workers[0]; previous.onerror({}); await rejected;
  gate.resolve(); await f.flush(); assert.equal(f.store.count, 0);
  assert.ok(f.state.bitmaps.every(bitmap => bitmap.released));
  const frame = await f.renderer.render('/sandbox/a.pdf', 1, 2, 2, Mode.Light, () => true);
  assert.equal(f.state.workers.length, 2); assert.equal(f.store.count, 1);
  f.store.release(frame); await f.renderer.release(); assert.equal(f.store.count, 0);
});

function workerPortRig(failures = 0) {
  const state = { posted: [], releases: [], disposed: 0, closed: false, running: 0, maxRunning: 0 }, gates = [];
  const port = { postMessage(reply) {
    if (failures-- > 0) throw new Error('send failed'); state.posted.push(reply);
  }, close() { state.closed = true; } };
  native('platform/reader/PdfClarityWorker.ets', {
    '@kit.ArkTS': { worker: { workerPort: port } },
    './HarmonyPdfClarityEngine': { HarmonyPdfClarityEngine: class {
      release(owner) { state.releases.push(owner); }
      async render(command) {
        state.maxRunning = Math.max(state.maxRunning, ++state.running);
        const gate = deferred(); gates.push(gate); await gate.promise; state.running--;
        return { id: command.id, ok: true, code: '', bitmap: { async release() { state.disposed++; } } };
      }
    } }
  });
  return { state, port, gates, async flush() { for (let index = 0; index < 3; index++) await turn(); } };
}

test('Worker entry serializes renders and waits before acknowledging document release', async () => {
  const f = workerPortRig();
  f.port.onmessage({ data: { id: 1, owner: 10, kind: 'render' } });
  f.port.onmessage({ data: { id: 2, owner: 10, kind: 'render' } });
  f.port.onmessage({ data: { id: 3, owner: 10, kind: 'release' } });
  await f.flush(); assert.equal(f.gates.length, 1); assert.equal(f.state.posted.length, 0);
  f.gates[0].resolve(); await f.flush(); assert.equal(f.gates.length, 2); assert.equal(f.state.releases.length, 0);
  f.gates[1].resolve(); await f.flush();
  assert.deepEqual(f.state.posted.map(reply => reply.id), [1, 2, 3]);
  assert.deepEqual(f.state.releases, [10]); assert.equal(f.state.maxRunning, 1);
});

for (const failures of [1, 2]) test(`Worker cleans an unclaimed PixelMap when posting fails ${failures} time(s)`, async () => {
  const f = workerPortRig(failures); f.port.onmessage({ data: { id: 1, owner: 10, kind: 'render' } });
  await f.flush(); f.gates[0].resolve(); await f.flush(); assert.equal(f.state.disposed, 1);
  if (failures === 1) {
    assert.equal(f.state.posted.length, 1); assert.equal(f.state.posted[0].ok, false); assert.equal(f.state.closed, false);
  } else { assert.equal(f.state.closed, true); assert.deepEqual(f.state.releases, [10]); }
});

test('stage timing separates raster, readback, contrast, sharpening and cleanup, and labels prefetch jobs', async () => {
  const f = rig();
  const first = await f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Standard, () => true, true);
  const workerMs = f.state.replies[0].workerMs;
  assert.ok(Number.isFinite(workerMs) && workerMs >= 0);
  let stageMs = 0;
  for (const phase of ['parse', 'raster', 'read', 'alpha', 'contrast', 'sharpen', 'bitmap', 'cleanup']) {
    const trace = f.state.traces.find(trace => trace[1] === phase);
    assert.ok(trace && Number.isFinite(trace[2]) && trace[2] >= 0, phase);
    stageMs += trace[2];
  }
  assert.ok(workerMs >= stageMs);
  assert.equal(f.state.traces.find(trace => trace[1] === 'worker-total')[2], workerMs);
  const phases = f.state.traces.map(trace => trace[1]);
  for (const phase of ['queue','parse','raster','read','alpha','contrast','sharpen','bitmap','cleanup','worker-total','round-trip','delivery','result']) {
    assert.ok(phases.includes(phase), phase);
  }
  assert.equal(f.state.traces.find(trace => trace[1] === 'queue')[3], 1);
  assert.equal(f.state.traces.find(trace => trace[1] === 'result')[3], 1);
  assert.ok(f.state.traces.every(trace => trace[0] === f.store.traceId(first)));
  f.store.release(first); await f.renderer.release();
});

test('cancelled worker timing ends as cancelled without reporting a valid enhancement', async () => {
  const f = rig(); f.options.afterRead = () => f.renderer.cancel();
  await assert.rejects(f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true));
  assert.equal(f.state.traces.find(trace => trace[1] === 'worker-total')[3], -1);
  assert.ok(!f.state.traces.some(trace => trace[1] === 'result')); await f.renderer.release();
});

test('image readiness records only the first decoded event and ignores callbacks after unmount', async () => {
  const f = rig(), frame = await f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true);
  const { HarmonyPdfClarityImage } = native('platform/reader/HarmonyPdfClarityImage.ets', {
    './HarmonyPdfClarityBitmaps': f.storeModule, './HarmonyPdfClarityTrace': f.traceModule
  }, { Component: target => target, State() {}, Prop() {} }, source => source.replace('struct HarmonyPdfClarityImage', 'class HarmonyPdfClarityImage'));
  const view = new HarmonyPdfClarityImage(); view.frame = frame; let ready = 0; view.onReady = () => ready++;
  view.aboutToAppear(); view.imageReady(0); assert.equal(ready, 0);
  view.imageReady(1); view.imageReady(1); assert.equal(ready, 1);
  assert.equal(f.state.traces.filter(trace => trace[1] === 'image-ready').length, 1);
  view.aboutToDisappear(); view.imageReady(1); assert.equal(ready, 1);
  f.store.release(frame); await f.renderer.release();
});

test('performance output is debug-only, uses monotonic time and cannot interrupt reading if logging fails', () => {
  const messages = [], profile = { DEBUG: false }, logger = { LogLevel: { DEBUG: 3 }, isLoggable: () => true,
    debug: (...args) => messages.push(args) };
  const clock = { TimeType: { ACTIVE: 1 }, getUptime: (type, nanos) => { assert.equal(type, 1); assert.equal(nanos, false); return 1234; } };
  const { HarmonyPdfClarityTrace: Trace } = native('platform/reader/HarmonyPdfClarityTrace.ets', {
    '@kit.BasicServicesKit': { systemDateTime: clock }, '@kit.PerformanceAnalysisKit': { hilog: logger }, BuildProfile: { default: profile }
  });
  assert.equal(Trace.now(), 1234); Trace.job(4, 'raster', 5); assert.equal(messages.length, 0);
  profile.DEBUG = true; Trace.job(4, 'raster', 5.4, 1200, 1600);
  assert.deepEqual(messages[0].slice(3), ['job', 4, 'raster', 5, 1200, 1600]);
  logger.isLoggable = () => false; Trace.job(4, 'raster', 5); assert.equal(messages.length, 1);
  logger.isLoggable = () => { throw new Error('logger unavailable'); };
  assert.doesNotThrow(() => Trace.job(4, 'raster', 5));
});

test('native enhancement receives the original shared cancellation view and a bounded packed pixel buffer', async () => {
  const f = rig(); const frame = await f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Standard, () => true);
  assert.equal(f.state.nativeCall.mode, 2); assert.equal(f.state.nativeCall.simd, true);
  assert.equal(f.state.nativeCall.signal.byteLength, 4);
  assert.equal(f.state.nativeCall.signal.buffer, f.state.messages[0].signal);
  Atomics.store(new Int32Array(f.state.messages[0].signal), 0, 1);
  assert.equal(Atomics.load(f.state.nativeCall.signal, 0), 1);
  f.store.release(frame); await f.renderer.release();
});
test('native exceptions are sanitized and release raster resources without publishing partial pixels', async () => {
  const f = rig({ nativeFail: true });
  await assert.rejects(f.renderer.render('/sandbox/a.pdf', 0, 2, 2, Mode.Light, () => true), /PDF enhancement failed/);
  assert.equal(f.state.originals[0].released, true); assert.equal(f.state.bitmaps.length, 0); assert.equal(f.store.count, 0);
  await f.renderer.release();
});
function validationRig(debug = true, corrupt = false) {
  const state = { calls: 0, traces: [] };
  const module = native('platform/reader/HarmonyPdfClarityValidation.ets', {
    BuildProfile: { default: { DEBUG: debug } },
    './HarmonyPdfClarityTrace': { HarmonyPdfClarityTrace: { job: (...args) => state.traces.push(args) } },
    'libpdf_clarity.so': { default: { enhance(buffer, width, height, mode, signal, simd) {
      state.calls++; assert.equal(signal.byteLength, 4);
      Scan.apply(new Uint8Array(buffer), width, height, mode === 2 ? Mode.Standard : Mode.Light);
      if (corrupt && simd) new Uint8Array(buffer)[0] ^= 1;
      return { contrastMs: 0, sharpenMs: 0, simd };
    } } }
  });
  return { state, ...module };
}
test('debug startup checks native scalar/SIMD boundaries once, and release omits the checks', () => {
  const f = validationRig(); assert.equal(f.verifyNativeClarity(), 48); assert.equal(f.state.calls, 96);
  assert.equal(f.verifyNativeClarity(), 0); assert.equal(f.state.calls, 96);
  const release = validationRig(false); assert.equal(release.verifyNativeClarity(), 0); assert.equal(release.state.calls, 0);
});
test('debug startup refuses mismatched SIMD pixels', () => {
  const f = validationRig(true, true); assert.throws(() => f.verifyNativeClarity(), /pixel check failed/);
});
