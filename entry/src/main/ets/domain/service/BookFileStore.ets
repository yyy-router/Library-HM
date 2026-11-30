import { BookFormat } from '../model/Book';
import { LocalBookFile } from '../model/LocalBookFile';

export interface DownloadSignal {
  readonly cancelled: boolean;
  subscribe(listener: () => void): () => void;
}

export interface PendingBookFile {
  write(chunk: ArrayBuffer): void;
  complete(expected: BookFormat, signal?: DownloadSignal): Promise<LocalBookFile>;
  abort(): Promise<void>;
}

export interface BookFileStore {
  create(): Promise<PendingBookFile>;
  verify(file: LocalBookFile): Promise<boolean>;
  discard(file: LocalBookFile): Promise<void>;
  release(file: LocalBookFile): void;
  recover(referenced: LocalBookFile[]): Promise<void>;
}
