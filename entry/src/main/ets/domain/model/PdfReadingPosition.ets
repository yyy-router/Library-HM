export class PdfReadingPosition {
  readonly pageIndex: number;
  readonly pageCount: number;
  constructor(pageIndex: number, pageCount: number) { this.pageIndex = pageIndex; this.pageCount = pageCount; }

  isValid(): boolean {
    return Number.isSafeInteger(this.pageCount) && this.pageCount > 0 && Number.isSafeInteger(this.pageIndex) &&
      this.pageIndex >= 0 && this.pageIndex < this.pageCount;
  }

  get progress(): number { return this.isValid() ? (this.pageIndex + 1) / this.pageCount : 0; }
  get locator(): string { return this.isValid() ? `pdf:v1:${this.pageIndex}:${this.pageCount}` : ''; }

  static parse(locator: string): PdfReadingPosition | undefined {
    const parts = /^pdf:v1:(\d{1,16}):(\d{1,16})$/.exec(locator);
    if (!parts) return undefined;
    const position = new PdfReadingPosition(Number(parts[1]), Number(parts[2]));
    return position.isValid() ? position : undefined;
  }
}
