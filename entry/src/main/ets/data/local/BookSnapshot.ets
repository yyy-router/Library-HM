import { AppError } from '../../core/error/AppError';
import { Book, BookFormat } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { RemoteBookSource } from '../../domain/model/RemoteBookSource';

interface FileSnapshot { uri: string; size: number; format?: string; }
interface SourceSnapshot { sourceId?: string; origin: string; id: string; hash: string; coverUrl: string; extension: string; }

// 明确列出允许落盘的公开书目字段，不序列化整个运行时对象。
export class BookSnapshot {
  // 整条记录最多 1 MiB，给 RDB 的 2 MB 读取窗口留出余量。
  static readonly MAX_RECORD_BYTES: number = 1024 * 1024;
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  description: string;
  localUri: string;
  isDemo: boolean;
  coverAsset: string;
  coverAspectRatio: number;
  coverBackground: string;
  localFile?: FileSnapshot;
  source?: SourceSnapshot;
  localCover?: string;

  constructor(book: Book) {
    this.id = book.id; this.title = book.title; this.author = book.author; this.format = book.format;
    this.description = book.description; this.localUri = book.localUri; this.isDemo = book.isDemo;
    this.coverAsset = book.coverAsset; this.coverAspectRatio = book.coverAspectRatio;
    this.coverBackground = book.coverBackground;
    if (book.localCover) this.localCover = book.localCover;
    if (book.localFile) this.localFile = { uri: book.localFile.uri, size: book.localFile.size, format: book.localFile.format };
    if (book.source) this.source = { sourceId: book.source.sourceId, origin: book.source.origin, id: book.source.id, hash: book.source.hash,
      coverUrl: book.source.coverUrl, extension: book.source.extension };
  }

  static encode(book: Book): string {
    const encoded = JSON.stringify(new BookSnapshot(book));
    const recordBytes = BookSnapshot.utf8Bytes(encoded) + BookSnapshot.utf8Bytes(book.id) +
      BookSnapshot.utf8Bytes(book.collectionKey) + 64;
    if (recordBytes > BookSnapshot.MAX_RECORD_BYTES) {
      throw new AppError('BOOK_TOO_LARGE', '书籍信息过大，暂时无法保存到书架。');
    }
    BookSnapshot.decode(encoded, book.id);
    return encoded;
  }

  private static utf8Bytes(value: string): number {
    let bytes = 0;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes++;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length &&
        value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index++;
      } else bytes += 3;
    }
    return bytes;
  }

  static decode(encoded: string, expectedId: string): Book {
    try {
      const value = JSON.parse(encoded) as BookSnapshot;
      if (!value || !expectedId || value.id !== expectedId || typeof value.title !== 'string' || !value.title.trim() ||
        typeof value.author !== 'string' || typeof value.description !== 'string' || typeof value.isDemo !== 'boolean' ||
        typeof value.localUri !== 'string' || typeof value.coverAsset !== 'string' ||
        typeof value.coverBackground !== 'string' || !Number.isFinite(value.coverAspectRatio) || value.coverAspectRatio <= 0 ||
        (value.format !== BookFormat.EPUB && value.format !== BookFormat.PDF && value.format !== BookFormat.Unknown)) {
        throw new Error('Invalid metadata');
      }
      let file: LocalBookFile | undefined = undefined;
      if (value.localFile) {
        file = new LocalBookFile(value.localFile.uri, value.localFile.size, value.localFile.format ?? '');
        if (!file.isValid() || file.uri !== value.localUri || value.isDemo) throw new Error('Invalid local file');
      } else if (value.localUri) throw new Error('Missing local file metadata');
      if (value.localCover !== undefined && (typeof value.localCover !== 'string' || value.localCover.length > 131072 ||
        !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.localCover))) throw new Error('Invalid local cover');
      let source: RemoteBookSource | undefined = undefined;
      if (value.source) {
        const item = value.source;
        if (typeof item.origin !== 'string' || typeof item.id !== 'string' || typeof item.hash !== 'string' ||
          typeof item.coverUrl !== 'string' || typeof item.extension !== 'string' ||
          (item.sourceId !== undefined && (typeof item.sourceId !== 'string' || !item.sourceId))) throw new Error('Invalid source');
        source = new RemoteBookSource(item.origin, item.id, item.hash, item.coverUrl, item.extension, item.sourceId);
        if (!source.sameSource(source)) throw new Error('Invalid source identity');
      }
      return new Book(value.id, value.title, value.author, value.format, value.description, value.localUri,
        value.isDemo, value.coverAsset, value.coverAspectRatio, value.coverBackground, file, source, value.localCover ?? '');
    } catch {
      throw new AppError('BOOKSHELF_DATA', '本地书目数据无法读取，原有数据已保留。');
    }
  }
}
