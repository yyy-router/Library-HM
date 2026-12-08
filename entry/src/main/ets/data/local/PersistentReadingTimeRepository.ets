import { AppError } from '../../core/error/AppError';
import { ReadingTimeRecord } from '../../domain/model/ReadingTimeRecord';
import { ReadingTimeRepository } from '../../domain/repository/ReadingTimeRepository';
import { BookshelfDatabase, DatabaseRow } from './BookshelfDatabase';

export class PersistentReadingTimeRepository implements ReadingTimeRepository {
  private readonly database: BookshelfDatabase;
  constructor(database: BookshelfDatabase) { this.database = database; }

  async getTotalMs(): Promise<number> {
    const rows = await this.database.query('SELECT COALESCE(SUM(duration_ms), 0) AS total, ' +
      "COUNT(CASE WHEN typeof(duration_ms) <> 'integer' OR duration_ms <= 0 OR typeof(started_at) <> 'integer' " +
      "OR typeof(ended_at) <> 'integer' OR started_at < 0 OR ended_at < started_at THEN 1 END) AS invalid " +
      'FROM reading_time_records', []);
    const total = rows[0]?.total;
    if (rows[0]?.invalid !== 0 || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw this.invalid();
    return total;
  }

  async save(record: ReadingTimeRecord): Promise<void> {
    if (!record.isValid()) throw this.invalid();
    await this.database.execute('INSERT INTO reading_time_records ' +
      '(record_id, reading_date, book_id, title, author, format, source_id, source_book_id, started_at, ended_at, duration_ms) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(record_id) DO UPDATE SET ' +
      'ended_at = excluded.ended_at, duration_ms = excluded.duration_ms ' +
      'WHERE reading_time_records.duration_ms <= excluded.duration_ms AND reading_time_records.book_id = excluded.book_id ' +
      'AND reading_time_records.reading_date = excluded.reading_date AND reading_time_records.started_at = excluded.started_at',
      [record.id, record.date, record.bookId, record.title, record.author, record.format, record.sourceId,
        record.sourceBookId, record.startedAt, record.endedAt, record.durationMs]);
    // 提交结果不确定时允许原样重试；旧快照不能减小累计时长。
    const rows = await this.database.query('SELECT * FROM reading_time_records WHERE record_id = ?', [record.id]);
    const saved = rows[0] ? this.decode(rows[0]) : undefined;
    if (!saved || saved.bookId !== record.bookId || saved.date !== record.date || saved.startedAt !== record.startedAt ||
      saved.durationMs < record.durationMs) throw this.invalid();
  }

  async listRecords(): Promise<ReadingTimeRecord[]> {
    const rows = await this.database.query('SELECT * FROM reading_time_records ORDER BY started_at, record_id', []);
    return rows.map((row: DatabaseRow) => this.decode(row));
  }

  private decode(row: DatabaseRow): ReadingTimeRecord {
    for (const key of ['record_id', 'reading_date', 'book_id', 'title', 'author', 'format', 'source_id', 'source_book_id']) {
      if (typeof row[key] !== 'string') throw this.invalid();
    }
    const record = new ReadingTimeRecord(row.record_id as string, row.reading_date as string, row.book_id as string,
      row.title as string, row.author as string, row.format as string, row.source_id as string, row.source_book_id as string,
      row.started_at as number, row.ended_at as number, row.duration_ms as number);
    if (!record.isValid()) throw this.invalid();
    return record;
  }
  private invalid(): AppError { return new AppError('READING_TIME_STORAGE', '阅读统计数据无法读取或保存，原有记录已保留。'); }
}
