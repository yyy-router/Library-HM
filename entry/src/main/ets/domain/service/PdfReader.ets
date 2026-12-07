import { LocalBookFile } from '../model/LocalBookFile';

export enum PdfViewMode { Pdf = 'pdf', Book = 'book' }

export class PdfDocumentState {
  readonly pageCount: number;
  readonly pageIndex: number;
  readonly zoom: number;
  constructor(pageCount: number, pageIndex: number, zoom: number) {
    this.pageCount = pageCount; this.pageIndex = pageIndex; this.zoom = zoom;
  }
}

// PDF SDK 与业务之间的端口；页码统一从 0 开始，界面显示时加 1。
export interface PdfReader {
  open(file: LocalBookFile, initialPage: number, onPage: (page: number) => void,
    onZoom: (zoom: number) => void, mode?: PdfViewMode, columns?: number): Promise<PdfDocumentState>;
  // true 表示跳页已提交给 SDK；布局变化或关闭取消时返回 false。
  goToPage(page: number): Promise<boolean>;
  setZoom(zoom: number): void;
  fitWidth(): void;
  setViewMode(mode: PdfViewMode, columns?: number, pageIndex?: number): number;
  // 仅调整布局：保留手动倍率；已适应页面时继续适应新布局，并保持逻辑页锚点。
  setColumns(columns: number, pageIndex?: number): number;
  close(): void;
}
