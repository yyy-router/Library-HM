import { systemDateTime } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { ReadingTimeClock } from '../../domain/service/ReadingTimeTracker';

export class HarmonyReadingClock implements ReadingTimeClock {
  now(): number { return systemDateTime.getUptime(systemDateTime.TimeType.ACTIVE, false); }
  wallNow(): number { return Date.now(); }
  newId(): string { return util.generateRandomUUID(); }
}
