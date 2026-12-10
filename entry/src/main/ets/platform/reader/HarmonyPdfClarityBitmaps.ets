import { image } from '@kit.ImageKit';
import { PdfClarityImage } from '../../domain/model/PdfClarity';
import { PdfClarityReply } from './PdfClarityProtocol';

class BitmapEntry {
  readonly bitmap: image.PixelMap;
  readonly traceId: number;
  references: number = 1;
  constructor(bitmap: image.PixelMap, traceId: number) { this.bitmap = bitmap; this.traceId = traceId; }
}
export class HarmonyPdfClarityBitmaps {
  private readonly entries: Map<string, BitmapEntry> = new Map<string, BitmapEntry>();
  private sequence: number = 0;
  add(reply: PdfClarityReply): PdfClarityImage {
    if (!reply.bitmap || !Number.isFinite(reply.pageWidth) || !Number.isFinite(reply.pageHeight) || reply.pageWidth! <= 0 || reply.pageHeight! <= 0 ||
      !Number.isSafeInteger(reply.pixelWidth) || !Number.isSafeInteger(reply.pixelHeight) || reply.pixelWidth! <= 0 || reply.pixelHeight! <= 0 ||
      reply.pixelWidth! > 3072 || reply.pixelHeight! > 3072 || reply.pixelWidth! * reply.pixelHeight! > 3 * 1024 * 1024 ||
      !Number.isSafeInteger(reply.byteLength) || reply.byteLength! < reply.pixelWidth! * reply.pixelHeight! * 4 ||
      reply.byteLength! > 16 * 1024 * 1024) throw new Error('Invalid bitmap reply');
    const source = `bitmap:${++this.sequence}`;
    this.entries.set(source, new BitmapEntry(reply.bitmap, reply.id));
    return new PdfClarityImage(source, reply.pageWidth!, reply.pageHeight!, reply.pixelWidth!, reply.pixelHeight!, reply.byteLength!);
  }
  get(frame: PdfClarityImage): image.PixelMap | undefined { return this.entries.get(frame.source)?.bitmap; }
  traceId(frame: PdfClarityImage): number { return this.entries.get(frame.source)?.traceId ?? 0; }
  retain(frame: PdfClarityImage): void {
    const entry = this.entries.get(frame.source);
    if (!entry) throw new Error('Enhanced bitmap unavailable');
    entry.references++;
  }
  release(frame: PdfClarityImage): void {
    const entry = this.entries.get(frame.source);
    if (!entry || --entry.references > 0) return;
    this.entries.delete(frame.source);
    try { entry.bitmap.release().catch(() => {}); } catch { /* 不抛出组件销毁回调。 */ }
  }
  get count(): number { return this.entries.size; }
}
export const pdfClarityBitmaps = new HarmonyPdfClarityBitmaps();
