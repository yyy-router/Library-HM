// 横向拖动先用于页内平移；到页边后额外拉动 48vp 才交接为翻页。
export class PdfEdgeGesture {
  private startPrevious: boolean = false;
  private startNext: boolean = false;
  private direction: number = 0;
  private edgeOffset: number = 0;
  private distance: number = 0;
  private touchId: number | undefined;
  private touchX: number = 0;
  private touchY: number = 0;
  private touchOffsetX: number = 0;

  // 只观察单指位移，多指加入时取消翻页判断，缩放仍交给 PDFKit。
  touchStart(id: number, x: number, y: number, count: number, previous: boolean, next: boolean): void {
    this.cancelTouch();
    if (count !== 1 || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.touchId = id; this.touchX = x; this.touchY = y; this.start(previous, next);
  }
  touchMove(id: number, x: number, y: number, count: number, previous: boolean, next: boolean): void {
    if (count !== 1) { this.cancelTouch(); return; }
    if (this.touchId !== id) return;
    this.touchOffsetX = x - this.touchX;
    this.update(this.touchOffsetX, y - this.touchY, this.touchOffsetX < 0 ? next : previous);
  }
  touchFinish(id: number, x: number, y: number, previous: boolean, next: boolean): number {
    if (this.touchId !== id) return 0;
    this.touchMove(id, x, y, 1, previous, next);
    const result = this.finish(this.touchOffsetX < 0 ? next : previous);
    this.cancelTouch();
    return result;
  }
  cancelTouch(): void { this.touchId = undefined; this.touchOffsetX = 0; this.start(false, false); }

  start(previous: boolean, next: boolean): void {
    this.startPrevious = previous; this.startNext = next;
    this.direction = 0; this.distance = 0; this.edgeOffset = 0;
  }
  update(x: number, y: number, atEdge: boolean): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) <= Math.abs(y) * 1.2 || !atEdge) {
      this.direction = 0; this.distance = 0; return;
    }
    const direction: number = x < 0 ? 1 : -1;
    if (this.direction !== direction) {
      this.direction = direction;
      this.edgeOffset = (direction === 1 ? this.startNext : this.startPrevious) ? 0 : x;
    }
    this.distance = Math.max(0, (x - this.edgeOffset) * -direction);
  }
  finish(atEdge: boolean): number {
    const result = atEdge && this.distance >= 48 ? this.direction : 0;
    this.direction = 0; this.distance = 0;
    return result;
  }
}
