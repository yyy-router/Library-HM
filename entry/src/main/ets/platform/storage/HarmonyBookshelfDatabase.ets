import { relationalStore } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { AppError } from '../../core/error/AppError';
import { BOOKSHELF_SCHEMA, BOOKSHELF_DELETE_HISTORY, BOOKSHELF_DELETE_BOOKMARKS, BOOKSHELF_ACTIVITY_TRIGGERS,
  BOOKSHELF_EPUB_BOOKMARK_SCHEMA, BOOKSHELF_DELETE_EPUB_BOOKMARKS, BookshelfDatabase, DatabaseRow, DatabaseValue } from '../../data/local/BookshelfDatabase';

export class HarmonyBookshelfDatabase implements BookshelfDatabase {
  private context: common.Context | undefined = undefined;
  private opening: Promise<relationalStore.RdbStore> | undefined = undefined;

  initialize(context: common.Context): void { this.context = context.getApplicationContext(); }

  async execute(sql: string, parameters: DatabaseValue[]): Promise<void> {
    try { await (await this.open()).executeSql(sql, parameters); }
    catch { throw new AppError('BOOKSHELF_STORAGE', '无法保存本地书架，请检查可用空间后重试。'); }
  }

  async query(sql: string, parameters: DatabaseValue[]): Promise<DatabaseRow[]> {
    const store = await this.open();
    let result: relationalStore.ResultSet | undefined = undefined;
    try {
      result = await store.querySql(sql, parameters);
      const rows: DatabaseRow[] = [];
      while (result.goToNextRow()) {
        const row: DatabaseRow = {};
        result.columnNames.forEach((name: string, index: number) => {
          const value = result!.getValue(index);
          if (value !== null && typeof value !== 'string' && typeof value !== 'number') throw new Error('Invalid column');
          row[name] = value as DatabaseValue;
        });
        rows.push(row);
      }
      return rows;
    } catch { throw new AppError('BOOKSHELF_STORAGE', '无法读取本地书架，原有数据已保留，请重试。'); }
    finally {
      try { result?.close(); }
      catch { /* 释放失败不覆盖查询的原始结果或已转换的错误。 */ }
    }
  }

  private async open(): Promise<relationalStore.RdbStore> {
    if (!this.context) throw new AppError('BOOKSHELF_STORAGE', '本地书架尚未初始化，请重新打开应用。');
    if (!this.opening) this.opening = this.createStore(this.context);
    const opening = this.opening;
    try { return await opening; }
    catch {
      if (this.opening === opening) this.opening = undefined;
      throw new AppError('BOOKSHELF_STORAGE', '无法打开本地书架，原有数据已保留，请重试。');
    }
  }

  private async createStore(context: common.Context): Promise<relationalStore.RdbStore> {
    const config: relationalStore.StoreConfig = { name: 'bookshelf.db', securityLevel: relationalStore.SecurityLevel.S1 };
    let store: relationalStore.RdbStore | undefined = undefined;
    try {
      store = await relationalStore.getRdbStore(context, config);
      const version = store.version;
      if (version > 5) throw new Error('Unsupported database version');
      if (version < 5) {
        store.beginTransaction();
        try {
          if (version < 4) {
            for (const sql of BOOKSHELF_SCHEMA) await store.executeSql(sql);
          }
          for (const sql of BOOKSHELF_EPUB_BOOKMARK_SCHEMA) await store.executeSql(sql);
          store.version = 5;
          store.commit();
        } catch { store.rollBack(); throw new Error('Database initialization failed'); }
      } else {
        await store.executeSql(BOOKSHELF_DELETE_HISTORY);
        await store.executeSql(BOOKSHELF_DELETE_BOOKMARKS);
        await store.executeSql(BOOKSHELF_DELETE_EPUB_BOOKMARKS);
        for (const sql of BOOKSHELF_ACTIVITY_TRIGGERS) await store.executeSql(sql);
      }
      return store;
    } catch {
      try { store?.close(); }
      catch { /* 保留初始化失败；不得清空数据库后伪装成功。 */ }
      throw new Error('Database initialization failed');
    }
  }
}
