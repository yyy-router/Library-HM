export class EpubReadingPosition {
  readonly path: string;
  readonly domPos: string;
  readonly fraction: number;
  readonly pageIndex: number;
  constructor(path: string, domPos: string = '', fraction: number = 0, pageIndex: number = 0) {
    this.path = path; this.domPos = domPos; this.fraction = fraction; this.pageIndex = pageIndex;
  }
  isValid(): boolean {
    return !!this.path && this.path.length <= 4096 && !/[\x00-\x1f]/.test(this.path) &&
      typeof this.domPos === 'string' && this.domPos.length <= 8192 && !/[\x00-\x1f]/.test(this.domPos) &&
      Number.isFinite(this.fraction) && this.fraction >= 0 && this.fraction <= 1 && Number.isSafeInteger(this.pageIndex) && this.pageIndex >= 0;
  }
  get locator(): string { return `epub:readerkit:v1:${encodeURIComponent(this.path)}:${encodeURIComponent(this.domPos)}:${Math.round(this.fraction * 1000000)}`; }
  static parse(locator: string): EpubReadingPosition | undefined {
    const match = /^epub:readerkit:v1:([^:]+):([^:]*):(\d+)$/.exec(locator);
    if (!match || locator.length > 50000) return undefined;
    try {
      const result = new EpubReadingPosition(decodeURIComponent(match[1]), decodeURIComponent(match[2]), Number(match[3]) / 1000000);
      return result.isValid() ? result : undefined;
    } catch { return undefined; }
  }
}
