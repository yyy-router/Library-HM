import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { AppError } from '../../core/error/AppError';
import { ReaderSettingsRepository } from '../../domain/repository/ReaderSettingsRepository';
import { PdfViewMode } from '../../domain/service/PdfReader';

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
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => {}, () => {});
    return result;
  }
}
