import { PdfClarityImage } from '../../domain/model/PdfClarity';

// 缓存拥有一份引用，load/acquire 为显示方增加独立引用；预取不持有显示引用。
export class PdfClaritySession {
  private revision: number = 0;
  private readonly cache: Map<string, PdfClarityImage> = new Map<string, PdfClarityImage>();
  private readonly pending: Map<string, Promise<PdfClarityImage | undefined>> = new Map<string, Promise<PdfClarityImage | undefined>>();
  private bytes: number = 0;
  private readonly retainFrame: (frame: PdfClarityImage) => void;
  private readonly releaseFrame: (frame: PdfClarityImage) => void;
  constructor(retain: (frame: PdfClarityImage) => void = () => {}, release: (frame: PdfClarityImage) => void = () => {}) {
    this.retainFrame = retain; this.releaseFrame = release;
  }
  invalidate(): number { this.pending.clear(); return ++this.revision; }
  isCurrent(revision: number): boolean { return revision === this.revision; }
  clear(): void {
    this.invalidate(); this.cache.forEach((frame: PdfClarityImage) => this.releaseFrame(frame));
    this.cache.clear(); this.bytes = 0;
  }
  get cachedCount(): number { return this.cache.size; }
  get currentRevision(): number { return this.revision; }
  get cachedBytes(): number { return this.bytes; }
  get(key: string): PdfClarityImage | undefined {
    const frame = this.cache.get(key);
    if (frame) { this.cache.delete(key); this.cache.set(key, frame); }
    return frame;
  }
  acquire(frame: PdfClarityImage): PdfClarityImage { this.retainFrame(frame); return frame; }
  release(frame: PdfClarityImage): void { this.releaseFrame(frame); }
  async load(revision: number, key: string, render: () => Promise<PdfClarityImage>): Promise<PdfClarityImage | undefined> {
    const frame = await this.obtain(revision, key, render);
    return frame && this.isCurrent(revision) ? this.acquire(frame) : undefined;
  }
  async preload(revision: number, key: string, render: () => Promise<PdfClarityImage>): Promise<void> {
    await this.obtain(revision, key, render);
  }
  private async obtain(revision: number, key: string, render: () => Promise<PdfClarityImage>): Promise<PdfClarityImage | undefined> {
    if (!this.isCurrent(revision)) return undefined;
    const cached = this.get(key);
    if (cached) return cached;
    const existing = this.pending.get(key);
    const pending: Promise<PdfClarityImage | undefined> = existing ?? this.render(revision, key, render)
      .finally(() => { if (this.pending.get(key) === pending) this.pending.delete(key); });
    if (!existing) this.pending.set(key, pending);
    const frame = await pending;
    return this.isCurrent(revision) && this.cache.get(key) === frame ? frame : undefined;
  }
  private async render(revision: number, key: string, render: () => Promise<PdfClarityImage>): Promise<PdfClarityImage | undefined> {
    const frame = await render();
    if (!this.isCurrent(revision)) { this.releaseFrame(frame); return undefined; }
    if (!frame.source.startsWith('bitmap:') || frame.source.length > 256 || !Number.isSafeInteger(frame.byteLength) ||
      frame.byteLength <= 0 || frame.byteLength > 48 * 1024 * 1024 ||
      !Number.isFinite(frame.pageWidth) || !Number.isFinite(frame.pageHeight) || frame.pageWidth <= 0 || frame.pageHeight <= 0) {
      this.releaseFrame(frame); throw new Error('Invalid enhanced page');
    }
    const previous = this.cache.get(key);
    if (previous) { this.bytes -= previous.byteLength; this.releaseFrame(previous); }
    this.cache.set(key, frame); this.bytes += frame.byteLength;
    while (this.cache.size > 4 || this.bytes > 48 * 1024 * 1024) {
      const oldest = this.cache.keys().next().value as string, removed = this.cache.get(oldest)!;
      this.bytes -= removed.byteLength; this.cache.delete(oldest); this.releaseFrame(removed);
    }
    return frame;
  }
}
