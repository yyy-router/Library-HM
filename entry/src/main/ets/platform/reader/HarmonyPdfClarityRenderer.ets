import { worker, MessageEvents } from '@kit.ArkTS';
import { fileUri } from '@kit.CoreFileKit';
import { PdfClarityImage, PdfClarityMode } from '../../domain/model/PdfClarity';
import { PdfClarityCommand, PdfClarityReply } from './PdfClarityProtocol';
import { pdfClarityBitmaps } from './HarmonyPdfClarityBitmaps';
import { HarmonyPdfClarityTrace as Trace } from './HarmonyPdfClarityTrace';

class ReplyWaiter {
  readonly resolve: (reply: PdfClarityReply) => void;
  readonly reject: (error: Error) => void;
  constructor(resolve: (reply: PdfClarityReply) => void, reject: (error: Error) => void) { this.resolve = resolve; this.reject = reject; }
}
let thread: worker.ThreadWorker | undefined;
let sequence: number = 0, nextOwner: number = 0;
const owners: Set<number> = new Set<number>();
const waiters: Map<number, ReplyWaiter> = new Map<number, ReplyWaiter>();
let clarityWork: Promise<void> = Promise.resolve();
function failWorker(instance: worker.ThreadWorker): void {
  if (thread !== instance) return;
  thread = undefined;
  waiters.forEach((waiter: ReplyWaiter) => waiter.reject(new Error('Clarity worker failed'))); waiters.clear();
  try { instance.terminate(); } catch { /* 已退出的线程无需重复终止。 */ }
}
function openWorker(): worker.ThreadWorker {
  if (thread) return thread;
  const instance = new worker.ThreadWorker('entry/ets/platform/reader/PdfClarityWorker.ets', { name: 'PdfClarity' });
  thread = instance;
  instance.onmessage = (event: MessageEvents): void => {
    const reply = event.data as PdfClarityReply, waiter = waiters.get(reply.id);
    if (thread !== instance || !waiter) {
      try { reply.bitmap?.release().catch(() => {}); } catch { /* 无接收者的位图也须回收。 */ }
      return;
    }
    waiters.delete(reply.id); waiter.resolve(reply);
  };
  instance.onerror = (): void => failWorker(instance);
  instance.onmessageerror = (): void => failWorker(instance);
  instance.onexit = (): void => { if (thread === instance) failWorker(instance); };
  return instance;
}
function send(command: PdfClarityCommand): Promise<PdfClarityReply> {
  return new Promise((resolve, reject) => {
    const instance = openWorker(); waiters.set(command.id, new ReplyWaiter(resolve, reject));
    try { instance.postMessage(command); }
    catch { waiters.delete(command.id); reject(new Error('Cannot send clarity request')); }
  });
}
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = clarityWork.then(operation); clarityWork = result.then(() => {}, () => {}); return result;
}
export class HarmonyPdfClarityRenderer {
  private readonly owner: number = ++nextOwner;
  private readonly signals: Set<Int32Array> = new Set<Int32Array>();
  private attached: boolean = false;
  cancel(): void { this.signals.forEach((state: Int32Array) => { Atomics.store(state, 0, 1); }); }
  release(): Promise<void> {
    this.cancel();
    if (!this.attached) return Promise.resolve();
    this.attached = false; owners.delete(this.owner);
    return enqueue(async (): Promise<void> => {
      if (!thread) return;
      const reply = await send({ id: ++sequence, owner: this.owner, kind: 'release', path: '', pageIndex: 0, width: 0, height: 0,
        mode: PdfClarityMode.Off, signal: new SharedArrayBuffer(4) });
      if (!reply.ok) throw new Error('Cannot release clarity document');
      if (owners.size === 0 && thread) { const instance = thread; thread = undefined; instance.terminate(); }
    }).catch(() => {});
  }
  render(uri: string, pageIndex: number, width: number, height: number, mode: PdfClarityMode,
    current: () => boolean, prefetch: boolean = false): Promise<PdfClarityImage> {
    const signal = new SharedArrayBuffer(4), state = new Int32Array(signal);
    const requested = Trace.now(), id = ++sequence;
    this.attached = true; owners.add(this.owner); this.signals.add(state);
    return enqueue(async (): Promise<PdfClarityImage> => {
      const dispatched = Trace.now();
      Trace.job(id, 'queue', dispatched - requested, prefetch ? 1 : 0);
      if (!current() || Atomics.load(state, 0) !== 0) {
        Trace.job(id, 'skip-cancelled', 0); throw new Error('Clarity request cancelled');
      }
      const path = uri.startsWith('file://') ? new fileUri.FileUri(uri).path : uri;
      const reply = await send({ id: id, owner: this.owner, kind: 'render', path: path, pageIndex: pageIndex,
        width: width, height: height, mode: mode, signal: signal });
      Trace.job(id, 'round-trip', Trace.now() - dispatched);
      if (reply.workerMs !== undefined) Trace.job(id, 'delivery', Trace.now() - dispatched - reply.workerMs);
      try {
        if (!reply.ok) throw new Error(reply.code === 'CANCELLED' ? 'Clarity request cancelled' : 'PDF enhancement failed');
        if (!current() || Atomics.load(state, 0) !== 0) throw new Error('Clarity request cancelled');
        const frame = pdfClarityBitmaps.add(reply);
        Trace.job(id, 'result', Trace.now() - requested, prefetch ? 1 : 0); return frame;
      } catch (error) {
        Trace.job(id, 'discarded', Trace.now() - requested, Atomics.load(state, 0) !== 0 || !current() ? -1 : 0);
        try { await reply.bitmap?.release(); } catch { /* 迟到或无效结果不进入缓存。 */ }
        throw error instanceof Error ? error : new Error('PDF enhancement failed');
      }
    }).finally(() => { this.signals.delete(state); });
  }
}
