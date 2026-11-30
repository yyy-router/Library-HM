import { HttpError, HttpErrorCode } from './HttpError';
import { AppError } from '../error/AppError';
import { HttpBody, HttpConfig, HttpHeaders, HttpMethod, HttpOptions, HttpParameter,
  HttpResponse, HttpResponseHeaders, HttpResponseType, HttpTransport, PreparedHttpRequest, HttpStreamOptions, HttpStreamSink,
  HttpStreamResponse, responseHeader } from './HttpTypes';

export function isHttpsUrl(url: string): boolean {
  return /^https:\/\/(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::\d{1,5})?(?:[/?][^\s#\\]*)?$/i.test(url);
}

class CheckedStreamSink implements HttpStreamSink {
  received: number = 0;
  total: number = 0;
  private readonly target: HttpStreamSink;
  private readonly options: HttpStreamOptions;
  private readonly maxBytes: number;
  constructor(target: HttpStreamSink, options: HttpStreamOptions, maxBytes: number) {
    this.target = target; this.options = options; this.maxBytes = maxBytes;
  }
  headers = (headers: HttpResponseHeaders): void => {
    const value = responseHeader(headers, 'content-length').trim();
    if (value && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) throw new HttpError(HttpErrorCode.InvalidResponse);
    this.total = value ? Number(value) : 0;
    if (this.total > this.maxBytes) throw new AppError('DOWNLOAD_TOO_LARGE', '图书文件超过允许的下载大小。');
    this.target.headers?.(headers);
  };
  write(chunk: ArrayBuffer): void {
    if (this.options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    if (!(chunk instanceof ArrayBuffer) || this.received + chunk.byteLength > this.maxBytes) {
      throw new AppError('DOWNLOAD_TOO_LARGE', '图书文件超过允许的下载大小。');
    }
    this.target.write(chunk);
    this.received += chunk.byteLength;
    this.options.onProgress?.(this.received, this.total);
  }
}

export class HttpClient {
  private readonly transport: HttpTransport;
  private readonly config: HttpConfig;

  constructor(transport: HttpTransport, config: HttpConfig = new HttpConfig()) {
    this.transport = transport;
    this.config = config;
  }

  get baseUrl(): string { return this.config.baseUrl.replace(/\/+$/, ''); }

  get(path: string, options: HttpOptions = {}): Promise<HttpResponse> {
    return this.request(HttpMethod.GET, path, options);
  }

  postJson(path: string, value: Object, options: HttpOptions = {}): Promise<HttpResponse> {
    let body: string;
    try {
      body = JSON.stringify(value);
      if (typeof body !== 'string') throw new HttpError(HttpErrorCode.InvalidRequest);
    } catch { return Promise.reject(new HttpError(HttpErrorCode.InvalidRequest)); }
    return this.execute(HttpMethod.POST, path, options, body, 'application/json; charset=UTF-8');
  }

  postForm(path: string, fields: HttpParameter[], options: HttpOptions = {}): Promise<HttpResponse> {
    let body: string;
    try { body = this.encode(fields).replace(/%20/g, '+'); }
    catch { return Promise.reject(new HttpError(HttpErrorCode.InvalidRequest)); }
    return this.execute(HttpMethod.POST, path, options, body, 'application/x-www-form-urlencoded; charset=UTF-8');
  }

  request(method: HttpMethod, path: string, options: HttpOptions = {}, body?: HttpBody): Promise<HttpResponse> {
    return this.execute(method, path, options, body);
  }

  async streamTo(path: string, sink: HttpStreamSink, options: HttpStreamOptions = {}): Promise<HttpStreamResponse> {
    const prepared = this.prepare(HttpMethod.GET, path, options);
    const maxBytes = options.maxBytes ?? 1024 * 1024 * 1024;
    const timeout = options.transferTimeoutMs ?? 5 * 60 * 1000;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024 * 1024 ||
      !Number.isInteger(timeout) || timeout < 1 || timeout > 30 * 60 * 1000 ||
      ['authorization', 'cookie', 'remix-userid', 'remix-userkey'].some((key: string) => prepared.headers[key] !== undefined)) {
      throw new HttpError(HttpErrorCode.InvalidRequest);
    }
    if (!this.transport.stream) throw new HttpError(HttpErrorCode.NotConfigured);
    const checked = new CheckedStreamSink(sink, options, maxBytes);
    const request = new PreparedHttpRequest(prepared.url, HttpMethod.GET, prepared.headers, undefined,
      prepared.connectTimeoutMs, options.readTimeoutMs ?? timeout, maxBytes, HttpResponseType.Binary, timeout);
    let response: HttpStreamResponse;
    try { response = await this.transport.stream(request, checked, options.cancellation); }
    catch (error) {
      if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      if (error instanceof AppError) throw error;
      throw new HttpError(HttpErrorCode.Network);
    }
    if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    if (response.status !== 200) throw new HttpError(HttpErrorCode.Status, response.status);
    checked.headers(response.headers);
    const encoding = responseHeader(response.headers, 'content-encoding').trim().toLowerCase();
    if (encoding && encoding !== 'identity') throw new HttpError(HttpErrorCode.InvalidResponse);
    const declared = responseHeader(response.headers, 'content-length').trim();
    if (!Number.isSafeInteger(response.receivedBytes) || response.receivedBytes !== checked.received || (declared !== '' && checked.total !== checked.received)) {
      throw new HttpError(HttpErrorCode.InvalidResponse);
    }
    return new HttpStreamResponse(response.status, response.headers, checked.received);
  }

  private async execute(method: HttpMethod, path: string, options: HttpOptions, body?: HttpBody,
    contentType?: string): Promise<HttpResponse> {
    const prepared = this.prepare(method, path, options, body, contentType);
    let response: HttpResponse;
    try { response = await this.transport.send(prepared, options.cancellation); }
    catch (error) {
      if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      if (error instanceof HttpError) throw error;
      throw new HttpError(HttpErrorCode.Network);
    }
    if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) {
      throw new HttpError(HttpErrorCode.InvalidResponse);
    }
    if ((response.status < 200 || response.status >= 300) && !options.acceptedStatuses?.includes(response.status)) {
      throw new HttpError(HttpErrorCode.Status, response.status);
    }
    return response;
  }

  private prepare(method: HttpMethod, path: string, options: HttpOptions, body?: HttpBody,
    contentType?: string): PreparedHttpRequest {
    if (options.cancellation?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    if (![HttpMethod.GET, HttpMethod.POST, HttpMethod.PUT, HttpMethod.DELETE, HttpMethod.HEAD].includes(method) ||
      ((method === HttpMethod.GET || method === HttpMethod.HEAD) && body !== undefined)) {
      throw new HttpError(HttpErrorCode.InvalidRequest);
    }
    const headers: HttpHeaders = {};
    this.mergeHeaders(headers, this.config.headers);
    if (options.headers) this.mergeHeaders(headers, options.headers);
    if (contentType) headers['content-type'] = contentType;
    const connect = options.connectTimeoutMs ?? this.config.connectTimeoutMs;
    const read = options.readTimeoutMs ?? this.config.readTimeoutMs;
    if (![connect, read].every((value: number) => Number.isInteger(value) && value > 0 && value <= 60000) ||
      !Number.isInteger(this.config.maxResponseBytes) || this.config.maxResponseBytes < 1 ||
      this.config.maxResponseBytes > 5 * 1024 * 1024) throw new HttpError(HttpErrorCode.InvalidRequest);
    return new PreparedHttpRequest(this.buildUrl(path, options.query ?? []), method, headers, body,
      connect, read, this.config.maxResponseBytes, options.responseType ?? HttpResponseType.Text);
  }

  private buildUrl(path: string, query: HttpParameter[]): string {
    let url: string;
    if (this.baseUrl) {
      this.validateUrl(this.baseUrl);
      if (this.baseUrl.includes('?') || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) {
        throw new HttpError(HttpErrorCode.InvalidRequest);
      }
      url = `${this.baseUrl}/${path.replace(/^\//, '')}`;
    } else {
      url = path;
    }
    this.validateUrl(url);
    let encoded: string;
    try { encoded = this.encode(query); } catch { throw new HttpError(HttpErrorCode.InvalidRequest); }
    if (encoded) url += (url.includes('?') ? (/[?&]$/.test(url) ? '' : '&') : '?') + encoded;
    return url;
  }

  private validateUrl(url: string): void {
    if (!isHttpsUrl(url)) {
      throw new HttpError(HttpErrorCode.InvalidRequest);
    }
  }

  private encode(fields: HttpParameter[]): string {
    return fields.map((field: HttpParameter) => `${encodeURIComponent(field.name)}=${encodeURIComponent(field.value)}`).join('&');
  }

  private mergeHeaders(target: HttpHeaders, source: HttpHeaders): void {
    Object.keys(source).forEach((name: string) => {
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) || /[\r\n]/.test(source[name])) {
        throw new HttpError(HttpErrorCode.InvalidRequest);
      }
      target[name.toLowerCase()] = source[name];
    });
  }
}
