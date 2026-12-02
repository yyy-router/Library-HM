export class PdfBookLayout {
  static columns(width: number, height: number): number {
    return Number.isFinite(width) && Number.isFinite(height) && width >= 900 && height > 0 && width >= height * 1.25 ? 2 : 1;
  }
  static start(page: number, columns: number): number { return Math.floor(page / columns) * columns; }
}
