import { Book, BookFormat } from '../../domain/model/Book';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { BookFileStore } from '../../domain/service/BookFileStore';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { PdfReadingPosition } from '../../domain/model/PdfReadingPosition';
import { PdfReader, PdfViewMode } from '../../domain/service/PdfReader';
import { ReaderSettingsRepository } from '../../domain/repository/ReaderSettingsRepository';
import { PdfBookLayout } from '../../domain/model/PdfBookLayout';
import { AppError } from '../../core/error/AppError';
import { PageBookmark } from '../../domain/model/PageBookmark';
import { ReaderBookmarksViewModel } from './ReaderBookmarksViewModel';
import { ReadingTimeService } from '../../domain/service/ReadingTimeTracker';
import { PdfClarityMode } from '../../domain/model/PdfClarity';

@Observed
export class ReaderViewModel {
  readonly bookmarks: ReaderBookmarksViewModel;
  book: Book = new Book('placeholder', '阅读器', '', BookFormat.PDF, '');
  progress: number = 0;
  busy: boolean = false;
  ready: boolean = false;
  message: string = '';
  saveFailed: boolean = false;
  pageCount: number = 0;
  pageIndex: number = 0;
  zoom: number = 1;
  surfaceVersion: number = 0;
  viewMode: PdfViewMode = PdfViewMode.Pdf;
  settingsSaving: boolean = false;
  settingsMessage: string = '';
  showToolbar: boolean = false;
  toolbarSettingsMessage: string = '';
  clarity: PdfClarityMode = PdfClarityMode.Off;
  claritySettingsMessage: string = '';
  pageTurning: boolean = false;
  bookColumns: number = 1;
  invalidLocalFile: LocalBookFile | undefined = undefined;
  private readonly repository: BookshelfRepository;
  private readonly files: BookFileStore | undefined;
  private version: number = 0;
  private driver: PdfReader | undefined;
  private prepared: boolean = false;
  private initialPage: number = 0;
  private savedLocator: string = '';
  private visitSaved: boolean = false;
  private saveRevision: number = 0;
  private readonly latestSaves: Map<string, number> = new Map<string, number>();
  private writes: Promise<void> = Promise.resolve();
  private readonly settings: ReaderSettingsRepository | undefined;
  private viewportWidth: number = 0;
  private viewportHeight: number = 0;
  private expectedPage: number | undefined;
  private navigationVersion: number = 0;
  private closing: boolean = false;
  private closeRequested: boolean = false;
  private toolbarWrite: Promise<void> = Promise.resolve();
  private clarityWrite: Promise<void> = Promise.resolve();
  private readonly readingTime: ReadingTimeService | undefined;
  private readingToken: number | undefined;

  constructor(repository: BookshelfRepository, files?: BookFileStore, settings?: ReaderSettingsRepository, readingTime?: ReadingTimeService) {
    this.repository = repository;
    this.bookmarks = new ReaderBookmarksViewModel(repository);
    this.files = files;
    this.settings = settings;
    this.readingTime = readingTime;
  }

  async open(book: Book): Promise<boolean> {
    this.dispose();
    const version = this.version;
    this.closing = false;
    this.closeRequested = false;
    this.book = book;
    this.progress = 0; this.pageCount = 0; this.pageIndex = 0; this.zoom = 1;
    this.initialPage = 0; this.savedLocator = ''; this.message = ''; this.saveFailed = false;
    this.visitSaved = false;
    this.invalidLocalFile = undefined;
    this.settingsSaving = false; this.settingsMessage = '';
    this.showToolbar = false; this.toolbarSettingsMessage = '';
    this.clarity = PdfClarityMode.Off; this.claritySettingsMessage = '';
    this.surfaceVersion++;
    if (!book.hasLocalFile()) {
      this.message = '这本书尚无本地文件，请先在书架下载，或导入本地文件。';
      return false;
    }
    if ((book.localFile!.format || book.format) !== BookFormat.PDF) {
      this.message = '此阅读视图仅支持 PDF，请使用 EPUB 阅读器打开。';
      return false;
    }
    this.busy = true;
    try {
      if (this.files && !(await this.files.verify(book.localFile!))) {
        if (version === this.version) {
          this.invalidLocalFile = book.localFile;
          this.message = '本地文件已丢失或大小变化，请在书架重新下载。';
        }
        return false;
      }
      if (version !== this.version) return false;
      await this.writes;
      if (version !== this.version) return false;
      await this.toolbarWrite;
      if (version !== this.version) return false;
      await this.clarityWrite;
      if (version !== this.version) return false;
      const record = await this.repository.getReadingRecord(book.id);
      if (version !== this.version) return false;
      const position = record ? PdfReadingPosition.parse(record.locator) : undefined;
      this.initialPage = position ? position.pageIndex : 0;
      this.savedLocator = position ? position.locator : '';
      this.progress = record ? record.progress : 0;
      if (this.settings) {
        let mode: PdfViewMode = PdfViewMode.Pdf;
        try { mode = await this.settings.getViewMode(); }
        catch { if (version === this.version) this.settingsMessage = '阅读设置读取失败，暂时使用 PDF 视图。'; }
        if (version !== this.version) return false;
        this.viewMode = mode === PdfViewMode.Book ? PdfViewMode.Book : PdfViewMode.Pdf;
      }
      if (this.settings?.getPdfToolbarVisible) {
        try {
          const visible = await this.settings.getPdfToolbarVisible();
          if (version !== this.version) return false;
          this.showToolbar = visible === true;
        } catch {
          if (version === this.version) this.toolbarSettingsMessage = '底部工具栏设置读取失败，暂时隐藏工具栏。';
        }
        if (version !== this.version) return false;
      }
      if (this.settings?.getPdfClarity) {
        try {
          const mode = await this.settings.getPdfClarity();
          if (version !== this.version) return false;
          this.clarity = mode === PdfClarityMode.Light || mode === PdfClarityMode.Standard ? mode : PdfClarityMode.Off;
        } catch {
          if (version === this.version) this.claritySettingsMessage = '清晰度设置读取失败，暂时显示原图。';
        }
        if (version !== this.version) return false;
      }
      this.prepared = true;
    } catch {
      if (version === this.version) this.message = '无法读取本地文件或阅读记录，请返回书架重试。';
      return false;
    } finally {
      if (version === this.version) this.busy = false;
    }
    return true;
  }

  async attach(driver: PdfReader): Promise<void> {
    if (!this.prepared || !this.book.hasLocalFile() || this.driver) { driver.close(); return; }
    const version = this.version;
    this.driver = driver; this.busy = true; this.ready = false; this.message = '';
    try {
      const state = await driver.open(this.book.localFile!, this.initialPage,
        (page: number) => { if (version === this.version && this.driver === driver) this.pageChanged(page); },
        (zoom: number) => {
          if (version === this.version && this.driver === driver && this.ready && Number.isFinite(zoom) && zoom > 0) this.zoom = zoom;
        }, this.viewMode, this.bookColumns);
      if (version !== this.version || this.driver !== driver) { driver.close(); return; }
      const position = new PdfReadingPosition(state.pageIndex, state.pageCount);
      if (!position.isValid()) throw new AppError('PDF_PARSE', 'PDF 未返回有效页码，阅读记录未修改。');
      this.pageCount = state.pageCount; this.pageIndex = state.pageIndex;
      this.zoom = Number.isFinite(state.zoom) && state.zoom > 0 ? state.zoom : 1;
      this.progress = position.progress; this.ready = true;
      this.readingToken = this.readingTime?.begin(this.book);
      this.saveProgress();
    } catch (error) {
      driver.close();
      if (version === this.version && this.driver === driver) {
        this.message = error instanceof AppError ? error.message : 'PDF 打开失败，请重试。收藏与历史已保留。';
      }
    } finally { if (version === this.version && this.driver === driver) this.busy = false; }
  }

  private pageChanged(page: number): void {
    if (this.closing || !this.ready || !Number.isSafeInteger(page) || page < 0 || page >= this.pageCount) return;
    if (this.viewMode === PdfViewMode.Book) {
      const focus = this.expectedPage ?? this.pageIndex;
      const sameSpread = PdfBookLayout.start(page, this.bookColumns) === PdfBookLayout.start(focus, this.bookColumns);
      if (this.expectedPage !== undefined && !sameSpread) return;
      if (sameSpread) { page = focus; this.expectedPage = undefined; }
    }
    const position = new PdfReadingPosition(page, this.pageCount);
    if (!this.ready || !position.isValid()) return;
    this.pageIndex = page; this.progress = position.progress;
    this.saveProgress();
  }

  async goToPage(pageNumber: number): Promise<boolean> {
    if (this.closing || this.pageTurning) return false;
    const navigation = ++this.navigationVersion;
    if (!this.ready || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > this.pageCount) {
      if (this.ready) this.message = `请输入 1 至 ${this.pageCount} 之间的页码。`;
      return false;
    }
    const version = this.version;
    try {
      if (this.viewMode === PdfViewMode.Book) this.expectedPage = pageNumber - 1;
      const committed = await this.driver!.goToPage(pageNumber - 1);
      if (version !== this.version || navigation !== this.navigationVersion || this.closing) return false;
      if (!committed) {
        if (this.expectedPage === pageNumber - 1) this.expectedPage = undefined;
        return false;
      }
      if (!this.saveFailed) this.message = '';
      return true;
    } catch {
      if (version === this.version && navigation === this.navigationVersion) {
        this.expectedPage = undefined; this.message = '暂时无法跳转页面，请重试。';
      }
      return false;
    }
    // 以组件报告的实际页码保存位置，不能把命令当作翻页已经完成。
  }

  openBookmarks(): void {
    if (this.ready && !this.pageTurning) this.bookmarks.open(this.book.id, this.pageIndex, this.pageCount);
  }
  async goToBookmark(item: PageBookmark): Promise<boolean> {
    if (!this.ready || !this.bookmarks.canJump(item) || item.bookId !== this.book.id) return false;
    return this.goToPage(item.pageIndex + 1);
  }

  changeZoom(factor: number): void {
    if (this.closing || !this.ready || !Number.isFinite(factor) || factor <= 0) return;
    try { this.driver!.setZoom(Math.max(0.5, Math.min(5, this.zoom * factor))); }
    catch { this.message = '暂时无法调整缩放，请重试。'; }
  }
  fitWidth(): void {
    if (this.closing || !this.ready) return;
    if (this.viewMode === PdfViewMode.Book) this.expectedPage = this.pageIndex;
    try { this.driver!.fitWidth(); } catch { this.message = '暂时无法适应宽度，请重试。'; }
  }

  turnPage(direction: number): void {
    if (!this.ready || (direction !== 1 && direction !== -1)) return;
    const page = this.viewMode === PdfViewMode.Book ?
      PdfBookLayout.start(this.pageIndex, this.bookColumns) + direction * this.bookColumns : this.pageIndex + direction;
    if (page >= 0 && page < this.pageCount) this.goToPage(page + 1);
  }

  async setViewMode(mode: PdfViewMode): Promise<boolean> {
    if (this.closing || this.closeRequested || !this.ready || this.settingsSaving || this.pageTurning || (mode !== PdfViewMode.Pdf && mode !== PdfViewMode.Book)) return false;
    if (mode === this.viewMode && !this.settingsMessage) return true;
    const version = this.version;
    try {
      const zoom = this.driver!.setViewMode(mode, this.bookColumns, this.pageIndex);
      this.viewMode = mode;
      this.expectedPage = mode === PdfViewMode.Book ? this.pageIndex : undefined;
      if (Number.isFinite(zoom) && zoom > 0) this.zoom = zoom;
    } catch {
      this.settingsMessage = '暂时无法切换阅读视图，请重试。';
      return false;
    }
    this.settingsSaving = true; this.settingsMessage = '';
    try { await this.settings?.saveViewMode(mode); }
    catch { if (version === this.version) this.settingsMessage = '视图已切换，但设置未能保存，请在阅读设置中重试。'; }
    finally { if (version === this.version) this.settingsSaving = false; }
    return version === this.version;
  }

  changeToolbarVisibility(visible: boolean): Promise<void> {
    if (!this.ready || this.closing || this.closeRequested || this.settingsSaving || this.pageTurning || visible === this.showToolbar) return Promise.resolve();
    const version = this.version;
    this.showToolbar = visible; this.settingsSaving = true; this.toolbarSettingsMessage = '';
    this.toolbarWrite = (async (): Promise<void> => {
      try { await this.settings?.savePdfToolbarVisible?.(visible); }
      catch {
        if (version !== this.version) return;
        let savedVisible: boolean = false;
        try { savedVisible = (await this.settings?.getPdfToolbarVisible?.()) === true; }
        catch { /* 无法确认已保存设置时，沿用隐藏工具栏的保守回退。 */ }
        if (version === this.version) {
          this.showToolbar = savedVisible; this.toolbarSettingsMessage = '底部工具栏设置保存失败，请重试。';
        }
      } finally { if (version === this.version) this.settingsSaving = false; }
    })();
    return this.toolbarWrite;
  }

  changeClarity(mode: PdfClarityMode): Promise<void> {
    if (!this.ready || this.closing || this.closeRequested || this.settingsSaving || this.pageTurning ||
      (mode !== PdfClarityMode.Off && mode !== PdfClarityMode.Light && mode !== PdfClarityMode.Standard) ||
      (mode !== PdfClarityMode.Off && this.viewMode !== PdfViewMode.Book) || (mode === this.clarity && !this.claritySettingsMessage)) return Promise.resolve();
    const version = this.version, previous = this.clarity;
    this.clarity = mode; this.settingsSaving = true; this.claritySettingsMessage = '';
    this.clarityWrite = (async (): Promise<void> => {
      try { await this.settings?.savePdfClarity?.(mode); }
      catch {
        if (version !== this.version) return;
        let saved = mode === PdfClarityMode.Off ? PdfClarityMode.Off :
          previous === PdfClarityMode.Off ? mode : previous;
        try {
          const value = await this.settings?.getPdfClarity?.();
          if (value === PdfClarityMode.Off || value === PdfClarityMode.Light || value === PdfClarityMode.Standard) saved = value;
        } catch { /* 保存状态不明时保持增强；仅显式关闭才回到原图。 */ }
        if (version === this.version) {
          this.clarity = saved; this.claritySettingsMessage = '清晰度设置保存失败，请重试。';
        }
      } finally { if (version === this.version) this.settingsSaving = false; }
    })();
    return this.clarityWrite;
  }

  get hasPreviousPage(): boolean {
    return this.viewMode === PdfViewMode.Book ? PdfBookLayout.start(this.pageIndex, this.bookColumns) > 0 : this.pageIndex > 0;
  }
  get hasNextPage(): boolean {
    return this.viewMode === PdfViewMode.Book ?
      PdfBookLayout.start(this.pageIndex, this.bookColumns) + this.bookColumns < this.pageCount : this.pageIndex + 1 < this.pageCount;
  }
  get pageLabel(): string {
    if (this.viewMode === PdfViewMode.Book && this.bookColumns === 2) {
      const first = PdfBookLayout.start(this.pageIndex, 2) + 1;
      const last = Math.min(first + 1, this.pageCount);
      return first === last ? `${first} / ${this.pageCount} 页` : `${first}–${last} / ${this.pageCount} 页`;
    }
    return `${this.pageIndex + 1} / ${this.pageCount} 页`;
  }
  updateViewport(width: number, height: number): void {
    if (this.closing || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      (Math.abs(width - this.viewportWidth) < 1 && Math.abs(height - this.viewportHeight) < 1)) return;
    const columns = PdfBookLayout.columns(width, height), oldWidth = this.viewportWidth;
    this.viewportWidth = width; this.viewportHeight = height;
    if (this.viewMode === PdfViewMode.Book && this.ready && columns !== this.bookColumns) {
      const previousColumns = this.bookColumns;
      this.expectedPage = this.pageIndex;
      this.bookColumns = columns;
      try {
        const zoom = this.driver!.setColumns(columns, this.pageIndex);
        if (Number.isFinite(zoom) && zoom > 0) this.zoom = zoom;
      } catch {
        this.bookColumns = previousColumns; this.expectedPage = undefined;
        this.settingsMessage = '书页布局调整失败，可以在阅读设置中重新切换。';
      }
    } else {
      this.bookColumns = columns;
      if (oldWidth > 0 && Math.abs(width - oldWidth) >= 1) this.fitWidth();
    }
  }

  async saveProgress(): Promise<void> {
    const position = new PdfReadingPosition(this.pageIndex, this.pageCount);
    if (!this.ready || !this.book.hasLocalFile() || !position.isValid()) return this.writes;
    if (this.visitSaved && this.savedLocator === position.locator && !this.latestSaves.has(this.book.id)) {
      this.clearSaveFailure();
      return this.writes;
    }
    const version = this.version, revision = ++this.saveRevision;
    const record = new ReadingRecord(this.book, position.progress, position.locator, Date.now());
    this.latestSaves.set(record.book.id, revision);
    // 串行写入并合并尚未开始的同书旧页码；切书不丢弃旧书最后一条记录。
    this.writes = this.writes.then(async () => {
      if (this.latestSaves.get(record.book.id) !== revision) return;
      try {
        await this.repository.saveReadingRecord(record);
        if (version === this.version) {
          this.visitSaved = true;
          this.savedLocator = record.locator;
          if (revision === this.saveRevision) {
            this.clearSaveFailure();
          }
        }
      } catch {
        if (version === this.version && revision === this.saveRevision) {
          this.saveFailed = true;
          this.message = '阅读进度保存失败，请重试。已有记录已保留。';
        }
      } finally { if (this.latestSaves.get(record.book.id) === revision) this.latestSaves.delete(record.book.id); }
    });
    return this.writes;
  }

  private clearSaveFailure(): void {
    if (this.saveFailed && this.message === '阅读进度保存失败，请重试。已有记录已保留。') this.message = '';
    this.saveFailed = false;
  }

  flush(): Promise<boolean> { return this.flushProgress(false); }
  prepareToClose(): Promise<boolean> { return this.flushProgress(true); }
  private async flushProgress(forClose: boolean): Promise<boolean> {
    const version = this.version;
    if (forClose) {
      this.closeRequested = true;
      await this.toolbarWrite;
      if (version !== this.version) return false;
      await this.clarityWrite;
      if (version !== this.version) return false;
    }
    this.saveProgress();
    let pending: Promise<void>;
    do {
      pending = this.writes;
      await pending;
      if (version !== this.version) return false;
    } while (pending !== this.writes);
    // 等待期间接受的页码也须完成保存；成功后在返回前封闭回调，避免关闭窗口中的新写入。
    if (forClose && !this.saveFailed) this.closing = true;
    if (forClose) this.closeRequested = false;
    return !this.saveFailed;
  }

  retry(): void {
    if (this.busy || this.ready) return;
    this.version++;
    this.driver?.close(); this.driver = undefined; this.message = ''; this.surfaceVersion++;
  }
  detach(driver: PdfReader): void { if (this.driver === driver) this.dispose(); }
  dispose(): void {
    if (this.readingToken !== undefined) this.readingTime?.end(this.readingToken);
    this.readingToken = undefined;
    this.saveProgress();
    this.bookmarks.close();
    this.version++; this.driver?.close(); this.driver = undefined;
    this.prepared = false; this.ready = false; this.busy = false; this.pageTurning = false;
    this.expectedPage = undefined;
  }
}
