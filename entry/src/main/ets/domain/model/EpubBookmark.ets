import { EpubReadingPosition } from './EpubReadingPosition';

export class EpubBookmark {
  static readonly MAX_NOTE_LENGTH: number = 2000;
  static readonly MAX_TITLE_LENGTH: number = 512;
  readonly bookId: string;
  readonly locator: string;
  readonly title: string;
  readonly note: string;
  readonly createdAt: number;
  readonly updatedAt: number;

  constructor(bookId: string, locator: string, title: string, note: string, createdAt: number, updatedAt: number) {
    this.bookId = bookId;
    this.locator = locator;
    this.title = title;
    this.note = note;
    this.createdAt = createdAt;
    this.updatedAt = updatedAt;
  }

  static locatorFor(position: EpubReadingPosition): string {
    const start = new EpubReadingPosition(position.path, position.startDomPos);
    return start.domPos && start.isValid() ? start.locator : '';
  }

  static validDraft(bookId: string, locator: string, title: string, note: string): boolean {
    if (!bookId || !title.trim() || title.length > EpubBookmark.MAX_TITLE_LENGTH || note.length > EpubBookmark.MAX_NOTE_LENGTH) return false;
    const position = EpubReadingPosition.parse(locator);
    return position !== undefined && EpubBookmark.locatorFor(position) === locator;
  }

  isValid(): boolean {
    return EpubBookmark.validDraft(this.bookId, this.locator, this.title, this.note) &&
      Number.isSafeInteger(this.createdAt) && this.createdAt > 0 && Number.isSafeInteger(this.updatedAt) && this.updatedAt > 0;
  }
}
