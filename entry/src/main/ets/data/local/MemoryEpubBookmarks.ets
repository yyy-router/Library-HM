import { AppError } from '../../core/error/AppError';
import { Book, BookFormat } from '../../domain/model/Book';
import { EpubBookmark } from '../../domain/model/EpubBookmark';

// 在内存和演示书架中保留与原生仓库相同的书目归属与去重规则。
export class MemoryEpubBookmarks {
  private readonly byBook: Map<string, EpubBookmark[]> = new Map<string, EpubBookmark[]>();

  list(bookId: string): EpubBookmark[] { return (this.byBook.get(bookId) ?? []).slice(); }

  save(book: Book | undefined, locator: string, title: string, note: string): EpubBookmark {
    if (!book?.hasLocalFile() || (book.localFile!.format || book.format) !== BookFormat.EPUB ||
      !EpubBookmark.validDraft(book.id, locator, title, note)) {
      throw new AppError('INVALID_BOOKMARK', '无法保存 EPUB 书签，请检查书目、阅读位置和备注。');
    }
    const previous = this.list(book.id);
    const original = previous.find((item: EpubBookmark) => item.locator === locator);
    const now = Date.now();
    const mark = new EpubBookmark(book.id, locator, title.trim(), note.trim(), original?.createdAt ?? now, now);
    const items = previous.filter((item: EpubBookmark) => item.locator !== locator).concat([mark]);
    items.sort((a: EpubBookmark, b: EpubBookmark) => b.createdAt - a.createdAt || (a.locator < b.locator ? -1 : 1));
    this.byBook.set(book.id, items);
    return mark;
  }

  remove(bookId: string, locator: string): void {
    const items = this.list(bookId).filter((item: EpubBookmark) => item.locator !== locator);
    if (items.length) this.byBook.set(bookId, items);
    else this.clear(bookId);
  }

  clear(bookId: string): void { this.byBook.delete(bookId); }
}
