import { ReadingTimeRepository } from '../../domain/repository/ReadingTimeRepository';
import { ReadingTimeRecord } from '../../domain/model/ReadingTimeRecord';

export class MemoryReadingTimeRepository implements ReadingTimeRepository {
  private readonly records: Map<string, ReadingTimeRecord> = new Map<string, ReadingTimeRecord>();
  async getTotalMs(): Promise<number> {
    return Array.from(this.records.values()).reduce((total: number, record: ReadingTimeRecord) => total + record.durationMs, 0);
  }
  async listRecords(): Promise<ReadingTimeRecord[]> { return Array.from(this.records.values()); }
  async save(record: ReadingTimeRecord): Promise<void> {
    if (!record.isValid()) throw new Error('Invalid reading time record');
    const previous = this.records.get(record.id);
    if (previous && (previous.bookId !== record.bookId || previous.date !== record.date || previous.startedAt !== record.startedAt)) {
      throw new Error('Reading time record identity mismatch');
    }
    if (!previous || previous.durationMs <= record.durationMs) this.records.set(record.id, record);
  }
}
