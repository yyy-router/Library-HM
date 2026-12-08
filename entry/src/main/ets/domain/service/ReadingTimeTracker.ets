import { Book } from '../model/Book';
import { ReadingTimeRecord } from '../model/ReadingTimeRecord';
import { ReadingTimeRepository } from '../repository/ReadingTimeRepository';

export interface ReadingTimeService {
  begin(book: Book): number;
  end(token: number): void;
}
export interface ReadingTimeClock {
  now(): number;
  wallNow(): number;
  newId(): string;
}
export interface ReadingTimeTimer {
  every(callback: () => void, milliseconds: number): number;
  cancel(id: number): void;
}
class DefaultReadingClock implements ReadingTimeClock {
  private sequence: number = 0;
  now(): number { return Date.now(); }
  wallNow(): number { return Date.now(); }
  newId(): string { return `${Date.now()}-${++this.sequence}`; }
}
class DefaultReadingTimer implements ReadingTimeTimer {
  every(callback: () => void, milliseconds: number): number { return setInterval(callback, milliseconds); }
  cancel(id: number): void { clearInterval(id); }
}

// 只累计单个前台阅读器；定期保存同一记录的绝对时长，允许幂等重试。
export class ReadingTimeTracker implements ReadingTimeService {
  loaded: boolean = false;
  readFailed: boolean = false;
  saveFailed: boolean = false;
  clockFailed: boolean = false;
  private baseMs: number = 0;
  private addedMs: number = 0;
  private owner: number = 0;
  private book: Book | undefined;
  private foreground: boolean = false;
  private lastMono: number = -1;
  private lastWall: number = -1;
  private record: ReadingTimeRecord | undefined;
  private interval: number = -1;
  private readonly pending: Map<string, ReadingTimeRecord> = new Map<string, ReadingTimeRecord>();
  private readonly listeners: Set<() => void> = new Set<() => void>();
  private work: Promise<void> = Promise.resolve();
  private readonly repository: ReadingTimeRepository;
  private readonly clock: ReadingTimeClock;
  private readonly timer: ReadingTimeTimer;

  constructor(repository: ReadingTimeRepository, clock: ReadingTimeClock = new DefaultReadingClock(),
    timer: ReadingTimeTimer = new DefaultReadingTimer()) {
    this.repository = repository; this.clock = clock; this.timer = timer;
  }
  get totalMs(): number { return this.baseMs + this.addedMs; }
  get unsavedCount(): number { return this.pending.size; }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener); return (): void => { this.listeners.delete(listener); };
  }
  private emit(): void {
    this.listeners.forEach((listener: () => void) => { try { listener(); } catch { /* 观察者不能中止计时或保存。 */ } });
  }
  begin(book: Book): number {
    if (this.book) this.end(this.owner);
    this.book = book; const token = ++this.owner;
    if (this.foreground) this.startClock();
    return token;
  }
  end(token: number): void {
    if (!this.book || token !== this.owner) return;
    this.pause(); this.book = undefined; this.flush();
  }
  setForeground(active: boolean): void {
    if (active === this.foreground) return;
    if (!active) { this.pause(); this.foreground = false; this.flush(); }
    else { this.foreground = true; if (this.book) this.startClock(); }
  }
  private startClock(): void {
    try {
      const mono = this.clock.now(), wall = this.clock.wallNow();
      if (!Number.isSafeInteger(mono) || mono < 0 || !Number.isSafeInteger(wall) || wall < 0) throw new Error('Invalid clock');
      this.lastMono = mono; this.lastWall = wall; this.record = undefined; this.clockFailed = false;
    } catch { this.lastMono = -1; this.lastWall = -1; this.clockFailed = true; }
    if (this.interval < 0) this.interval = this.timer.every(() => { this.flush(); }, 15000);
    this.emit();
  }
  private pause(): void {
    this.sample();
    if (this.interval >= 0) this.timer.cancel(this.interval);
    this.interval = -1; this.lastMono = -1; this.lastWall = -1; this.record = undefined;
  }
  private dateKey(value: number): string {
    const date = new Date(value);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  private sample(): void {
    if (!this.foreground || !this.book) return;
    if (this.lastMono < 0) { this.startClock(); return; }
    try {
      const mono = this.clock.now(), wall = this.clock.wallNow();
      if (!Number.isSafeInteger(mono) || mono < 0 || !Number.isSafeInteger(wall) || wall < 0) throw new Error('Invalid clock');
      let remaining = Math.max(0, mono - this.lastMono), cursor = this.lastWall;
      const shifted = Math.abs(wall - (cursor + remaining)) > 1000 || mono < this.lastMono;
      while (remaining > 0) {
        const midnight = new Date(cursor); midnight.setHours(24, 0, 0, 0);
        const elapsed = Math.min(remaining, midnight.getTime() - cursor);
        if (!(elapsed > 0) || !Number.isSafeInteger(this.totalMs + elapsed)) throw new Error('Invalid clock range');
        const date = this.dateKey(cursor);
        const record = this.record?.date === date && cursor >= this.record.endedAt ? this.record.extend(cursor + elapsed, elapsed) :
          ReadingTimeRecord.begin(this.clock.newId(), date, this.book, cursor, elapsed);
        if (!record.isValid()) throw new Error('Invalid reading record');
        this.record = record; this.pending.set(record.id, record); this.addedMs += elapsed;
        cursor += elapsed; remaining -= elapsed;
      }
      this.lastMono = mono; this.lastWall = wall; this.clockFailed = false;
      // 墙钟或时区跳变切段，不把跳变当成阅读时长。
      if (shifted) this.record = undefined;
    } catch { this.clockFailed = true; this.lastMono = -1; this.lastWall = -1; this.record = undefined; }
    this.emit();
  }
  retry(): Promise<void> {
    if (this.clockFailed && (!this.foreground || !this.book)) {
      // 空闲时只探测时钟，不建立计时基线或启动定时器。
      try {
        const mono = this.clock.now(), wall = this.clock.wallNow();
        this.clockFailed = !Number.isSafeInteger(mono) || mono < 0 || !Number.isSafeInteger(wall) || wall < 0;
      } catch { this.clockFailed = true; }
      this.emit();
    }
    return this.flush();
  }
  flush(): Promise<void> {
    this.sample();
    this.work = this.work.then(async (): Promise<void> => {
      if (!this.loaded) {
        try {
          const total = await this.repository.getTotalMs();
          if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(total + this.addedMs)) throw new Error('Invalid reading total');
          this.baseMs = total; this.loaded = true; this.readFailed = false;
        } catch { this.readFailed = true; this.emit(); return; }
      }
      for (const record of Array.from(this.pending.values())) {
        try {
          await this.repository.save(record);
          if (this.pending.get(record.id) === record) this.pending.delete(record.id);
        } catch { this.saveFailed = true; this.emit(); return; }
      }
      this.saveFailed = false; this.emit();
    });
    return this.work;
  }
}
