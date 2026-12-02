import { PageBookmark } from '../../domain/model/PageBookmark';
import { PdfReadingPosition } from '../../domain/model/PdfReadingPosition';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';

@Observed
export class ReaderBookmarksViewModel {
  items: PageBookmark[] = [];
  loading: boolean = false;
  loaded: boolean = false;
  saving: boolean = false;
  message: string = '';
  editorPageIndex: number = 0;
  draft: string = '';
  private baseline: string = '';
  private bookId: string = '';
  private pageCount: number = 0;
  private currentPageIndex: number = 0;
  private version: number = 0;
  private writes: Promise<void> = Promise.resolve();
  private readonly repository: BookshelfRepository;

  constructor(repository: BookshelfRepository) { this.repository = repository; }
  get session(): number { return this.version; }
  get dirty(): boolean { return this.draft !== this.baseline; }
  get existing(): boolean { return this.items.some((item: PageBookmark) => item.pageIndex === this.editorPageIndex); }
  get currentPageNumber(): number { return this.currentPageIndex + 1; }
  canJump(item: PageBookmark): boolean {
    return item.bookId === this.bookId && new PdfReadingPosition(item.pageIndex, this.pageCount).isValid();
  }

  async open(bookId: string, currentPageIndex: number, pageCount: number): Promise<void> {
    this.close();
    if (!bookId || !new PdfReadingPosition(currentPageIndex, pageCount).isValid()) return;
    this.bookId = bookId; this.currentPageIndex = currentPageIndex; this.editorPageIndex = currentPageIndex; this.pageCount = pageCount;
    await this.load();
  }

  async load(): Promise<void> {
    if (!this.bookId || this.loading || this.saving) return;
    const version = this.version, bookId = this.bookId;
    this.loading = true; this.message = '';
    try {
      // 重新打开时先等待旧弹窗的写入，避免读到尚未保存完的旧内容。
      await this.writes;
      const items = await this.repository.listPageBookmarks(bookId);
      if (version !== this.version) return;
      this.items = items; this.loaded = true;
      this.selectPage(this.editorPageIndex);
    } catch { if (version === this.version) this.message = '书签读取失败，已有数据已保留，请重试。'; }
    finally { if (version === this.version) this.loading = false; }
  }

  selectPage(pageIndex: number): void {
    if (!this.loaded || this.saving || !Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex >= this.pageCount) return;
    this.editorPageIndex = pageIndex;
    this.baseline = this.items.find((item: PageBookmark) => item.pageIndex === pageIndex)?.note ?? '';
    this.draft = this.baseline; this.message = '';
  }

  selectCurrentPage(): void { this.selectPage(this.currentPageIndex); }
  discardDraft(): void { if (!this.saving) this.draft = this.baseline; }

  async save(): Promise<boolean> {
    if (!this.loaded || this.loading || this.saving || !PageBookmark.validDraft(this.bookId, this.editorPageIndex, this.draft)) return false;
    const version = this.version, bookId = this.bookId, page = this.editorPageIndex, note = this.draft;
    this.saving = true; this.message = '';
    let saved = false;
    this.writes = this.writes.then(async () => {
      try {
        const item = await this.repository.savePageBookmark(bookId, page, note);
        if (version !== this.version) return;
        this.items = this.items.filter((existing: PageBookmark) => existing.pageIndex !== page).concat([item])
          .sort((a: PageBookmark, b: PageBookmark) => a.pageIndex - b.pageIndex);
        this.baseline = item.note;
        if (this.draft === note) this.draft = item.note;
        saved = true;
      } catch { if (version === this.version) this.message = '书签保存失败，备注草稿已保留，请重试。'; }
      finally { if (version === this.version) this.saving = false; }
    });
    await this.writes;
    return saved;
  }

  async remove(item: PageBookmark): Promise<boolean> {
    if (!this.loaded || this.loading || this.saving || item.bookId !== this.bookId) return false;
    const version = this.version, bookId = this.bookId;
    this.saving = true; this.message = '';
    let removed = false;
    this.writes = this.writes.then(async () => {
      try {
        await this.repository.removePageBookmark(bookId, item.pageIndex);
        if (version !== this.version) return;
        this.items = this.items.filter((existing: PageBookmark) => existing.pageIndex !== item.pageIndex);
        if (this.editorPageIndex === item.pageIndex) { this.baseline = ''; this.draft = ''; }
        removed = true;
      } catch { if (version === this.version) this.message = '书签删除失败，已有书签与备注已保留，请重试。'; }
      finally { if (version === this.version) this.saving = false; }
    });
    await this.writes;
    return removed;
  }

  close(): void {
    this.version++; this.bookId = ''; this.items = []; this.loaded = false; this.loading = false;
    this.saving = false; this.message = ''; this.draft = ''; this.baseline = '';
  }
}
