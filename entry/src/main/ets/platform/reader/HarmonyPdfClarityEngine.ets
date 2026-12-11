import { pdfService } from '@kit.PDFKit';
import { image } from '@kit.ImageKit';
import { PdfClarityMode, PdfClaritySize } from '../../domain/model/PdfClarity';
import nativeClarity from 'libpdf_clarity.so';
import { PdfClarityCommand, PdfClarityReply } from './PdfClarityProtocol';
import { HarmonyPdfClarityTrace as Trace } from './HarmonyPdfClarityTrace';
import { verifyNativeClarity } from './HarmonyPdfClarityValidation';

// 仅在专用 Worker 中使用。串行复用当前文档，不在 UI 线程解析或运算。
export class HarmonyPdfClarityEngine {
  private document: pdfService.PdfDocument | undefined;
  private owner: number = 0;
  private path: string = '';
  release(owner: number): void { if (this.owner === owner) this.close(); }
  private close(): void {
    const document = this.document;
    this.document = undefined; this.path = ''; this.owner = 0;
    try { document?.releaseDocument(); } catch { /* 不输出文件路径。 */ }
  }
  private open(command: PdfClarityCommand): pdfService.PdfDocument {
    if (this.document && this.owner === command.owner && this.path === command.path) return this.document;
    this.close();
    const document = new pdfService.PdfDocument();
    try {
      if (document.loadDocument(command.path, '') !== pdfService.ParseResult.PARSE_SUCCESS) throw new Error('PDF parse failed');
      this.document = document; this.owner = command.owner; this.path = command.path;
      return document;
    } catch {
      try { document.releaseDocument(); } catch { /* 解析失败也释放独立文档。 */ }
      throw new Error('PDF parse failed');
    }
  }
  async render(command: PdfClarityCommand): Promise<PdfClarityReply> {
    const state = new Int32Array(command.signal), cancelled = (): boolean => Atomics.load(state, 0) !== 0;
    let original: image.PixelMap | undefined, processed: image.PixelMap | undefined;
    let page: pdfService.PdfPage | undefined;
    const start = Trace.now();
    let reply: PdfClarityReply | undefined;
    let outcome: number = 0;
    try {
      if (cancelled()) return { id: command.id, ok: false, code: 'CANCELLED' };
      if (command.mode !== PdfClarityMode.Light && command.mode !== PdfClarityMode.Standard) throw new Error('Invalid mode');
      const checks = verifyNativeClarity(), parsing = Trace.now();
      if (checks > 0) Trace.job(command.id, 'simd-check', parsing - start, checks);
      const reused = this.document !== undefined && this.owner === command.owner && this.path === command.path;
      const document = this.open(command), loaded = Trace.now();
      Trace.job(command.id, 'parse', loaded - parsing, reused ? 1 : 0);
      if (cancelled()) return { id: command.id, ok: false, code: 'CANCELLED' };
      if (!Number.isSafeInteger(command.pageIndex) || command.pageIndex < 0 || command.pageIndex >= document.getPageCount()) throw new Error('Invalid page');
      page = document.getPage(command.pageIndex);
      const pageWidth = page.getWidth(), pageHeight = page.getHeight();
      const size = new PdfClaritySize(pageWidth, pageHeight, command.width, command.height), matrix = new pdfService.PdfMatrix();
      matrix.x = 0; matrix.y = 0; matrix.width = size.width; matrix.height = size.height; matrix.rotate = 0;
      original = page.getAreaPixelMap(matrix, size.width, size.height, false, true);
      const rastered = Trace.now();
      Trace.job(command.id, 'raster', rastered - loaded, size.width, size.height);
      const info = await original.getImageInfo();
      if (cancelled()) return { id: command.id, ok: false, code: 'CANCELLED' };
      if (info.size.width !== size.width || info.size.height !== size.height ||
        (info.pixelFormat !== image.PixelMapFormat.RGBA_8888 && info.pixelFormat !== image.PixelMapFormat.BGRA_8888)) throw new Error('Unsupported pixels');
      const buffer = new ArrayBuffer(size.width * size.height * 4);
      await original.readPixels({ pixels: buffer, offset: 0, stride: size.width * 4,
        region: { x: 0, y: 0, size: { width: size.width, height: size.height } } });
      const read = Trace.now(), pixels = new Uint8Array(buffer);
      Trace.job(command.id, 'read', read - rastered);
      if (info.alphaType === image.AlphaType.OPAQUE) {
        for (let index = 3; index < pixels.length; index += 4) pixels[index] = 255;
      }
      const alpha = Trace.now();
      Trace.job(command.id, 'alpha', alpha - read);
      const enhanced = nativeClarity.enhance(buffer, size.width, size.height,
        command.mode === PdfClarityMode.Standard ? 2 : 1, state, true);
      const filtered = Trace.now();
      Trace.job(command.id, 'contrast', enhanced.contrastMs);
      Trace.job(command.id, 'sharpen', enhanced.sharpenMs, command.mode === PdfClarityMode.Standard ? 3 : 2, enhanced.simd ? 1 : 0);
      Trace.job(command.id, 'native', filtered - alpha, enhanced.simd ? 1 : 0);
      processed = await image.createPixelMap(buffer, { size: { width: size.width, height: size.height },
        srcPixelFormat: info.pixelFormat, pixelFormat: info.pixelFormat, alphaType: info.alphaType, editable: false });
      if (cancelled()) return { id: command.id, ok: false, code: 'CANCELLED' };
      const bytes = processed.getPixelBytesNumber();
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 16 * 1024 * 1024) throw new Error('Unsupported bitmap size');
      processed.setTransferDetached(true);
      Trace.job(command.id, 'bitmap', Trace.now() - filtered);
      reply = { id: command.id, ok: true, code: '', bitmap: processed, pageWidth: pageWidth, pageHeight: pageHeight,
        pixelWidth: size.width, pixelHeight: size.height, byteLength: bytes };
      processed = undefined;
      outcome = 1;
      return reply;
    } catch {
      return { id: command.id, ok: false, code: cancelled() ? 'CANCELLED' : 'FAILED' };
    } finally {
      const cleanup = Trace.now();
      try { await processed?.release(); } catch { /* 未交付的结果由本线程清理。 */ }
      try { await original?.release(); } catch { /* 清理结束后才回复主线程。 */ }
      try { page?.release(); } catch { /* 页面独立清理，保留文档供下一页复用。 */ }
      const finished = Trace.now();
      if (reply) reply.workerMs = finished - start;
      Trace.job(command.id, 'cleanup', finished - cleanup);
      Trace.job(command.id, 'worker-total', finished - start, cancelled() ? -1 : outcome);
    }
  }
}
