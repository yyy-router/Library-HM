import { pdfService, pdfViewManager } from '@kit.PDFKit';
import { fileUri } from '@kit.CoreFileKit';
import { AppError } from '../../core/error/AppError';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { PdfDocumentState, PdfReader, PdfViewMode } from '../../domain/service/PdfReader';
import { PdfPanPosition } from '../../domain/model/PdfPanPosition';
import { PdfClarityViewport } from '../../domain/model/PdfClarity';

export class HarmonyPdfReader implements PdfReader {
  readonly controller: pdfViewManager.PdfController = new pdfViewManager.PdfController();
  private started: boolean = false;
  private closed: boolean = false;
  private loading: boolean = false;
  private ready: boolean = false;
  private released: boolean = false;
  private pageCount: number = 0;
  private mode: PdfViewMode = PdfViewMode.Pdf;
  private columns: number = 1;
  private configuring: boolean = false;
  private zoomListener: ((zoom: number) => void) | undefined;
  private turnSerial: number = 0;
  private turnAnimator: ((direction: number, commit: () => void) => void) | undefined;
  private pagePresented: (() => void) | undefined;
  private pendingNavigation: (() => void) | undefined;
  private scroll: pdfViewManager.ScrollParam | undefined;
  private lastViewport: pdfViewManager.ScrollParam | undefined;
  private viewportZoom: number = 0;
  private naturalWidth: number = 0;
  private visibleWidth: number = 0;
  private fittedZoom: number = 0;
  private currentZoom: number = 0;
  private manuallyScaled: boolean = false;
  private verticalDrag: boolean | undefined;
  private horizontalDrag: boolean | undefined;
  private pan: PdfPanPosition | undefined;
  private panTimer: number = -1;
  private viewportListener: ((viewport: PdfClarityViewport) => void) | undefined;
  private clarityGeometryValid: boolean = false;
  private clarityGeometryReusable: boolean = false;

  bindViewport(listener: (viewport: PdfClarityViewport) => void): void { this.viewportListener = listener; }
  clarityViewport(): PdfClarityViewport {
    // 倍率变化只使滚动位置过期，同页几何仍可按所属倍率同步缩放增强图。
    const scroll = this.clarityGeometryValid ? this.scroll : this.clarityGeometryReusable ? this.lastViewport : undefined;
    const scale = this.viewportZoom > 0 ? this.currentZoom / this.viewportZoom : 1;
    const fitScale = this.fittedZoom > 0 ? this.currentZoom / this.fittedZoom : 0;
    return scroll ? new PdfClarityViewport(scroll.offsetX, scroll.offsetY, scroll.pdfWidth * scale, scroll.pdfHeight * scale,
      scroll.viewWidth, scroll.viewHeight, this.isPageFitted(), fitScale) : new PdfClarityViewport(0, 0, 0, 0, 0, 0, this.isPageFitted(), fitScale);
  }
  private publishViewport(): void { if (this.mode === PdfViewMode.Book) this.viewportListener?.(this.clarityViewport()); }

  bindPageTransition(animate: (direction: number, commit: () => void) => void, presented: () => void): void {
    this.turnAnimator = animate; this.pagePresented = presented;
  }

  async open(file: LocalBookFile, initialPage: number, onPage: (page: number) => void,
    onZoom: (zoom: number) => void, mode: PdfViewMode = PdfViewMode.Pdf, columns: number = 1): Promise<PdfDocumentState> {
    if (this.started || this.closed || !file.isValid() || file.format === 'EPUB') {
      throw new AppError('PDF_OPEN', '无法打开本地 PDF，请返回书架重试。');
    }
    this.started = true;
    this.loading = true;
    this.zoomListener = onZoom;
    try {
      const path = file.uri.startsWith('file://') ? new fileUri.FileUri(file.uri).path : file.uri;
      // 每个视图使用独立控制器。加载期间不发布初始页的回调，避免覆盖恢复位置。
      this.controller.registerPageChangedListener((page: number) => {
        if (this.ready && !this.closed && !this.configuring && Number.isInteger(page) && page >= 0 && page < this.pageCount) {
          onPage(page);
          if (this.mode === PdfViewMode.Book) this.pagePresented?.();
        }
      });
      this.controller.registerScaleChangedListener((zoom: number) => {
        if (this.closed || !Number.isFinite(zoom) || zoom <= 0 || Math.abs(zoom - this.currentZoom) < 0.000001) return;
        this.cancelPan();
        this.currentZoom = zoom;
        this.scroll = undefined;
        this.clarityGeometryValid = false;
        this.publishViewport();
        if (this.ready && !this.configuring) {
          this.manuallyScaled = true;
          onZoom(zoom);
        }
      });
      this.controller.registerScrollListener((scroll: pdfViewManager.ScrollParam) => {
        if (!this.closed) this.acceptViewport(scroll);
      });
      const result = await this.controller.loadDocument(path);
      if (this.closed) throw new AppError('PDF_CLOSED', '阅读器已关闭。');
      if (result === pdfService.ParseResult.PARSE_ERROR_PASSWORD || result === pdfService.ParseResult.PARSE_ERROR_CERT) {
        throw new AppError('PDF_PROTECTED', '此 PDF 需要密码或证书，当前暂不支持打开。收藏与历史已保留。');
      }
      if (result !== pdfService.ParseResult.PARSE_SUCCESS) {
        throw new AppError('PDF_PARSE', '无法解析此 PDF，文件可能已损坏或格式不受支持。收藏与历史已保留。');
      }
      this.pageCount = this.controller.getPageCount();
      if (!Number.isSafeInteger(this.pageCount) || this.pageCount < 1) throw new AppError('PDF_PARSE', '此 PDF 没有可阅读的页面。');
      this.mode = mode === PdfViewMode.Book ? PdfViewMode.Book : PdfViewMode.Pdf;
      this.columns = columns === 2 ? 2 : 1;
      this.configure();
      const page = Number.isSafeInteger(initialPage) ? Math.max(0, Math.min(initialPage, this.pageCount - 1)) : 0;
      this.controller.goToPage(page);
      this.ready = true;
      this.publishViewport();
      const current = this.controller.getPageIndex();
      if (!Number.isInteger(current) || current < 0 || current >= this.pageCount) throw new AppError('PDF_PARSE', '无法获取 PDF 页码。');
      const focus = this.mode === PdfViewMode.Book && Math.floor(current / this.columns) === Math.floor(page / this.columns) ? page : current;
      return new PdfDocumentState(this.pageCount, focus, this.controller.getPageZoom());
    } catch (error) {
      this.closed = true;
      this.ready = false;
      if (error instanceof AppError) throw error;
      throw new AppError('PDF_OPEN', 'PDF 打开失败，请返回书架重试。收藏与历史已保留。');
    } finally {
      this.loading = false;
      if (this.closed) this.release();
    }
  }

  goToPage(page: number): Promise<boolean> {
    if (!this.ready || this.closed || !Number.isInteger(page) || page < 0 || page >= this.pageCount) return Promise.resolve(false);
    this.cancelPan();
    this.pendingNavigation?.();
    const serial = ++this.turnSerial;
    const current = this.controller.getPageIndex();
    return new Promise<boolean>((resolve, reject) => {
      let finished = false;
      const finish = (committed: boolean, error?: AppError): void => {
        if (finished) return;
        finished = true;
        if (serial === this.turnSerial) this.pendingNavigation = undefined;
        if (error) reject(error); else resolve(committed);
      };
      this.pendingNavigation = (): void => finish(false);
      const commit = (): void => {
        if (!this.ready || this.closed || serial !== this.turnSerial) { finish(false); return; }
        try {
          this.clarityGeometryValid = false;
          this.clarityGeometryReusable = false;
          this.publishViewport();
          this.controller.goToPage(page);
        } catch { finish(false, new AppError('PDF_NAVIGATION', '暂时无法跳转页面，请重试。')); return; }
        try {
          if (this.mode === PdfViewMode.Book && !this.isPageFitted()) this.controller.setViewOffset(page > current ? 0 : 1, 0, true);
        } catch {
          // 跳页已提交；偏移失败只失效视口，等待下一次滚动更新，不能把已到达页面报为失败。
          this.scroll = undefined; this.lastViewport = undefined;
        }
        finish(true);
      };
      if (this.mode === PdfViewMode.Book && this.turnAnimator && Math.floor(page / this.columns) !== Math.floor(current / this.columns)) {
        this.turnAnimator(page > current ? 1 : -1, commit);
      } else commit();
    });
  }
  setZoom(zoom: number): void {
    if (!this.ready || this.closed || !Number.isFinite(zoom)) return;
    this.controller.setPageFit(pdfService.PageFit.FIT_NONE);
    this.manuallyScaled = true;
    // 单指平移仅由自有手势提交绝对偏移，避免 SDK 拖动与连续滚动重复改写位置。
    this.setPageDrag(false, false);
    this.controller.setPageZoom(Math.max(0.5, Math.min(zoom, 5)));
  }
  fitWidth(): void {
    if (!this.ready || this.closed) return;
    this.cancelPan();
    const page = this.controller.getPageIndex();
    this.configuring = true;
    this.clarityGeometryValid = false;
    this.clarityGeometryReusable = false;
    try {
      this.controller.setPageFit(this.mode === PdfViewMode.Book ? pdfService.PageFit.FIT_PAGE : pdfService.PageFit.FIT_WIDTH);
      this.currentZoom = this.controller.getPageZoom();
      this.fittedZoom = this.mode === PdfViewMode.Book ? this.currentZoom : 0;
      this.manuallyScaled = false;
      this.setPageDrag(false, false);
      this.controller.goToPage(page);
    } finally { this.configuring = false; }
    this.zoomListener?.(this.controller.getPageZoom());
    this.publishViewport();
  }

  setViewMode(mode: PdfViewMode, columns: number = this.columns, pageIndex?: number): number {
    return this.applyViewMode(mode, columns, pageIndex, false);
  }

  private applyViewMode(mode: PdfViewMode, columns: number, pageIndex: number | undefined, preserveZoom: boolean): number {
    if (!this.ready || this.closed || (mode !== PdfViewMode.Pdf && mode !== PdfViewMode.Book)) {
      throw new AppError('PDF_VIEW_MODE', 'PDF 尚未就绪，无法切换视图。');
    }
    const previous = this.mode, previousColumns = this.columns;
    const previousZoom = this.manuallyScaled ? this.currentZoom : undefined;
    this.turnSerial++;
    this.pendingNavigation?.(); this.pendingNavigation = undefined;
    const page = pageIndex !== undefined && Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < this.pageCount ? pageIndex : this.controller.getPageIndex();
    this.configuring = true;
    try {
      this.mode = mode; this.columns = columns === 2 ? 2 : 1;
      this.configure(preserveZoom && mode === previous ? previousZoom : undefined); this.controller.goToPage(page);
      return this.controller.getPageZoom();
    } catch {
      this.mode = previous; this.columns = previousColumns;
      try { this.configure(previousZoom); this.controller.goToPage(page); } catch { /* 保留可返回的阅读界面。 */ }
      throw new AppError('PDF_VIEW_MODE', '暂时无法切换阅读视图，请重试。');
    } finally { this.configuring = false; }
  }

  setColumns(columns: number, pageIndex?: number): number { return this.applyViewMode(this.mode, columns, pageIndex, true); }

  isPageFitted(): boolean {
    return this.ready && !this.closed && this.fittedZoom > 0 && this.currentZoom <= this.fittedZoom * 1.005;
  }

  canTurnAtEdge(direction: number): boolean {
    if (!this.ready || this.closed || this.mode !== PdfViewMode.Book || (direction !== 1 && direction !== -1)) return false;
    if (this.pan) return direction < 0 ? this.pan.offsetX * this.pan.rangeX <= 8 : (1 - this.pan.offsetX) * this.pan.rangeX <= 8;
    const zoom = this.currentZoom;
    if (this.fittedZoom > 0 && zoom <= this.fittedZoom * 1.005) return true;
    // 缩放可能不产生新的滚动回调。保留页面固有宽度，单独更新偏移有效性。
    if (Number.isFinite(zoom) && zoom > 0) {
      if (this.naturalWidth > 0 && this.visibleWidth > 0) {
        if (this.naturalWidth * zoom <= this.visibleWidth + 8) return true;
      } else if (this.fittedZoom > 0 && zoom <= this.fittedZoom * 1.005) return true;
    }
    const scroll = this.scroll;
    if (!scroll || !Number.isFinite(scroll.offsetX) || !Number.isFinite(scroll.pdfWidth) || !Number.isFinite(scroll.viewWidth) ||
      scroll.pdfWidth <= 0 || scroll.viewWidth <= 0) return false;
    // 真机中 offsetX 是可滚动范围的归一化位置，0.5 为中点。
    const range = Math.max(0, scroll.pdfWidth - scroll.viewWidth);
    const offset = Math.max(0, Math.min(1, scroll.offsetX)) * range;
    return direction < 0 ? offset <= 8 : offset >= range - 8;
  }

  private configure(manualZoom?: number): void {
    this.cancelPan();
    this.clarityGeometryValid = false;
    this.clarityGeometryReusable = false;
    this.scroll = undefined; this.lastViewport = undefined; this.viewportZoom = 0; this.naturalWidth = 0; this.visibleWidth = 0;
    const book = this.mode === PdfViewMode.Book;
    this.controller.setPageLayout(book && this.columns === 2 ? pdfService.PageLayout.LAYOUT_DOUBLE : pdfService.PageLayout.LAYOUT_SINGLE);
    this.controller.setPageContinuous(!book);
    this.controller.setPageFit(book ? pdfService.PageFit.FIT_PAGE : pdfService.PageFit.FIT_WIDTH);
    this.currentZoom = this.controller.getPageZoom();
    this.fittedZoom = book ? this.currentZoom : 0;
    this.manuallyScaled = false;
    if (manualZoom !== undefined && Number.isFinite(manualZoom) && manualZoom > 0) {
      this.controller.setPageFit(pdfService.PageFit.FIT_NONE);
      this.controller.setPageZoom(manualZoom);
      this.currentZoom = this.controller.getPageZoom();
      this.manuallyScaled = true;
    }
    this.verticalDrag = undefined; this.horizontalDrag = undefined;
    this.setPageDrag(false, false);
    this.publishViewport();
  }

  private setPageDrag(vertical: boolean, horizontal: boolean): void {
    if (this.verticalDrag === vertical && this.horizontalDrag === horizontal) return;
    const previous = this.verticalDrag, previousHorizontal = this.horizontalDrag;
    this.verticalDrag = vertical; this.horizontalDrag = horizontal;
    try { this.controller.enablePageDrag(vertical, horizontal); }
    catch {
      this.verticalDrag = previous; this.horizontalDrag = previousHorizontal;
      throw new AppError('PDF_GESTURE', '暂时无法调整页面拖动，请重试。');
    }
  }

  private acceptViewport(scroll: pdfViewManager.ScrollParam): void {
    const previous = this.lastViewport;
    const resized = !previous || previous.pdfWidth !== scroll.pdfWidth || previous.pdfHeight !== scroll.pdfHeight ||
      previous.viewWidth !== scroll.viewWidth || previous.viewHeight !== scroll.viewHeight;
    if (resized) {
      let zoom = this.currentZoom;
      // 尺寸变化时校准一次几何所属倍率，兼容视口先于倍率回调；普通平移不轮询 SDK。
      if (this.mode === PdfViewMode.Book && this.ready && !this.configuring) {
        try {
          const actual = this.controller.getPageZoom();
          if (Number.isFinite(actual) && actual > 0) zoom = actual;
        } catch { /* SDK 忙时保留倍率缓存，后续尺寸回调可再次校准。 */ }
      }
      this.viewportZoom = zoom;
      if (Number.isFinite(zoom) && zoom > 0 && Number.isFinite(scroll.pdfWidth) && scroll.pdfWidth > 0 &&
        Number.isFinite(scroll.viewWidth) && scroll.viewWidth > 0) {
        this.naturalWidth = scroll.pdfWidth / zoom;
        this.visibleWidth = scroll.viewWidth;
      }
    }
    // 保留自有快照，避免 SDK 复用参数对象时覆盖上一组尺寸和倍率关联。
    this.lastViewport = { offsetX: scroll.offsetX, offsetY: scroll.offsetY, pdfWidth: scroll.pdfWidth,
      pdfHeight: scroll.pdfHeight, viewWidth: scroll.viewWidth, viewHeight: scroll.viewHeight };
    this.scroll = this.lastViewport;
    this.clarityGeometryValid = this.mode === PdfViewMode.Book;
    this.clarityGeometryReusable = this.mode === PdfViewMode.Book;
    this.publishViewport();
  }

  beginPan(): void {
    this.cancelPan();
    const scroll = this.scroll ?? this.lastViewport;
    if (!this.ready || this.closed || !scroll ||
      (this.mode === PdfViewMode.Book && this.fittedZoom > 0 && this.currentZoom <= this.fittedZoom * 1.005)) return;
    const scale = this.viewportZoom > 0 ? this.currentZoom / this.viewportZoom : 1;
    const pan = new PdfPanPosition(scroll.offsetX, scroll.offsetY, scroll.pdfWidth * scale, scroll.pdfHeight * scale,
      scroll.viewWidth, scroll.viewHeight);
    if (pan.isValid()) this.pan = pan;
  }
  movePan(dx: number, dy: number): void {
    if (!this.pan?.move(dx, dy) || this.panTimer >= 0) return;
    const pan = this.pan;
    // 合并高频输入；移动时使用已有页图，抬手后仅进行一次清晰重绘。
    this.panTimer = setTimeout(() => {
      this.panTimer = -1;
      if (this.pan === pan && this.ready && !this.closed) this.applyPan(pan, false);
    }, 8);
  }
  finishPan(): void {
    const pan = this.pan;
    this.cancelPan();
    if (pan?.hasMoved && this.ready && !this.closed) this.applyPan(pan, true);
  }
  cancelPan(): void {
    if (this.panTimer >= 0) clearTimeout(this.panTimer);
    this.panTimer = -1; this.pan = undefined;
  }
  private applyPan(pan: PdfPanPosition, refresh: boolean): void {
    try {
      this.controller.setViewOffset(pan.offsetX, pan.offsetY, refresh);
      if (this.lastViewport) {
        this.lastViewport.offsetX = pan.offsetX; this.lastViewport.offsetY = pan.offsetY;
        this.scroll = this.lastViewport;
        // 同页几何可跟随倍率；已提交的偏移同步到增强层，不能借用上一页的尺寸。
        this.clarityGeometryValid = this.clarityGeometryReusable;
        this.publishViewport();
      }
    }
    catch { /* 渲染忙时由下一次输入或抬手重新提交，不抛出触摸回调异常。 */ }
  }

  close(): void {
    this.cancelPan();
    this.closed = true; this.ready = false;
    this.turnSerial++; this.turnAnimator = undefined; this.pagePresented = undefined;
    this.viewportListener = undefined;
    this.pendingNavigation?.(); this.pendingNavigation = undefined;
    // PDFKit 无取消加载接口；等待本次加载结束再释放，不并发释放正在解析的文件。
    if (!this.loading && this.started) this.release();
  }
  private release(): void {
    if (this.released) return;
    this.released = true;
    try { this.controller.releaseDocument(); } catch { /* 释放失败不输出路径或文档内容。 */ }
  }
}
