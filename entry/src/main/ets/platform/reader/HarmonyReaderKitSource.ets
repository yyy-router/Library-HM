import { bookParser } from '@kit.ReaderKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { AppError } from '../../core/error/AppError';
import { BookFileReader, BookFileValidator, BookZipEntry } from '../../data/local/BookFileValidator';
import { EpubChapter, EpubDocument, EpubSource, EpubTocItem } from '../../domain/service/EpubReader';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ReaderKitProgressIndex } from '../../data/local/ReaderKitProgressIndex';

// 只约束独立单图页的显示，不改正文排版或原 EPUB 文件。
export function fitEpubImagePage(content: string): string {
  const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(content)?.[1];
  if (!body || content.includes('id="library-hm-image-fit"')) return content;
  const images = body.match(/<(?:[\w-]+:)?(?:img|image)\b/gi) ?? [];
  if (images.length !== 1) return content;
  const text = body.replace(/<!--[\s\S]*?-->/g, '').replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi, '')
    .replace(/<(?:[\w-]+:)?svg\b[\s\S]*?<\/(?:[\w-]+:)?svg\s*>/gi, '').replace(/<[^>]*>/g, '')
    .replace(/&(?:nbsp|#160|#x0*a0);/gi, '').trim();
  if (text || /<(?:iframe|video|canvas|script)\b/i.test(body)) return content;
  const style = '<style id="library-hm-image-fit">img{object-fit:contain!important;object-position:center!important;max-width:100%!important;max-height:100vh!important}svg{max-width:100%!important;max-height:100vh!important}</style>';
  const fitted = content.replace(/(<(?:[\w-]+:)?(?:svg|image)\b[^>]*\bpreserveAspectRatio\s*=\s*)(["'])none\2/gi, '$1$2xMidYMid meet$2');
  if (/<\/head\s*>/i.test(fitted)) return fitted.replace(/<\/head\s*>/i, style + '</head>');
  return fitted.replace(/<body\b/i, '<head>' + style + '</head><body');
}

class ImageFitBookParser extends bookParser.BookParserHandler {
  private readonly delegate: bookParser.BookParserHandler;
  private readonly progress: Map<number, ReaderKitProgressIndex>;
  constructor(delegate: bookParser.BookParserHandler, progress: Map<number, ReaderKitProgressIndex>) {
    super(); this.delegate = delegate; this.progress = progress;
  }
  getBookInfo(): bookParser.BookInfo { return this.delegate.getBookInfo(); }
  getSpineList(): bookParser.SpineItem[] { return this.delegate.getSpineList(); }
  getCatalogList(): bookParser.CatalogItem[] { return this.delegate.getCatalogList(); }
  async getSpineItemContent(index: number): Promise<string> {
    const content = fitEpubImagePage(await this.delegate.getSpineItemContent(index));
    const progress = ReaderKitProgressIndex.create(content);
    this.progress.delete(index);
    if (progress) {
      this.progress.set(index, progress);
      if (this.progress.size > 8) this.progress.delete(this.progress.keys().next().value!);
    }
    return content;
  }
  getResourceContent(index: number, path: string): ArrayBuffer { return this.delegate.getResourceContent(index, path); }
  getDomPosByCatalogHref(href: string): string { return this.delegate.getDomPosByCatalogHref(href); }
  getAbsoluteResourcePath(index: number): string { return this.delegate.getAbsoluteResourcePath(index); }
}

class EpubValidationReader implements BookFileReader {
  readonly size: number;
  private readonly file: fs.RandomAccessFile;
  constructor(file: fs.RandomAccessFile, size: number) { this.file = file; this.size = size; }
  async read(offset: number, length: number): Promise<Uint8Array> {
    const bytes = new Uint8Array(length);
    try {
      for (let position = 0; position < length;) {
        const buffer = new ArrayBuffer(length - position);
        this.file.setFilePointer(offset + position);
        const count = await this.file.read(buffer);
        if (count <= 0 || count > buffer.byteLength) throw new AppError('EPUB_FILE', 'EPUB 文件不完整。');
        bytes.set(new Uint8Array(buffer, 0, count), position); position += count;
      }
      return bytes;
    } catch { throw new AppError('EPUB_FILE', '无法读取 EPUB 文件。'); }
  }
}

export class HarmonyReaderKitDocument implements EpubDocument {
  readonly title: string;
  readonly chapters: EpubChapter[];
  readonly toc: EpubTocItem[];
  readonly parser: bookParser.BookParserHandler;
  readonly spines: bookParser.SpineItem[];
  private readonly cleanup: () => void;
  private users: number = 0;
  private closed: boolean = false;
  private cleaned: boolean = false;
  private readonly progress: Map<number, ReaderKitProgressIndex> = new Map<number, ReaderKitProgressIndex>();
  constructor(parser: bookParser.BookParserHandler, cleanup: () => void, entries: BookZipEntry[] = []) {
    this.parser = new ImageFitBookParser(parser, this.progress); this.cleanup = cleanup; this.title = parser.getBookInfo().bookTitle;
    const raw = parser.getSpineList();
    if (!raw.length || raw.length > 3000 || raw.some((item: bookParser.SpineItem) => !Number.isSafeInteger(item.index) || item.index < 0) ||
      new Set(raw.map((item: bookParser.SpineItem) => item.index)).size !== raw.length) throw new AppError('EPUB_PARSE', 'EPUB 没有有效的阅读顺序。');
    // 真机返回的 idRef 可能为空；以原生书脊索引标识章节，不把临时目录写入历史。
    this.spines = raw.map((item: bookParser.SpineItem): bookParser.SpineItem =>
      ({ idRef: `spine:${item.index}`, index: item.index, href: item.href, properties: item.properties }));
    this.toc = [];
    for (const item of parser.getCatalogList().slice(0, 6000)) {
      const index = raw.findIndex((entry: bookParser.SpineItem) => (!!item.idRef && entry.idRef === item.idRef) ||
        this.sameResource(entry.href, item.resourceFile || item.href || ''));
      const spine = this.spines[index];
      if (!spine || !item.catalogName) continue;
      let domPos = '';
      try { if (item.href) domPos = parser.getDomPosByCatalogHref(item.href); } catch { continue; }
      this.toc.push(new EpubTocItem(item.catalogName.slice(0, 512), spine.idRef, domPos, Math.max(0, Math.min(8, item.catalogLevel ?? 0))));
    }
    const sizes = new Map<string, number>();
    for (const entry of entries) {
      let name = entry.name;
      if (/[^\x00-\x7f]/.test(name)) {
        try {
          const bytes = new Uint8Array(name.length);
          for (let i = 0; i < name.length; i++) bytes[i] = name.charCodeAt(i);
          name = new util.TextDecoder('utf-8', { fatal: true }).decodeToString(bytes);
        } catch { continue; }
      }
      const base = name.slice(name.lastIndexOf('/') + 1);
      sizes.set(base, sizes.has(base) ? -1 : entry.size);
    }
    this.chapters = this.spines.map((item: bookParser.SpineItem) => {
      let name = item.href || '';
      try { name = decodeURIComponent(name); } catch { /* 无法解码时使用原路径。 */ }
      const size = sizes.get(name.slice(name.lastIndexOf('/') + 1)) ?? 1;
      return new EpubChapter(item.idRef, this.toc.find((entry: EpubTocItem) => entry.path === item.idRef)?.title ?? '', size > 0 ? size : 1);
    });
  }
  chapterFraction(index: number, endDomPos: string): number | undefined { return this.progress.get(index)?.fraction(endDomPos); }
  private sameResource(left: string, right: string): boolean {
    if (!left || !right) return false;
    try { return decodeURIComponent(left.split('#')[0]).replace(/^\.\//, '') === decodeURIComponent(right.split('#')[0]).replace(/^\.\//, ''); }
    catch { return false; }
  }
  hold(): () => void {
    if (this.closed) throw new AppError('EPUB_CLOSED', '这本 EPUB 已关闭。');
    this.users++;
    let released = false;
    return (): void => { if (!released) { released = true; this.users--; this.tryCleanup(); } };
  }
  close(): void { this.closed = true; this.tryCleanup(); }
  private tryCleanup(): void {
    if (this.closed && this.users === 0 && !this.cleaned) { this.cleaned = true; this.progress.clear(); this.cleanup(); }
  }
}

// Reader Kit 在书籍目录生成解析资源；每次会话使用独立缓存副本，原始下载文件保持不变。
export class HarmonyReaderKitSource implements EpubSource {
  private directory: string = '';
  private bookDirectory: string = '';
  private recovery: Promise<void> = Promise.resolve();
  initialize(context: common.Context): void {
    if (this.directory) return;
    this.directory = `${context.filesDir}/epub-reader-cache`; this.bookDirectory = `${context.filesDir}/books/`;
    this.recovery = this.recoverSessions();
  }
  async open(local: LocalBookFile): Promise<EpubDocument> {
    let session = '';
    try {
      await this.recovery;
      if (!this.directory || !local.uri.startsWith(this.bookDirectory) || local.uri.slice(this.bookDirectory.length).includes('/') || local.uri.includes('..')) throw new AppError('EPUB_FILE', 'EPUB 不在本地图书目录中。');
      const stat = await fs.stat(local.uri);
      if (!stat.isFile() || stat.size !== local.size) throw new AppError('EPUB_FILE', 'EPUB 文件已丢失或大小变化。');
      const reader = await fs.createRandomAccessFile(local.uri, fs.OpenMode.READ_ONLY);
      let entries: BookZipEntry[];
      try {
        entries = await BookFileValidator.inspectEpub(new EpubValidationReader(reader, stat.size));
        const total = entries.reduce((sum: number, entry) => sum + entry.size, 0);
        if (entries.length > 10000 || entries.some((entry) => entry.size > 32 * 1024 * 1024) || total > 256 * 1024 * 1024) throw new AppError('EPUB_SIZE', 'EPUB 资源过大，暂时无法打开。');
        if (entries.some((entry) => ((entry.externalAttributes >>> 16) & 0xf000) === 0xa000)) throw new AppError('EPUB_FILE', 'EPUB 包含不支持的符号链接资源。');
      } finally { reader.close(); }
      if (!await fs.access(this.directory)) await fs.mkdir(this.directory, true);
      session = `${this.directory}/reader-${util.generateRandomUUID()}`;
      await fs.mkdir(session);
      const path = `${session}/book.epub`;
      await fs.copyFile(local.uri, path);
      if ((await fs.stat(path)).size !== local.size) throw new AppError('EPUB_FILE', 'EPUB 阅读副本未完整保存，请检查存储空间。');
      const parser = await bookParser.getDefaultHandler(path);
      const owned = session;
      return new HarmonyReaderKitDocument(parser, () => { this.removeSession(owned); }, entries);
    } catch (error) {
      if (session) this.removeSession(session);
      if (error instanceof AppError) throw error;
      throw new AppError('EPUB_PARSE', 'EPUB 解析失败，请重新打开；文件和阅读历史已保留。');
    }
  }
  private removeSession(session: string): void {
    const relative = session.slice(this.directory.length + 1);
    if (!this.directory || !session.startsWith(this.directory + '/') || !/^reader-[0-9a-f-]{36}$/i.test(relative)) return;
    try { fs.rmdir(session).catch(() => {}); } catch { /* 清理失败时下次启动重试，不删除原始图书。 */ }
  }
  private async recoverSessions(): Promise<void> {
    try {
      if (!await fs.access(this.directory)) return;
      // 仅在本进程首次初始化时清理上一进程留下的、带本应用前缀的阅读副本。
      for (const name of await fs.listFile(this.directory)) {
        if (/^reader-[0-9a-f-]{36}$/i.test(name)) {
          try { await fs.rmdir(`${this.directory}/${name}`); } catch { /* 单个缓存失败不阻塞阅读。 */ }
        }
      }
    } catch { /* 无缓存目录或暂不可清理时，后续正常打开仍可重试。 */ }
  }
}
