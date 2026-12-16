import { Book, BookFormat } from '../../domain/model/Book';
import { ReadingTimeService } from '../../domain/service/ReadingTimeTracker';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { EpubReadingPosition } from '../../domain/model/EpubReadingPosition';
import { EpubBookmark } from '../../domain/model/EpubBookmark';
import { EpubBookmarksViewModel } from './EpubBookmarksViewModel';
import { EpubDocument, EpubReader, EpubSource, EpubTocItem } from '../../domain/service/EpubReader';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { ReaderSettingsRepository } from '../../domain/repository/ReaderSettingsRepository';
import { BookFileStore } from '../../domain/service/BookFileStore';
import { AppError } from '../../core/error/AppError';

@Observed
export class EpubReaderViewModel {
  book: Book = new Book('placeholder', '阅读器', '', BookFormat.EPUB, '');
  ready: boolean = false;
  busy: boolean = false;
  navigating: boolean = false;
  message: string = '';
  saveFailed: boolean = false;
  renderFailed: boolean = false;
  fontSaveFailed: boolean = false;
  settingsMessage: string = '';
  fontSize: number = 20;
  showPageButtons: boolean = false;
  settingsSaving: boolean = false;
  progress: number = 0;
  chapterIndex: number = 0;
  pageIndex: number = 0;
  chapterCount: number = 0;
  chapterTitle: string = '';
  toc: EpubTocItem[] = [];
  surfaceVersion: number = 0;
  invalidLocalFile: LocalBookFile | undefined;
  readonly bookmarks: EpubBookmarksViewModel;
  private document: EpubDocument | undefined;
  private driver: EpubReader | undefined;
  private position: EpubReadingPosition | undefined;
  private version: number = 0;
  private navigation: number = 0;
  private closing: boolean = false;
  private closeRequested: boolean = false;
  private prepared: boolean = false;
  private savedLocator: string = '';
  private visitSaved: boolean = false;
  private savedProgress: number = -1;
  private revision: number = 0;
  private readonly latestSaves: Map<string, number> = new Map<string, number>();
  private writes: Promise<void> = Promise.resolve();
  private settingsWork: Promise<void> = Promise.resolve();
  private readonly repository: BookshelfRepository;
  private readonly files?: BookFileStore;
  private readonly source?: EpubSource;
  private readonly settings?: ReaderSettingsRepository;
  private readonly readingTime: ReadingTimeService | undefined;
  private readingToken: number | undefined;
  constructor(repository: BookshelfRepository, files?: BookFileStore,
    source?: EpubSource, settings?: ReaderSettingsRepository, readingTime?: ReadingTimeService) {
    this.repository = repository; this.files = files; this.source = source; this.settings = settings;
    this.readingTime = readingTime;
    this.bookmarks = new EpubBookmarksViewModel(repository);
  }

  async open(book: Book): Promise<boolean> {
    this.dispose();
    const version = this.version;
    this.book = book; this.closing = false; this.closeRequested = false; this.message = ''; this.saveFailed = false;
    this.renderFailed = false; this.fontSaveFailed = false;
    this.progress = 0; this.chapterIndex = 0; this.pageIndex = 0; this.chapterCount = 0; this.chapterTitle = ''; this.toc = [];
    this.position = undefined; this.savedLocator = ''; this.savedProgress = -1; this.invalidLocalFile = undefined;
    this.visitSaved = false;
    this.settingsMessage = ''; this.fontSize = 20; this.showPageButtons = false; this.settingsSaving = false;
    if (!book.hasLocalFile() || (book.localFile!.format || book.format) !== BookFormat.EPUB) {
      this.message = '这本书没有可用的 EPUB 本地文件，请先在书架下载。'; return false;
    }
    if (!this.source) { this.message = '本地 EPUB 阅读服务尚未就绪。'; return false; }
    this.busy = true;
    try {
      if (this.files && !await this.files.verify(book.localFile!)) {
        if (version === this.version) { this.invalidLocalFile = book.localFile; this.message = '本地文件已丢失或大小变化，请在书架重新下载。'; }
        return false;
      }
      if (version !== this.version) return false;
      await this.writes;
      if (version !== this.version) return false;
      const record = await this.repository.getReadingRecord(book.id);
      if (version !== this.version) return false;
      const restored = record ? EpubReadingPosition.parse(record.locator) : undefined;
      this.position = restored;
      this.savedLocator = restored?.locator ?? '';
      this.savedProgress = restored && record ? record.progress : -1;
      if (this.settings?.getEpubFontSize) {
        try {
          const size = await this.settings.getEpubFontSize();
          if (version === this.version && Number.isInteger(size) && size >= 16 && size <= 32) this.fontSize = size;
        } catch { if (version === this.version) this.settingsMessage = '字号设置读取失败，暂时使用默认字号。'; }
      }
      if (version !== this.version) return false;
      if (this.settings?.getEpubPageButtons) {
        try {
          const visible = await this.settings.getEpubPageButtons();
          if (version === this.version) this.showPageButtons = visible === true;
        } catch { if (version === this.version) this.settingsMessage = '翻页按钮设置读取失败，暂时隐藏按钮。'; }
      }
      if (version !== this.version) return false;
      this.prepared = true;
      this.surfaceVersion++;
      return true;
    } catch (error) {
      if (version === this.version) this.message = error instanceof AppError ? error.message : 'EPUB 打开失败，文件和阅读历史已保留。';
      return false;
    } finally { if (version === this.version) this.busy = false; }
  }

  async attach(driver: EpubReader): Promise<void> {
    if (!this.prepared || !this.source || !this.book.localFile || this.driver || this.closing) { driver.close(); return; }
    this.driver = driver; this.busy = true;
    const version = this.version;
    let document: EpubDocument | undefined;
    try {
      await driver.initialize();
      if (version !== this.version || driver !== this.driver || this.closing) return;
      document = await this.source.open(this.book.localFile);
      if (version !== this.version || driver !== this.driver || this.closing) { document.close(); return; }
      if (!document.chapters.length) throw new AppError('EPUB_EMPTY', 'EPUB 没有可阅读的章节。');
      this.document = document; this.chapterCount = document.chapters.length; this.toc = document.toc;
      this.position = this.position && document.chapters.some((chapter) => chapter.path === this.position!.path) ? this.position :
        new EpubReadingPosition(document.chapters[0].path);
      const actual = await driver.open(this.document, this.position, this.fontSize,
        (position: EpubReadingPosition) => {
          if (version === this.version && driver === this.driver && !this.navigating) this.accept(position, true);
        });
      if (version !== this.version || driver !== this.driver || this.closing) return;
      this.ready = true; this.accept(actual, true);
    } catch (error) {
      if (document && document !== this.document) document.close();
      if (version === this.version && driver === this.driver) this.message = error instanceof AppError ? error.message : '正文排版失败，请重新打开。';
    } finally { if (version === this.version && driver === this.driver) this.busy = false; }
  }
  private accept(position: EpubReadingPosition, rendered: boolean): void {
    if (!this.ready || this.closing || !position.isValid() || !this.document) return;
    const index = this.document.chapters.findIndex((chapter) => chapter.path === position.path);
    if (index < 0) return;
    if (rendered && this.renderFailed) {
      this.renderFailed = false;
      this.message = this.saveFailed ? '阅读进度保存失败，请重试。已有记录已保留。' : '';
    }
    this.position = position; this.chapterIndex = index; this.pageIndex = position.pageIndex;
    if (rendered && this.readingToken === undefined) this.readingToken = this.readingTime?.begin(this.book);
    this.chapterTitle = this.document.chapters[index].title || this.document.title || this.book.title;
    const weights = this.document.chapters.map((chapter) => Number.isFinite(chapter.size) && chapter.size > 0 ? chapter.size : 1);
    const before = weights.slice(0, index).reduce((sum: number, size: number) => sum + size, 0);
    this.progress = (before + position.fraction * weights[index]) / weights.reduce((sum: number, size: number) => sum + size, 0);
    this.saveProgress();
  }
  async navigate(path: string, domPos: string = ''): Promise<boolean> {
    if (!this.ready || this.navigating || this.closing || this.closeRequested || this.settingsSaving || !this.document?.chapters.some((chapter) => chapter.path === path)) return false;
    const version = this.version, navigation = ++this.navigation;
    const restore = this.position;
    this.navigating = true;
    this.pauseReadingTime();
    try {
      // 离开前采集实际位置，失败的目标章不能覆盖原章历史。
      const previous = await this.driver!.capture();
      if (version !== this.version || navigation !== this.navigation || this.closing) return false;
      if (previous) this.accept(previous, false);
      const actual = await this.driver!.goTo(new EpubReadingPosition(path, domPos));
      if (version !== this.version || navigation !== this.navigation || this.closing || !actual) return false;
      this.accept(actual, true);
      if (!this.saveFailed) this.message = '';
      return true;
    } catch (error) {
      if (version === this.version && navigation === this.navigation && !this.closing) {
        const message = error instanceof AppError ? error.message : '章节加载失败，请重试；原阅读进度已保留。';
        this.ready = false;
        this.pauseReadingTime();
        if (restore) {
          try {
            const actual = await this.driver!.goTo(restore);
            if (actual && version === this.version && navigation === this.navigation && !this.closing) { this.ready = true; this.accept(actual, true); }
          } catch { /* 原章节也不可显示时保留重开入口。 */ }
        }
        if (version === this.version && navigation === this.navigation) this.message = message;
      }
      return false;
    } finally { if (version === this.version && navigation === this.navigation) this.navigating = false; }
  }
  goToToc(item: EpubTocItem): Promise<boolean> { return this.navigate(item.path, item.domPos); }

  get canOpenBookmarks(): boolean {
    return this.ready && !this.renderFailed && !this.navigating && !this.settingsSaving && !this.closing && !this.closeRequested &&
      this.position !== undefined && !!EpubBookmark.locatorFor(this.position);
  }

  openBookmarks(): boolean {
    if (!this.canOpenBookmarks || !this.position) return false;
    const title = (this.chapterTitle.trim() || this.book.title.trim() || '当前位置').slice(0, EpubBookmark.MAX_TITLE_LENGTH);
    this.bookmarks.open(this.book.id, EpubBookmark.locatorFor(this.position), title);
    return true;
  }

  hasBookmarkChapter(mark: EpubBookmark): boolean {
    if (mark.bookId !== this.book.id) return false;
    const position = EpubReadingPosition.parse(mark.locator);
    return position !== undefined && !!position.domPos && !!this.document?.chapters.some((chapter) => chapter.path === position.path);
  }

  goToBookmark(mark: EpubBookmark): Promise<boolean> {
    if (mark.bookId !== this.book.id) return Promise.resolve(false);
    const position = EpubReadingPosition.parse(mark.locator);
    if (!position?.domPos) return Promise.resolve(false);
    return this.navigate(position.path, position.domPos);
  }
  turnPage(next: boolean): void {
    if (!this.ready || this.closing || this.closeRequested || this.navigating || this.settingsSaving) return;
    try { this.driver?.turnPage(next); }
    catch { this.message = '暂时无法翻页，请重试。'; }
  }
  get hasPreviousPage(): boolean { return this.chapterIndex > 0 || this.pageIndex > 0; }
  turnChapter(direction: number): void {
    const index = this.chapterIndex + direction;
    if ((direction === 1 || direction === -1) && this.document && index >= 0 && index < this.chapterCount) this.navigate(this.document.chapters[index].path);
  }
  changeFontSize(size: number): Promise<void> {
    if (!this.ready || this.closing || this.closeRequested || this.navigating || this.settingsSaving || !Number.isInteger(size) || size < 16 || size > 32) return Promise.resolve();
    const version = this.version;
    return this.startSettings(() => this.applyFontSize(size, version));
  }
  private async applyFontSize(size: number, version: number): Promise<void> {
    try {
      const position = await this.driver!.setFontSize(size);
      if (version !== this.version || this.closing) return;
      if (!position) throw new AppError('EPUB_LAYOUT', '字号调整尚未完成，请重试。');
      this.fontSize = size;
      this.accept(position, true);
      await this.persistFontSize(size, version);
    } catch { if (version === this.version) this.settingsMessage = '字号调整失败，请重试。'; }
  }
  retryFontSave(): Promise<void> {
    if (!this.ready || this.closing || this.closeRequested || this.navigating || this.settingsSaving || !this.fontSaveFailed) return Promise.resolve();
    const version = this.version, size = this.fontSize;
    return this.startSettings(() => this.persistFontSize(size, version));
  }
  private async persistFontSize(size: number, version: number): Promise<void> {
    try {
      await this.settings?.saveEpubFontSize?.(size);
      if (version === this.version) { this.fontSaveFailed = false; this.settingsMessage = ''; }
    } catch {
      if (version === this.version) { this.fontSaveFailed = true; this.settingsMessage = '字号已调整，但保存失败，请重试保存。'; }
    }
  }
  private startSettings(operation: () => Promise<void>): Promise<void> {
    const version = this.version;
    this.settingsSaving = true; this.settingsMessage = '';
    const task = operation().finally(() => { if (version === this.version) this.settingsSaving = false; });
    this.settingsWork = task;
    return task;
  }
  changePageButtons(visible: boolean): Promise<void> {
    if (!this.ready || this.closing || this.closeRequested || this.navigating || this.settingsSaving || visible === this.showPageButtons) return Promise.resolve();
    const version = this.version, previous = this.showPageButtons;
    this.showPageButtons = visible;
    return this.startSettings(async () => {
      try { await this.settings?.saveEpubPageButtons?.(visible); }
      catch {
        if (version === this.version) { this.showPageButtons = previous; this.settingsMessage = '翻页按钮设置保存失败，请重试。'; }
      }
    });
  }
  async saveProgress(): Promise<void> {
    if (!this.ready || !this.position?.isValid()) return this.writes;
    if (this.visitSaved && this.savedLocator === this.position.locator && this.savedProgress === this.progress && !this.latestSaves.has(this.book.id)) { this.clearSaveError(); return this.writes; }
    const version = this.version, revision = ++this.revision;
    const record = new ReadingRecord(this.book, this.progress, this.position.locator, Date.now());
    this.latestSaves.set(record.book.id, revision);
    this.writes = this.writes.then(async () => {
      if (this.latestSaves.get(record.book.id) !== revision) return;
      try {
        await this.repository.saveReadingRecord(record);
        if (version === this.version) { this.visitSaved = true; this.savedLocator = record.locator; this.savedProgress = record.progress; if (revision === this.revision) this.clearSaveError(); }
      } catch {
        if (version === this.version && revision === this.revision) { this.saveFailed = true; this.message = '阅读进度保存失败，请重试。已有记录已保留。'; }
      } finally { if (this.latestSaves.get(record.book.id) === revision) this.latestSaves.delete(record.book.id); }
    });
    return this.writes;
  }
  private clearSaveError(): void {
    if (this.saveFailed && (this.message === '阅读进度保存失败，请重试。已有记录已保留。' || this.message === '无法读取当前阅读位置，请重试保存。')) this.message = '';
    this.saveFailed = false;
  }
  flush(): Promise<boolean> { return this.flushProgress(false); }
  prepareToClose(): Promise<boolean> { return this.flushProgress(true); }
  private async flushProgress(close: boolean): Promise<boolean> {
    const version = this.version, driver = this.driver;
    if (close) this.closeRequested = true;
    await this.settingsWork;
    if (version !== this.version) return false;
    let captureFailed = false;
    if (this.ready && driver) {
      try {
        const position = await driver.capture();
        if (version !== this.version) return false;
        // capture 可能仅返回 SDK 保留的旧位置，不能作为页面已重新显示的依据。
        if (position) this.accept(position, false);
        else if (!this.navigating) captureFailed = true;
      } catch { if (!this.navigating) captureFailed = true; }
    }
    this.saveProgress();
    let pending: Promise<void>;
    do { pending = this.writes; await pending; if (version !== this.version) return false; } while (pending !== this.writes);
    if (captureFailed) { this.saveFailed = true; this.message = '无法读取当前阅读位置，请重试保存。'; }
    const saved = !this.saveFailed && (!close || !this.fontSaveFailed);
    if (close) { this.closing = saved; this.closeRequested = false; }
    return saved;
  }
  reportRenderFailure(message: string): void {
    if (!this.prepared || this.closing) return;
    this.renderFailed = true; this.message = message;
    this.pauseReadingTime();
  }
  retry(): void {
    if ((this.ready && !this.renderFailed) || this.busy || !this.prepared || this.closing || this.closeRequested || this.settingsSaving || this.navigating) return;
    this.ready = false; this.renderFailed = false;
    this.pauseReadingTime();
    this.driver?.close(); this.driver = undefined;
    this.message = this.saveFailed ? '阅读进度保存失败，请重试。已有记录已保留。' : '';
    this.document?.close(); this.document = undefined;
    this.surfaceVersion++;
  }
  detach(driver: EpubReader): void { if (driver === this.driver) this.dispose(); }
  dispose(): void {
    this.bookmarks.close();
    this.pauseReadingTime();
    this.saveProgress(); this.version++; this.navigation++;
    this.driver?.close(); this.driver = undefined;
    this.document?.close(); this.document = undefined;
    this.prepared = false; this.ready = false; this.busy = false; this.navigating = false;
  }
  private pauseReadingTime(): void {
    if (this.readingToken !== undefined) this.readingTime?.end(this.readingToken);
    this.readingToken = undefined;
  }
}
