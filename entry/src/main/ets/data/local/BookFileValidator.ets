import { AppError } from '../../core/error/AppError';
import { BookFormat } from '../../domain/model/Book';
import { DownloadSignal } from '../../domain/service/BookFileStore';

export interface BookFileReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export class BookFileValidator {
  static async validate(file: BookFileReader, expected: BookFormat, signal?: DownloadSignal): Promise<BookFormat> {
    BookFileValidator.check(signal);
    if (!Number.isSafeInteger(file.size) || file.size < 8 || file.size > 1024 * 1024 * 1024) BookFileValidator.invalid();
    const prefix = await file.read(0, Math.min(64, file.size));
    let format: BookFormat;
    if (/^%PDF-[12]\.\d/.test(BookFileValidator.text(prefix))) {
      const tail = await file.read(Math.max(0, file.size - 4096), Math.min(4096, file.size));
      if (!/%%EOF[\x00\t\n\r ]*$/.test(BookFileValidator.text(tail))) BookFileValidator.invalid();
      format = BookFormat.PDF;
    } else {
      await BookFileValidator.epub(file, prefix, signal);
      format = BookFormat.EPUB;
    }
    BookFileValidator.check(signal);
    if (expected !== BookFormat.Unknown && expected !== format) {
      throw new AppError('DOWNLOAD_FORMAT_MISMATCH', '下载文件与书目格式不符，未加入本地文件。');
    }
    return format;
  }

  private static async epub(file: BookFileReader, prefix: Uint8Array, signal?: DownloadSignal): Promise<void> {
    if (prefix.length < 58 || BookFileValidator.u32(prefix, 0) !== 0x04034b50 || (BookFileValidator.u16(prefix, 6) & ~0x800) !== 0 ||
      BookFileValidator.u16(prefix, 8) !== 0 || BookFileValidator.u32(prefix, 18) !== 20 || BookFileValidator.u32(prefix, 22) !== 20 ||
      BookFileValidator.u16(prefix, 26) !== 8 || BookFileValidator.u16(prefix, 28) !== 0 ||
      BookFileValidator.text(prefix.slice(30, 58)) !== 'mimetypeapplication/epub+zip') BookFileValidator.invalid();
    const tailOffset = Math.max(0, file.size - 65557);
    const tail = await file.read(tailOffset, file.size - tailOffset);
    let end = -1;
    for (let index = tail.length - 22; index >= 0; index--) {
      if (BookFileValidator.u32(tail, index) === 0x06054b50 && index + 22 + BookFileValidator.u16(tail, index + 20) === tail.length) {
        end = index; break;
      }
    }
    if (end < 0 || BookFileValidator.u16(tail, end + 4) !== 0 || BookFileValidator.u16(tail, end + 6) !== 0) BookFileValidator.invalid();
    const count = BookFileValidator.u16(tail, end + 10);
    const directorySize = BookFileValidator.u32(tail, end + 12);
    const directory = BookFileValidator.u32(tail, end + 16);
    if (count < 3 || count > 50000 || count !== BookFileValidator.u16(tail, end + 8) || directory + directorySize !== tailOffset + end) {
      BookFileValidator.invalid();
    }
    let position = directory;
    let mimetype = false;
    let container = false;
    const names = new Set<string>();
    for (let index = 0; index < count; index++) {
      BookFileValidator.check(signal);
      if (position + 46 > directory + directorySize) BookFileValidator.invalid();
      const entry = await file.read(position, 46);
      const nameLength = BookFileValidator.u16(entry, 28);
      const extra = BookFileValidator.u16(entry, 30), comment = BookFileValidator.u16(entry, 32);
      if (BookFileValidator.u32(entry, 0) !== 0x02014b50 || (BookFileValidator.u16(entry, 8) & 1) !== 0 ||
        ![0, 8].includes(BookFileValidator.u16(entry, 10)) || nameLength < 1 || nameLength > 4096 ||
        position + 46 + nameLength + extra + comment > directory + directorySize) BookFileValidator.invalid();
      const name = BookFileValidator.text(await file.read(position + 46, nameLength));
      if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || names.has(name)) BookFileValidator.invalid();
      names.add(name);
      const localOffset = BookFileValidator.u32(entry, 42);
      if (localOffset + 30 > directory) BookFileValidator.invalid();
      const local = await file.read(localOffset, 30);
      const dataStart = localOffset + 30 + BookFileValidator.u16(local, 26) + BookFileValidator.u16(local, 28);
      if (BookFileValidator.u32(local, 0) !== 0x04034b50 || dataStart + BookFileValidator.u32(entry, 20) > directory ||
        BookFileValidator.u16(local, 26) !== nameLength || BookFileValidator.u16(local, 8) !== BookFileValidator.u16(entry, 10) ||
        BookFileValidator.u16(local, 6) !== BookFileValidator.u16(entry, 8) || BookFileValidator.u16(entry, 34) !== 0 ||
        BookFileValidator.text(await file.read(localOffset + 30, nameLength)) !== name) BookFileValidator.invalid();
      if (name === 'mimetype') mimetype = localOffset === 0 && BookFileValidator.u32(entry, 20) === 20 && BookFileValidator.u32(entry, 24) === 20;
      if (name === 'META-INF/container.xml') container = BookFileValidator.u32(entry, 20) > 0 && BookFileValidator.u32(entry, 24) > 0;
      position += 46 + nameLength + extra + comment;
    }
    if (!mimetype || !container || position !== directory + directorySize) BookFileValidator.invalid();
  }

  private static u16(bytes: Uint8Array, offset: number): number { return bytes[offset] + bytes[offset + 1] * 256; }
  private static u32(bytes: Uint8Array, offset: number): number {
    return BookFileValidator.u16(bytes, offset) + BookFileValidator.u16(bytes, offset + 2) * 65536;
  }
  private static text(bytes: Uint8Array): string {
    let result = '';
    for (let index = 0; index < bytes.length; index++) result += String.fromCharCode(bytes[index]);
    return result;
  }
  private static check(signal?: DownloadSignal): void {
    if (signal?.cancelled) throw new AppError('HTTP_CANCELLED', '下载已取消。');
  }
  private static invalid(): never { throw new AppError('INVALID_BOOK_FILE', '文件不是完整的 PDF 或 EPUB，未加入本地文件。'); }
}
