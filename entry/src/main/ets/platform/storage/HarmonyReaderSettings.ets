import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { AppError } from '../../core/error/AppError';
import { ReaderSettingsRepository } from '../../domain/repository/ReaderSettingsRepository';
import { PdfViewMode } from '../../domain/service/PdfReader';
import { PdfClarityMode } from '../../domain/model/PdfClarity';

// 仅保存阅读视图偏好；账号及会话仍由 ASSET 管理。
export class HarmonyReaderSettings implements ReaderSettingsRepository {
  private context: common.Context | undefined;
  private opening: Promise<preferences.Preferences> | undefined;
  private pending: Promise<void> = Promise.resolve();

  initialize(context: common.Context): void { this.context = context.getApplicationContext(); }

  getViewMode(): Promise<PdfViewMode> {
    return this.run(async () => {
      try { return (await (await this.open()).get('pdf_view_mode', PdfViewMode.Pdf)) === PdfViewMode.Book ? PdfViewMode.Book : PdfViewMode.Pdf; }
      catch { throw new AppError('READER_SETTINGS', '无法读取阅读设置，请重试。'); }
    });
  }

  saveViewMode(mode: PdfViewMode): Promise<void> {
    return this.run(async () => {
      if (mode !== PdfViewMode.Pdf && mode !== PdfViewMode.Book) throw new AppError('READER_SETTINGS', '阅读视图设置无效。');
      try {
        const store = await this.open();
        const previous = await store.get('pdf_view_mode', PdfViewMode.Pdf);
        await store.put('pdf_view_mode', mode);
        try { await store.flush(); }
        catch { await store.put('pdf_view_mode', previous); throw new AppError('READER_SETTINGS', '阅读设置保存失败。'); }
      } catch { throw new AppError('READER_SETTINGS', '视图已切换，但设置未能保存，下次打开时可能恢复原视图。'); }
    });
  }

  private open(): Promise<preferences.Preferences> {
    if (!this.context) return Promise.reject(new AppError('READER_SETTINGS', '阅读设置尚未就绪。'));
    if (!this.opening) {
      this.opening = preferences.getPreferences(this.context, { name: 'reader_settings' }).catch(() => {
        this.opening = undefined;
        throw new AppError('READER_SETTINGS', '无法打开阅读设置。');
      });
    }
    return this.opening;
  }
  getPdfToolbarVisible(): Promise<boolean> {
    return this.run(async () => (await (await this.open()).get('pdf_show_toolbar', false)) === true);
  }
  savePdfToolbarVisible(visible: boolean): Promise<void> {
    return this.run(async () => {
      const store = await this.open(), previous = await store.get('pdf_show_toolbar', false);
      await store.put('pdf_show_toolbar', visible);
      try { await store.flush(); }
      catch { await store.put('pdf_show_toolbar', previous); throw new AppError('READER_SETTINGS', '底部工具栏设置保存失败。'); }
    });
  }
  getEpubFontSize(): Promise<number> {
    return this.run(async () => {
      const value = await (await this.open()).get('epub_font_size', 20);
      return typeof value === 'number' && Number.isInteger(value) && value >= 16 && value <= 32 ? value : 20;
    });
  }
  getPdfClarity(): Promise<PdfClarityMode> {
    return this.run(async () => {
      const mode = await (await this.open()).get('pdf_clarity', PdfClarityMode.Off);
      return mode === PdfClarityMode.Light ? PdfClarityMode.Light : mode === PdfClarityMode.Standard ? PdfClarityMode.Standard : PdfClarityMode.Off;
    });
  }
  savePdfClarity(mode: PdfClarityMode): Promise<void> {
    return this.run(async () => {
      if (mode !== PdfClarityMode.Off && mode !== PdfClarityMode.Light && mode !== PdfClarityMode.Standard) throw new AppError('READER_SETTINGS', '清晰度设置无效。');
      const store = await this.open(), previous = await store.get('pdf_clarity', PdfClarityMode.Off);
      await store.put('pdf_clarity', mode);
      try { await store.flush(); }
      catch { await store.put('pdf_clarity', previous); throw new AppError('READER_SETTINGS', '清晰度设置保存失败。'); }
    });
  }
  saveEpubFontSize(size: number): Promise<void> {
    return this.run(async () => {
      if (!Number.isInteger(size) || size < 16 || size > 32) throw new AppError('READER_SETTINGS', 'EPUB 字号无效。');
      const store = await this.open(), previous = await store.get('epub_font_size', 20);
      await store.put('epub_font_size', size);
      try { await store.flush(); }
      catch { await store.put('epub_font_size', previous); throw new AppError('READER_SETTINGS', 'EPUB 字号保存失败。'); }
    });
  }
  getEpubPageButtons(): Promise<boolean> {
    return this.run(async () => (await (await this.open()).get('epub_show_page_buttons', false)) === true);
  }
  saveEpubPageButtons(visible: boolean): Promise<void> {
    return this.run(async () => {
      const store = await this.open(), previous = await store.get('epub_show_page_buttons', false);
      await store.put('epub_show_page_buttons', visible);
      try { await store.flush(); }
      catch { await store.put('epub_show_page_buttons', previous); throw new AppError('READER_SETTINGS', '翻页按钮设置保存失败。'); }
    });
  }
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => {}, () => {});
    return result;
  }
}
