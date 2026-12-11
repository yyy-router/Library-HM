const { PdfClarityMode } = require('../../.local/ci/logic/dist/domain/model/PdfClarity.js');
const { PdfUnsharpMask } = require('./pdf-unsharp-mask.cjs');

// 测试专用参考算法，用于独立对照 C++ 输出，不参与应用构建。
class PdfScanEnhancer {
  static apply(pixels, width, height, mode, cancelled = () => false) {
    if (mode !== PdfClarityMode.Off && mode !== PdfClarityMode.Light && mode !== PdfClarityMode.Standard) throw new Error('Invalid clarity mode');
    // 在修改像素前统一校验大小；关闭时仍保持完整输入约束。
    PdfUnsharpMask.apply(pixels, width, height, 0, 1, 255, cancelled);
    if (mode === PdfClarityMode.Off) return;
    PdfScanEnhancer.contrast(pixels, mode, cancelled);
    const standard = mode === PdfClarityMode.Standard;
    PdfUnsharpMask.apply(pixels, width, height, standard ? 1.5 : 1.0, standard ? 3 : 2, standard ? 24 : 16, cancelled);
  }

  static contrast(pixels, mode, cancelled) {
    const histogram = new Uint32Array(256);
    let opaque = 0, neutral = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if ((index & 65535) === 0 && cancelled()) throw new Error('Clarity request cancelled');
      if (pixels[index + 3] !== 255) continue;
      opaque++;
      if (pixels[index] === pixels[index + 1] && pixels[index] === pixels[index + 2]) {
        histogram[pixels[index]]++; neutral++; continue;
      }
      const low = Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
      const high = Math.max(pixels[index], pixels[index + 1], pixels[index + 2]);
      if (high - low > 24) continue;
      histogram[Math.round((low + high) / 2)]++; neutral++;
    }
    // 只对有大面积浅底的中性扫描页拉伸色阶，照片、深底页和近乎纯色页不做强制漂白。
    if (neutral < 64 || neutral * 3 < opaque * 2) return;
    const black = PdfScanEnhancer.percentile(histogram, neutral * 0.02);
    const white = PdfScanEnhancer.percentile(histogram, neutral * 0.95);
    if (white < 180 || white - black < 24) return;
    let paper = 0;
    for (let value = white - 18; value < 256; value++) paper += histogram[value];
    if (paper < neutral * 0.5) return;
    const standard = mode === PdfClarityMode.Standard;
    const lower = Math.min(black, standard ? 96 : 48);
    const gain = Math.min(standard ? 1.75 : 1.3, 255 / (white - lower));
    const curve = new Uint8Array(256);
    for (let value = 0; value < 256; value++) curve[value] = Math.round(Math.max(0, Math.min(255, 255 + (value - white) * gain)));
    for (let index = 0; index < pixels.length; index += 4) {
      if ((index & 65535) === 0 && cancelled()) throw new Error('Clarity request cancelled');
      if (pixels[index + 3] !== 255) continue;
      if (pixels[index] === pixels[index + 1] && pixels[index] === pixels[index + 2]) {
        const value = curve[pixels[index]];
        pixels[index] = value; pixels[index + 1] = value; pixels[index + 2] = value; continue;
      }
      const chroma = Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) - Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
      const weight = Math.max(0, Math.min(1, (48 - chroma) / 24));
      if (weight === 0) continue;
      for (let channel = 0; channel < 3; channel++) {
        const value = pixels[index + channel];
        pixels[index + channel] = Math.round(value + (curve[value] - value) * weight);
      }
    }
  }

  static percentile(histogram, target) {
    let total = 0;
    for (let value = 0; value < histogram.length; value++) {
      total += histogram[value];
      if (total >= target) return value;
    }
    return 255;
  }
}

module.exports = { PdfScanEnhancer };
