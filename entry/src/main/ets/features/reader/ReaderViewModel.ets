import { Book, BookFormat } from '../../domain/model/Book';
import { ReadingRecord } from '../../domain/model/ReadingRecord';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { BookFileStore } from '../../domain/service/BookFileStore';
import { LocalBookFile } from '../../domain/model/LocalBookFile';

@Observed
export class ReaderViewModel {
  book: Book = new Book('placeholder', '阅读器', '', BookFormat.EPUB, '');
  progress: number = 0;
  busy: boolean = false;
  message: string = '';
  invalidLocalFile: LocalBookFile | undefined = undefined;
  private readonly repository: BookshelfRepository;
  private readonly files: BookFileStore | undefined;
  private version: number = 0;

  constructor(repository: BookshelfRepository, files?: BookFileStore) {
    this.repository = repository;
    this.files = files;
  }

  async open(book: Book): Promise<boolean> {
    const version = ++this.version;
    this.book = book;
    this.progress = 0;
    this.message = '';
    this.invalidLocalFile = undefined;
    this.busy = false;
    if (!book.hasLocalFile()) {
      this.message = '这本书尚无本地文件，请先在书架下载，或导入本地文件。';
      return false;
    }
    this.busy = true;
    try {
      if (this.files && !(await this.files.verify(book.localFile!))) {
        if (version === this.version) {
          this.invalidLocalFile = book.localFile;
          this.message = '本地文件已丢失或大小变化，请在书架重新下载。';
        }
        return false;
      }
      if (version !== this.version) return false;
      const record = await this.repository.getReadingRecord(book.id);
      if (version !== this.version) return false;
      this.progress = record ? record.progress : 0;
    } catch {
      if (version === this.version) this.message = '无法读取本地文件或阅读记录，请返回书架重试。';
      return false;
    } finally {
      if (version === this.version) this.busy = false;
    }
    return true;
  }

  async saveProgress(): Promise<void> {
    if (this.busy) return;
    if (!this.book.hasLocalFile()) {
      this.message = '尚无本地文件，不能记录阅读进度。';
      return;
    }
    this.busy = true;
    try {
      const locator = `demo:${Math.round(this.progress * 100)}`;
      await this.repository.saveReadingRecord(new ReadingRecord(this.book, this.progress, locator, Date.now()));
      this.message = '演示进度已记录，返回书架可查看阅读历史。';
    } catch {
      this.message = '记录演示进度失败。';
    } finally {
      this.busy = false;
    }
  }
}
