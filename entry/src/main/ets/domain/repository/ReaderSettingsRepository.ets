import { PdfViewMode } from '../service/PdfReader';

export interface ReaderSettingsRepository {
  getViewMode(): Promise<PdfViewMode>;
  saveViewMode(mode: PdfViewMode): Promise<void>;
  getEpubFontSize?(): Promise<number>;
  saveEpubFontSize?(size: number): Promise<void>;
  getEpubPageButtons?(): Promise<boolean>;
  saveEpubPageButtons?(visible: boolean): Promise<void>;
}
