import { Book } from '../../domain/model/Book';
import { BookDownload, ShelfEntry, ShelfRow } from '../../domain/model/ShelfEntry';

// 稳定的卡片状态：下载更新不替换书籍，也不依赖 ForEach 重建节点来刷新界面。
@Observed
export class BookItemViewModel {
  book: Book;
  progress: number;
  download: BookDownload;

  constructor(entry: ShelfEntry) {
    this.book = entry.book;
    this.progress = entry.progress;
    this.download = entry.download;
  }

  update(entry: ShelfEntry): void {
    if (this.book !== entry.book) this.book = entry.book;
    if (this.progress !== entry.progress) this.progress = entry.progress;
    const next = entry.download;
    if (this.download.state !== next.state || this.download.progress !== next.progress ||
      this.download.receivedBytes !== next.receivedBytes || this.download.totalBytes !== next.totalBytes) {
      this.download = next;
    }
  }
}

export class BookItemRow {
  readonly id: string;
  readonly items: BookItemViewModel[];
  constructor(row: ShelfRow, items: BookItemViewModel[]) {
    this.id = row.id;
    this.items = items;
  }
}
