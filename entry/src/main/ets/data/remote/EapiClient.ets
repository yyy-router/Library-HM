import { AppError } from '../../core/error/AppError';
import { HttpClient, isHttpsUrl } from '../../core/network/HttpClient';
import { HttpError, HttpErrorCode } from '../../core/network/HttpError';
import { HttpHeaders, HttpOptions, HttpParameter, HttpResponse } from '../../core/network/HttpTypes';
import { Book } from '../../domain/model/Book';
import { BookSourceIdentity } from '../../domain/model/BookSourceIdentity';
import { EapiEnvelope, RpcLoginEnvelope, readText } from './EapiTypes';
import { EapiSessionStore } from './EapiSessionStore';
import { EapiEndpointPool } from './EapiEndpointPool';
import { DownloadSignal } from '../../domain/service/BookFileStore';

export class EapiClient {
  readonly pool: EapiEndpointPool;
  readonly sessions: EapiSessionStore;

  constructor(pool: EapiEndpointPool, sessions: EapiSessionStore) { this.pool = pool; this.sessions = sessions; }
  get http(): HttpClient { return this.pool.current; }

  async get(path: string): Promise<EapiEnvelope> { return this.authenticated(path); }
  async post(path: string, fields: HttpParameter[]): Promise<EapiEnvelope> { return this.authenticated(path, fields); }

  async getPublic(path: string): Promise<EapiEnvelope> {
    const operation = async (http: HttpClient, remaining: number = EapiEndpointPool.READ_BUDGET_MS): Promise<EapiEnvelope> => {
      const result = (await http.get(path, { connectTimeoutMs: Math.min(10000, remaining), readTimeoutMs: Math.min(30000, remaining) })).json<EapiEnvelope>();
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new AppError('INVALID_RESPONSE', '书源返回的数据格式无效。');
      }
      if (result.success !== 1 && result.success !== true) {
        throw new AppError('REMOTE_REJECTED', '书源未接受请求，请稍后重试。');
      }
      result.requestOrigin = http.baseUrl;
      return result;
    };
    return ['/eapi/info', '/eapi/book/most-popular'].includes(path) ? this.pool.read(operation) : this.pool.single(operation);
  }

  private async rejectAuthentication(signedIn: boolean): Promise<void> {
    if (signedIn && this.pool.size > 1) {
      throw new AppError('SESSION_REJECTED', '当前接口未接受登录状态，本机会话已保留，请稍后重试或重新登录。');
    }
    await this.sessions.clear();
    throw new AppError('AUTH_REQUIRED', signedIn ? '登录已失效，请重新登录。' : '此操作需要登录，请先在首页登录。');
  }

  private async authenticated(path: string, fields?: HttpParameter[], allowAnonymous: boolean = false,
    options: HttpOptions = {}, download: boolean = false): Promise<EapiEnvelope> {
    if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    await this.sessions.restore();
    if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    const signedIn = this.sessions.display !== undefined;
    const headers: HttpHeaders = allowAnonymous && !signedIn ? {} : this.sessions.headers();
    const version = this.sessions.version;
    const operation = async (http: HttpClient, remaining: number = EapiEndpointPool.READ_BUDGET_MS): Promise<EapiEnvelope> => {
      if (version !== this.sessions.version) throw new AppError('REQUEST_SUPERSEDED', '会话已改变，请重新操作。');
      const requestOptions: HttpOptions = { headers: headers, acceptedStatuses: [401, 403],
        connectTimeoutMs: Math.min(options.connectTimeoutMs ?? 10000, remaining),
        readTimeoutMs: Math.min(options.readTimeoutMs ?? 30000, remaining), cancellation: options.cancellation };
      let response: HttpResponse;
      try {
        response = fields ? await http.postForm(path, fields, requestOptions) : await http.get(path, requestOptions);
      } catch (error) {
        if (error instanceof HttpError && error.status === 401 && version === this.sessions.version) {
          await this.rejectAuthentication(signedIn);
        }
        if (error instanceof AppError) throw error;
        throw new AppError('NETWORK_ERROR', '网络请求失败，请稍后重试。');
      }
      if (version !== this.sessions.version) throw new AppError('REQUEST_SUPERSEDED', '会话已改变，请重新操作。');
      if (response.status === 401) {
        await this.rejectAuthentication(signedIn);
      }
      let result: EapiEnvelope;
      try { result = response.json<EapiEnvelope>(); }
      catch (error) {
        if (response.status === 403) throw new HttpError(HttpErrorCode.Status, 403);
        if (error instanceof AppError) throw error;
        throw new HttpError(HttpErrorCode.InvalidJson);
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new AppError('INVALID_RESPONSE', '书源返回的数据格式无效。');
      }
      if (result.success !== 1 && result.success !== true) {
        if (/please login|not logged|authorization failed|invalid credentials/i.test(readText(result.error))) {
          await this.rejectAuthentication(signedIn);
        }
        if (download && /download.{0,30}(limit|quota)|(?:limit|quota).{0,30}download|daily.{0,20}limit|下载.{0,12}(额度|上限|次数)/i.test(readText(result.error))) {
          throw new AppError('DOWNLOAD_LIMIT', '当前下载额度已用尽，请稍后再试。');
        }
        if (response.status === 403) throw new HttpError(HttpErrorCode.Status, 403);
        throw new AppError('REMOTE_REJECTED', '书源未接受请求，请检查账户状态或稍后重试。');
      }
      if (response.status === 403) throw new HttpError(HttpErrorCode.Status, 403);
      result.requestOrigin = http.baseUrl;
      return result;
    };
    const replay = !download && (fields ? path === '/eapi/book/search' :
      path === '/eapi/user/profile' || path === '/eapi/user/book/recommended' || /^\/eapi\/book\/[^/]+\/[^/]+$/.test(path));
    return replay ? this.pool.read(operation, options.cancellation) : this.pool.single(operation, options.cancellation);
  }

  async login(email: string, password: string): Promise<RpcLoginEnvelope> {
    const version = this.sessions.version;
    return this.pool.single(async (http: HttpClient): Promise<RpcLoginEnvelope> => {
      if (version !== this.sessions.version) throw new AppError('REQUEST_SUPERSEDED', '会话已改变，请重新登录。');
      return (await http.postForm('/rpc.php', [new HttpParameter('isModal', 'true'), new HttpParameter('email', email),
        new HttpParameter('password', password), new HttpParameter('site_mode', 'books'), new HttpParameter('action', 'login'),
        new HttpParameter('gg_json_mode', '1'), new HttpParameter('redirectUrl', `${http.baseUrl}/`)])).json<RpcLoginEnvelope>();
    });
  }

  bookPath(book: Book): string {
    const source = book.source;
    if (!source || source.sourceId !== this.pool.sourceId || BookSourceIdentity.forOrigin(source.origin) !== source.sourceId || !source.id || !source.hash) {
      throw new AppError('INVALID_BOOK_SOURCE', '书籍缺少当前书源的有效标识，暂时无法获取详情或下载。');
    }
    return `/eapi/book/${encodeURIComponent(source.id)}/${encodeURIComponent(source.hash)}`;
  }

  async getBookDetails(book: Book): Promise<EapiEnvelope> {
    // 详情是只读请求，允许在受信任池内有限切换；会话版本保护覆盖每次尝试。
    return this.authenticated(this.bookPath(book), undefined, true, { connectTimeoutMs: 30000, readTimeoutMs: 60000 });
  }

  async getDownloadLink(book: Book, cancellation?: DownloadSignal): Promise<string> {
    const result = await this.authenticated(`${this.bookPath(book)}/file`, undefined, false,
      { cancellation: cancellation, connectTimeoutMs: 30000, readTimeoutMs: 60000 }, true);
    const link = readText(result.file?.downloadLink) || readText(result.downloadLink) || readText(result.url) || readText(result.link);
    const url = /^[a-z][a-z0-9+.-]*:/i.test(link) ? link :
      link.startsWith('//') ? '' : `${result.requestOrigin}/${link.replace(/^\//, '')}`;
    if (!link || !isHttpsUrl(url)) throw new AppError('INVALID_DOWNLOAD_LINK', '书源未返回有效的 HTTPS 下载地址。');
    // The caller must use an unauthenticated client for the file host, never forward these API headers.
    return url;
  }
}
