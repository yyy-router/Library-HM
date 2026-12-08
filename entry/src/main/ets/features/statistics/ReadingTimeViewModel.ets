import { ReadingTimeTracker } from '../../domain/service/ReadingTimeTracker';

@Observed
export class ReadingTimeViewModel {
  label: string = '累计阅读 — 小时';
  message: string = '';
  busy: boolean = false;
  private readonly tracker: ReadingTimeTracker;
  private unsubscribe: (() => void) | undefined;
  constructor(tracker: ReadingTimeTracker) { this.tracker = tracker; }
  async load(): Promise<void> {
    if (this.busy) return;
    if (!this.unsubscribe) this.unsubscribe = this.tracker.subscribe(() => { this.refresh(); });
    this.busy = true;
    try { await this.tracker.flush(); }
    finally { this.busy = false; this.refresh(); }
  }
  private refresh(): void {
    this.label = this.tracker.loaded ? `累计阅读 ${(this.tracker.totalMs / 3600000).toFixed(2)} 小时` : '累计阅读 — 小时';
    this.message = this.tracker.readFailed ? '阅读统计读取失败，原有记录已保留。' :
      this.tracker.saveFailed ? '部分阅读时长尚未保存，请重试。' : this.tracker.clockFailed ? '阅读计时暂不可用，请重试。' : '';
  }
  dispose(): void { this.unsubscribe?.(); this.unsubscribe = undefined; }
}
