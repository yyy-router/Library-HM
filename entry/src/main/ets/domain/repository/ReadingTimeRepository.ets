import { ReadingTimeRecord } from '../model/ReadingTimeRecord';

export interface ReadingTimeRepository {
  getTotalMs(): Promise<number>;
  save(record: ReadingTimeRecord): Promise<void>;
  listRecords(): Promise<ReadingTimeRecord[]>;
}
