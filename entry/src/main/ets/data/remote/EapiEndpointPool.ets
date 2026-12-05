import { AppError } from '../../core/error/AppError';
import { HttpClient } from '../../core/network/HttpClient';
import { HttpConfig, HttpTransport } from '../../core/network/HttpTypes';
import { HttpError, HttpErrorCode } from '../../core/network/HttpError';
import { BookSourceIdentity } from '../../domain/model/BookSourceIdentity';
import { DownloadSignal } from '../../domain/service/BookFileStore';
import { EapiEnvelope } from './EapiTypes';

class EndpointState {
  readonly client: HttpClient;
  failures: number = 0;
  unavailableUntil: number = 0;
  healthyAt: number = -1;
  revision: number = 0;
  constructor(client: HttpClient) { this.client = client; }
}

export class EapiEndpointPool {
  static readonly MAX_ATTEMPTS: number = 3;
  static readonly READ_BUDGET_MS: number = 60000;
  readonly sourceId: string;
  private readonly nodes: EndpointState[] = [];
  private readonly now: () => number;
  private active: number = 0;
  private revision: number = 0;
  private selectedRevision: number = 0;
  private preparing: Promise<HttpClient> | undefined;
  constructor(transport: HttpTransport, origins: string[], now: () => number = () => Date.now()) {
    this.now = now;
    if (!origins.length || origins.length > 12) throw new AppError('API_POOL_CONFIG', '接口池配置无效。');
    this.sourceId = BookSourceIdentity.forOrigin(origins[0]);
    for (const candidate of origins) {
      const origin = BookSourceIdentity.normalize(candidate);
      if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(origin) || BookSourceIdentity.forOrigin(origin) !== this.sourceId ||
        this.nodes.some((node: EndpointState) => node.client.baseUrl === origin)) {
        throw new AppError('API_POOL_CONFIG', '接口池包含不属于同一受信任书源的地址。');
      }
      const config = new HttpConfig(); config.baseUrl = origin;
      config.headers['source'] = 'android';
      this.nodes.push(new EndpointState(new HttpClient(transport, config)));
    }
  }
  get current(): HttpClient { return this.nodes[this.active].client; }
  get size(): number { return this.nodes.length; }
  get origins(): string[] { return this.nodes.map((node: EndpointState) => node.client.baseUrl); }
  private cancelled(signal?: DownloadSignal): void { if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled); }
  private eligible(error: HttpError): boolean {
    return error.code === HttpErrorCode.Network || error.code === HttpErrorCode.Timeout ||
      error.code === HttpErrorCode.InvalidJson || (error.code === HttpErrorCode.Status &&
        [301, 302, 303, 307, 308, 500, 502, 503, 504].includes(error.status));
  }
  private success(node: EndpointState, ticket: number): void {
    if (ticket < node.revision) return;
    node.revision = ticket; node.failures = 0; node.unavailableUntil = 0; node.healthyAt = this.now();
    if (ticket >= this.selectedRevision) { this.active = this.nodes.indexOf(node); this.selectedRevision = ticket; }
  }
  private failure(node: EndpointState, ticket: number): void {
    if (ticket < node.revision) return;
    node.revision = ticket; node.failures++; node.healthyAt = -1;
    node.unavailableUntil = this.now() + Math.min(300000, 30000 * Math.pow(2, Math.min(node.failures - 1, 4)));
  }
  async read<T>(operation: (http: HttpClient, remainingMs: number) => Promise<T>, signal?: DownloadSignal): Promise<T> {
    this.cancelled(signal);
    const ticket = ++this.revision;
    const deadline = this.now() + EapiEndpointPool.READ_BUDGET_MS;
    const ordered = [this.nodes[this.active], ...this.nodes.filter((_node: EndpointState, index: number) => index !== this.active)];
    let last: AppError = new AppError('API_POOL_UNAVAILABLE', '接口暂时不可用，请稍后重试。');
    let attempts = 0;
    for (const node of ordered) {
      this.cancelled(signal);
      const remaining = deadline - this.now();
      if (remaining <= 0) throw new HttpError(HttpErrorCode.Timeout);
      if (node.unavailableUntil > this.now() || attempts >= EapiEndpointPool.MAX_ATTEMPTS) continue;
      attempts++;
      try {
        const result = await operation(node.client, remaining); this.cancelled(signal); this.success(node, ticket); return result;
      } catch (error) {
        this.cancelled(signal);
        if (error instanceof HttpError && this.eligible(error)) {
          this.failure(node, ticket); last = error;
        } else if (error instanceof AppError) throw error;
        else throw new AppError('NETWORK_ERROR', '网络请求失败，请稍后重试。');
      }
    }
    throw last;
  }
  private prepare(): Promise<HttpClient> {
    const node = this.nodes[this.active];
    if (this.size === 1 || (node.healthyAt >= 0 && this.now() - node.healthyAt < 60000 && node.unavailableUntil <= this.now())) return Promise.resolve(node.client);
    if (!this.preparing) {
      const operation = this.read(async (http: HttpClient): Promise<HttpClient> => {
        const value = (await http.get('/eapi/info', { connectTimeoutMs: 3000, readTimeoutMs: 5000 })).json<EapiEnvelope>();
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new HttpError(HttpErrorCode.InvalidJson);
        }
        if (value.success !== 1 && value.success !== true) {
          throw new AppError('REMOTE_REJECTED', '书源未接受请求，请稍后重试。');
        }
        return http;
      });
      this.preparing = operation;
      operation.then(() => { if (this.preparing === operation) this.preparing = undefined; },
        () => { if (this.preparing === operation) this.preparing = undefined; });
    }
    return this.preparing;
  }
  private async prepared(signal?: DownloadSignal): Promise<HttpClient> {
    this.cancelled(signal);
    const preparing = this.prepare();
    if (!signal) return preparing;
    let unsubscribe: () => void = () => {};
    try {
      return await Promise.race([preparing, new Promise<HttpClient>((_resolve, reject) => {
        unsubscribe = signal.subscribe(() => reject(new HttpError(HttpErrorCode.Cancelled)));
      })]);
    } finally { unsubscribe(); }
  }
  async single<T>(operation: (http: HttpClient) => Promise<T>, signal?: DownloadSignal): Promise<T> {
    await this.prepared(signal); this.cancelled(signal);
    const http = this.current;
    const node = this.nodes.find((value: EndpointState) => value.client === http)!;
    if (node.unavailableUntil > this.now()) throw new AppError('API_POOL_UNAVAILABLE', '接口暂时不可用，请稍后重试。');
    const ticket = ++this.revision;
    try { const value = await operation(http); this.cancelled(signal); this.success(node, ticket); return value; }
    catch (error) {
      this.cancelled(signal);
      if (error instanceof HttpError && this.eligible(error)) this.failure(node, ticket);
      if (error instanceof AppError) throw error;
      throw new AppError('NETWORK_ERROR', '网络请求失败，请稍后重试。');
    }
  }
}
