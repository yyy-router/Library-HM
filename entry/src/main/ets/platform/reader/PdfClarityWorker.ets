import { worker, MessageEvents } from '@kit.ArkTS';
import { HarmonyPdfClarityEngine } from './HarmonyPdfClarityEngine';
import { PdfClarityCommand, PdfClarityReply } from './PdfClarityProtocol';

const engine = new HarmonyPdfClarityEngine();
let pending: Promise<void> = Promise.resolve();
worker.workerPort.onmessage = (event: MessageEvents): void => {
  const command = event.data as PdfClarityCommand;
  pending = pending.then(async (): Promise<void> => {
    let reply: PdfClarityReply;
    if (command.kind === 'release') {
      engine.release(command.owner); reply = { id: command.id, ok: true, code: '' };
    } else reply = await engine.render(command);
    try { worker.workerPort.postMessage(reply); }
    catch {
      try { await reply.bitmap?.release(); } catch { /* 发送失败不泄漏未交付位图。 */ }
      worker.workerPort.postMessage({ id: command.id, ok: false, code: 'FAILED' } as PdfClarityReply);
    }
  }).catch(() => {
    // 连错误回复都无法发送时主动关闭，宿主的退出回调会结束等待。
    engine.release(command.owner);
    worker.workerPort.close();
  });
};
