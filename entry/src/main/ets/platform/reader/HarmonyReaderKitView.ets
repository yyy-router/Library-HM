import { ReadPageComponent, readerCore } from '@kit.ReaderKit';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { display } from '@kit.ArkUI';
import { EpubReader } from '../../domain/service/EpubReader';
import { HarmonyReaderKitReader, EpubViewport } from './HarmonyReaderKitReader';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';
import { AppError } from '../../core/error/AppError';

@Component
export struct HarmonyReaderKitView {
  onReady: (reader: EpubReader) => void = () => {};
  onRelease: (reader: EpubReader) => void = () => {};
  onFailure: (message: string) => void = () => {};
  @StorageLink('appDarkMode') @Watch('themeChanged') private dark: boolean = false;
  private controller: readerCore.ReaderComponentController = new readerCore.ReaderComponentController();
  private reader: HarmonyReaderKitReader | undefined;
  private viewportWidth: number = 0;
  private viewportHeight: number = 0;
  private active: boolean = true;
  private viewport(): EpubViewport {
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext, manager = context.resourceManager;
      const value = new EpubViewport();
      value.width = this.getUIContext().vp2px(this.viewportWidth); value.height = this.getUIContext().vp2px(this.viewportHeight);
      value.density = display.getDefaultDisplaySync().scaledDensity || 1; value.dark = this.dark;
      value.foreground = '#' + manager.getColorByNameSync('text_primary').toString(16).padStart(8, '0').slice(-6);
      value.background = '#' + manager.getColorByNameSync('surface').toString(16).padStart(8, '0').slice(-6);
      return value;
    } catch { throw new AppError('EPUB_LAYOUT', '无法获取阅读区域或主题设置。'); }
  }
  private themeChanged(): void { this.layoutChanged(); }
  private layoutChanged(): void {
    if (!this.active || this.viewportWidth <= 0 || this.viewportHeight <= 0) return;
    try {
      const viewport = this.viewport();
      if (this.reader) this.reader.updateViewport(viewport);
      else {
        this.reader = new HarmonyReaderKitReader(this.controller, this.getUIContext().getHostContext() as common.UIAbilityContext, viewport,
          (message: string) => { if (this.active) this.onFailure(message); });
        this.onReady(this.reader);
      }
    } catch { this.onFailure('原生 EPUB 阅读服务初始化失败，请重新打开。'); }
  }
  aboutToDisappear(): void {
    this.active = false;
    if (this.reader) { this.reader.close(); this.onRelease(this.reader); this.reader = undefined; }
  }
  build() {
    Stack() {
      ReadPageComponent({ controller: this.controller,
        readerCallback: (error: BusinessError, data: readerCore.ReaderComponentController): void => {
          if (error) { if (this.active) this.onFailure('原生 EPUB 阅读组件无法初始化。'); return; }
          this.controller = data;
        } })
    }.width('100%').height('100%').backgroundColor(ReaderTheme.SURFACE)
      .onAreaChange((_old: Area, area: Area) => {
        this.viewportWidth = Number(area.width); this.viewportHeight = Number(area.height); this.layoutChanged();
      })
  }
}
