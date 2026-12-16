import { AppError } from '../../core/error/AppError';
import { AccountSession } from '../../domain/model/AccountSession';
import { Book } from '../../domain/model/Book';
import { BookDetails } from '../../domain/model/BookDetails';
import { BookSearchPage } from '../../domain/model/BookSearchPage';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { PageBookmark } from '../../domain/model/PageBookmark';
import { EpubBookmark } from '../../domain/model/EpubBookmark';
import { MemoryEpubBookmarks } from '../local/MemoryEpubBookmarks';
import { AccountRepository } from '../../domain/repository/AccountRepository';
import { BookCatalogRepository } from '../../domain/repository/BookCatalogRepository';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { createDemoBooks } from './DemoBooks';

export class DemoBookCatalogRepository implements BookCatalogRepository {
  private readonly books: Book[] = createDemoBooks();

  async search(keyword: string, page: number = 1): Promise<BookSearchPage> {
    if (!Number.isSafeInteger(page) || page < 1) throw new AppError('INVALID_PAGE', '搜索页码无效。');
    const query = keyword.trim().toLowerCase();
    const books = this.books.filter((book: Book) =>
      `${book.title} ${book.author} ${book.format}`.toLowerCase().includes(query));
    return new BookSearchPage(books.slice((page - 1) * 20, page * 20), page, page * 20 < books.length);
  }

  async getRecommended(): Promise<Book[]> {
    throw new AppError('NOT_IMPLEMENTED', '推荐服务尚未接入。');
  }

  async getPopular(): Promise<Book[]> { return []; }

  async getDetails(_book: Book): Promise<BookDetails> {
    throw new AppError('NOT_IMPLEMENTED', '演示书目不提供真实详情。');
  }
}

export class DemoBookshelfRepository implements BookshelfRepository {
  private books: Book[] = createDemoBooks().slice(0, 8);
  private readonly history: Map<string, ReadingRecord> = new Map<string, ReadingRecord>();
  private readonly pageBookmarks: Map<string, PageBookmark[]> = new Map<string, PageBookmark[]>();
  private readonly epubBookmarks = new MemoryEpubBookmarks();

  constructor(withSampleHistory: boolean = true) {
    if (withSampleHistory) {
      const progress: number[] = [0.43, 0.68, 0.16, 0, 1, 0, 0.27, 0];
      const now = Date.now();
      this.books.forEach((book: Book, index: number) => {
        if (progress[index] > 0) {
          this.history.set(book.id, new ReadingRecord(book, progress[index],
            `demo:${Math.round(progress[index] * 100)}`, now - (index + 1) * 60000));
        }
      });
      this.books.sort((a: Book, b: Book) => (this.history.get(b.id)?.updatedAt ?? 0) - (this.history.get(a.id)?.updatedAt ?? 0));
    }
  }

  async listBooks(): Promise<Book[]> {
    return this.books.slice();
  }

  async removeBook(bookId: string): Promise<Book | undefined> {
    const book = this.books.find((item: Book) => item.id === bookId);
    this.books = this.books.filter((item: Book) => item.id !== bookId);
    this.history.delete(bookId);
    this.pageBookmarks.delete(bookId);
    this.epubBookmarks.clear(bookId);
    return book;
  }

  async addBook(book: Book): Promise<void> {
    if (!this.books.some((item: Book) => item.collectionKey === book.collectionKey)) {
      this.books = [book, ...this.books];
    } else await this.enrichBook(book);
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
    const index = this.books.findIndex((book: Book) => book.id === bookId);
    if (index < 0 || !file.isValid()) {
      throw new AppError('INVALID_LOCAL_FILE', '书籍不存在或下载未生成有效本地文件。');
    }
    const book = this.books[index].withLocalFile(file);
    this.books = this.books.map((item: Book) => item.id === bookId ? book : item);
    return book;
  }

  async getReadingRecord(bookId: string): Promise<ReadingRecord | undefined> {
    return this.history.get(bookId);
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

export class DemoAccountRepository implements AccountRepository {
  async getSession(): Promise<AccountSession | undefined> {
    return undefined;
  }

  async signIn(_email: string, _password: string): Promise<AccountSession> {
    throw new AppError('NOT_IMPLEMENTED', '登录服务尚未接入，当前可直接使用演示搜索。');
  }

  async signOut(): Promise<void> {
    // TODO: 替换为真实账户仓库后，在此清理安全存储中的会话。
  }
}
