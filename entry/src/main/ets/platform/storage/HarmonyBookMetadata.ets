import { util } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import { zlib } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import { pdfService } from '@kit.PDFKit';
import { ImportedBookMetadata } from '../../domain/service/FileImporter';
import { BookFileReader, BookFileValidator, BookZipEntry } from '../../data/local/BookFileValidator';
import { EpubImportMetadata } from '../../data/local/EpubImportMetadata';

class ImportArchiveReader implements BookFileReader {
  readonly size: number;
  private readonly file: fs.RandomAccessFile;
  constructor(file: fs.RandomAccessFile, size: number) { this.file = file; this.size = size; }
  async read(offset: number, length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || length > 4 * 1024 * 1024 || offset + length > this.size) throw new Error('Invalid range');
    const bytes = new Uint8Array(length);
    for (let position = 0; position < length;) {
      const buffer = new ArrayBuffer(length - position);
      this.file.setFilePointer(offset + position);
      const count = await this.file.read(buffer);
      if (!Number.isInteger(count) || count <= 0 || count > buffer.byteLength) throw new Error('Incomplete metadata');
      bytes.set(new Uint8Array(buffer, 0, count), position); position += count;
    }
    return bytes;
  }
}

async function jpeg(pixel: image.PixelMap): Promise<string> {
  const packer = image.createImagePacker();
  try {
    const bytes = await packer.packToData(pixel, { format: 'image/jpeg', quality: 72 });
    const data = 'data:image/jpeg;base64,' + new util.Base64Helper().encodeToStringSync(new Uint8Array(bytes));
    return data.length <= 131072 ? data : '';
  } finally { await packer.release(); }
}

async function thumbnail(bytes: Uint8Array, metadata: ImportedBookMetadata): Promise<void> {
  const source = image.createImageSource(bytes.buffer as ArrayBuffer);
  let pixel: image.PixelMap | undefined;
  try {
    const info = await source.getImageInfo();
    const width = info.size.width, height = info.size.height;
    if (width <= 0 || height <= 0 || width * height > 100000000) return;
    const scale = Math.min(1, 320 / Math.max(width, height));
    pixel = await source.createPixelMap({ desiredSize: { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) } });
    metadata.cover = await jpeg(pixel); metadata.aspectRatio = width / height;
  } finally { try { await pixel?.release(); } finally { await source.release(); } }
}

async function pdfMetadata(path: string, metadata: ImportedBookMetadata): Promise<void> {
  const document = new pdfService.PdfDocument();
  let page: pdfService.PdfPage | undefined, pixel: image.PixelMap | undefined;
  try {
    if (document.loadDocument(path, '') !== pdfService.ParseResult.PARSE_SUCCESS || document.getPageCount() <= 0) return;
    try { const info = document.getMetadata(); metadata.title = info.title || ''; metadata.author = info.author || ''; } catch { /* 缺失元数据时使用文件名。 */ }
    page = document.getPage(0);
    const width = page.getWidth(), height = page.getHeight();
    if (width <= 0 || height <= 0 || !Number.isFinite(width / height)) return;
    const scale = 320 / Math.max(width, height), matrix = new pdfService.PdfMatrix();
    matrix.x = 0; matrix.y = 0; matrix.width = Math.max(1, Math.round(width * scale)); matrix.height = Math.max(1, Math.round(height * scale)); matrix.rotate = 0;
    pixel = page.getAreaPixelMap(matrix, matrix.width, matrix.height, false, true);
    metadata.cover = await jpeg(pixel); metadata.aspectRatio = width / height;
  } finally {
    try { await pixel?.release(); } finally { try { page?.release(); } finally { document.releaseDocument(); } }
  }
}

async function archiveEntry(reader: ImportArchiveReader, entry: BookZipEntry | undefined, limit: number): Promise<Uint8Array> {
  if (!entry || entry.size <= 0 || entry.size > limit || entry.compressed <= 0 || entry.compressed > limit) throw new Error('Metadata too large');
  const bytes = await reader.read(entry.offset, entry.compressed);
  let result = bytes;
  if (entry.method === 8) {
    const zip = await zlib.createZip();
    const output = new ArrayBuffer(entry.size);
    const stream: zlib.ZStream = { nextIn: bytes.buffer as ArrayBuffer, availableIn: bytes.length, nextOut: output, availableOut: output.byteLength };
    await zip.inflateInit2(stream, -15);
    try {
      const status = await zip.inflate(stream, zlib.CompressFlushMode.FINISH);
      // 原生状态与输出须从 getZStream 取回，不能依赖输入对象被原地修改。
      const finished = await zip.getZStream();
      if (status !== zlib.ReturnStatus.STREAM_END || finished.totalOut !== entry.size ||
        finished.totalIn !== entry.compressed || !finished.nextOut || finished.nextOut.byteLength < entry.size) throw new Error('Incomplete metadata');
      result = new Uint8Array(finished.nextOut, 0, entry.size);
    } finally { await zip.inflateEnd(stream); }
  }
  let crc = 0xffffffff;
  for (const byte of result) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  if (((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw new Error('Invalid metadata checksum');
  return result;
}

async function epubMetadata(path: string, metadata: ImportedBookMetadata): Promise<void> {
  const file = await fs.createRandomAccessFile(path, fs.OpenMode.READ_ONLY);
  try {
    const reader = new ImportArchiveReader(file, (await fs.stat(path)).size);
    const entries = await BookFileValidator.inspectEpub(reader);
    const decoder = new util.TextDecoder('utf-8', { fatal: true });
    const container = await archiveEntry(reader, entries.find((entry: BookZipEntry) => entry.name === 'META-INF/container.xml'), 512 * 1024);
    const pathInZip = EpubImportMetadata.packagePath(decoder.decodeToString(container));
    const packageBytes = await archiveEntry(reader, entries.find((entry: BookZipEntry) => archiveName(entry) === pathInZip), 512 * 1024);
    const info = EpubImportMetadata.parse(decoder.decodeToString(packageBytes), pathInZip);
    metadata.title = info.title; metadata.author = info.author;
    if (info.coverPath) {
      try { await thumbnail(await archiveEntry(reader, entries.find((entry: BookZipEntry) => archiveName(entry) === info.coverPath), 4 * 1024 * 1024), metadata); }
      catch { /* 封面不可解码时保留书名占位，不影响原文件。 */ }
    }
  } finally { file.close(); }
}

function archiveName(entry: BookZipEntry): string {
  try {
    const bytes = new Uint8Array(entry.name.length);
    for (let index = 0; index < bytes.length; index++) bytes[index] = entry.name.charCodeAt(index);
    return new util.TextDecoder('utf-8', { fatal: true }).decodeToString(bytes);
  } catch { return ''; }
}

export async function readBookMetadata(path: string, format: string): Promise<ImportedBookMetadata> {
  const result: ImportedBookMetadata = { title: '', author: '', cover: '', aspectRatio: 0.75 };
  try {
    if (format === 'PDF') await pdfMetadata(path, result);
    else await epubMetadata(path, result);
  } catch { /* 元数据或封面失败不阻塞已通过结构检查的本地文件导入。 */ }
  result.title = result.title.trim().slice(0, 512); result.author = result.author.trim().slice(0, 512);
  if (!Number.isFinite(result.aspectRatio) || result.aspectRatio <= 0) result.aspectRatio = 0.75;
  return result;
}
