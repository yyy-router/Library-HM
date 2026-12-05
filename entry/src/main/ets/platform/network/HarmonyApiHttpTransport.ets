import { rcp } from '@kit.RemoteCommunicationKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { HttpError, HttpErrorCode } from '../../core/network/HttpError';
import { HttpTransport, HttpResponse, PreparedHttpRequest, HttpResponseType, HttpResponseHeaders } from '../../core/network/HttpTypes';
import { DownloadSignal } from '../../domain/service/BookFileStore';

// API 16 可用的无自动重定向传输；不配置 Cookie 仓库，不接管文件流和封面客户端。
export class HarmonyApiHttpTransport implements HttpTransport {
  async send(request: PreparedHttpRequest, signal?: DownloadSignal): Promise<HttpResponse> {
    if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    let session: rcp.Session;
    try {
      session = rcp.createSession({ requestConfiguration: { transfer: { autoRedirect: false,
        timeout: { connectMs: request.connectTimeoutMs, transferMs: request.readTimeoutMs, inactivityMs: request.readTimeoutMs } } } });
    } catch { throw new HttpError(HttpErrorCode.Network); }
    let unsubscribe: () => void = () => {};
    let failure: HttpError | undefined;
    let finished = false;
    const chunks: Uint8Array[] = [];
    let received = 0;
    try {
      const native = new rcp.Request(request.url, request.method as rcp.HttpMethod, request.headers, request.body);
      native.destination = (chunk: ArrayBuffer): void => {
        if (finished || signal?.cancelled || failure) return;
        if (!(chunk instanceof ArrayBuffer) || received + chunk.byteLength > request.maxResponseBytes) {
          failure = new HttpError(HttpErrorCode.InvalidResponse);
          session.cancel(native); return;
        }
        received += chunk.byteLength; chunks.push(new Uint8Array(chunk).slice());
      };
      const response = await new Promise<rcp.Response>((resolve, reject) => {
        if (signal) unsubscribe = signal.subscribe(() => {
          try { session.cancel(native); } catch { /* 取消仍须立即结束上层请求。 */ }
          reject(new HttpError(HttpErrorCode.Cancelled));
        });
        if (signal?.cancelled) { reject(new HttpError(HttpErrorCode.Cancelled)); return; }
        try { session.fetch(native).then(resolve, reject); } catch (error) { reject(error); }
      });
      if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      if (failure) throw failure;
      const bytes = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      const body = request.responseType === HttpResponseType.Binary ? bytes.buffer : new util.TextDecoder('utf-8').decodeToString(bytes);
      return new HttpResponse(response.statusCode, body, response.headers as HttpResponseHeaders);
    } catch (error) {
      if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      if (failure) throw failure;
      if (error instanceof HttpError) throw error;
      const code = (error as BusinessError)?.code ?? 0;
      throw new HttpError(code === 1007900028 || code === 2300028 ? HttpErrorCode.Timeout : HttpErrorCode.Network, 0, code);
    } finally {
      finished = true; unsubscribe();
      try { session.close(); } catch { /* 不以释放错误覆盖请求结果。 */ }
    }
  }
}
