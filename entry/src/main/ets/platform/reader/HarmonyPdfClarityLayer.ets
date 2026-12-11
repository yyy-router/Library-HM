import { PdfClarityImage, PdfClarityMode, PdfClaritySize, PdfClarityViewport } from '../../domain/model/PdfClarity';
import { PdfBookLayout } from '../../domain/model/PdfBookLayout';
import { PdfClaritySession } from '../../data/local/PdfClaritySession';
import { HarmonyPdfClarityRenderer } from './HarmonyPdfClarityRenderer';
import { HarmonyPdfClarityImage } from './HarmonyPdfClarityImage';
import { pdfClarityBitmaps } from './HarmonyPdfClarityBitmaps';
import { HarmonyPdfClarityTrace as Trace } from './HarmonyPdfClarityTrace';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';

@Component
export struct HarmonyPdfClarityLayer {
  @StorageProp('appInForeground') @Watch('foregroundChanged') private foreground: boolean = true;
  @Prop @Watch('changed') fileUri: string = '';
  @Prop @Watch('changed') mode: PdfClarityMode = PdfClarityMode.Off;
  @Prop @Watch('changed') pageIndex: number = 0;
  @Prop @Watch('changed') pageCount: number = 0;
  @Prop @Watch('changed') columns: number = 1;
  // 触摸或翻页动画只延后新计算，不切换已经显示的增强页。
  @Prop @Watch('changed') suspended: boolean = false;
  @Prop @Watch('changed') viewport: PdfClarityViewport = new PdfClarityViewport();
  @Prop darkMode: boolean = false;
  @State private frames: PdfClarityImage[] = [];
  @State private failed: boolean = false;
  @State private working: boolean = false;
  private readonly session: PdfClaritySession = new PdfClaritySession(
    (frame: PdfClarityImage) => pdfClarityBitmaps.retain(frame), (frame: PdfClarityImage) => pdfClarityBitmaps.release(frame));
  private readonly renderer: HarmonyPdfClarityRenderer = new HarmonyPdfClarityRenderer();
  private timer: number = -1;
  private prefetchTimer: number = -1;
  private prefetchKey: string = '';
  private active: boolean = false;
  private previousFile: string = '';
  private contentKey: string = '';
  private requestKey: string = '';
  private lastViewport: PdfClarityViewport | undefined;
  private areaWidth: number = 0;
  private areaHeight: number = 0;
  private traceView: number = 0;
  private traceStarted: number = 0;
  private contentStarted: number = 0;
  private readonly readyFrames: Set<string> = new Set<string>();
  private traceComplete: boolean = false;

  private beginTrace(): void {
    this.traceView = Trace.nextView(); this.traceStarted = this.frames.length === 0 ? this.contentStarted : Trace.now();
    this.readyFrames.clear(); this.traceComplete = false;
    Trace.view(this.traceView, 'start', 0, this.columns);
  }
  private framesReady(cacheHits: number): void {
    Trace.view(this.traceView, 'frames-ready', Trace.now() - this.traceStarted, this.frames.length, cacheHits);
    this.frames.forEach((frame: PdfClarityImage) => Trace.view(this.traceView, 'frame-job', 0, pdfClarityBitmaps.traceId(frame)));
  }
  private imageReady(frame: PdfClarityImage): void {
    if (!this.active || this.traceView === 0 || this.traceComplete || !this.frames.includes(frame) || this.working || this.timer >= 0) return;
    this.readyFrames.add(frame.source);
    if (this.frames.every((item: PdfClarityImage) => this.readyFrames.has(item.source))) {
      this.traceComplete = true; Trace.view(this.traceView, 'view-ready', Trace.now() - this.traceStarted, this.frames.length);
    }
  }

  aboutToAppear(): void { this.active = true; this.changed(); }
  aboutToDisappear(): void { this.active = false; this.cancel(); this.session.clear(); this.renderer.release(); }
  private replaceFrames(frames: PdfClarityImage[]): void {
    const previous = this.frames; this.frames = frames;
    previous.forEach((frame: PdfClarityImage) => this.session.release(frame));
  }
  private foregroundChanged(): void {
    if (this.foreground) this.changed();
    else { this.clearTimer(); this.clearPrefetch(); this.renderer.cancel(); this.session.invalidate(); this.working = false; }
  }
  private clearPrefetch(): void {
    if (this.prefetchTimer >= 0) clearTimeout(this.prefetchTimer);
    this.prefetchTimer = -1; this.prefetchKey = '';
  }
  private clearTimer(): void {
    if (this.timer >= 0) clearTimeout(this.timer);
    this.timer = -1;
  }
  private cancel(keepFrames: boolean = false): void {
    if (this.traceView !== 0 && !this.traceComplete) Trace.view(this.traceView, 'cancelled', Trace.now() - this.traceStarted);
    this.traceView = 0; this.readyFrames.clear();
    this.clearTimer(); this.clearPrefetch(); this.renderer.cancel(); this.session.invalidate();
    if (!keepFrames) this.replaceFrames([]);
    this.working = false; this.requestKey = '';
  }
  private canDisplay(): boolean {
    const viewport = this.viewportForDisplay();
    return viewport.isValid() || ((viewport.fitted || this.lastViewport?.fitted === true) && this.hasFitScale(viewport));
  }
  private hasFitScale(viewport: PdfClarityViewport): boolean { return Number.isFinite(viewport.fitScale) && viewport.fitScale > 0; }
  private viewportForDisplay(): PdfClarityViewport {
    if (this.viewport.isValid()) return this.viewport;
    if (this.frames.length === 0 && !this.viewport.fitted) return this.viewport;
    const previous = this.lastViewport;
    if (previous && this.hasFitScale(previous) && this.hasFitScale(this.viewport)) {
      if (previous.isValid()) {
        const scale = this.viewport.fitScale / previous.fitScale;
        return new PdfClarityViewport(previous.offsetX, previous.offsetY, previous.pdfWidth * scale, previous.pdfHeight * scale,
          previous.viewWidth, previous.viewHeight, this.viewport.fitted, this.viewport.fitScale);
      }
      const width = this.totalWidth(), height = this.maxHeight();
      if (previous.fitted && width > 0 && height > 0 && this.areaWidth > 0 && this.areaHeight > 0) {
        const scale = Math.min(this.areaWidth / width, this.areaHeight / height) * this.viewport.fitScale;
        return new PdfClarityViewport(previous.offsetX, previous.offsetY, width * scale, height * scale,
          this.areaWidth, this.areaHeight, this.viewport.fitted, this.viewport.fitScale);
      }
    }
    return this.viewport.fitted && this.hasFitScale(this.viewport) ? this.viewport : previous ?? this.viewport;
  }
  private hasEnhancedPage(): boolean {
    return this.mode !== PdfClarityMode.Off && this.frames.length > 0 && (this.canDisplay() || this.lastViewport !== undefined);
  }
  private coverColor(): ResourceColor { return this.mode === PdfClarityMode.Off ? Color.Transparent : ReaderTheme.SURFACE; }
  private renderScale(): number {
    const viewport = this.hasFitScale(this.viewport) ? this.viewport : this.lastViewport;
    return viewport && this.hasFitScale(viewport) ? viewport.fitScale : 1;
  }
  private renderWidth(): number {
    return Math.ceil((this.viewport.isValid() ? this.viewport.pdfWidth : this.areaWidth * this.renderScale()) / this.columns / 128) * 128;
  }
  private renderHeight(): number {
    return Math.ceil((this.viewport.isValid() ? this.viewport.pdfHeight : this.areaHeight * this.renderScale()) / 128) * 128;
  }
  private sufficientResolution(width: number, height: number, count: number): boolean {
    if (this.frames.length !== count) return false;
    return this.frames.every((frame: PdfClarityImage) => {
      const size = new PdfClaritySize(frame.pageWidth, frame.pageHeight, width, height);
      return frame.pixelWidth >= size.width && frame.pixelHeight >= size.height;
    });
  }
  private changed(): void {
    if (this.previousFile !== this.fileUri || this.mode === PdfClarityMode.Off) {
      this.session.clear(); this.renderer.release();
    }
    this.previousFile = this.fileUri;
    if (!this.active || !this.fileUri || this.mode === PdfClarityMode.Off || this.pageCount < 1 ||
      (this.columns !== 1 && this.columns !== 2) || this.pageIndex < 0 || this.pageIndex >= this.pageCount) {
      this.cancel(); this.contentKey = ''; this.lastViewport = undefined; this.failed = false; return;
    }
    const first = PdfBookLayout.start(this.pageIndex, this.columns), count = Math.min(this.columns, this.pageCount - first);
    const content = `${this.fileUri}:${this.mode}:${first}:${count}:${this.columns}`;
    if (content !== this.contentKey) {
      this.cancel(); this.contentKey = content; this.contentStarted = Trace.now(); this.lastViewport = undefined; this.failed = false;
    }
    const displayViewport = this.viewportForDisplay();
    if (displayViewport.isValid() || (!this.lastViewport && displayViewport.fitted && this.hasFitScale(displayViewport))) {
      this.lastViewport = displayViewport;
    }
    if (!Number.isFinite(this.areaWidth) || !Number.isFinite(this.areaHeight) || this.areaWidth <= 0 || this.areaHeight <= 0 ||
      !this.canDisplay()) { this.clearTimer(); return; }
    const width = this.renderWidth(), height = this.renderHeight(), request = `${content}:${width}:${height}`;
    if (this.sufficientResolution(width, height, count)) {
      this.clearTimer(); this.requestKey = request; this.schedulePrefetch(); return;
    }
    if (request !== this.requestKey) { this.cancel(true); this.requestKey = request; this.failed = false; }
    if (this.traceView === 0) this.beginTrace();
    // 偏移、重复几何和触摸状态不改变位图身份，不取消正在计算的同一页。
    if (this.suspended) { this.clearTimer(); if (this.prefetchTimer >= 0) this.clearPrefetch(); }
    if (this.working || this.timer >= 0 || this.failed) return;
    const cached: PdfClarityImage[] = [];
    for (let index = first; index < first + count; index++) {
      const frame = this.session.get(`${index}:${width}:${height}:${this.mode}`);
      if (!frame) break;
      cached.push(frame);
    }
    if (cached.length === count) {
      const owned: PdfClarityImage[] = [];
      try { cached.forEach((frame: PdfClarityImage) => owned.push(this.session.acquire(frame))); }
      catch { owned.forEach((frame: PdfClarityImage) => this.session.release(frame)); this.session.clear(); this.failed = true; return; }
      this.replaceFrames(owned); this.framesReady(count); this.schedulePrefetch(); return;
    }
    if (this.suspended || !this.foreground) return;
    const version = this.session.invalidate();
    this.timer = setTimeout(() => { this.timer = -1; this.render(version); }, 40);
  }
  private async render(version: number): Promise<void> {
    if (!this.active || !this.session.isCurrent(version)) return;
    this.working = true;
    Trace.view(this.traceView, 'render-start', Trace.now() - this.traceStarted);
    const first = PdfBookLayout.start(this.pageIndex, this.columns), count = Math.min(this.columns, this.pageCount - first);
    const width = this.renderWidth(), height = this.renderHeight();
    const uri = this.fileUri, mode = this.mode, frames: PdfClarityImage[] = [];
    let adopted = false;
    try {
      for (let index = first; index < first + count; index++) {
        const key = `${index}:${width}:${height}:${mode}`;
        const frame = await this.session.load(version, key, () => this.renderer.render(uri, index, width, height, mode,
          () => this.active && this.session.isCurrent(version)));
        if (!frame) return;
        frames.push(frame);
        if (!this.active || !this.session.isCurrent(version)) return;
      }
      this.replaceFrames(frames); adopted = true; this.framesReady(0);
    } catch {
      if (this.active && this.session.isCurrent(version)) this.failed = true;
    } finally {
      if (!adopted) frames.forEach((frame: PdfClarityImage) => this.session.release(frame));
      if (this.active && this.session.isCurrent(version)) { this.working = false; if (adopted) this.schedulePrefetch(); }
    }
  }
  private schedulePrefetch(): void {
    if (!this.active || !this.foreground || this.suspended || this.working || this.failed || !this.canDisplay() || this.frames.length === 0) {
      if (this.prefetchTimer >= 0) this.clearPrefetch();
      return;
    }
    const first = PdfBookLayout.start(this.pageIndex, this.columns) + this.columns;
    if (first >= this.pageCount) return;
    const width = this.renderWidth(), height = this.renderHeight(), uri = this.fileUri, mode = this.mode;
    const key = `${uri}:${mode}:${first}:${width}:${height}`, version = this.session.currentRevision;
    if (key === this.prefetchKey) return;
    this.clearPrefetch(); this.prefetchKey = key;
    this.prefetchTimer = setTimeout(() => {
      this.prefetchTimer = -1; this.prefetch(version, first, width, height, uri, mode, key);
    }, 300);
  }
  private async prefetch(version: number, first: number, width: number, height: number, uri: string, mode: PdfClarityMode, key: string): Promise<void> {
    try {
      for (let index = first; index < Math.min(first + 2, this.pageCount); index++) {
        if (!this.active || !this.foreground || !this.session.isCurrent(version) || this.prefetchKey !== key) return;
        if (this.suspended) { this.prefetchKey = ''; return; }
        await this.session.preload(version, `${index}:${width}:${height}:${mode}`, () => this.renderer.render(uri, index, width, height, mode,
          () => this.active && this.foreground && this.session.isCurrent(version) && this.prefetchKey === key, true));
      }
    } catch { /* 预取失败不覆盖当前页，也不自动反复重试。 */ }
  }
  private imageFailed(): void {
    const request = this.requestKey;
    this.cancel(); this.requestKey = request; this.session.clear(); this.failed = true;
  }
  private totalWidth(): number { return this.frames.reduce((sum: number, frame: PdfClarityImage) => sum + frame.pageWidth, 0); }
  private displayWidth(): number {
    const viewport = this.viewportForDisplay();
    if (viewport.isValid()) return viewport.pdfWidth;
    const width = this.totalWidth();
    const height = this.maxHeight();
    return width > 0 && height > 0 ? width * Math.min(this.areaWidth / width, this.areaHeight / height) * viewport.fitScale : 0;
  }
  private maxHeight(): number { return this.frames.reduce((max: number, frame: PdfClarityImage) => Math.max(max, frame.pageHeight), 0); }
  private displayHeight(): number {
    const viewport = this.viewportForDisplay();
    if (viewport.isValid()) return viewport.pdfHeight;
    const total = this.totalWidth();
    return total > 0 ? this.displayWidth() * this.maxHeight() / total : 0;
  }
  private imageScale(): number {
    const width = this.totalWidth(), height = this.maxHeight();
    return width > 0 && height > 0 ? Math.min(this.displayWidth() / width, this.displayHeight() / height) : 0;
  }
  private imageWidth(frame: PdfClarityImage): number { return frame.pageWidth * this.imageScale(); }
  private imageHeight(frame: PdfClarityImage): number { return frame.pageHeight * this.imageScale(); }
  private imageLeft(index: number): number {
    let previous = 0;
    for (let item = 0; item < index; item++) previous += this.frames[item].pageWidth;
    return (this.displayWidth() - this.totalWidth() * this.imageScale()) / 2 + previous * this.imageScale();
  }
  private imageTop(frame: PdfClarityImage): number { return (this.displayHeight() - this.imageHeight(frame)) / 2; }
  private pageOffset(horizontal: boolean): number {
    const viewport = this.viewportForDisplay();
    const content = horizontal ? this.displayWidth() : this.displayHeight();
    const size = viewport.isValid() ? (horizontal ? viewport.viewWidth : viewport.viewHeight) :
      (horizontal ? this.areaWidth : this.areaHeight);
    const offset = horizontal ? viewport.offsetX : viewport.offsetY;
    return content <= size ? (size - content) / 2 : -Math.max(0, Math.min(1, offset)) * (content - size);
  }
  private vp(pixels: number): number { return this.getUIContext().px2vp(pixels); }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.hasEnhancedPage()) {
        Stack({ alignContent: Alignment.TopStart }) {
          ForEach(this.frames, (frame: PdfClarityImage, index: number) => {
            HarmonyPdfClarityImage({ frame: frame, darkMode: this.darkMode,
              onReady: () => this.imageReady(frame),
              onFailure: () => { if (this.active && this.frames.includes(frame)) this.imageFailed(); } })
              .width(this.vp(this.imageWidth(frame))).height(this.vp(this.imageHeight(frame)))
              .position({ x: this.vp(this.imageLeft(index)), y: this.vp(this.imageTop(frame)) })
          }, (frame: PdfClarityImage) => frame.source)
        }
        .width(this.vp(this.displayWidth())).height(this.vp(this.displayHeight()))
        .backgroundColor(ReaderTheme.SURFACE).renderGroup(true)
        .translate({ x: this.vp(this.pageOffset(true)), y: this.vp(this.pageOffset(false)) })
      }
      if (this.failed) {
        Text(this.hasEnhancedPage() ? '增强更新失败，已保留当前增强页。' : '页面增强失败，请在阅读设置中切换档位重试。')
          .fontSize(12).fontColor(ReaderTheme.DANGER)
          .padding(8).backgroundColor(ReaderTheme.SURFACE).borderRadius(8).margin(8)
      } else if (this.mode !== PdfClarityMode.Off && !this.hasEnhancedPage()) {
        LoadingProgress().width(32).height(32).color(ReaderTheme.BLUE).align(Alignment.Center)
      } else if (this.working) {
        LoadingProgress().width(18).height(18).color(ReaderTheme.BLUE).margin(12).align(Alignment.TopEnd)
      }
    }
    // None 仅跳过自身，子节点命中仍可能挡住同级 PDF；Transparent 保证下层参与双指触摸。
    .width('100%').height('100%').backgroundColor(this.coverColor()).clip(true).hitTestBehavior(HitTestMode.Transparent)
    .onAreaChange((_previous: Area, area: Area) => {
      const width = this.getUIContext().vp2px(Number(area.width)), height = this.getUIContext().vp2px(Number(area.height));
      if (Math.abs(width - this.areaWidth) >= 1 || Math.abs(height - this.areaHeight) >= 1) {
        this.areaWidth = width; this.areaHeight = height; this.changed();
      }
    })
  }
}
