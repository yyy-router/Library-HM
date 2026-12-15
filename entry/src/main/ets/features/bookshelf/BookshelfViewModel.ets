import { Book } from '../../domain/model/Book';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { FileImporter } from '../../domain/service/FileImporter';
import { BookDownloader } from '../../domain/service/BookDownloader';
import { BookDownload, DownloadState, ShelfEntry, ShelfFilter, ShelfRow, ShelfSort } from '../../domain/model/ShelfEntry';
import { AppError } from '../../core/error/AppError';
import { CancellationToken } from '../../core/network/CancellationToken';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { BookFileStore } from '../../domain/service/BookFileStore';
import { BookItemRow, BookItemViewModel } from '../../shared/components/BookItemViewModel';

@Observed
export class BookshelfViewModel {
  books: Book[] = [];
  history: ReadingRecord[] = [];
  busy: boolean = false;
  importing: boolean = false;
  importProgress: number = -1;
  message: string = '';
  query: string = '';
  filter: ShelfFilter = ShelfFilter.All;
  sort: ShelfSort = ShelfSort.Recent;
  entries: ShelfEntry[] = [];
  readingCount: number = 0;
  lastReadBookId: string = '';
  loadFailed: boolean = false;
  removingBookId: string = '';
  private readonly repository: BookshelfRepository;
  private readonly importer: FileImporter;
  private readonly downloader: BookDownloader;
  private readonly downloads: Map<string, BookDownload> = new Map<string, BookDownload>();
  private readonly operations: Map<string, CancellationToken> = new Map<string, CancellationToken>();
  private readonly downloadCompletions: Map<string, Promise<void>> = new Map<string, Promise<void>>();
  private readonly files: BookFileStore | undefined;
  private dataVersion: number = 0;
  private importVersion: number = 0;
  private readonly items: Map<string, BookItemViewModel> = new Map<string, BookItemViewModel>();

  constructor(repository: BookshelfRepository, importer: FileImporter, downloader: BookDownloader, files?: BookFileStore) {
    this.repository = repository;
    this.importer = importer;
    this.downloader = downloader;
    this.files = files;
  }

  async load(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.loadFailed = false;
    const version = this.dataVersion;
    let reload = false;
    try {
      const books = await this.repository.listBooks();
      const history = await this.repository.listHistory();
      if (this.files) await this.files.recover(books.filter((book: Book) => book.hasLocalFile()).map((book: Book) => book.localFile!));
      const checked = await this.verifyBookFiles(books);
      if (version !== this.dataVersion) reload = true;
      else {
        this.books = checked; this.history = history; this.applyFilters();
        const missing = checked.some((book: Book, index: number) => book !== books[index]);
        this.message = missing ? '部分本地文件已丢失或大小变化，可重新下载，阅读历史已保留。' : '';
      }
    } catch (error) {
      this.loadFailed = true;
      this.message = error instanceof AppError ? error.message : '书架加载失败，请重试。';
    } finally {
      this.busy = false;
    }
    if (reload) await this.load();
  }

  async importBook(): Promise<void> {
    if (this.busy || this.loadFailed || this.removingBookId) return;
    this.busy = true;
    this.importing = true;
    this.importProgress = -1;
    this.message = '';
    const version = ++this.importVersion;
    let file: LocalBookFile | undefined;
    let registering = false;
    try {
      const book = await this.importer.importBook((progress: number) => {
        if (version === this.importVersion && this.importing && Number.isFinite(progress)) this.importProgress = Math.max(0, Math.min(1, progress));
      });
      if (book) {
        file = book.localFile;
        if ((!book.isDemo && !file) || (file && (!book.hasLocalFile() || (this.files && !await this.files.verify(file))))) {
          throw new AppError('IMPORT_FILE', '导入文件未完整保存，请重新选择。');
        }
        let books = await this.repository.listBooks();
        let existing = books.find((item: Book) => item.collectionKey === book.collectionKey);
        const duplicate = existing !== undefined;
        if (!existing) {
          registering = true;
          await this.repository.addBook(book);
          books = await this.repository.listBooks();
          existing = books.find((item: Book) => item.collectionKey === book.collectionKey);
          if (!existing) throw new AppError('IMPORT_SAVE', '未能确认图书已保存，请重新加载书架。');
        }
        if (file && (!existing.hasLocalFile() || (this.files && !await this.files.verify(existing.localFile!)))) {
          registering = true;
          await this.repository.saveLocalFile(existing.id, file);
          books = await this.repository.listBooks();
        }
        // 只有确认未被数据库引用时才能删除本次副本；重复导入不覆盖原文件、历史或顺序。
        if (file && this.files && !books.some((item: Book) => item.localFile?.uri === file!.uri)) await this.files.discard(file);
        await this.refreshImportedBooks();
        this.message = book.hasLocalFile() ? duplicate ? '此图书已在书架中，已有阅读记录已保留。' : '本地图书已导入。' :
          '已添加演示书目，当前没有可阅读的本地文件。';
      }
    } catch (error) {
      if (file && this.files) {
        try {
          const books = registering ? await this.repository.listBooks() : [];
          if (!books.some((item: Book) => item.localFile?.uri === file!.uri)) await this.files.discard(file);
          else await this.refreshImportedBooks();
        } catch { /* 登记结果不确定时保留文件，启动恢复依据数据库清理。 */ }
      }
      this.message = error instanceof AppError ? error.message : '导入失败，请稍后重试。';
    } finally {
      if (file) this.files?.release(file);
      this.importing = false;
      this.importProgress = -1;
      this.busy = false;
    }
  }

  private async verifyBookFiles(books: Book[]): Promise<Book[]> {
    const checked: Book[] = [];
    for (const book of books) {
      if (this.files && book.hasLocalFile() && !await this.files.verify(book.localFile!)) checked.push(book.asBookmark());
      else checked.push(book);
    }
    return checked;
  }

  private async refreshImportedBooks(): Promise<void> {
    while (true) {
      const version = this.dataVersion;
      const books = await this.verifyBookFiles(await this.repository.listBooks());
      // 文件检查期间，正在进行的下载仍可完成，旧快照不能覆盖其状态。
      if (version !== this.dataVersion) continue;
      this.dataVersion++;
      this.books = books;
      this.filter = ShelfFilter.All;
      this.query = '';
      this.applyFilters();
      return;
    }
  }

  setFilter(filter: ShelfFilter): void {
    this.filter = filter;
    this.applyFilters();
  }

  async downloadBook(book: Book): Promise<void> {
    const current = this.books.find((item: Book) => item.id === book.id);
    if (!current || this.busy || this.loadFailed || this.removingBookId === book.id || current.hasLocalFile() ||
      this.operations.has(book.id)) return;
    if (!current.source && !current.isDemo) { await this.importBook(); return; }
    const signal = new CancellationToken();
    let finish: () => void = () => {};
    const completion = new Promise<void>((resolve) => { finish = resolve; });
    this.downloadCompletions.set(book.id, completion);
    this.operations.set(book.id, signal);
    this.message = '';
    this.downloads.set(book.id, new BookDownload(DownloadState.Downloading, -1));
    this.applyFilters();
    let file: LocalBookFile | undefined = undefined;
    let registering = false;
    let lastReport = 0;
    try {
      file = await this.downloader.download(current, (progress: number, received: number = 0, total: number = 0) => {
        if (!Number.isFinite(progress) || this.operations.get(book.id) !== signal || signal.cancelled ||
          this.downloads.get(book.id)?.state !== DownloadState.Downloading) return;
        const now = Date.now();
        if (lastReport && now >= lastReport && now - lastReport < 100 && progress < 1) return;
        lastReport = now;
        this.downloads.set(book.id, new BookDownload(DownloadState.Downloading,
          progress < 0 ? -1 : Math.max(0, Math.min(1, progress)),
          Number.isSafeInteger(received) && received > 0 ? received : 0, Number.isSafeInteger(total) && total > 0 ? total : 0));
        this.applyFilters();
      }, signal);
      if (signal.cancelled) throw new AppError('HTTP_CANCELLED', '下载已取消。');
      if (!file.isValid() || (this.files && !(await this.files.verify(file)))) throw new AppError('INVALID_LOCAL_FILE', '下载文件无法在本地读取。');
      if (signal.cancelled) throw new AppError('HTTP_CANCELLED', '下载已取消。');
      this.downloads.set(book.id, new BookDownload(DownloadState.Saving, 1, file.size, file.size));
      this.applyFilters();
      registering = true;
      const saved = await this.repository.saveLocalFile(book.id, file);
      this.dataVersion++;
      this.books = this.books.map((item: Book) => item.id === book.id ? saved : item);
      this.downloads.delete(book.id);
      this.message = '下载完成，文件已保存到本地。';
    } catch (error) {
      let recovered: Book | undefined = undefined;
      if (file && this.files) {
        try {
          const registered = registering ? (await this.repository.listBooks()).find((item: Book) => item.localFile?.uri === file!.uri) : undefined;
          if (!registered) await this.files.discard(file);
          else if (await this.files.verify(file)) recovered = registered;
        } catch { /* 登记结果不确定时保留受管文件，下次启动依据数据库清理，不能误删已登记文件。 */ }
      }
      if (recovered) {
        const saved = recovered;
        this.dataVersion++;
        this.books = this.books.map((item: Book) => item.id === book.id ? saved : item);
        this.downloads.delete(book.id);
        this.message = '下载完成，文件已保存到本地。';
      } else if (signal.cancelled) {
        this.downloads.delete(book.id);
        this.message = '已取消下载，收藏与阅读历史已保留。';
      } else {
        this.downloads.set(book.id, new BookDownload(DownloadState.Failed));
        this.message = error instanceof AppError ? error.message : '下载失败，收藏与阅读记录已保留，请重试。';
      }
    } finally {
      if (file) this.files?.release(file);
      if (this.operations.get(book.id) === signal) this.operations.delete(book.id);
      this.applyFilters();
      if (this.downloadCompletions.get(book.id) === completion) this.downloadCompletions.delete(book.id);
      finish();
    }
  }

  cancelDownload(book: Book): void {
    if (this.downloads.get(book.id)?.state !== DownloadState.Downloading) return;
    const signal = this.operations.get(book.id);
    if (!signal) return;
    this.downloads.set(book.id, new BookDownload(DownloadState.Canceling, -1));
    signal.cancel();
    this.applyFilters();
  }

  async removeBook(book: Book): Promise<boolean> {
    if (this.busy || this.loadFailed || this.removingBookId || !this.books.some((item: Book) => item.id === book.id)) return false;
    this.removingBookId = book.id;
    this.message = '正在移除书籍…';
    let committed = false;
    try {
      const completion = this.downloadCompletions.get(book.id);
      if (completion) { this.cancelDownload(book); await Promise.resolve(completion); }
      const removed = await this.repository.removeBook(book.id);
      committed = true;
      this.forgetBook(book.id);
      if (removed?.localFile && this.files) {
        const remaining = await this.repository.listBooks();
        if (!remaining.some((item: Book) => item.localFile?.uri === removed.localFile!.uri)) await this.files.discard(removed.localFile);
      }
      this.message = '已从书架删除。';
      return true;
    } catch (error) {
      if (!committed) {
        try {
          // 写入返回异常时可能已经提交；只根据成功读取的数据库确认，不提前删除文件。
          committed = !(await this.repository.listBooks()).some((item: Book) => item.id === book.id);
          if (committed) this.forgetBook(book.id);
        } catch { /* 无法确认时保留当前书架和文件，允许后续重新加载或重试。 */ }
      }
      this.message = committed ? '书籍已移除，残留文件将在下次启动时重试清理。' :
        error instanceof AppError ? error.message : '删除失败，书籍与本地文件已保留，请重试。';
      return committed;
    } finally {
      this.removingBookId = '';
      this.applyFilters();
    }
  }

  private forgetBook(bookId: string): void {
    this.dataVersion++;
    this.books = this.books.filter((item: Book) => item.id !== bookId);
    this.history = this.history.filter((item: ReadingRecord) => item.book.id !== bookId);
    this.downloads.delete(bookId);
    this.applyFilters();
  }

  setQuery(query: string): void {
    this.query = query;
    this.applyFilters();
  }

  invalidateLocalFile(bookId: string, file: LocalBookFile): void {
    const current = this.books.find((book: Book) => book.id === bookId);
    if (!current?.localFile || current.localFile.uri !== file.uri || current.localFile.size !== file.size) return;
    this.dataVersion++;
    this.books = this.books.map((book: Book) => book.id === bookId ? book.asBookmark() : book);
    this.applyFilters();
  }

  setSort(sort: ShelfSort): void {
    this.sort = sort;
    this.applyFilters();
  }

  rows(columns: number): ShelfRow[] {
    const rows: ShelfRow[] = [];
    const count = Math.max(1, Math.floor(columns));
    for (let index = 0; index < this.entries.length; index += count) {
      rows.push(new ShelfRow(this.entries.slice(index, index + count)));
    }
    return rows;
  }

  itemFor(bookId: string): BookItemViewModel {
    // applyFilters 在发布 entries 前创建并更新对应的卡片状态。
    return this.items.get(bookId)!;
  }

  cardRows(columns: number): BookItemRow[] {
    return this.rows(columns).map((row: ShelfRow) => new BookItemRow(row,
      row.entries.map((entry: ShelfEntry) => this.itemFor(entry.book.id))));
  }

  private applyFilters(): void {
    const all = this.books.map((book: Book) => {
      const record = this.history.find((item: ReadingRecord) => item.book.id === book.id);
      return new ShelfEntry(book, record ? record.progress : 0, record ? record.updatedAt : 0,
        this.downloads.get(book.id));
    });
    all.forEach((entry: ShelfEntry) => {
      const item = this.items.get(entry.book.id);
      if (item) item.update(entry);
      else this.items.set(entry.book.id, new BookItemViewModel(entry));
    });
    const present = new Set<string>(this.books.map((book: Book) => book.id));
    this.items.forEach((_item: BookItemViewModel, id: string) => { if (!present.has(id)) this.items.delete(id); });
    this.readingCount = all.filter((entry: ShelfEntry) => entry.progress > 0 && entry.progress < 1).length;
    this.lastReadBookId = this.history.find((record: ReadingRecord) => present.has(record.book.id))?.book.id ?? '';
    const query = this.query.trim().toLowerCase();
    const entries = all.filter((entry: ShelfEntry) => {
      const matches = `${entry.book.title} ${entry.book.author}`.toLowerCase().includes(query);
      return matches && (this.filter === ShelfFilter.All ||
        (this.filter === ShelfFilter.Reading && entry.progress > 0 && entry.progress < 1) ||
        (this.filter === ShelfFilter.Finished && entry.progress === 1));
    });
    if (this.sort === ShelfSort.Title) entries.sort((left: ShelfEntry, right: ShelfEntry) => left.book.title.localeCompare(right.book.title, 'zh-CN'));
    else if (this.sort === ShelfSort.Progress) entries.sort((left: ShelfEntry, right: ShelfEntry) => right.progress - left.progress);
    this.entries = entries;
  }
}
