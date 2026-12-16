import { readerCore } from '@kit.ReaderKit';
import { common } from '@kit.AbilityKit';
import { AppError } from '../../core/error/AppError';
import { EpubReadingPosition } from '../../domain/model/EpubReadingPosition';
import { EpubDocument, EpubReader } from '../../domain/service/EpubReader';
import { HarmonyReaderKitDocument } from './HarmonyReaderKitSource';

export class EpubViewport {
  width: number = 0;
  height: number = 0;
  density: number = 1;
  foreground: string = '';
  background: string = '';
  dark: boolean = false;
}

export class HarmonyReaderKitReader implements EpubReader {
  private readonly controller: readerCore.ReaderComponentController;
  private readonly context: common.UIAbilityContext;
  private viewport: EpubViewport;
  private readonly onError: (message: string) => void;
  private document: HarmonyReaderKitDocument | undefined;
  private release: (() => void) | undefined;
  private position: EpubReadingPosition | undefined;
  private changed: (position: EpubReadingPosition) => void = () => {};
  private closed: boolean = false;
  private initialized: boolean = false;
  private fontSize: number = 20;
  private work: Promise<void> = Promise.resolve();
  private nativeWork: Promise<void> = Promise.resolve();
  private pending: ((position?: EpubReadingPosition, error?: AppError) => void) | undefined;
  private expected: string = '';
  private timer: number = -1;
  private resizeTimer: number = -1;
  private layoutRevision: number = 0;
  private appliedLayoutRevision: number = 0;
  private pageListener: (data: readerCore.PageDataInfo) => void = (data: readerCore.PageDataInfo) => this.pageShown(data);
  constructor(controller: readerCore.ReaderComponentController, context: common.UIAbilityContext, viewport: EpubViewport,
    onError: (message: string) => void = () => {}) {
    this.controller = controller; this.context = context; this.viewport = viewport; this.onError = onError;
  }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.work.then(operation); this.work = result.then(() => {}, () => {}); return result;
  }
  initialize(): Promise<void> { return this.enqueue(() => this.initializeCurrent()); }
  private async initializeCurrent(): Promise<void> {
    if (this.closed) throw new AppError('EPUB_CLOSED', '阅读器已关闭。');
    if (this.initialized) return;
    try {
      const request = this.controller.init(this.context);
      this.nativeWork = request.then(() => {}, () => {});
      await request; this.initialized = true;
    } catch { throw new AppError('EPUB_INIT', '原生阅读服务初始化失败，请重试。'); }
  }
  open(document: EpubDocument, position: EpubReadingPosition, fontSize: number,
    onPosition: (position: EpubReadingPosition) => void): Promise<EpubReadingPosition> {
    return this.enqueue(async () => {
      if (this.closed || !(document instanceof HarmonyReaderKitDocument)) throw new AppError('EPUB_READER', '原生 EPUB 阅读服务尚未就绪。');
      this.document = document; this.release = document.hold(); this.fontSize = fontSize; this.changed = onPosition;
      await this.initializeCurrent();
      if (this.closed) throw new AppError('EPUB_CLOSED', '阅读器已关闭。');
      this.controller.registerBookParser(document.parser);
      this.controller.on('pageShow', this.pageListener);
      this.configure();
      this.appliedLayoutRevision = this.layoutRevision;
      const actual = await this.play(position);
      if (!actual) throw new AppError('EPUB_CLOSED', '阅读器已关闭。');
      return actual;
    });
  }
  private configure(): void {
    const value = this.viewport;
    if (!(value.width > 0 && value.height > 0)) throw new AppError('EPUB_VIEWPORT', '阅读区域尚未准备好，请重试。');
    try { this.controller.setPageConfig({ fontName: '系统字体', fontPath: '', fontSize: this.fontSize, fontWeight: 400,
      fontColor: value.foreground, lineHeight: 1.9, nightMode: value.dark, themeColor: value.background,
      themeBgImg: '', flipMode: '1', scaledDensity: value.density, viewPortWidth: value.width, viewPortHeight: value.height });
    } catch { throw new AppError('EPUB_LAYOUT', '阅读布局设置失败，请重试。'); }
  }
  goTo(position: EpubReadingPosition): Promise<EpubReadingPosition | undefined> {
    return this.enqueue(async () => this.closed ? undefined : this.play(position));
  }
  private async play(position: EpubReadingPosition): Promise<EpubReadingPosition | undefined> {
    const spine = this.document?.spines.find((item) => item.idRef === position.path);
    if (this.closed || !spine || !position.isValid()) return undefined;
    this.expected = position.path;
    let complete: (value?: EpubReadingPosition, error?: AppError) => void = () => {};
    const rendered = new Promise<EpubReadingPosition | undefined>((resolve, reject) => {
      complete = (value?: EpubReadingPosition, error?: AppError): void => {
        if (this.pending !== complete) return;
        clearTimeout(this.timer); this.pending = undefined; this.expected = '';
        if (error) reject(error); else resolve(value);
      };
      this.pending = complete;
      this.timer = setTimeout(() => complete(undefined, new AppError('EPUB_TIMEOUT', '章节排版超时，请重试；原阅读位置已保留。')), 30000);
    });
    let request: Promise<void>;
    try {
      request = this.controller.startPlay(spine.index, position.domPos).catch(() => {
        complete(undefined, new AppError('EPUB_RENDER', 'EPUB 章节无法排版，请重试。'));
      });
    } catch {
      complete(undefined, new AppError('EPUB_RENDER', 'EPUB 章节无法排版，请重试。')); request = Promise.resolve();
    }
    this.nativeWork = request;
    const result = await Promise.all([rendered, request]);
    return this.closed ? undefined : result[0];
  }
  private pageShown(data: readerCore.PageDataInfo): void {
    if (this.closed) return;
    if (data.state === readerCore.PageState.OPEN_BOOK_FAIL) {
      const error = new AppError('EPUB_RENDER', 'EPUB 正文排版失败，请重新打开。');
      if (this.pending) this.pending(undefined, error);
      else this.onError(error.message);
      return;
    }
    if (data.state !== readerCore.PageState.PAGE_ON_SHOW) return;
    const spine = this.document?.spines.find((item) => item.index === data.resourceIndex);
    if (!spine || typeof data.startDomPos !== 'string' || !data.startDomPos) return;
    if (this.pending && spine.idRef !== this.expected) return;
    const offset = data.pageOffset;
    // pageOffset 是本节页序号，不能当成 0–1 比例；DOM 锚点才用于恢复。
    const fraction = this.document?.chapterFraction(spine.index, data.endDomPos) ?? 0;
    // 章节读完后恢复到已展示的最后字符，避免页首重排对齐到前一页而回退进度。
    const anchor = fraction === 1 ? data.endDomPos : data.startDomPos;
    const actual = new EpubReadingPosition(spine.idRef, anchor, fraction,
      Number.isSafeInteger(offset) && offset >= 0 ? offset : 0, data.startDomPos);
    if (!actual.isValid()) return;
    this.position = actual; this.changed(actual); this.pending?.(actual);
    if (this.appliedLayoutRevision !== this.layoutRevision) this.scheduleLayout(0);
  }
  async capture(): Promise<EpubReadingPosition | undefined> { return this.closed ? undefined : this.position; }
  turnPage(next: boolean): void {
    try { if (!this.closed && this.initialized && !this.pending) this.controller.flipPage(next); }
    catch { throw new AppError('EPUB_TURN', '暂时无法翻页，请重试。'); }
  }
  setFontSize(size: number): Promise<EpubReadingPosition | undefined> {
    return this.enqueue(async () => {
      if (this.closed || !this.position) return undefined;
      const anchor = this.position; this.fontSize = size; this.configure(); return this.play(anchor);
    });
  }
  updateViewport(viewport: EpubViewport): void {
    const themeChanged = this.viewport.dark !== viewport.dark || this.viewport.foreground !== viewport.foreground || this.viewport.background !== viewport.background;
    this.viewport = viewport;
    this.layoutRevision++;
    this.scheduleLayout(themeChanged ? 0 : 120);
  }
  private scheduleLayout(delay: number): void {
    clearTimeout(this.resizeTimer);
    if (this.closed || !this.initialized || !this.position || this.appliedLayoutRevision === this.layoutRevision) return;
    this.resizeTimer = setTimeout(() => {
      this.enqueue(async () => {
        if (this.closed || !this.position || this.appliedLayoutRevision === this.layoutRevision) return;
        const anchor = this.position;
        this.configure(); this.appliedLayoutRevision = this.layoutRevision;
        await this.play(anchor);
      }).catch(() => { if (!this.closed) this.onError('阅读布局调整失败，请重新打开。'); });
    }, delay);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer); clearTimeout(this.resizeTimer); this.pending?.(); this.changed = () => {};
    this.work.then(async () => {
      await this.nativeWork;
      try {
        if (this.initialized) { this.controller.off('pageShow', this.pageListener); this.controller.releaseBook(); }
        this.release?.(); this.release = undefined; this.document = undefined;
      } catch { /* 释放结果不确定时保留缓存，避免删除 SDK 仍使用的资源。 */ }
    });
  }
}
