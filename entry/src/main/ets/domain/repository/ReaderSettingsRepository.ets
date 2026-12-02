import { PdfViewMode } from '../service/PdfReader';

export interface ReaderSettingsRepository {
  getViewMode(): Promise<PdfViewMode>;
  saveViewMode(mode: PdfViewMode): Promise<void>;
}
