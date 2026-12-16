import { Book } from '../model/Book';
import { ReadingRecord } from '../model/ReadingRecord';
import { LocalBookFile } from '../model/LocalBookFile';
import { PageBookmark } from '../model/PageBookmark';
import { EpubBookmark } from '../model/EpubBookmark';

export interface BookshelfRepository {
  // 按最近收藏或阅读的实际操作顺序返回；元数据与文件更新不改变顺序。
  listBooks(): Promise<Book[]>;
  addBook(book: Book): Promise<void>;
  enrichBook(book: Book): Promise<Book | undefined>;
  saveLocalFile(bookId: string, file: LocalBookFile): Promise<Book>;
  removeBook(bookId: string): Promise<Book | undefined>;
  listHistory(): Promise<ReadingRecord[]>; // 最近阅读在前，不依赖系统时钟排序。
  getReadingRecord(bookId: string): Promise<ReadingRecord | undefined>;
  saveReadingRecord(record: ReadingRecord): Promise<void>;
  listPageBookmarks(bookId: string): Promise<PageBookmark[]>;
  savePageBookmark(bookId: string, pageIndex: number, note: string): Promise<PageBookmark>;
  removePageBookmark(bookId: string, pageIndex: number): Promise<void>;
  listEpubBookmarks(bookId: string): Promise<EpubBookmark[]>;
  saveEpubBookmark(bookId: string, locator: string, title: string, note: string): Promise<EpubBookmark>;
  removeEpubBookmark(bookId: string, locator: string): Promise<void>;
}
