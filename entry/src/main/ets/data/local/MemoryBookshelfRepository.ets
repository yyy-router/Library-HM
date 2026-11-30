import { AppError } from '../../core/error/AppError';
import { Book } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';

export class MemoryBookshelfRepository implements BookshelfRepository {
  private books: Book[];
  private readonly history: Map<string, ReadingRecord> = new Map<string, ReadingRecord>();

  constructor(books: Book[] = [], history: ReadingRecord[] = []) {
    this.books = books.slice();
    history.forEach((record: ReadingRecord) => this.history.set(record.book.id, record));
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
    return Array.from(this.history.values()).sort((a: ReadingRecord, b: ReadingRecord) => b.updatedAt - a.updatedAt);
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
    return book;
  }
  async saveReadingRecord(record: ReadingRecord): Promise<void> {
    if (!this.books.some((item: Book) => item.id === record.book.id)) {
      throw new AppError('INVALID_READING_RECORD', '书籍已从书架移除，无法保存阅读进度。');
    }
    this.history.set(record.book.id, record);
  }
}
