// 从按下时的视口计算绝对偏移，不将原生滚动回调的舍入误差累加到下一帧。
export class PdfPanPosition {
  readonly rangeX: number;
  readonly rangeY: number;
  offsetX: number;
  offsetY: number;
  private readonly startX: number;
  private readonly startY: number;
  private readonly valid: boolean;
  private moved: boolean = false;

  constructor(x: number, y: number, width: number, height: number, viewWidth: number, viewHeight: number) {
    this.valid = [x, y, width, height, viewWidth, viewHeight].every((value: number) => Number.isFinite(value)) &&
      width > 0 && height > 0 && viewWidth > 0 && viewHeight > 0;
    this.rangeX = this.valid ? Math.max(0, width - viewWidth) : 0;
    this.rangeY = this.valid ? Math.max(0, height - viewHeight) : 0;
    this.offsetX = this.rangeX > 0 ? Math.max(0, Math.min(1, x)) : 0;
    this.offsetY = this.rangeY > 0 ? Math.max(0, Math.min(1, y)) : 0;
    this.startX = this.offsetX; this.startY = this.offsetY;
  }

  isValid(): boolean { return this.valid; }
  get hasMoved(): boolean { return this.moved; }
  move(dx: number, dy: number): boolean {
    if (!this.valid || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    const x = this.rangeX > 0 ? Math.max(0, Math.min(1, this.startX - dx / this.rangeX)) : 0;
    const y = this.rangeY > 0 ? Math.max(0, Math.min(1, this.startY - dy / this.rangeY)) : 0;
    if (Math.abs(x - this.offsetX) * this.rangeX < 0.25 && Math.abs(y - this.offsetY) * this.rangeY < 0.25) return false;
    this.offsetX = x; this.offsetY = y;
    this.moved = true;
    return true;
  }
}
