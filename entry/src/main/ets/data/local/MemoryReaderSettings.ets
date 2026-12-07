import { ReaderSettingsRepository } from '../../domain/repository/ReaderSettingsRepository';
import { PdfViewMode } from '../../domain/service/PdfReader';

export class MemoryReaderSettings implements ReaderSettingsRepository {
  private mode: PdfViewMode = PdfViewMode.Pdf;
  private pdfToolbarVisible: boolean = false;
  private epubFontSize: number = 20;
  private epubPageButtons: boolean = false;
  async getViewMode(): Promise<PdfViewMode> { return this.mode; }
  async saveViewMode(mode: PdfViewMode): Promise<void> { this.mode = mode; }
  async getPdfToolbarVisible(): Promise<boolean> { return this.pdfToolbarVisible; }
  async savePdfToolbarVisible(visible: boolean): Promise<void> { this.pdfToolbarVisible = visible; }
  async getEpubFontSize(): Promise<number> { return this.epubFontSize; }
  async getEpubPageButtons(): Promise<boolean> { return this.epubPageButtons; }
  async saveEpubPageButtons(visible: boolean): Promise<void> { this.epubPageButtons = visible; }
  async saveEpubFontSize(size: number): Promise<void> {
    if (!Number.isInteger(size) || size < 16 || size > 32) throw new Error('Invalid EPUB font size');
    this.epubFontSize = size;
  }
}
