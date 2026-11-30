import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { DownloadSignal } from '../../domain/service/BookFileStore';
import { AppError } from '../../core/error/AppError';
import { isHttpsUrl } from '../../core/network/HttpClient';
import { HttpError, HttpErrorCode } from '../../core/network/HttpError';
import { HttpBody, HttpMethod, HttpResponse, HttpResponseHeaders, HttpResponseType, HttpTransport,
  PreparedHttpRequest, HttpStreamSink, HttpStreamResponse, responseHeader } from '../../core/network/HttpTypes';

export class HarmonyHttpTransport implements HttpTransport {
  send(request: PreparedHttpRequest, cancellation?: DownloadSignal): Promise<HttpResponse> {
    if (cancellation?.cancelled) return Promise.reject(new HttpError(HttpErrorCode.Cancelled));
    let task: http.HttpRequest;
    try { task = http.createHttp(); }
    catch { return Promise.reject(new HttpError(HttpErrorCode.Network)); }
    return new Promise<HttpResponse>((resolve, reject) => {
      let settled = false;
      let unsubscribe: () => void = () => {};
      const finish = (error?: HttpError, response?: HttpResponse): void => {
        if (settled) return;
        settled = true;
        unsubscribe();
        try { task.destroy(); } catch { /* Cleanup must not replace the original outcome. */ }
        if (error) reject(error);
        else if (response) resolve(response);
        else reject(new HttpError(HttpErrorCode.InvalidResponse));
      };
      if (cancellation) unsubscribe = cancellation.subscribe(() => finish(new HttpError(HttpErrorCode.Cancelled)));
      if (settled) return;
      const options: http.HttpRequestOptions = {
        method: this.method(request.method), header: request.headers, extraData: request.body,
        expectDataType: request.responseType === HttpResponseType.Binary ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING,
        usingCache: false, connectTimeout: request.connectTimeoutMs, readTimeout: request.readTimeoutMs,
        maxLimit: request.maxResponseBytes
      };
      try {
        task.request(request.url, options).then((result: http.HttpResponse) => {
          const valid = request.responseType === HttpResponseType.Binary ? result.result instanceof ArrayBuffer :
            typeof result.result === 'string';
          if (!valid) {
            finish(new HttpError(HttpErrorCode.InvalidResponse));
          } else {
            finish(undefined, new HttpResponse(result.responseCode, result.result as HttpBody,
              result.header as HttpResponseHeaders, result.cookies));
          }
        }).catch((error: BusinessError) => finish(this.failure(error)));
      } catch (error) { finish(this.failure(error as BusinessError)); }
    });
  }

  stream(request: PreparedHttpRequest, sink: HttpStreamSink, cancellation?: DownloadSignal): Promise<HttpStreamResponse> {
    if (cancellation?.cancelled) return Promise.reject(new HttpError(HttpErrorCode.Cancelled));
    let task: http.HttpRequest;
    try { task = http.createHttp(); }
    catch { return Promise.reject(new HttpError(HttpErrorCode.Network)); }
    return new Promise<HttpStreamResponse>((resolve, reject) => {
      let settled = false;
      let ended = false;
      let status = 0;
      let received = 0;
      let headers: HttpResponseHeaders = {};
      let unsubscribe: () => void = () => {};
      let timer: number = -1;
      const finish = (error?: AppError): void => {
        if (settled || (!error && (!ended || status === 0))) return;
        settled = true;
        unsubscribe();
        if (timer !== -1) clearTimeout(timer);
        try { task.destroy(); } catch { /* 保留传输或文件写入的原始结果。 */ }
        if (error) reject(error);
        else resolve(new HttpStreamResponse(status, headers, received));
      };
      if (cancellation) unsubscribe = cancellation.subscribe(() => finish(new HttpError(HttpErrorCode.Cancelled)));
      if (settled) return;
      try {
        const readDeadline = request.readTimeoutMs + request.connectTimeoutMs + 1000;
        const deadline = request.transferTimeoutMs > 0 ? Math.min(request.transferTimeoutMs, readDeadline) : readDeadline;
        timer = setTimeout(() => finish(new HttpError(HttpErrorCode.Timeout)), deadline);
        task.on('headersReceive', (value: Object) => {
          if (settled) return;
          try {
            headers = value as HttpResponseHeaders;
            const location = responseHeader(headers, 'location').trim();
            if (location && (/^[a-z][a-z0-9+.-]*:/i.test(location) ? !isHttpsUrl(location) :
              location.startsWith('//') ? !isHttpsUrl(`https:${location}`) : /[\\\r\n]/.test(location))) {
              throw new HttpError(HttpErrorCode.InvalidResponse);
            }
            sink.headers?.(headers);
          } catch (error) { finish(error instanceof AppError ? error : new HttpError(HttpErrorCode.InvalidResponse)); }
        });
        task.on('dataReceive', (chunk: ArrayBuffer) => {
          if (settled) return;
          try {
            if (!(chunk instanceof ArrayBuffer) || received + chunk.byteLength > request.maxResponseBytes) {
              throw new AppError('DOWNLOAD_TOO_LARGE', '图书文件超过允许的下载大小。');
            }
            sink.write(chunk);
            received += chunk.byteLength;
          } catch (error) { finish(error instanceof AppError ? error : new HttpError(HttpErrorCode.Network)); }
        });
        task.on('dataEnd', () => { if (!settled) { ended = true; finish(); } });
        const options: http.HttpRequestOptions = { method: http.RequestMethod.GET, header: request.headers,
          usingCache: false, connectTimeout: request.connectTimeoutMs, readTimeout: request.readTimeoutMs };
        task.requestInStream(request.url, options).then((code: number) => {
          if (settled) return;
          if (!Number.isInteger(code) || code < 100 || code > 599) { finish(new HttpError(HttpErrorCode.InvalidResponse)); return; }
          if (code !== 200) { finish(new HttpError(HttpErrorCode.Status, code)); return; }
          status = code;
          finish();
        }).catch((error: BusinessError) => finish(this.failure(error)));
      } catch (error) { finish(error instanceof AppError ? error : this.failure(error as BusinessError)); }
    });
  }

  private failure(error: BusinessError): HttpError {
    const code = typeof error?.code === 'number' ? error.code : 0;
    return new HttpError(code === 2300028 ? HttpErrorCode.Timeout : HttpErrorCode.Network, 0, code);
  }

  private method(method: HttpMethod): http.RequestMethod {
    switch (method) {
      case HttpMethod.POST: return http.RequestMethod.POST;
      case HttpMethod.PUT: return http.RequestMethod.PUT;
      case HttpMethod.DELETE: return http.RequestMethod.DELETE;
      case HttpMethod.HEAD: return http.RequestMethod.HEAD;
      default: return http.RequestMethod.GET;
    }
  }
}
