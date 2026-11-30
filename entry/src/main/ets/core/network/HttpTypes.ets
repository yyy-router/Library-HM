import { DownloadSignal } from '../../domain/service/BookFileStore';
import { HttpError, HttpErrorCode } from './HttpError';

export enum HttpMethod { GET = 'GET', POST = 'POST', PUT = 'PUT', DELETE = 'DELETE', HEAD = 'HEAD' }
export enum HttpResponseType { Text, Binary }
export type HttpBody = string | ArrayBuffer;
export type HttpHeaders = Record<string, string>;
export type HttpResponseHeaders = Record<string, string | string[]>;

export class HttpParameter {
  readonly name: string;
  readonly value: string;
  constructor(name: string, value: string) { this.name = name; this.value = value; }
}

export interface HttpOptions {
  query?: HttpParameter[];
  headers?: HttpHeaders;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  responseType?: HttpResponseType;
  cancellation?: DownloadSignal;
  acceptedStatuses?: number[];
}

export class HttpConfig {
  baseUrl: string = '';
  connectTimeoutMs: number = 10000;
  readTimeoutMs: number = 30000;
  maxResponseBytes: number = 5 * 1024 * 1024;
  headers: HttpHeaders = { 'accept': 'application/json' };
}

export class PreparedHttpRequest {
  readonly url: string;
  readonly method: HttpMethod;
  readonly headers: HttpHeaders;
  readonly body: HttpBody | undefined;
  readonly connectTimeoutMs: number;
  readonly readTimeoutMs: number;
  readonly maxResponseBytes: number;
  readonly responseType: HttpResponseType;
  readonly transferTimeoutMs: number;

  constructor(url: string, method: HttpMethod, headers: HttpHeaders, body: HttpBody | undefined,
    connectTimeoutMs: number, readTimeoutMs: number, maxResponseBytes: number, responseType: HttpResponseType,
    transferTimeoutMs: number = 0) {
    this.url = url; this.method = method; this.headers = headers; this.body = body;
    this.connectTimeoutMs = connectTimeoutMs; this.readTimeoutMs = readTimeoutMs;
    this.maxResponseBytes = maxResponseBytes; this.responseType = responseType;
    this.transferTimeoutMs = transferTimeoutMs;
  }
}

export class HttpResponse {
  readonly status: number;
  readonly body: HttpBody;
  readonly headers: HttpResponseHeaders;
  readonly cookies: string;

  constructor(status: number, body: HttpBody, headers: HttpResponseHeaders = {}, cookies: string = '') {
    this.status = status; this.body = body; this.headers = headers; this.cookies = cookies;
  }

  text(): string {
    if (typeof this.body !== 'string') throw new HttpError(HttpErrorCode.InvalidResponse);
    return this.body;
  }

  json<T>(): T {
    const text = this.text();
    try { return JSON.parse(text) as T; } catch { throw new HttpError(HttpErrorCode.InvalidJson); }
  }
}

export interface HttpTransport {
  send(request: PreparedHttpRequest, cancellation?: DownloadSignal): Promise<HttpResponse>;
  stream?(request: PreparedHttpRequest, sink: HttpStreamSink, cancellation?: DownloadSignal): Promise<HttpStreamResponse>;
}

export interface HttpStreamSink {
  // 同步接收一个分块，调用结束后释放分块，不在 JS 中累计整本文件。
  write(chunk: ArrayBuffer): void;
  headers?: (headers: HttpResponseHeaders) => void;
}

export interface HttpStreamOptions extends HttpOptions {
  maxBytes?: number;
  // 流式请求的总传输时限；不覆盖显式指定的 SDK readTimeoutMs。
  transferTimeoutMs?: number;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
}

export class HttpStreamResponse {
  readonly status: number;
  readonly headers: HttpResponseHeaders;
  readonly receivedBytes: number;
  constructor(status: number, headers: HttpResponseHeaders, receivedBytes: number) {
    this.status = status; this.headers = headers; this.receivedBytes = receivedBytes;
  }
}

export function responseHeader(headers: HttpResponseHeaders, name: string): string {
  let result: string | undefined = undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== name.toLowerCase()) continue;
    const value = headers[key];
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (typeof item !== 'string' || (result !== undefined && item !== result)) throw new HttpError(HttpErrorCode.InvalidResponse);
      result = item;
    }
  }
  return result ?? '';
}

// Pure-logic callers must inject a transport; this fallback never fabricates a response.
export class UnconfiguredHttpTransport implements HttpTransport {
  async send(_request: PreparedHttpRequest, _cancellation?: DownloadSignal): Promise<HttpResponse> {
    throw new HttpError(HttpErrorCode.NotConfigured);
  }
}
