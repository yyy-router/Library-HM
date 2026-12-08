import { Book } from './Book';

// 独立的历史快照；不依赖书架中仍然存在这本书，也不保存文件或账户信息。
export class ReadingTimeRecord {
  readonly id: string;
  readonly date: string;
  readonly bookId: string;
  readonly title: string;
  readonly author: string;
  readonly format: string;
  readonly sourceId: string;
  readonly sourceBookId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly durationMs: number;

  constructor(id: string, date: string, bookId: string, title: string, author: string, format: string,
    sourceId: string, sourceBookId: string, startedAt: number, endedAt: number, durationMs: number) {
    this.id = id; this.date = date; this.bookId = bookId; this.title = title; this.author = author;
    this.format = format; this.sourceId = sourceId; this.sourceBookId = sourceBookId;
    this.startedAt = startedAt; this.endedAt = endedAt; this.durationMs = durationMs;
  }

  static begin(id: string, date: string, book: Book, startedAt: number, durationMs: number): ReadingTimeRecord {
    return new ReadingTimeRecord(id, date, book.id, book.title, book.author, book.localFile?.format || book.format,
      book.source?.sourceId ?? '', book.source?.id ?? '', startedAt, startedAt + durationMs, durationMs);
  }

  extend(endedAt: number, elapsedMs: number): ReadingTimeRecord {
    return new ReadingTimeRecord(this.id, this.date, this.bookId, this.title, this.author, this.format,
      this.sourceId, this.sourceBookId, this.startedAt, endedAt, this.durationMs + elapsedMs);
  }

  isValid(): boolean {
    const date = new Date(this.date + 'T00:00:00Z');
    return !!this.id && this.id.length <= 100 && !!this.bookId && /^\d{4}-\d{2}-\d{2}$/.test(this.date) &&
      Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === this.date &&
      Number.isSafeInteger(this.startedAt) && this.startedAt >= 0 && Number.isSafeInteger(this.endedAt) &&
      this.endedAt >= this.startedAt && Number.isSafeInteger(this.durationMs) && this.durationMs > 0;
  }
}
