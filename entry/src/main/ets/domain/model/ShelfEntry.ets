import { Book } from './Book';

export enum ShelfFilter { All, Reading, Finished }
export enum ShelfSort { Recent, Title, Progress }
export enum DownloadState { NotDownloaded, Downloading, Downloaded, Failed, Saving, Canceling }

export class BookDownload {
  readonly state: DownloadState;
  readonly progress: number;
  readonly receivedBytes: number;
  readonly totalBytes: number;

  constructor(state: DownloadState, progress: number = 0, receivedBytes: number = 0, totalBytes: number = 0) {
    this.state = state;
    this.progress = progress;
    this.receivedBytes = receivedBytes; this.totalBytes = totalBytes;
  }
}

export class ShelfEntry {
  readonly book: Book;
  readonly progress: number;
  readonly updatedAt: number;
  readonly download: BookDownload;

  constructor(book: Book, progress: number = 0, updatedAt: number = 0,
    download: BookDownload = new BookDownload(DownloadState.NotDownloaded)) {
    this.book = book;
    this.progress = progress;
    this.updatedAt = updatedAt;
    this.download = book.hasLocalFile() ? new BookDownload(DownloadState.Downloaded, 1) : download;
  }
}

export class ShelfRow {
  readonly id: string;
  readonly entries: ShelfEntry[];

  constructor(entries: ShelfEntry[]) {
    this.entries = entries;
    // 节点标识只描述这一行有哪些书；进度、下载状态与元数据不改变节点身份。
    this.id = JSON.stringify(entries.map((entry: ShelfEntry) => entry.book.id));
  }
}
