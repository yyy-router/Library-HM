import { ReaderSettingsRepository } from '../../domain/repository/ReaderSettingsRepository';
import { PdfViewMode } from '../../domain/service/PdfReader';

export class MemoryReaderSettings implements ReaderSettingsRepository {
  private mode: PdfViewMode = PdfViewMode.Pdf;
  async getViewMode(): Promise<PdfViewMode> { return this.mode; }
  async saveViewMode(mode: PdfViewMode): Promise<void> { this.mode = mode; }
}
