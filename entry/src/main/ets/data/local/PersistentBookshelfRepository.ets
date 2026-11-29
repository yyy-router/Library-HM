import { AppError } from '../../core/error/AppError';
import { Book } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { BookshelfDatabase, DatabaseRow } from './BookshelfDatabase';
import { BookSnapshot } from './BookSnapshot';

export class PersistentBookshelfRepository implements BookshelfRepository {
  private readonly database: BookshelfDatabase;
  private readonly now: () => number;
  private pending: Promise<void> = Promise.resolve();

  constructor(database: BookshelfDatabase, now: () => number = () => Date.now()) {
    this.database = database; this.now = now;
  }

  listBooks(): Promise<Book[]> {
    return this.run(async () => {
      const rows = await this.database.query('SELECT book_id, metadata FROM shelf_books ORDER BY collected_at DESC, rowid DESC', []);
      return rows.map((row: DatabaseRow) => this.decodeBook(row));
    });
  }

  addBook(book: Book): Promise<void> {
    return this.run(async () => {
      const encoded = BookSnapshot.encode(book);
      // 单条原子写入；重复收藏保留首次书目、文件、收藏顺序及独立历史。
      await this.database.execute('INSERT OR IGNORE INTO shelf_books (book_id, collection_key, metadata, collected_at) VALUES (?, ?, ?, ?)',
        [book.id, book.collectionKey, encoded, this.now()]);
    });
  }

  saveLocalFile(bookId: string, file: LocalBookFile): Promise<Book> {
    return this.run(async () => {
      const book = await this.findBook(bookId);
      if (!book || !file.isValid()) throw new AppError('INVALID_LOCAL_FILE', '书籍不存在或下载未生成有效本地文件。');
      const saved = book.withLocalFile(file);
      await this.database.execute('UPDATE shelf_books SET metadata = ? WHERE book_id = ?', [BookSnapshot.encode(saved), bookId]);
      return saved;
    });
  }

  listHistory(): Promise<ReadingRecord[]> {
    return this.run(async () => {
      const rows = await this.database.query('SELECT b.book_id, b.metadata, h.progress, h.locator, h.updated_at ' +
        'FROM shelf_history h INNER JOIN shelf_books b ON b.book_id = h.book_id ORDER BY h.updated_at DESC', []);
      return rows.map((row: DatabaseRow) => this.decodeRecord(row));
    });
  }

  getReadingRecord(bookId: string): Promise<ReadingRecord | undefined> {
    return this.run(async () => {
      const rows = await this.database.query('SELECT b.book_id, b.metadata, h.progress, h.locator, h.updated_at ' +
        'FROM shelf_history h INNER JOIN shelf_books b ON b.book_id = h.book_id WHERE h.book_id = ?', [bookId]);
      return rows.length > 0 ? this.decodeRecord(rows[0]) : undefined;
    });
  }

  saveReadingRecord(record: ReadingRecord): Promise<void> {
    return this.run(async () => {
      const book = await this.findBook(record.book.id);
      if (!book?.hasLocalFile() || !Number.isFinite(record.progress) || record.progress < 0 || record.progress > 1 ||
        !Number.isFinite(record.updatedAt) || record.updatedAt <= 0 || !record.locator || record.locator.startsWith('demo:')) {
        throw new AppError('INVALID_READING_RECORD', '有效本地文件和真实阅读位置就绪后才能保存进度。');
      }
      await this.database.execute('INSERT OR REPLACE INTO shelf_history (book_id, progress, locator, updated_at) VALUES (?, ?, ?, ?)',
        [book.id, record.progress, record.locator, record.updatedAt]);
    });
  }

  private async findBook(bookId: string): Promise<Book | undefined> {
    const rows = await this.database.query('SELECT book_id, metadata FROM shelf_books WHERE book_id = ?', [bookId]);
    return rows.length > 0 ? this.decodeBook(rows[0]) : undefined;
  }

  private decodeBook(row: DatabaseRow): Book {
    if (typeof row.metadata !== 'string' || typeof row.book_id !== 'string') {
      throw new AppError('BOOKSHELF_DATA', '本地书目数据无法读取，原有数据已保留。');
    }
    return BookSnapshot.decode(row.metadata, row.book_id);
  }

  private decodeRecord(row: DatabaseRow): ReadingRecord {
    if (typeof row.progress !== 'number' || !Number.isFinite(row.progress) || row.progress < 0 || row.progress > 1 ||
      typeof row.locator !== 'string' || !row.locator || typeof row.updated_at !== 'number' || !Number.isFinite(row.updated_at)) {
      throw new AppError('BOOKSHELF_DATA', '本地阅读记录无法读取，原有数据已保留。');
    }
    return new ReadingRecord(this.decodeBook(row), row.progress, row.locator, row.updated_at);
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    // 失败不发布内存状态，也不阻断后续重试；所有读写按顺序执行。
    this.pending = result.then(() => {}, () => {});
    return result;
  }
}
