import { EpubBookmark } from '../../domain/model/EpubBookmark';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';

@Observed
export class EpubBookmarksViewModel {
  items: EpubBookmark[] = [];
  loading: boolean = false;
  loaded: boolean = false;
  saving: boolean = false;
  jumping: boolean = false;
  message: string = '';
  draft: string = '';
  editorLocator: string = '';
  editorTitle: string = '';
  private bookId: string = '';
  private currentLocator: string = '';
  private currentTitle: string = '';
  private baseline: string = '';
  private version: number = 0;
  private writes: Promise<void> = Promise.resolve();
  private readonly repository: BookshelfRepository;

  constructor(repository: BookshelfRepository) { this.repository = repository; }
  get session(): number { return this.version; }
  get dirty(): boolean { return this.draft !== this.baseline; }
  get working(): boolean { return this.saving || this.jumping; }
  get editingCurrent(): boolean { return this.editorLocator === this.currentLocator; }
  get existing(): boolean { return this.items.some((mark: EpubBookmark) => mark.locator === this.editorLocator); }

  async open(bookId: string, locator: string, title: string): Promise<void> {
    this.close();
    if (!EpubBookmark.validDraft(bookId, locator, title, '')) return;
    this.bookId = bookId;
    this.currentLocator = locator;
    this.currentTitle = title;
    await this.load();
  }

  async load(): Promise<void> {
    if (!this.bookId || this.loading || this.working || this.loaded) return;
    const version = this.version, bookId = this.bookId;
    this.loading = true;
    this.message = '';
    try {
      await this.writes;
      if (version !== this.version) return;
      const items = await this.repository.listEpubBookmarks(bookId);
      if (version !== this.version) return;
      this.items = items;
      this.loaded = true;
      this.selectCurrent();
    } catch { if (version === this.version) this.message = '书签读取失败，请重试。'; }
    finally { if (version === this.version) this.loading = false; }
  }

  private select(locator: string, title: string): void {
    const mark = this.items.find((item: EpubBookmark) => item.locator === locator);
    this.editorLocator = locator;
    this.editorTitle = mark?.title ?? title;
    this.baseline = mark?.note ?? '';
    this.draft = this.baseline;
    this.message = '';
  }

  selectCurrent(): void {
    if (this.loaded && !this.working) this.select(this.currentLocator, this.currentTitle);
  }

  edit(mark: EpubBookmark): void {
    if (this.canUse(mark)) this.select(mark.locator, mark.title);
  }

  discardDraft(): void { if (!this.working) this.draft = this.baseline; }

  private canUse(mark: EpubBookmark): boolean {
    return this.loaded && !this.working && mark.bookId === this.bookId && this.items.includes(mark);
  }

  async save(): Promise<boolean> {
    if (!this.loaded || this.working || !EpubBookmark.validDraft(this.bookId, this.editorLocator, this.editorTitle, this.draft)) return false;
    const bookId = this.bookId, locator = this.editorLocator, title = this.editorTitle, note = this.draft;
    return this.write(async (version: number) => {
      const saved = await this.repository.saveEpubBookmark(bookId, locator, title, note);
      if (version !== this.version) return;
      const items = this.items.filter((mark: EpubBookmark) => mark.locator !== saved.locator).concat([saved]);
      items.sort((a: EpubBookmark, b: EpubBookmark) => b.createdAt - a.createdAt || (a.locator < b.locator ? -1 : 1));
      this.items = items;
      this.editorTitle = saved.title;
      this.baseline = saved.note;
      if (this.draft === note) this.draft = saved.note;
    }, '书签保存失败，备注草稿已保留，请重试。');
  }

  async remove(mark: EpubBookmark): Promise<boolean> {
    if (!this.canUse(mark)) return false;
    return this.write(async (version: number) => {
      await this.repository.removeEpubBookmark(mark.bookId, mark.locator);
      if (version !== this.version) return;
      this.items = this.items.filter((item: EpubBookmark) => item.locator !== mark.locator);
      if (this.editorLocator === mark.locator) this.select(this.currentLocator, this.currentTitle);
    }, '书签删除失败，请重试。');
  }

  private async write(operation: (version: number) => Promise<void>, errorMessage: string): Promise<boolean> {
    const version = this.version;
    this.saving = true;
    this.message = '';
    let accepted = false;
    this.writes = this.writes.then(async () => {
      if (version !== this.version) return;
      try {
        await operation(version);
        accepted = version === this.version;
      } catch { if (version === this.version) this.message = errorMessage; }
      finally { if (version === this.version) this.saving = false; }
    });
    await this.writes;
    return accepted;
  }

  async jump(mark: EpubBookmark, navigate: (mark: EpubBookmark) => Promise<boolean>): Promise<boolean> {
    if (!this.canUse(mark)) return false;
    const version = this.version;
    this.jumping = true;
    this.message = '';
    try {
      if (await navigate(mark)) return version === this.version;
    } catch { /* 失效或跳转失败时保留书签，允许重试。 */ }
    finally { if (version === this.version) this.jumping = false; }
    if (version === this.version) this.message = '暂时无法跳转到此书签，请重试。';
    return false;
  }

  close(): void {
    this.version++;
    this.bookId = '';
    this.currentLocator = '';
    this.currentTitle = '';
    this.editorLocator = '';
    this.editorTitle = '';
    this.items = [];
    this.loading = false;
    this.loaded = false;
    this.saving = false;
    this.jumping = false;
    this.message = '';
    this.draft = '';
    this.baseline = '';
  }
}
