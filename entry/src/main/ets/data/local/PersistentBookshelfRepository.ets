import { AppError } from '../../core/error/AppError';
import { Book, BookFormat } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { PageBookmark } from '../../domain/model/PageBookmark';
import { EpubBookmark } from '../../domain/model/EpubBookmark';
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
      const rows = await this.database.query('SELECT b.book_id, b.metadata FROM shelf_books b ' +
        'LEFT JOIN shelf_activity a ON a.book_id = b.book_id ORDER BY a.activity_id DESC, b.rowid DESC', []);
      return rows.map((row: DatabaseRow) => this.decodeBook(row));
    });
  }

  addBook(book: Book): Promise<void> {
    return this.run(async () => { await this.storeMetadata(book, true); });
  }

  enrichBook(book: Book): Promise<Book | undefined> {
    return this.run(() => this.storeMetadata(book, false));
  }

  private async storeMetadata(book: Book, allowInsert: boolean): Promise<Book | undefined> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const rows = await this.database.query('SELECT book_id, metadata FROM shelf_books WHERE collection_key = ?', [book.collectionKey]);
      if (rows.length === 0) {
        if (!allowInsert) return undefined;
        const encoded = BookSnapshot.encode(book);
        await this.database.execute('INSERT OR IGNORE INTO shelf_books (book_id, collection_key, metadata, collected_at) VALUES (?, ?, ?, ?)',
          [book.id, book.collectionKey, encoded, this.now()]);
        continue;
      }
      const original = this.decodeBook(rows[0]);
      const enriched = original.fillMissingMetadata(book);
      if (enriched === original) return original;
      // 比较旧快照后更新；并发文件登记或元数据补全不能被旧读覆盖。
      await this.database.execute('UPDATE shelf_books SET metadata = ? WHERE book_id = ? AND metadata = ?',
        [BookSnapshot.encode(enriched), original.id, rows[0].metadata]);
    }
    throw new AppError('BOOKSHELF_BUSY', '书架信息正在更新，请稍后重试。');
  }

  saveLocalFile(bookId: string, file: LocalBookFile): Promise<Book> {
    return this.run(async () => {
      if (!file.isValid()) throw new AppError('INVALID_LOCAL_FILE', '书籍不存在或下载未生成有效本地文件。');
      for (let attempt = 0; attempt < 5; attempt++) {
        const rows = await this.database.query('SELECT book_id, metadata FROM shelf_books WHERE book_id = ?', [bookId]);
        if (rows.length === 0) throw new AppError('INVALID_LOCAL_FILE', '书籍不存在或下载未生成有效本地文件。');
        const book = this.decodeBook(rows[0]);
        if (book.localFile?.uri === file.uri && book.localFile.size === file.size) return book;
        await this.database.execute('UPDATE shelf_books SET metadata = ? WHERE book_id = ? AND metadata = ?',
          [BookSnapshot.encode(book.withLocalFile(file)), bookId, rows[0].metadata]);
      }
      throw new AppError('BOOKSHELF_BUSY', '书架信息正在更新，请稍后重试。');
    });
  }

  listHistory(): Promise<ReadingRecord[]> {
    return this.run(async () => {
      const rows = await this.database.query('SELECT b.book_id, b.metadata, h.progress, h.locator, h.updated_at ' +
        'FROM shelf_history h INNER JOIN shelf_books b ON b.book_id = h.book_id ' +
        'LEFT JOIN shelf_activity a ON a.book_id = b.book_id ORDER BY a.activity_id DESC, b.rowid DESC', []);
      return rows.map((row: DatabaseRow) => this.decodeRecord(row));
    });
  }

  removeBook(bookId: string): Promise<Book | undefined> {
    return this.run(async () => {
      let removed: Book | undefined = undefined;
      for (let attempt = 0; attempt < 5; attempt++) {
        const rows = await this.database.query('SELECT book_id, metadata FROM shelf_books WHERE book_id = ?', [bookId]);
        if (rows.length === 0) return removed;
        removed = this.decodeBook(rows[0]);
        // 比较快照，避免清理掉并发登记之后的文件；触发器同时删除历史。
        await this.database.execute('DELETE FROM shelf_books WHERE book_id = ? AND metadata = ?', [bookId, rows[0].metadata]);
      }
      if (!(await this.findBook(bookId))) return removed;
      throw new AppError('BOOKSHELF_BUSY', '书架信息正在更新，请稍后重试删除。');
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
      await this.database.execute('INSERT OR REPLACE INTO shelf_history (book_id, progress, locator, updated_at) ' +
        'SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM shelf_books WHERE book_id = ?)',
        [book.id, record.progress, record.locator, record.updatedAt, book.id]);
      if (!(await this.findBook(book.id))) throw new AppError('INVALID_READING_RECORD', '书籍已从书架移除，无法保存阅读进度。');
    });
  }

  private async findBook(bookId: string): Promise<Book | undefined> {
    const rows = await this.database.query('SELECT book_id, metadata FROM shelf_books WHERE book_id = ?', [bookId]);
    return rows.length > 0 ? this.decodeBook(rows[0]) : undefined;
  }

  listPageBookmarks(bookId: string): Promise<PageBookmark[]> {
    return this.run(async () => {
      const rows = await this.database.query('SELECT p.book_id, p.page_index, p.note, p.created_at, p.updated_at ' +
        'FROM page_bookmarks p INNER JOIN shelf_books b ON b.book_id = p.book_id WHERE p.book_id = ? ORDER BY p.page_index ASC', [bookId]);
      return rows.map((row: DatabaseRow) => this.decodeBookmark(row));
    });
  }

  savePageBookmark(bookId: string, pageIndex: number, note: string): Promise<PageBookmark> {
    return this.run(async () => {
      const now = this.now();
      const bookmark = new PageBookmark(bookId, pageIndex, note, now, now);
      if (!bookmark.isValid() || !(await this.findBook(bookId))?.hasLocalFile()) {
        throw new AppError('INVALID_BOOKMARK', '无法标记此页，请确认书籍仍在书架且备注不超过 2000 字。');
      }
      // 单条语句去重并保留创建时间；条件写入防止删除后的迟到操作恢复孤立书签。
      await this.database.execute('INSERT INTO page_bookmarks (book_id, page_index, note, created_at, updated_at) ' +
        'SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM shelf_books WHERE book_id = ?) ' +
        'ON CONFLICT(book_id, page_index) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at',
        [bookId, pageIndex, note.trim(), now, now, bookId]);
      const rows = await this.database.query('SELECT book_id, page_index, note, created_at, updated_at FROM page_bookmarks ' +
        'WHERE book_id = ? AND page_index = ?', [bookId, pageIndex]);
      if (rows.length === 0) throw new AppError('INVALID_BOOKMARK', '书籍已从书架移除，无法保存书签。');
      return this.decodeBookmark(rows[0]);
    });
  }

  removePageBookmark(bookId: string, pageIndex: number): Promise<void> {
    return this.run(async () => {
      await this.database.execute('DELETE FROM page_bookmarks WHERE book_id = ? AND page_index = ?', [bookId, pageIndex]);
    });
  }

  private decodeBookmark(row: DatabaseRow): PageBookmark {
    if (typeof row.book_id === 'string' && typeof row.page_index === 'number' && typeof row.note === 'string' &&
      typeof row.created_at === 'number' && typeof row.updated_at === 'number') {
      const bookmark = new PageBookmark(row.book_id, row.page_index, row.note, row.created_at, row.updated_at);
      if (bookmark.isValid()) return bookmark;
    }
    throw new AppError('BOOKMARK_DATA', '本地书签无法读取，原有数据已保留，请重试。');
  }

  listEpubBookmarks(bookId: string): Promise<EpubBookmark[]> {
    return this.run(async () => {
      const rows = await this.database.query('SELECT m.book_id, m.locator, m.title, m.note, m.created_at, m.updated_at ' +
        'FROM epub_bookmarks m INNER JOIN shelf_books b ON b.book_id = m.book_id ' +
        'WHERE m.book_id = ? ORDER BY m.created_at DESC, m.locator ASC', [bookId]);
      return rows.map((row: DatabaseRow) => this.decodeEpubBookmark(row));
    });
  }

  saveEpubBookmark(bookId: string, locator: string, title: string, note: string): Promise<EpubBookmark> {
    return this.run(async () => {
      const now = this.now();
      const draft = new EpubBookmark(bookId, locator, title, note, now, now);
      if (!draft.isValid()) throw new AppError('INVALID_BOOKMARK', '阅读位置或备注无效，无法保存书签。');
      const book = await this.findBook(bookId);
      if (!book?.hasLocalFile() || (book.localFile!.format || book.format) !== BookFormat.EPUB) {
        throw new AppError('INVALID_BOOKMARK', '书架中没有可用的 EPUB，无法保存书签。');
      }
      // 条件写入与删除触发器配合，防止迟到操作留下孤立书签。
      await this.database.execute('INSERT INTO epub_bookmarks (book_id, locator, title, note, created_at, updated_at) ' +
        'SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM shelf_books WHERE book_id = ?) ' +
        'ON CONFLICT(book_id, locator) DO UPDATE SET title = excluded.title, note = excluded.note, updated_at = excluded.updated_at',
        [bookId, locator, title.trim(), note.trim(), now, now, bookId]);
      const rows = await this.database.query('SELECT book_id, locator, title, note, created_at, updated_at FROM epub_bookmarks ' +
        'WHERE book_id = ? AND locator = ?', [bookId, locator]);
      if (!rows.length) throw new AppError('INVALID_BOOKMARK', '书籍已从书架移除，无法保存书签。');
      return this.decodeEpubBookmark(rows[0]);
    });
  }

  removeEpubBookmark(bookId: string, locator: string): Promise<void> {
    return this.run(() => this.database.execute('DELETE FROM epub_bookmarks WHERE book_id = ? AND locator = ?', [bookId, locator]));
  }

  private decodeEpubBookmark(row: DatabaseRow): EpubBookmark {
    if (typeof row.book_id === 'string' && typeof row.locator === 'string' && typeof row.title === 'string' &&
      typeof row.note === 'string' && typeof row.created_at === 'number' && typeof row.updated_at === 'number') {
      const bookmark = new EpubBookmark(row.book_id, row.locator, row.title, row.note, row.created_at, row.updated_at);
      if (bookmark.isValid()) return bookmark;
    }
    throw new AppError('BOOKMARK_DATA', '本地 EPUB 书签无法读取，原有数据已保留，请重试。');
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
