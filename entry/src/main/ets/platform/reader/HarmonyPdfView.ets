import { PdfView, pdfService } from '@kit.PDFKit';
import { PdfReader, PdfViewMode } from '../../domain/service/PdfReader';
import { HarmonyPdfReader } from './HarmonyPdfReader';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';
import { PdfEdgeGesture } from '../../domain/model/PdfEdgeGesture';
import { PdfClarityMode, PdfClarityViewport } from '../../domain/model/PdfClarity';
import { HarmonyPdfClarityLayer } from './HarmonyPdfClarityLayer';

@Component
export struct HarmonyPdfView {
  @StorageProp('appDarkMode') private darkMode: boolean = false;
  onReady: (reader: PdfReader) => void = () => {};
  onRelease: (reader: PdfReader) => void = () => {};
  onTurn: (direction: number) => void = () => {};
  onAnimating: (active: boolean) => void = () => {};
  @Prop @Watch('modeChanged') viewMode: PdfViewMode = PdfViewMode.Pdf;
  @Prop @Watch('modeChanged') columns: number = 1;
  @Prop @Watch('clarityChanged') clarity: PdfClarityMode = PdfClarityMode.Off;
  @Prop pageIndex: number = 0;
  @Prop pageCount: number = 0;
  fileUri: string = '';
  @State private clarityViewport: PdfClarityViewport = new PdfClarityViewport();
  @State private claritySuspended: boolean = false;
  @State private turnOffset: number = 0;
  @State private turnAngle: number = 0;
  @State private turnOpacity: number = 1;
  private readonly reader: HarmonyPdfReader = new HarmonyPdfReader();
  private attached: boolean = false;
  private transitionVersion: number = 0;
  @State private phase: number = 0;
  private readonly edgeGesture: PdfEdgeGesture = new PdfEdgeGesture();
  private settleTimer: number = -1;
  private panPixelsPerVp: number = 1;
  private panIntercepted: boolean = false;
  private panRecognizer: GestureRecognizer | undefined;
  private touchCount: number = 0;

  aboutToAppear(): void {
    this.reader.bindViewport((viewport: PdfClarityViewport) => {
      if (this.clarity !== PdfClarityMode.Off && this.viewMode === PdfViewMode.Book) this.clarityViewport = viewport;
    });
    this.reader.bindPageTransition((direction: number, commit: () => void) => this.animateTurn(direction, commit),
      () => this.presentPage());
  }
  private clearTimer(): void { if (this.settleTimer >= 0) clearTimeout(this.settleTimer); this.settleTimer = -1; }
  private modeChanged(): void {
    this.panIntercepted = false;
    this.reader.cancelPan();
    this.edgeGesture.cancelTouch();
    this.transitionVersion++; this.phase = 0; this.clearTimer();
    this.turnOffset = 0; this.turnAngle = 0; this.turnOpacity = 1; this.onAnimating(false);
    this.clarityChanged();
  }
  private clarityChanged(): void { this.clarityViewport = this.reader.clarityViewport(); }
  private animateTurn(direction: number, commit: () => void): void {
    if (this.viewMode !== PdfViewMode.Book) { commit(); return; }
    const version = ++this.transitionVersion;
    this.clearTimer(); this.phase = 1; this.onAnimating(true);
    // 先移出旧页，在不可见时提交跳页，再等待组件回调后移入新页。
    this.getUIContext().animateTo({ duration: 140, curve: Curve.EaseIn, onFinish: () => {
      if (version !== this.transitionVersion) return;
      this.phase = 2;
      this.turnOffset = direction * 44; this.turnAngle = direction * -4; this.turnOpacity = 0;
      commit();
      if (this.phase === 2) this.settleTimer = setTimeout(() => this.presentPage(), 150);
    } }, () => {
      this.turnOffset = -direction * 44; this.turnAngle = direction * 4; this.turnOpacity = 0;
    });
  }
  private presentPage(): void {
    if (this.phase !== 2) return;
    const version = this.transitionVersion;
    this.phase = 3; this.clearTimer();
    this.settleTimer = setTimeout(() => {
      if (version !== this.transitionVersion) return;
      this.settleTimer = -1;
      this.getUIContext().animateTo({ duration: 240, curve: Curve.EaseOut, onFinish: () => {
        if (version === this.transitionVersion) { this.phase = 0; this.onAnimating(false); }
      } }, () => { this.turnOffset = 0; this.turnAngle = 0; this.turnOpacity = 1; });
    }, 32);
  }

  aboutToDisappear(): void {
    this.edgeGesture.cancelTouch();
    this.transitionVersion++; this.clearTimer(); this.onAnimating(false);
    if (this.attached) this.onRelease(this.reader);
    this.reader.close();
  }

  private observeTouch(event: TouchEvent): void {
    this.claritySuspended = event.type !== TouchType.Up && event.type !== TouchType.Cancel;
    this.touchCount = event.touches.length;
    if (event.type === TouchType.Down && event.touches.length === 1) this.panRecognizer?.setEnabled(true);
    if (event.touches.length > 1) {
      this.panRecognizer?.setEnabled(false); this.cancelGesture();
    }
  }

  private cancelGesture(): void {
    this.panIntercepted = false; this.reader.cancelPan(); this.edgeGesture.cancelTouch();
  }
  private startPan(event: GestureEvent): void {
    if (this.viewMode !== PdfViewMode.Book || this.phase !== 0 || this.touchCount > 1) return;
    this.panIntercepted = true; this.panPixelsPerVp = this.getUIContext().vp2px(1);
    this.reader.beginPan();
    this.edgeGesture.touchStart(0, 0, 0, 1, this.reader.canTurnAtEdge(-1), this.reader.canTurnAtEdge(1));
    this.updatePan(event);
  }
  private updatePan(event: GestureEvent): void {
    if (!this.panIntercepted) return;
    if (this.touchCount > 1) { this.cancelGesture(); return; }
    this.reader.movePan(event.offsetX * this.panPixelsPerVp, event.offsetY * this.panPixelsPerVp);
    this.edgeGesture.touchMove(0, event.offsetX, event.offsetY, 1, this.reader.canTurnAtEdge(-1), this.reader.canTurnAtEdge(1));
  }
  private endPan(event: GestureEvent): void {
    if (!this.panIntercepted) return;
    this.updatePan(event);
    if (!this.panIntercepted) return;
    const direction = this.edgeGesture.touchFinish(0, event.offsetX, event.offsetY, this.reader.canTurnAtEdge(-1), this.reader.canTurnAtEdge(1));
    this.reader.finishPan(); this.panIntercepted = false;
    if (direction !== 0) this.onTurn(direction);
  }

  build() {
    Stack() {
      Stack() {
        PdfView({ controller: this.reader.controller, pageLayout: pdfService.PageLayout.LAYOUT_SINGLE,
          isContinuous: true, showScroll: true, pageFit: pdfService.PageFit.FIT_WIDTH })
          .width('100%').height('100%')
          // API 12 以显示滤镜适配正文，不重载文档；外围主题资源不参与反色。
          .renderGroup(true)
          .invert(this.darkMode ? 0.9 : 0)
          .hueRotate(this.darkMode ? 180 : 0)
          .onAppear(() => {
            if (this.attached) return;
            this.attached = true;
            this.onReady(this.reader);
          })
        HarmonyPdfClarityLayer({ fileUri: this.fileUri, mode: this.viewMode === PdfViewMode.Book ? this.clarity : PdfClarityMode.Off,
          pageIndex: this.pageIndex, pageCount: this.pageCount, columns: this.columns,
          suspended: this.claritySuspended || this.phase !== 0, viewport: this.clarityViewport, darkMode: this.darkMode })
          .hitTestBehavior(HitTestMode.Transparent)
        if (this.viewMode === PdfViewMode.Book && this.columns === 2) {
          Column().width(1).height('96%').backgroundColor(ReaderTheme.LINE).hitTestBehavior(HitTestMode.None)
        }
      }
      .width('100%').height('100%').clip(true)
      .backgroundColor(ReaderTheme.SURFACE)
      // 先合成已完成正文反色的页面，再执行透明度与位移动画，避免中间帧露出 PDF 原色。
      .renderGroup(true)
      .borderRadius(this.viewMode === PdfViewMode.Book ? 4 : 0)
      .border({ width: this.viewMode === PdfViewMode.Book ? 0.5 : 0, color: ReaderTheme.LINE })
      .shadow({ radius: this.viewMode === PdfViewMode.Book ? 16 : 0, color: ReaderTheme.SHADOW, offsetY: 4 })
      .translate({ x: this.turnOffset }).opacity(this.turnOpacity)
      .rotate({ y: 1, angle: this.turnAngle, perspective: 1200 })
    }
    .width('100%').height('100%')
    .padding(this.viewMode === PdfViewMode.Book ? 16 : 0)
    .backgroundColor(ReaderTheme.SUBTLE)
    .onTouch((event: TouchEvent) => this.observeTouch(event))
    .priorityGesture(PanGesture({ fingers: 1, direction: PanDirection.All, distance: 1 }).tag('book-page-pan')
      .onActionStart((event: GestureEvent) => this.startPan(event))
      .onActionUpdate((event: GestureEvent) => this.updatePan(event))
      .onActionEnd((event: GestureEvent) => this.endPan(event))
      .onActionCancel(() => this.cancelGesture()))
    .onGestureRecognizerJudgeBegin((_event: BaseGestureEvent, current: GestureRecognizer): GestureJudgeResult => {
      if (current.getTag() !== 'book-page-pan') return GestureJudgeResult.CONTINUE;
      this.panRecognizer = current;
      return this.viewMode === PdfViewMode.Book && this.phase === 0 && this.touchCount <= 1 ?
        GestureJudgeResult.CONTINUE : GestureJudgeResult.REJECT;
    })
  }
}
