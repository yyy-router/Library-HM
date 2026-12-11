import { image } from '@kit.ImageKit';
import { PdfClarityMode } from '../../domain/model/PdfClarity';

export interface PdfClarityCommand {
  id: number;
  owner: number;
  kind: string;
  path: string;
  pageIndex: number;
  width: number;
  height: number;
  mode: PdfClarityMode;
  signal: SharedArrayBuffer;
}
export interface PdfClarityReply {
  id: number;
  ok: boolean;
  code: string;
  bitmap?: image.PixelMap;
  pageWidth?: number;
  pageHeight?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  byteLength?: number;
  workerMs?: number;
}
