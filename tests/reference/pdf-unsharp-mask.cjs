const { PdfClaritySize } = require('../../.local/ci/logic/dist/domain/model/PdfClarity.js');

// 测试专用可分离高斯 USM；保留原有像素规则作为 C++ 的独立参考。
class PdfUnsharpMask {
  static apply(bytes, width, height, amount, radius = 1, maxChange = 255, cancelled = () => false) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width > PdfClaritySize.MAX_SIDE || height > PdfClaritySize.MAX_SIDE || width * height > PdfClaritySize.MAX_PIXELS ||
      bytes.byteLength !== width * height * 4 || !Number.isFinite(amount) || amount < 0 || amount > 1.5 ||
      !Number.isInteger(radius) || radius < 1 || radius > 3 || !Number.isFinite(maxChange) || maxChange < 0 || maxChange > 255) {
      throw new Error('Invalid sharpening input');
    }
    if (cancelled()) throw new Error('Clarity request cancelled');
    if (amount === 0 || maxChange === 0) return;
    let channels = 1;
    for (let index = 0; index < bytes.length; index += 4) {
      if ((index & 65535) === 0 && cancelled()) throw new Error('Clarity request cancelled');
      if (bytes[index] !== bytes[index + 1] || bytes[index] !== bytes[index + 2]) { channels = 3; break; }
    }
    const kernel = radius === 1 ? [1, 2, 1] : radius === 2 ? [1, 4, 6, 4, 1] : [1, 6, 15, 20, 15, 6, 1];
    const sum = kernel.reduce((total, value) => total + value, 0), divisor = sum * sum;
    const rows = [];
    for (let index = 0; index < kernel.length; index++) {
      const row = new Uint16Array(width * channels);
      PdfUnsharpMask.row(bytes, width, Math.max(0, Math.min(height - 1, index - radius)), row, kernel, radius, channels);
      rows.push(row);
    }
    for (let y = 0; y < height; y++) {
      if ((y & 31) === 0 && cancelled()) throw new Error('Clarity request cancelled');
      for (let x = 0; x < width; x++) {
        const pixel = (y * width + x) * 4;
        if (bytes[pixel + 3] !== 255) continue;
        for (let channel = 0; channel < channels; channel++) {
          const index = x * channels + channel;
          let blur = 0;
          for (let row = 0; row < kernel.length; row++) blur += rows[row][index] * kernel[row];
          const difference = bytes[pixel + channel] - blur / divisor;
          if (difference > -2 && difference < 2) continue;
          let adjustment = amount * difference;
          if (adjustment > maxChange) adjustment = maxChange;
          else if (adjustment < -maxChange) adjustment = -maxChange;
          let value = Math.round(bytes[pixel + channel] + adjustment);
          if (value < 0) value = 0;
          else if (value > 255) value = 255;
          bytes[pixel + channel] = value;
          if (channels === 1) { bytes[pixel + 1] = value; bytes[pixel + 2] = value; }
        }
      }
      const scratch = rows.shift();
      // 下边界复用尚未修改的行快照，不重新读取已经锐化的原位像素。
      if (y + radius + 1 < height) PdfUnsharpMask.row(bytes, width, y + radius + 1, scratch, kernel, radius, channels);
      else scratch.set(rows[rows.length - 1]);
      rows.push(scratch);
    }
  }
  static row(bytes, width, y, target, kernel, radius, channels) {
    const base = y * width * 4;
    for (let x = 0; x < width; x++) {
      let red = 0, green = 0, blue = 0;
      for (let index = 0; index < kernel.length; index++) {
        const column = x + index - radius;
        const sample = base + (column < 0 ? 0 : column >= width ? width - 1 : column) * 4, weight = kernel[index];
        red += bytes[sample] * weight;
        if (channels === 3) { green += bytes[sample + 1] * weight; blue += bytes[sample + 2] * weight; }
      }
      target[x * channels] = red;
      if (channels === 3) { target[x * 3 + 1] = green; target[x * 3 + 2] = blue; }
    }
  }
}

module.exports = { PdfUnsharpMask };
