import { AppError } from '../../core/error/AppError';
import { HttpClient } from '../../core/network/HttpClient';
import { HttpError, HttpErrorCode } from '../../core/network/HttpError';
import { HttpStreamSink } from '../../core/network/HttpTypes';
import { Book } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { BookDownloader } from '../../domain/service/BookDownloader';
import { BookFileStore, DownloadSignal, PendingBookFile } from '../../domain/service/BookFileStore';
import { EapiClient } from './EapiClient';

class PendingHttpSink implements HttpStreamSink {
  private readonly file: PendingBookFile;
  constructor(file: PendingBookFile) { this.file = file; }
  write(chunk: ArrayBuffer): void { this.file.write(chunk); }
}

export class EapiBookDownloader implements BookDownloader {
  private readonly api: EapiClient;
  private readonly filesHttp: HttpClient;
  private readonly files: BookFileStore;
  constructor(api: EapiClient, filesHttp: HttpClient, files: BookFileStore) {
    this.api = api; this.filesHttp = filesHttp; this.files = files;
  }

  async download(book: Book, onProgress: (progress: number, receivedBytes?: number, totalBytes?: number) => void,
    signal?: DownloadSignal): Promise<LocalBookFile> {
    if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    const extension = book.source?.extension.trim().toUpperCase();
    if (extension && !['PDF', 'EPUB'].includes(extension)) {
      throw new AppError('UNSUPPORTED_BOOK_FORMAT', '当前仅支持下载 PDF 或 EPUB，请收藏相应格式的书籍。');
    }
    let url: string;
    try { url = await this.api.getDownloadLink(book, signal); }
    catch (error) {
      if (error instanceof HttpError && error.status === 429) throw new AppError('DOWNLOAD_RATE_LIMIT', '下载请求过于频繁，请稍后重试。');
      if (error instanceof AppError) throw error;
      throw new AppError('DOWNLOAD_FAILED', '无法获取下载地址，请稍后重试。');
    }
    if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
    const pending = await this.files.create();
    try {
      await this.filesHttp.streamTo(url, new PendingHttpSink(pending), { cancellation: signal, maxBytes: 1024 * 1024 * 1024,
        onProgress: (received: number, total: number) => onProgress(total > 0 ? received / total : -1, received, total) });
      if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      const file = await pending.complete(book.format, signal);
      if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      return file;
    } catch (error) {
      try { await pending.abort(); } catch { /* 保留原始失败；受管残留文件将在下次启动恢复时清理。 */ }
      if (signal?.cancelled) throw new HttpError(HttpErrorCode.Cancelled);
      if (error instanceof HttpError && error.status === 429) throw new AppError('DOWNLOAD_RATE_LIMIT', '下载请求过于频繁，请稍后重试。');
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        throw new AppError('DOWNLOAD_LINK_EXPIRED', '文件地址不可访问或已过期，请重试获取新链接。');
      }
      if (error instanceof AppError) throw error;
      throw new AppError('DOWNLOAD_FAILED', '下载失败，请检查网络与可用空间后重试。');
    }
  }
}
