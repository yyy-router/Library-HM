// 仅由文件适配器在完成写入、检查文件存在且非空后创建。
// 远程地址和只有书目元数据的条目不能代表本地文件。
export class LocalBookFile {
  readonly uri: string;
  readonly size: number;
  readonly format: string;

  constructor(uri: string, size: number, format: string = '') {
    this.uri = uri;
    this.size = size;
    this.format = format;
  }

  isValid(): boolean {
    return ((this.uri.startsWith('file://') && this.uri.length > 7) ||
      (this.uri.startsWith('/') && !this.uri.startsWith('//') && this.uri.length > 1)) &&
      !/[\r\n]/.test(this.uri) && Number.isSafeInteger(this.size) && this.size > 0 &&
      (this.format === '' || this.format === 'PDF' || this.format === 'EPUB');
  }
}
