import { AppError } from '../../core/error/AppError';
import { BookFormat } from '../../domain/model/Book';
import { DownloadSignal } from '../../domain/service/BookFileStore';

export interface BookFileReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export class BookZipEntry {
  readonly name: string;
  readonly offset: number;
  readonly compressed: number;
  readonly size: number;
  readonly method: number;
  readonly crc: number;
  readonly externalAttributes: number;
  constructor(name: string, offset: number, compressed: number, size: number, method: number, crc: number, externalAttributes: number = 0) {
    this.name = name; this.offset = offset; this.compressed = compressed; this.size = size;
    this.method = method; this.crc = crc; this.externalAttributes = externalAttributes;
  }
}

class ZipDirectory {
  readonly count: number;
  readonly offset: number;
  readonly size: number;
  constructor(count: number, offset: number, size: number) { this.count = count; this.offset = offset; this.size = size; }
}

class ZipEntryValues {
  readonly uncompressed: number;
  readonly compressed: number;
  readonly offset: number;
  readonly disk: number;
  constructor(uncompressed: number, compressed: number, offset: number, disk: number) {
    this.uncompressed = uncompressed; this.compressed = compressed; this.offset = offset; this.disk = disk;
  }
}

class ZipExtent {
  readonly start: number;
  readonly end: number;
  constructor(start: number, end: number) { this.start = start; this.end = end; }
}

export class BookFileValidator {
  static async validate(file: BookFileReader, expected: BookFormat, signal?: DownloadSignal): Promise<BookFormat> {
    BookFileValidator.check(signal);
    if (!Number.isSafeInteger(file.size) || file.size < 8 || file.size > 1024 * 1024 * 1024) BookFileValidator.invalid();
    const prefix = await BookFileValidator.read(file, 0, Math.min(64, file.size));
    let format: BookFormat;
    if (/^%PDF-[12]\.\d/.test(BookFileValidator.text(prefix))) {
      const tail = await BookFileValidator.read(file, Math.max(0, file.size - 4096), Math.min(4096, file.size));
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

  static async inspectEpub(file: BookFileReader): Promise<BookZipEntry[]> {
    if (!Number.isSafeInteger(file.size) || file.size < 58 || file.size > 1024 * 1024 * 1024) BookFileValidator.invalid();
    return BookFileValidator.epub(file, await BookFileValidator.read(file, 0, Math.min(64, file.size)));
  }

  private static async epub(file: BookFileReader, prefix: Uint8Array, signal?: DownloadSignal): Promise<BookZipEntry[]> {
    if (prefix.length < 58 || BookFileValidator.u32(prefix, 0) !== 0x04034b50 || (BookFileValidator.u16(prefix, 6) & ~0x800) !== 0 ||
      BookFileValidator.u16(prefix, 8) !== 0 || BookFileValidator.u32(prefix, 18) !== 20 || BookFileValidator.u32(prefix, 22) !== 20 ||
      BookFileValidator.u16(prefix, 26) !== 8 || BookFileValidator.u16(prefix, 28) !== 0 ||
      BookFileValidator.text(prefix.slice(30, 58)) !== 'mimetypeapplication/epub+zip') BookFileValidator.invalid();
    const directory = await BookFileValidator.directory(file);
    let position = directory.offset;
    let mimetype = false;
    let container = false;
    const names = new Set<string>();
    const extents: ZipExtent[] = [];
    const entries: BookZipEntry[] = [];
    for (let index = 0; index < directory.count; index++) {
      BookFileValidator.check(signal);
      if (position + 46 > directory.offset + directory.size) BookFileValidator.invalid();
      const entry = await BookFileValidator.read(file, position, 46);
      const nameLength = BookFileValidator.u16(entry, 28);
      const extra = BookFileValidator.u16(entry, 30), comment = BookFileValidator.u16(entry, 32);
      const flags = BookFileValidator.u16(entry, 8), method = BookFileValidator.u16(entry, 10);
      if (BookFileValidator.u32(entry, 0) !== 0x02014b50 || (BookFileValidator.u16(entry, 8) & 1) !== 0 ||
        ![0, 8].includes(method) || nameLength < 1 || nameLength > 4096 ||
        position + 46 + nameLength + extra + comment > directory.offset + directory.size) BookFileValidator.invalid();
      const name = BookFileValidator.text(await BookFileValidator.read(file, position + 46, nameLength));
      if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || names.has(name)) BookFileValidator.invalid();
      names.add(name);
      const values = BookFileValidator.entryValues(await BookFileValidator.read(file, position + 46 + nameLength, extra),
        BookFileValidator.u32(entry, 24), BookFileValidator.u32(entry, 20), BookFileValidator.u32(entry, 42), BookFileValidator.u16(entry, 34));
      if (values.disk !== 0 || (method === 0 && values.compressed !== values.uncompressed) ||
        values.offset + 30 > directory.offset) BookFileValidator.invalid();
      const local = await BookFileValidator.read(file, values.offset, 30);
      const localExtra = BookFileValidator.u16(local, 28);
      const dataStart = values.offset + 30 + nameLength + localExtra;
      const dataEnd = dataStart + values.compressed;
      if (BookFileValidator.u32(local, 0) !== 0x04034b50 || dataStart > directory.offset || dataEnd > directory.offset ||
        !Number.isSafeInteger(dataEnd) || BookFileValidator.u16(local, 26) !== nameLength ||
        BookFileValidator.u16(local, 8) !== method || BookFileValidator.u16(local, 6) !== flags ||
        BookFileValidator.text(await BookFileValidator.read(file, values.offset + 30, nameLength)) !== name) BookFileValidator.invalid();
      // bit 3 表示尺寸在数据描述符/中央目录中，不能把合法的本地零占位当成损坏。
      if ((flags & 8) === 0) {
        const localValues = BookFileValidator.entryValues(await BookFileValidator.read(file, values.offset + 30 + nameLength, localExtra),
          BookFileValidator.u32(local, 22), BookFileValidator.u32(local, 18), 0, 0);
        if (localValues.compressed !== values.compressed || localValues.uncompressed !== values.uncompressed) BookFileValidator.invalid();
      }
      extents.push(new ZipExtent(values.offset, dataEnd));
      entries.push(new BookZipEntry(name, dataStart, values.compressed, values.uncompressed, method,
        BookFileValidator.u32(entry, 16), BookFileValidator.u32(entry, 38)));
      if (name === 'mimetype') mimetype = values.offset === 0 && values.compressed === 20 && values.uncompressed === 20;
      if (name === 'META-INF/container.xml') container = values.compressed > 0 && values.uncompressed > 0;
      position += 46 + nameLength + extra + comment;
    }
    extents.sort((left: ZipExtent, right: ZipExtent) => left.start - right.start);
    for (let index = 1; index < extents.length; index++) {
      if (extents[index].start < extents[index - 1].end) BookFileValidator.invalid();
    }
    if (!mimetype || !container || position !== directory.offset + directory.size) BookFileValidator.invalid();
    return entries;
  }

  private static async directory(file: BookFileReader): Promise<ZipDirectory> {
    const tailOffset = Math.max(0, file.size - 65557);
    const tail = await BookFileValidator.read(file, tailOffset, file.size - tailOffset);
    let end = -1;
    for (let index = tail.length - 22; index >= 0; index--) {
      if (BookFileValidator.u32(tail, index) === 0x06054b50 && index + 22 + BookFileValidator.u16(tail, index + 20) === tail.length) {
        end = index; break;
      }
    }
    if (end < 0 || BookFileValidator.u16(tail, end + 4) !== 0 || BookFileValidator.u16(tail, end + 6) !== 0) BookFileValidator.invalid();
    const classicCount = BookFileValidator.u16(tail, end + 10), diskCount = BookFileValidator.u16(tail, end + 8);
    const classicSize = BookFileValidator.u32(tail, end + 12), classicOffset = BookFileValidator.u32(tail, end + 16);
    let count = classicCount, size = classicSize, offset = classicOffset, directoryEnd = tailOffset + end;
    const locatorOffset = directoryEnd - 20;
    const locator = locatorOffset >= 0 ? await BookFileValidator.read(file, locatorOffset, 20) : new Uint8Array(0);
    if (locator.length > 0 && BookFileValidator.u32(locator, 0) === 0x07064b50) {
      if (BookFileValidator.u32(locator, 4) !== 0 || BookFileValidator.u32(locator, 16) !== 1) BookFileValidator.invalid();
      const recordOffset = BookFileValidator.u64(locator, 8);
      if (recordOffset + 56 > locatorOffset) BookFileValidator.invalid();
      const record = await BookFileValidator.read(file, recordOffset, 56);
      const recordSize = BookFileValidator.u64(record, 4);
      if (BookFileValidator.u32(record, 0) !== 0x06064b50 || recordSize < 44 || recordOffset + 12 + recordSize !== locatorOffset ||
        BookFileValidator.u32(record, 16) !== 0 || BookFileValidator.u32(record, 20) !== 0) BookFileValidator.invalid();
      count = BookFileValidator.u64(record, 32); size = BookFileValidator.u64(record, 40); offset = BookFileValidator.u64(record, 48);
      if (BookFileValidator.u64(record, 24) !== count || (classicCount !== 65535 && classicCount !== count) ||
        (diskCount !== 65535 && diskCount !== count) || (classicSize !== 4294967295 && classicSize !== size) ||
        (classicOffset !== 4294967295 && classicOffset !== offset)) BookFileValidator.invalid();
      directoryEnd = recordOffset;
    } else if (count !== diskCount) BookFileValidator.invalid();
    if (count < 3 || count > 50000 || offset + size !== directoryEnd) BookFileValidator.invalid();
    return new ZipDirectory(count, offset, size);
  }

  private static entryValues(extra: Uint8Array, uncompressed: number, compressed: number, offset: number, disk: number): ZipEntryValues {
    let zip64: Uint8Array | undefined = undefined;
    let position = 0;
    while (position < extra.length) {
      if (position + 4 > extra.length) BookFileValidator.invalid();
      const type = BookFileValidator.u16(extra, position), size = BookFileValidator.u16(extra, position + 2);
      if (position + 4 + size > extra.length) BookFileValidator.invalid();
      if (type === 1) {
        if (zip64 !== undefined) BookFileValidator.invalid();
        zip64 = extra.slice(position + 4, position + 4 + size);
      }
      position += 4 + size;
    }
    const required = uncompressed === 4294967295 || compressed === 4294967295 || offset === 4294967295 || disk === 65535;
    if (required && !zip64) BookFileValidator.invalid();
    position = 0;
    if (uncompressed === 4294967295) { uncompressed = BookFileValidator.u64(zip64!, position); position += 8; }
    if (compressed === 4294967295) { compressed = BookFileValidator.u64(zip64!, position); position += 8; }
    if (offset === 4294967295) { offset = BookFileValidator.u64(zip64!, position); position += 8; }
    if (disk === 65535) disk = BookFileValidator.u32(zip64!, position);
    return new ZipEntryValues(uncompressed, compressed, offset, disk);
  }

  private static async read(file: BookFileReader, offset: number, length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || length > 65557 || offset + length > file.size) {
      BookFileValidator.invalid();
    }
    const bytes = await file.read(offset, length);
    if (bytes.length !== length) BookFileValidator.invalid();
    return bytes;
  }

  private static u16(bytes: Uint8Array, offset: number): number {
    if (offset < 0 || offset + 2 > bytes.length) BookFileValidator.invalid();
    return bytes[offset] + bytes[offset + 1] * 256;
  }
  private static u32(bytes: Uint8Array, offset: number): number {
    return BookFileValidator.u16(bytes, offset) + BookFileValidator.u16(bytes, offset + 2) * 65536;
  }
  private static u64(bytes: Uint8Array, offset: number): number {
    const value = BookFileValidator.u32(bytes, offset) + BookFileValidator.u32(bytes, offset + 4) * 4294967296;
    if (!Number.isSafeInteger(value)) BookFileValidator.invalid();
    return value;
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
