import { AppError } from '../../core/error/AppError';
import { AccountSession } from '../../domain/model/AccountSession';
import { HttpHeaders } from '../../core/network/HttpTypes';
import { SessionVault } from '../../core/security/SessionVault';
import { BookSourceIdentity } from '../../domain/model/BookSourceIdentity';

interface SavedSession { version?: number; sourceId?: string; origin?: string; id: string; key: string; }

// Only service-issued credentials are retained. Passwords and request bodies are never saved.
export class EapiSessionStore {
  private userId: string = '';
  private userKey: string = '';
  private account: AccountSession | undefined = undefined;
  private revision: number = 0;
  private operationVersion: number = 0;
  private restored: boolean = false;
  private pending: Promise<void> = Promise.resolve();
  private readonly vault: SessionVault;
  private readonly sourceId: string;

  constructor(vault: SessionVault, identity: string) {
    this.vault = vault;
    this.sourceId = identity.startsWith('https://') ? BookSourceIdentity.forOrigin(identity) : identity;
  }

  get version(): number { return this.revision; }
  get display(): AccountSession | undefined { return this.account; }

  async restore(): Promise<void> {
    if (this.restored) return;
    await this.pending;
    if (this.restored) return;
    const operation = this.operationVersion;
    const value = await this.vault.read();
    if (operation !== this.operationVersion || this.restored) return;
    if (!value) { this.restored = true; return; }
    let saved: SavedSession;
    try { saved = JSON.parse(value) as SavedSession; } catch { await this.clear(); return; }
    if (saved && saved.version !== undefined && saved.version !== 2) throw new AppError('SESSION_STORAGE', '登录数据版本暂不支持，原有数据已保留。');
    // 其他书源的凭据格式未知，先识别归属，再应用当前书源的校验规则。
    const identity = typeof saved?.sourceId === 'string' && saved.sourceId ? saved.sourceId :
      typeof saved?.origin === 'string' ? BookSourceIdentity.forOrigin(saved.origin) : '';
    if (identity && identity !== this.sourceId) { this.restored = true; return; }
    if (!saved || !identity || typeof saved.id !== 'string' || !/^\d+$/.test(saved.id) || /^0+$/.test(saved.id) ||
      typeof saved.key !== 'string' || !saved.key || /[\r\n]/.test(saved.key)) {
      await this.clear(); return;
    }
    if (saved.version !== 2 || !saved.sourceId) {
      const migrated: SavedSession = { version: 2, sourceId: this.sourceId, id: saved.id, key: saved.key };
      await this.enqueue(async () => {
        if (operation === this.operationVersion && !this.restored) await this.vault.write(JSON.stringify(migrated));
      });
      if (operation !== this.operationVersion || this.restored) return;
    }
    this.restored = true;
    this.userId = saved.id; this.userKey = saved.key;
    this.account = new AccountSession(saved.id, '读者');
  }

  async set(id: string, key: string, account: AccountSession): Promise<void> {
    if (!id || !key || /[\r\n]/.test(key)) throw new AppError('INVALID_SESSION', '会话数据无效。');
    const operation = ++this.operationVersion;
    const saved: SavedSession = { version: 2, sourceId: this.sourceId, id: id, key: key };
    await this.enqueue(() => this.vault.write(JSON.stringify(saved)));
    if (operation !== this.operationVersion) throw new AppError('REQUEST_SUPERSEDED', '会话已改变，请重新登录。');
    // 请求版本随可用凭据一起发布，不能让旧凭据携带新版本号。
    this.revision++;
    this.restored = true; this.userId = id; this.userKey = key; this.account = account;
  }
  update(account: AccountSession): void { if (this.userId) this.account = account; }
  async clear(): Promise<void> {
    this.operationVersion++; this.revision++;
    this.restored = true; this.userId = ''; this.userKey = ''; this.account = undefined;
    await this.enqueue(() => this.vault.clear());
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.pending.then(operation);
    this.pending = next.catch(() => {});
    return next;
  }

  headers(): HttpHeaders {
    if (!this.userId || !this.userKey) throw new AppError('AUTH_REQUIRED', '请先在首页登录。');
    return { 'remix-userid': this.userId, 'remix-userkey': this.userKey };
  }
}
