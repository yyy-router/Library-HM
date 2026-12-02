export type DatabaseValue = string | number | null;
export type DatabaseRow = Record<string, DatabaseValue>;

// SQL 执行与结果集释放由平台适配器负责；业务仓库不依赖鸿蒙 SDK。
export interface BookshelfDatabase {
  execute(sql: string, parameters: DatabaseValue[]): Promise<void>;
  query(sql: string, parameters: DatabaseValue[]): Promise<DatabaseRow[]>;
}

// 和书目删除处于同一条 SQLite 语句的原子事务，不能只删掉收藏却留下历史。
export const BOOKSHELF_DELETE_HISTORY: string = 'CREATE TRIGGER IF NOT EXISTS shelf_books_delete_history ' +
  'AFTER DELETE ON shelf_books BEGIN DELETE FROM shelf_history WHERE book_id = OLD.book_id; END';

export const BOOKSHELF_DELETE_BOOKMARKS: string = 'CREATE TRIGGER IF NOT EXISTS shelf_books_delete_bookmarks ' +
  'AFTER DELETE ON shelf_books BEGIN DELETE FROM page_bookmarks WHERE book_id = OLD.book_id; END';

export const BOOKSHELF_SCHEMA: string[] = [
  'CREATE TABLE IF NOT EXISTS shelf_books (book_id TEXT PRIMARY KEY NOT NULL, ' +
    'collection_key TEXT UNIQUE NOT NULL, metadata TEXT NOT NULL, collected_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS shelf_history (book_id TEXT PRIMARY KEY NOT NULL, ' +
    'progress REAL NOT NULL CHECK(progress >= 0 AND progress <= 1), locator TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  BOOKSHELF_DELETE_HISTORY,
  'CREATE TABLE IF NOT EXISTS page_bookmarks (book_id TEXT NOT NULL, page_index INTEGER NOT NULL CHECK(page_index >= 0), ' +
    'note TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(book_id, page_index))',
  BOOKSHELF_DELETE_BOOKMARKS
];
