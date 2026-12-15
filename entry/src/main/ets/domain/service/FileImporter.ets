import { Book } from '../model/Book';

export interface FileImporter {
  // 真实实现应复制文件到应用可持续访问的位置，检查存在且非空后附带 LocalBookFile。
  // 返回的受管副本由调用方完成书架登记、失败清理及 release。
  importBook(onProgress?: (progress: number) => void): Promise<Book | undefined>;
}

export interface ImportedBookMetadata {
  title: string;
  author: string;
  cover: string;
  aspectRatio: number;
}
