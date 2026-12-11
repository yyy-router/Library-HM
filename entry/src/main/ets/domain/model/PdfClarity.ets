export enum PdfClarityMode { Off = 'off', Light = 'light', Standard = 'standard' }

export class PdfClarityImage {
  readonly source: string;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly byteLength: number;
  constructor(source: string, pageWidth: number, pageHeight: number, pixelWidth: number = pageWidth, pixelHeight: number = pageHeight,
    byteLength: number = pixelWidth * pixelHeight * 4) {
    this.source = source; this.pageWidth = pageWidth; this.pageHeight = pageHeight;
    this.pixelWidth = pixelWidth; this.pixelHeight = pixelHeight;
    this.byteLength = byteLength;
  }
}

export class PdfClarityViewport {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly pdfWidth: number;
  readonly pdfHeight: number;
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly fitted: boolean;
  readonly fitScale: number;
  constructor(x: number = 0, y: number = 0, width: number = 0, height: number = 0, viewWidth: number = 0, viewHeight: number = 0,
    fitted: boolean = false, fitScale: number = 0) {
    this.offsetX = x; this.offsetY = y; this.pdfWidth = width; this.pdfHeight = height;
    this.viewWidth = viewWidth; this.viewHeight = viewHeight;
    this.fitted = fitted;
    this.fitScale = fitScale > 0 ? fitScale : fitted ? 1 : 0;
  }
  isValid(): boolean {
    return [this.offsetX, this.offsetY, this.pdfWidth, this.pdfHeight, this.viewWidth, this.viewHeight].every(Number.isFinite) &&
      this.pdfWidth > 0 && this.pdfHeight > 0 && this.viewWidth > 0 && this.viewHeight > 0;
  }
}

export class PdfClaritySize {
  static readonly MAX_PIXELS: number = 3 * 1024 * 1024;
  static readonly MAX_SIDE: number = 3072;
  readonly width: number;
  readonly height: number;
  constructor(pageWidth: number, pageHeight: number, targetWidth: number, targetHeight: number) {
    if (![pageWidth, pageHeight, targetWidth, targetHeight].every((value: number) => Number.isFinite(value) && value > 0)) {
      throw new Error('Invalid page dimensions');
    }
    const scale = Math.min(targetWidth / pageWidth, targetHeight / pageHeight,
      PdfClaritySize.MAX_SIDE / pageWidth, PdfClaritySize.MAX_SIDE / pageHeight,
      Math.sqrt(PdfClaritySize.MAX_PIXELS / pageWidth / pageHeight));
    this.width = Math.max(1, Math.floor(pageWidth * scale)); this.height = Math.max(1, Math.floor(pageHeight * scale));
    if (this.width * this.height > PdfClaritySize.MAX_PIXELS) throw new Error('Page image is too large');
  }
}
