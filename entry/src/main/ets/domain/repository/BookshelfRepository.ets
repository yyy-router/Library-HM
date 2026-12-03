import { Book } from '../model/Book';
import { ReadingRecord } from '../model/ReadingRecord';
import { LocalBookFile } from '../model/LocalBookFile';
import { PageBookmark } from '../model/PageBookmark';

export interface BookshelfRepository {
  listBooks(): Promise<Book[]>;
  addBook(book: Book): Promise<void>;
  enrichBook(book: Book): Promise<Book | undefined>;
  saveLocalFile(bookId: string, file: LocalBookFile): Promise<Book>;
  removeBook(bookId: string): Promise<Book | undefined>;
  listHistory(): Promise<ReadingRecord[]>;
  getReadingRecord(bookId: string): Promise<ReadingRecord | undefined>;
  saveReadingRecord(record: ReadingRecord): Promise<void>;
  listPageBookmarks(bookId: string): Promise<PageBookmark[]>;
  savePageBookmark(bookId: string, pageIndex: number, note: string): Promise<PageBookmark>;
  removePageBookmark(bookId: string, pageIndex: number): Promise<void>;
}
