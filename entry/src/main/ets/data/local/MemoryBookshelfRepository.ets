import { AppError } from '../../core/error/AppError';
import { Book } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { PageBookmark } from '../../domain/model/PageBookmark';
import { EpubBookmark } from '../../domain/model/EpubBookmark';
import { MemoryEpubBookmarks } from './MemoryEpubBookmarks';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';

export class MemoryBookshelfRepository implements BookshelfRepository {
  private books: Book[];
  private readonly history: Map<string, ReadingRecord> = new Map<string, ReadingRecord>();
  private readonly pageBookmarks: Map<string, PageBookmark[]> = new Map<string, PageBookmark[]>();
  private readonly epubBookmarks = new MemoryEpubBookmarks();

  constructor(books: Book[] = [], history: ReadingRecord[] = []) {
    this.books = books.slice();
    history.forEach((record: ReadingRecord) => this.history.set(record.book.id, record));
    this.books.sort((a: Book, b: Book) => (this.history.get(b.id)?.updatedAt ?? 0) - (this.history.get(a.id)?.updatedAt ?? 0));
  }
  async listBooks(): Promise<Book[]> { return this.books.slice(); }
  async addBook(book: Book): Promise<void> {
    if (!this.books.some((item: Book) => item.collectionKey === book.collectionKey)) this.books = [book, ...this.books];
    else await this.enrichBook(book);
  }
  async enrichBook(book: Book): Promise<Book | undefined> {
    const original = this.books.find((item: Book) => item.collectionKey === book.collectionKey);
    if (!original) return undefined;
    const enriched = original.fillMissingMetadata(book);
    if (enriched !== original) this.books = this.books.map((item: Book) => item.id === original.id ? enriched : item);
    return enriched;
  }
  async listHistory(): Promise<ReadingRecord[]> {
    const records: ReadingRecord[] = [];
    this.books.forEach((book: Book) => { const record = this.history.get(book.id); if (record) records.push(record); });
    return records;
  }
  async saveLocalFile(bookId: string, file: LocalBookFile): Promise<Book> {
    const book = this.books.find((item: Book) => item.id === bookId);
    if (!book || !file.isValid()) throw new AppError('INVALID_LOCAL_FILE', '书籍不存在或下载未生成有效本地文件。');
    const saved = book.withLocalFile(file);
    this.books = this.books.map((item: Book) => item.id === bookId ? saved : item);
    return saved;
  }
  async getReadingRecord(bookId: string): Promise<ReadingRecord | undefined> { return this.history.get(bookId); }
  async removeBook(bookId: string): Promise<Book | undefined> {
    const book = this.books.find((item: Book) => item.id === bookId);
    this.books = this.books.filter((item: Book) => item.id !== bookId);
    this.history.delete(bookId);
    this.pageBookmarks.delete(bookId);
    this.epubBookmarks.clear(bookId);
    return book;
  }
  async saveReadingRecord(record: ReadingRecord): Promise<void> {
    const book = this.books.find((item: Book) => item.id === record.book.id);
    if (!book) {
      throw new AppError('INVALID_READING_RECORD', '书籍已从书架移除，无法保存阅读进度。');
    }
    this.history.set(record.book.id, record);
    this.books = [book, ...this.books.filter((item: Book) => item.id !== book.id)];
  }

  async listPageBookmarks(bookId: string): Promise<PageBookmark[]> { return (this.pageBookmarks.get(bookId) ?? []).slice(); }
  async savePageBookmark(bookId: string, pageIndex: number, note: string): Promise<PageBookmark> {
    if (!PageBookmark.validDraft(bookId, pageIndex, note) || !this.books.find((item: Book) => item.id === bookId)?.hasLocalFile()) {
      throw new AppError('INVALID_BOOKMARK', '无法标记此页，请确认书籍仍在书架且备注不超过 2000 字。');
    }
    const previous = this.pageBookmarks.get(bookId) ?? [], now = Date.now();
    const original = previous.find((item: PageBookmark) => item.pageIndex === pageIndex);
    const bookmark = new PageBookmark(bookId, pageIndex, note.trim(), original?.createdAt ?? now, now);
    this.pageBookmarks.set(bookId, previous.filter((item: PageBookmark) => item.pageIndex !== pageIndex).concat([bookmark])
      .sort((a: PageBookmark, b: PageBookmark) => a.pageIndex - b.pageIndex));
    return bookmark;
  }
  async removePageBookmark(bookId: string, pageIndex: number): Promise<void> {
    this.pageBookmarks.set(bookId, (this.pageBookmarks.get(bookId) ?? []).filter((item: PageBookmark) => item.pageIndex !== pageIndex));
  }

  async listEpubBookmarks(bookId: string): Promise<EpubBookmark[]> { return this.epubBookmarks.list(bookId); }
  async saveEpubBookmark(bookId: string, locator: string, title: string, note: string): Promise<EpubBookmark> {
    return this.epubBookmarks.save(this.books.find((book: Book) => book.id === bookId), locator, title, note);
  }
  async removeEpubBookmark(bookId: string, locator: string): Promise<void> { this.epubBookmarks.remove(bookId, locator); }
}
