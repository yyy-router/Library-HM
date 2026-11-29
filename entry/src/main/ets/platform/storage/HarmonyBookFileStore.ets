import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { AppError } from '../../core/error/AppError';
import { BookFormat } from '../../domain/model/Book';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { BookFileStore, DownloadSignal, PendingBookFile } from '../../domain/service/BookFileStore';
import { BookFileReader, BookFileValidator } from '../../data/local/BookFileValidator';

class HarmonyBookReader implements BookFileReader {
  readonly size: number;
  private readonly file: fs.RandomAccessFile;
  constructor(file: fs.RandomAccessFile, size: number) { this.file = file; this.size = size; }
  async read(offset: number, length: number): Promise<Uint8Array> {
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || length > 65557 || offset + length > this.size) {
      throw new AppError('INVALID_BOOK_FILE', '图书文件结构无效。');
    }
    const result = new Uint8Array(length);
    let position = 0;
    while (position < length) {
      const buffer = new ArrayBuffer(length - position);
      let count: number;
      try { this.file.setFilePointer(offset + position); count = await this.file.read(buffer); }
      catch { throw new AppError('INVALID_BOOK_FILE', '无法检查下载文件的结构。'); }
      if (!Number.isInteger(count) || count <= 0 || count > buffer.byteLength) throw new AppError('INVALID_BOOK_FILE', '图书文件被截断。');
      result.set(new Uint8Array(buffer, 0, count), position);
      position += count;
    }
    return result;
  }
}

class HarmonyPendingBookFile implements PendingBookFile {
  private readonly store: HarmonyBookFileStore;
  private readonly path: string;
  private readonly file: fs.File;
  private closed: boolean = false;
  private written: number = 0;
  private published: string = '';
  constructor(store: HarmonyBookFileStore, path: string, file: fs.File) { this.store = store; this.path = path; this.file = file; }

  write(chunk: ArrayBuffer): void {
    if (this.closed) throw new AppError('FILE_WRITE', '临时文件已关闭。');
    try {
      let position = 0;
      while (position < chunk.byteLength) {
        const bytes = position === 0 ? chunk : chunk.slice(position);
        const count = fs.writeSync(this.file.fd, bytes);
        if (!Number.isInteger(count) || count <= 0 || count > bytes.byteLength) throw new Error('Incomplete write');
        position += count;
        this.written += count;
      }
    } catch { throw new AppError('FILE_WRITE', '无法保存图书，请检查可用空间后重试。'); }
  }

  async complete(expected: BookFormat, signal?: DownloadSignal): Promise<LocalBookFile> {
    if (signal?.cancelled) throw new AppError('HTTP_CANCELLED', '下载已取消。');
    if (this.closed || this.written <= 0) throw new AppError('INVALID_BOOK_FILE', '下载未生成非空的图书文件。');
    try {
      await fs.fsync(this.file.fd);
      await fs.close(this.file);
      this.closed = true;
      const stat = await fs.stat(this.path);
      if (!stat.isFile() || stat.size !== this.written) throw new AppError('INVALID_BOOK_FILE', '下载文件大小不一致。');
      const reader = await fs.createRandomAccessFile(this.path, fs.OpenMode.READ_ONLY);
      let format: BookFormat;
      try { format = await BookFileValidator.validate(new HarmonyBookReader(reader, stat.size), expected, signal); }
      finally { reader.close(); }
      if (signal?.cancelled) throw new AppError('HTTP_CANCELLED', '下载已取消。');
      const finalPath = this.path.replace(/\.part$/, format === BookFormat.PDF ? '.pdf' : '.epub');
      if (await fs.access(finalPath)) throw new AppError('FILE_WRITE', '本地文件名冲突，请重新下载。');
      await fs.rename(this.path, finalPath);
      this.published = finalPath;
      this.store.track(this.path, finalPath);
      const saved = await fs.stat(finalPath);
      if (!saved.isFile() || saved.size !== this.written) throw new AppError('FILE_WRITE', '无法确认图书文件已保存。');
      return new LocalBookFile(finalPath, saved.size, format);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('FILE_WRITE', '图书保存或检查失败，请检查可用空间后重试。');
    }
  }

  async abort(): Promise<void> {
    if (!this.closed) {
      try { await fs.close(this.file); } catch { /* 启动恢复会重试清理受管临时文件。 */ }
      this.closed = true;
    }
    try {
      await this.store.removeOwned(this.path);
      if (this.published) await this.store.removeOwned(this.published);
    } finally { this.store.track(this.path, ''); this.store.track(this.published, ''); }
  }
}

export class HarmonyBookFileStore implements BookFileStore {
  private directory: string = '';
  private recovered: boolean = false;
  private readonly active: Set<string> = new Set<string>();

  initialize(context: common.Context): void { this.directory = `${context.filesDir}/books`; }

  private async ensureDirectory(): Promise<void> {
    if (!this.directory) throw new AppError('FILE_STORAGE', '本地文件服务尚未初始化。');
    try {
      if (!(await fs.access(this.directory))) await fs.mkdir(this.directory, true);
      if (!(await fs.stat(this.directory)).isDirectory()) throw new Error('Invalid directory');
    } catch { throw new AppError('FILE_STORAGE', '无法访问本地图书目录。'); }
  }

  async create(): Promise<PendingBookFile> {
    await this.ensureDirectory();
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const stem = `${this.directory}/book-${util.generateRandomUUID()}`;
        if (await fs.access(`${stem}.part`) || await fs.access(`${stem}.pdf`) || await fs.access(`${stem}.epub`)) continue;
        const file = await fs.open(`${stem}.part`, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
        this.active.add(`${stem}.part`);
        return new HarmonyPendingBookFile(this, `${stem}.part`, file);
      }
    } catch { throw new AppError('FILE_STORAGE', '无法创建下载文件，请检查可用空间。'); }
    throw new AppError('FILE_STORAGE', '无法分配本地图书文件名。');
  }

  async verify(file: LocalBookFile): Promise<boolean> {
    if (!file.isValid() || !this.owns(file.uri) || file.uri.endsWith('.part')) return false;
    try { const stat = await fs.stat(file.uri); return stat.isFile() && stat.size > 0 && stat.size === file.size; }
    catch { return false; }
  }

  async discard(file: LocalBookFile): Promise<void> { await this.removeOwned(file.uri); }
  release(file: LocalBookFile): void { this.active.delete(file.uri); }

  async recover(referenced: LocalBookFile[]): Promise<void> {
    if (this.recovered) return;
    await this.ensureDirectory();
    const retained = new Set<string>(referenced.map((file: LocalBookFile) => file.uri));
    let names: string[];
    try { names = await fs.listFile(this.directory); }
    catch { throw new AppError('FILE_STORAGE', '无法读取图书目录，请重试。'); }
    for (const name of names) {
      const candidate = `${this.directory}/${name}`;
      if (this.owns(candidate) && !this.active.has(candidate) && (name.endsWith('.part') || !retained.has(candidate))) {
        await this.removeOwned(candidate);
      }
    }
    this.recovered = true;
  }

  track(oldPath: string, newPath: string): void { this.active.delete(oldPath); if (newPath) this.active.add(newPath); }
  private owns(path: string): boolean {
    return this.directory.length > 0 && path.startsWith(`${this.directory}/`) &&
      /^book-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(?:part|pdf|epub)$/i.test(path.slice(this.directory.length + 1));
  }
  async removeOwned(path: string): Promise<void> {
    if (!this.owns(path)) throw new AppError('FILE_STORAGE', '拒绝清理图书目录之外的文件。');
    try { if (await fs.access(path)) await fs.unlink(path); }
    catch { throw new AppError('FILE_CLEANUP', '临时文件未能清理，将在后续启动时重试。'); }
  }
}
