export type DatabaseValue = string | number | null;
export type DatabaseRow = Record<string, DatabaseValue>;

// SQL 执行与结果集释放由平台适配器负责；业务仓库不依赖鸿蒙 SDK。
export interface BookshelfDatabase {
  execute(sql: string, parameters: DatabaseValue[]): Promise<void>;
  query(sql: string, parameters: DatabaseValue[]): Promise<DatabaseRow[]>;
}

export const BOOKSHELF_SCHEMA: string[] = [
  'CREATE TABLE IF NOT EXISTS shelf_books (book_id TEXT PRIMARY KEY NOT NULL, ' +
    'collection_key TEXT UNIQUE NOT NULL, metadata TEXT NOT NULL, collected_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS shelf_history (book_id TEXT PRIMARY KEY NOT NULL, ' +
    'progress REAL NOT NULL CHECK(progress >= 0 AND progress <= 1), locator TEXT NOT NULL, updated_at INTEGER NOT NULL)'
];
