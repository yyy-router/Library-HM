const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const executable = require('../scripts/ci/compile-clarity-native.cjs')();
const { PdfScanEnhancer } = require('./reference/pdf-scan-enhancer.cjs');
const { PdfClarityMode } = require('../.local/ci/logic/dist/domain/model/PdfClarity.js');
const modes = [PdfClarityMode.Off, PdfClarityMode.Light, PdfClarityMode.Standard];
function pixels(width, height, kind) {
  const buffer = Buffer.alloc(width * height * 4); let seed = 0x17e34ab1;
  for (let index = 0; index < buffer.length; index += 4) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    const value = kind === 'flat' ? 203 : kind === 'paper' || kind === 'tinted' ? ((seed >>> 0) % 5 === 0 ? 147 : 229) : seed & 255;
    buffer[index] = value;
    buffer[index + 1] = kind === 'rgb' ? seed >>> 8 & 255 : kind === 'tinted' ? value + 1 : value;
    buffer[index + 2] = kind === 'rgb' ? seed >>> 16 & 255 : value;
    buffer[index + 3] = kind === 'alpha' ? seed >>> 24 & 255 : 255;
  }
  return buffer;
}
function run(input, width, height, mode, simd = true, cancel = 0) {
  return spawnSync(executable, [width, height, mode, simd ? 1 : 0, cancel].map(String), {
    input, maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 30000
  });
}
for (const [width, height] of [[1,1],[1,7],[7,1],[3,2],[17,9],[32,16],[65,33],[129,65]]) {
  test(`native pixels match the JavaScript reference at ${width}x${height}, including color, alpha and boundaries`, () => {
    for (const kind of ['flat','gray','rgb','paper','tinted','alpha']) for (let mode = 0; mode < modes.length; mode++) {
      const input = pixels(width, height, kind), expected = new Uint8Array(input);
      PdfScanEnhancer.apply(expected, width, height, modes[mode]);
      const actual = run(input, width, height, mode);
      assert.equal(actual.status, 0, actual.stderr.toString());
      assert.deepEqual(actual.stdout, Buffer.from(expected), `${kind}, ${modes[mode]}`);
    }
  });
}
for (const kind of ['paper','tinted','rgb']) test(`native full-size ${kind} page is pixel-identical with the reference`, () => {
  const width = 1536, height = 2048, input = pixels(width, height, kind), expected = new Uint8Array(input);
  PdfScanEnhancer.apply(expected, width, height, PdfClarityMode.Standard);
  const actual = run(input, width, height, 2);
  assert.equal(actual.status, 0, actual.stderr.toString()); assert.deepEqual(actual.stdout, Buffer.from(expected));
});
for (const cancel of [1,3,9]) test(`native cancellation check ${cancel} prevents publishing partial pixels`, () => {
  const actual = run(pixels(256,128,'paper'), 256, 128, 2, true, cancel);
  assert.equal(actual.status, 3); assert.equal(actual.stdout.length, 0); assert.equal(actual.stderr.toString(), 'cancelled');
});
test('native validation rejects oversized images, unknown modes and incomplete input', () => {
  for (const [width,height,mode] of [[3073,1,2],[3072,1025,2],[1,1,3]]) {
    assert.equal(run(pixels(width,height,'gray'), width,height,mode).status, 2);
  }
  assert.equal(run(Buffer.alloc(0), 10,10,2).status, 2);
});
test('native portable self-test compares explicit scalar and SIMD paths across vector tails', () => {
  const result = spawnSync(executable, ['--self-test'], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr); assert.equal(JSON.parse(result.stdout).cases, 1152);
});
