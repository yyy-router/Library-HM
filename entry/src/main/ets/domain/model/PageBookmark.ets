export class PageBookmark {
  static readonly MAX_NOTE_LENGTH: number = 2000;
  readonly bookId: string;
  readonly pageIndex: number;
  readonly note: string;
  readonly createdAt: number;
  readonly updatedAt: number;

  constructor(bookId: string, pageIndex: number, note: string, createdAt: number, updatedAt: number) {
    this.bookId = bookId; this.pageIndex = pageIndex; this.note = note;
    this.createdAt = createdAt; this.updatedAt = updatedAt;
  }

  static validDraft(bookId: string, pageIndex: number, note: string): boolean {
    return bookId.length > 0 && Number.isSafeInteger(pageIndex) && pageIndex >= 0 && note.length <= PageBookmark.MAX_NOTE_LENGTH;
  }
  isValid(): boolean {
    return PageBookmark.validDraft(this.bookId, this.pageIndex, this.note) &&
      Number.isFinite(this.createdAt) && this.createdAt > 0 && Number.isFinite(this.updatedAt) && this.updatedAt > 0;
  }
}
