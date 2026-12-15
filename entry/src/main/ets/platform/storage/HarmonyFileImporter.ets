import { picker, fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { AppError } from '../../core/error/AppError';
import { Book, BookFormat } from '../../domain/model/Book';
import { FileImporter } from '../../domain/service/FileImporter';
import { BookFileStore, PendingBookFile } from '../../domain/service/BookFileStore';
import { readImportedMetadata } from './HarmonyImportMetadata';

export class HarmonyFileImporter implements FileImporter {
  private context: common.UIAbilityContext | undefined;
  private readonly files: BookFileStore;
  constructor(files: BookFileStore) { this.files = files; }
  initialize(context: common.UIAbilityContext): void { this.context = context; }

  async importBook(onProgress?: (progress: number) => void): Promise<Book | undefined> {
    if (!this.context) throw new AppError('IMPORT_UNAVAILABLE', '文件选择器尚未就绪，请重新打开应用。');
    let input: fs.File | undefined;
    let pending: PendingBookFile | undefined;
    try {
      const selection = new picker.DocumentSelectOptions();
      selection.fileSuffixFilters = ['图书 (.pdf, .epub)|.pdf,.epub']; selection.maxSelectNumber = 1;
      const uris = await new picker.DocumentViewPicker(this.context).select(selection);
      if (!uris.length) return undefined;
      input = await fs.open(uris[0], fs.OpenMode.READ_ONLY);
      const size = (await fs.stat(input.fd)).size;
      if (!Number.isSafeInteger(size) || size <= 0 || size > 1024 * 1024 * 1024) {
        throw new AppError('IMPORT_SIZE', '请选择非空且不超过 1 GiB 的 PDF 或 EPUB 文件。');
      }
      let name = '';
      try { name = new fileUri.FileUri(uris[0]).name; } catch { /* 文件名不可用时仍可依据内容导入。 */ }
      pending = await this.files.create();
      const hash = cryptoFramework.createMd('SHA256');
      let received = 0, lastReport = 0;
      while (received < size) {
        const buffer = new ArrayBuffer(Math.min(256 * 1024, size - received));
        const count = await fs.read(input.fd, buffer);
        if (!Number.isInteger(count) || count <= 0 || count > buffer.byteLength) throw new AppError('IMPORT_READ', '文件读取不完整，请重新选择。');
        const chunk = count === buffer.byteLength ? buffer : buffer.slice(0, count);
        pending.write(chunk);
        await hash.update({ data: new Uint8Array(chunk) });
        received += count;
        const now = Date.now();
        if (now - lastReport >= 100 || received === size) { onProgress?.(received / size); lastReport = now; }
      }
      if ((await fs.stat(input.fd)).size !== size || await fs.read(input.fd, new ArrayBuffer(1)) !== 0) {
        throw new AppError('IMPORT_CHANGED', '导入过程中原文件发生变化，请重新选择。');
      }
      const digest = (await hash.digest()).data;
      if (digest.length !== 32) throw new AppError('IMPORT_HASH', '无法确认文件内容，请重新导入。');
      const id = 'local:sha256:' + Array.from(digest).map((value: number) => value.toString(16).padStart(2, '0')).join('');
      const file = await pending.complete(BookFormat.Unknown);
      const metadata = await readImportedMetadata(file);
      const title = (metadata.title.trim() || name.replace(/\.(?:pdf|epub)$/i, '').trim() || '本地图书').slice(0, 512);
      const book = new Book(id, title, metadata.author.slice(0, 512), file.format === 'PDF' ? BookFormat.PDF : BookFormat.EPUB,
        '', file.uri, false, '', metadata.aspectRatio, '#E8EEE7', file, undefined, metadata.cover);
      pending = undefined; // 文件归调用方登记；在此之前的任何异常均清理本次副本。
      return book;
    } catch (error) {
      if (pending) {
        try { await pending.abort(); } catch { /* 下次启动依据数据库清理，仅处理受管文件。 */ }
      }
      if (error instanceof AppError) throw error;
      throw new AppError('IMPORT_FAILED', '导入失败，请确认文件可读取及存储空间充足后重试。');
    } finally {
      if (input) { try { await fs.close(input); } catch { /* 不覆盖导入结果。 */ } }
    }
  }
}
