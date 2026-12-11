export interface EnhancementTiming {
  contrastMs: number;
  sharpenMs: number;
  simd: boolean;
}
export const enhance: (pixels: ArrayBuffer, width: number, height: number, mode: number,
  signal: Int32Array, useSimd: boolean) => EnhancementTiming;
