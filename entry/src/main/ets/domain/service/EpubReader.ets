import { LocalBookFile } from '../model/LocalBookFile';
import { EpubReadingPosition } from '../model/EpubReadingPosition';

export class EpubChapter {
  readonly path: string;
  readonly title: string;
  readonly size: number;
  constructor(path: string, title: string, size: number) { this.path = path; this.title = title; this.size = size; }
}
export class EpubTocItem {
  readonly title: string;
  readonly path: string;
  readonly domPos: string;
  readonly depth: number;
  constructor(title: string, path: string, domPos: string, depth: number) { this.title = title; this.path = path; this.domPos = domPos; this.depth = depth; }
}
export interface EpubDocument {
  readonly title: string;
  readonly chapters: EpubChapter[];
  readonly toc: EpubTocItem[];
  close(): void;
}
export interface EpubSource { open(file: LocalBookFile): Promise<EpubDocument>; }
export interface EpubReader {
  initialize(): Promise<void>;
  open(document: EpubDocument, position: EpubReadingPosition, fontSize: number,
    onPosition: (position: EpubReadingPosition) => void): Promise<EpubReadingPosition>;
  goTo(position: EpubReadingPosition): Promise<EpubReadingPosition | undefined>;
  turnPage(next: boolean): void;
  capture(): Promise<EpubReadingPosition | undefined>;
  setFontSize(size: number): Promise<EpubReadingPosition | undefined>;
  close(): void;
}
