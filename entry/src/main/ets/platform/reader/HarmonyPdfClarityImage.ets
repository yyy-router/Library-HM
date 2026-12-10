import { image } from '@kit.ImageKit';
import { PdfClarityImage } from '../../domain/model/PdfClarity';
import { pdfClarityBitmaps } from './HarmonyPdfClarityBitmaps';
import { HarmonyPdfClarityTrace as Trace } from './HarmonyPdfClarityTrace';

@Component
export struct HarmonyPdfClarityImage {
  frame: PdfClarityImage = new PdfClarityImage('', 1, 1);
  @Prop darkMode: boolean = false;
  onFailure: () => void = () => {};
  onReady: () => void = () => {};
  @State private bitmap: image.PixelMap | undefined = undefined;
  private retained: boolean = false;
  private imageStarted: number = 0;
  private ready: boolean = false;
  aboutToAppear(): void {
    this.imageStarted = Trace.now(); this.ready = false;
    try { pdfClarityBitmaps.retain(this.frame); this.retained = true; this.bitmap = pdfClarityBitmaps.get(this.frame); }
    catch { this.onFailure(); }
  }
  aboutToDisappear(): void {
    this.bitmap = undefined;
    if (this.retained) { this.retained = false; pdfClarityBitmaps.release(this.frame); }
  }
  private imageReady(status: number | undefined): void {
    if (status !== 1 || !this.retained || this.ready) return;
    this.ready = true;
    Trace.job(pdfClarityBitmaps.traceId(this.frame), 'image-ready', Trace.now() - this.imageStarted);
    this.onReady();
  }
  build() {
    Image(this.bitmap).width('100%').height('100%').objectFit(ImageFit.Fill)
      .renderGroup(true).invert(this.darkMode ? 0.9 : 0).hueRotate(this.darkMode ? 180 : 0)
      .draggable(false).hitTestBehavior(HitTestMode.None)
      .onComplete((event) => this.imageReady(event?.loadingStatus)).onError(() => this.onFailure())
  }
}
