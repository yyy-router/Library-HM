import { systemDateTime } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import BuildProfile from 'BuildProfile';

// 仅调试包输出阶段耗时与数值计数，不记录书名、路径、书目 ID 或像素内容。
export class HarmonyPdfClarityTrace {
  private static sequence: number = 0;
  static nextView(): number { return ++HarmonyPdfClarityTrace.sequence; }
  static now(): number {
    try { return systemDateTime.getUptime(systemDateTime.TimeType.ACTIVE, false); }
    catch { return Date.now(); }
  }
  static job(id: number, phase: string, duration: number, value1: number = 0, value2: number = 0): void {
    HarmonyPdfClarityTrace.write('job', id, phase, duration, value1, value2);
  }
  static view(id: number, phase: string, duration: number, value1: number = 0, value2: number = 0): void {
    HarmonyPdfClarityTrace.write('view', id, phase, duration, value1, value2);
  }
  private static write(scope: string, id: number, phase: string, duration: number, value1: number, value2: number): void {
    try {
      if (!BuildProfile.DEBUG || !hilog.isLoggable(0x0042, 'PdfClarityPerf', hilog.LogLevel.DEBUG)) return;
      hilog.debug(0x0042, 'PdfClarityPerf', '%{public}s=%{public}d phase=%{public}s ms=%{public}d n1=%{public}d n2=%{public}d',
        scope, id, phase, Math.max(0, Math.round(duration)), value1, value2);
    } catch { /* 调试输出失败不影响阅读和资源清理。 */ }
  }
}
