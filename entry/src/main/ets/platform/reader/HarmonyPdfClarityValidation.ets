import BuildProfile from 'BuildProfile';
import nativeClarity from 'libpdf_clarity.so';
import { HarmonyPdfClarityTrace as Trace } from './HarmonyPdfClarityTrace';

interface ValidationError { code?: string; }

let verified: boolean = false;

// 调试包每个 Worker 只检查一次，用小型合成图覆盖 SIMD 向量尾部与页边界。
export function verifyNativeClarity(): number {
  if (!BuildProfile.DEBUG || verified) return 0;
  const signal = new Int32Array(new SharedArrayBuffer(4));
  let seed = 0x17e34ab1, count = 0;
  for (const width of [1, 2, 3, 7, 8, 9, 17, 33]) {
    const height = width + 2;
    for (let kind = 0; kind < 3; kind++) {
      const source = new Uint8Array(width * height * 4);
      for (let index = 0; index < source.length; index += 4) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        const value = (seed >>> 0) % 5 === 0 ? 147 : 229;
        source[index] = value; source[index + 1] = kind === 1 ? seed >>> 8 & 255 : value;
        source[index + 2] = kind === 1 ? seed >>> 16 & 255 : value;
        source[index + 3] = kind === 2 ? seed >>> 24 & 255 : 255;
      }
      for (const mode of [1, 2]) {
        const scalar = source.slice(), simd = source.slice();
        try {
          nativeClarity.enhance(scalar.buffer, width, height, mode, signal, false);
          nativeClarity.enhance(simd.buffer, width, height, mode, signal, true);
        } catch (error) {
          const code = (error as ValidationError).code;
          const codes: string[] = ['CLARITY_ARGS', 'CLARITY_BUFFER', 'CLARITY_DIMENSIONS', 'CLARITY_SIGNAL', 'CLARITY_SIMD', 'CLARITY_FAILED'];
          Trace.job(0, 'validation-failed', 0, codes.indexOf(code ?? '') + 1);
          throw new Error('Native enhancement validation failed');
        }
        for (let index = 0; index < scalar.length; index++) {
          if (scalar[index] !== simd[index]) throw new Error('Native enhancement pixel check failed');
        }
        count++;
      }
    }
  }
  verified = true;
  return count;
}
