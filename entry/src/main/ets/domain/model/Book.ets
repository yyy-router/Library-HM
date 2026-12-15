import { LocalBookFile } from './LocalBookFile';
import { RemoteBookSource } from './RemoteBookSource';
import { BookSourceIdentity } from './BookSourceIdentity';

export enum BookFormat {
  EPUB = 'EPUB',
  PDF = 'PDF',
  Unknown = '未知格式'
}

export class Book {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly format: BookFormat;
  readonly description: string;
  readonly localUri: string;
  readonly isDemo: boolean;
  readonly coverAsset: string;
  readonly coverAspectRatio: number;
  readonly coverBackground: string;
  readonly localFile: LocalBookFile | undefined;
  readonly source: RemoteBookSource | undefined;
  readonly localCover: string;

  constructor(id: string, title: string, author: string, format: BookFormat,
    description: string, localUri: string = '', isDemo: boolean = true,
    coverAsset: string = '', coverAspectRatio: number = 0.75, coverBackground: string = '#E8EEE7',
    localFile: LocalBookFile | undefined = undefined, source: RemoteBookSource | undefined = undefined,
    localCover: string = '') {
    this.id = id;
    this.title = title;
    this.author = author;
    this.format = format;
    this.description = description;
    this.localUri = localUri;
    this.isDemo = isDemo;
    this.coverAsset = coverAsset;
    this.coverAspectRatio = coverAspectRatio;
    this.coverBackground = coverBackground;
    this.localFile = localFile;
    this.source = source;
    this.localCover = localCover;
  }

  hasLocalFile(): boolean {
    return !this.isDemo && this.localFile !== undefined && this.localFile.isValid() &&
      this.localUri === this.localFile.uri;
  }

  get formatLabel(): string { return this.source?.extension || (this.format === BookFormat.Unknown ? '' : this.format); }

  // 同一上游书目在热门、搜索中可能缺少或补齐 hash，仍属于同一份收藏。
  get collectionKey(): string {
    if (!this.source?.id) return this.id;
    // 保留现有 Z-Library 的数据库去重键，兼容旧收藏，不重写 ID、rowid 或历史。
    return this.source.sourceId === BookSourceIdentity.ZLIBRARY ? `remote:${this.source.id}` :
      `remote:${encodeURIComponent(this.source.sourceId)}:${this.source.id}`;
  }

  fillMissingMetadata(incoming: Book): Book {
    const source = this.source;
    const candidate = incoming.source;
    if (!source || !candidate || this.collectionKey !== incoming.collectionKey || !source.sameSource(candidate)) return this;
    const hash = source.hash || candidate.hash;
    const extension = source.extension || candidate.extension;
    const coverUrl = source.coverUrl || candidate.coverUrl;
    const author = this.author || incoming.author;
    const description = this.description || incoming.description;
    const format = this.format === BookFormat.Unknown ? incoming.format : this.format;
    if (hash === source.hash && extension === source.extension && coverUrl === source.coverUrl &&
      author === this.author && description === this.description && format === this.format) return this;
    return new Book(this.id, this.title, author, format, description, this.localUri, this.isDemo,
      this.coverAsset, this.coverAspectRatio, this.coverBackground, this.localFile,
      new RemoteBookSource(source.origin, source.id, hash, coverUrl, extension, source.sourceId), this.localCover);
  }

  asBookmark(): Book {
    return new Book(this.id, this.title, this.author, this.format, this.description, '', this.isDemo,
      this.coverAsset, this.coverAspectRatio, this.coverBackground, undefined, this.source, this.localCover);
  }

  withLocalFile(file: LocalBookFile): Book {
    const format = file.format === 'PDF' ? BookFormat.PDF : file.format === 'EPUB' ? BookFormat.EPUB : this.format;
    return new Book(this.id, this.title, this.author, format, this.description, file.uri, false,
      this.coverAsset, this.coverAspectRatio, this.coverBackground, file, this.source, this.localCover);
  }
}
