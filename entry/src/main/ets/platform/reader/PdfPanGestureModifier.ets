// 两种视图共用一个单指位置处理器，双指继续交给 PDFKit。
export class PdfPanGestureModifier implements GestureModifier {
  private readonly start: (event: GestureEvent) => void;
  private readonly update: (event: GestureEvent) => void;
  private readonly end: (event: GestureEvent) => void;
  private readonly cancel: () => void;

  constructor(start: (event: GestureEvent) => void, update: (event: GestureEvent) => void,
    end: (event: GestureEvent) => void, cancel: () => void) {
    this.start = start; this.update = update; this.end = end; this.cancel = cancel;
  }

  applyGesture(event: UIGestureEvent): void {
    event.removeGestureByTag('pdf-page-pan');
    const pan = new PanGestureHandler({ fingers: 1, direction: PanDirection.All, distance: 1 }).tag('pdf-page-pan')
      .onActionStart(this.start).onActionUpdate(this.update).onActionEnd(this.end).onActionCancel(this.cancel);
    event.addGesture(pan, GesturePriority.PRIORITY, GestureMask.Normal);
  }
}
