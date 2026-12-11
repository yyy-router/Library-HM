import { ReaderViewModel } from './ReaderViewModel';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';
import { PdfViewMode } from '../../domain/service/PdfReader';
import { PdfClarityMode } from '../../domain/model/PdfClarity';

@CustomDialog
export struct ReaderSettingsDialog {
  controller?: CustomDialogController;
  @ObjectLink viewModel: ReaderViewModel;
  onClose: () => void = () => {};

  @Builder
  option(mode: PdfViewMode, title: string, description: string) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 14 }) {
        Column({ space: 6 }) {
          Text(title).fontSize(17).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK)
          Text(description).fontSize(13).lineHeight(20).fontColor(ReaderTheme.SECONDARY)
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        if (this.viewModel.viewMode === mode) Text('当前').fontSize(13).fontColor(ReaderTheme.BLUE)
      }.width('100%').padding(18)
    }
    .width('100%').backgroundColor(this.viewModel.viewMode === mode ? ReaderTheme.BLUE_TINT : ReaderTheme.SUBTLE)
    .borderRadius(14).enabled(this.viewModel.ready && !this.viewModel.settingsSaving)
    .onClick(async () => { if (await this.viewModel.setViewMode(mode)) this.onClose(); })
  }

  @Builder
  clarityOption(mode: PdfClarityMode, title: string) {
    Button(title, { type: ButtonType.Normal })
      .fontSize(14).fontColor(this.viewModel.clarity === mode ? ReaderTheme.BLUE : ReaderTheme.INK)
      .backgroundColor(this.viewModel.clarity === mode ? ReaderTheme.BLUE_TINT : ReaderTheme.SUBTLE)
      .borderRadius(10).height(40).layoutWeight(1)
      .enabled(this.viewModel.ready && !this.viewModel.settingsSaving && !this.viewModel.pageTurning &&
        (mode === PdfClarityMode.Off || this.viewModel.viewMode === PdfViewMode.Book))
      .onClick(() => { this.viewModel.changeClarity(mode); })
  }

  build() {
    Scroll() {
      Column({ space: 18 }) {
        Row() {
          Text('阅读设置').fontSize(22).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK).layoutWeight(1)
          Button('关闭', { type: ButtonType.Normal }).fontSize(14).fontColor(ReaderTheme.SECONDARY)
            .backgroundColor(Color.Transparent).onClick(() => this.onClose())
        }.width('100%')
        Text('阅读视图').fontSize(14).fontColor(ReaderTheme.SECONDARY).width('100%')
        this.option(PdfViewMode.Pdf, 'PDF 视图', '连续上下滚动，支持缩放和拖动。')
        this.option(PdfViewMode.Book, '翻书视图', '完整显示书页，左右翻页；横屏自动双页。')
        Row({ space: 16 }) {
          Text('显示底部工具栏').fontSize(16).fontColor(ReaderTheme.INK).layoutWeight(1)
          Toggle({ type: ToggleType.Switch, isOn: this.viewModel.showToolbar })
            .selectedColor(ReaderTheme.BLUE).accessibilityText('显示底部工具栏')
            .enabled(this.viewModel.ready && !this.viewModel.settingsSaving && !this.viewModel.pageTurning)
            .onChange((visible: boolean) => { this.viewModel.changeToolbarVisibility(visible); })
        }.width('100%')
        Column({ space: 10 }) {
          Text('扫描件清晰度').fontSize(16).fontColor(ReaderTheme.INK).width('100%')
          Row({ space: 10 }) {
            this.clarityOption(PdfClarityMode.Off, '关闭')
            this.clarityOption(PdfClarityMode.Light, '轻度')
            this.clarityOption(PdfClarityMode.Standard, '标准')
          }.width('100%')
          Text(this.viewModel.viewMode === PdfViewMode.Book ? '标准增强浅字对比度，轻度更柔和；点击和拖动保持增强显示。' : '切换到翻书视图后可开启清晰度增强。')
            .fontSize(13).lineHeight(20).fontColor(ReaderTheme.SECONDARY).width('100%')
        }.width('100%')
        if (this.viewModel.settingsMessage) {
          Text(this.viewModel.settingsMessage).fontSize(13).lineHeight(20).fontColor(ReaderTheme.DANGER).width('100%')
        }
        if (this.viewModel.toolbarSettingsMessage) {
          Text(this.viewModel.toolbarSettingsMessage).fontSize(13).lineHeight(20).fontColor(ReaderTheme.DANGER).width('100%')
        }
        if (this.viewModel.claritySettingsMessage) {
          Text(this.viewModel.claritySettingsMessage).fontSize(13).lineHeight(20).fontColor(ReaderTheme.DANGER).width('100%')
        }
        if (this.viewModel.settingsSaving) LoadingProgress().width(24).height(24).color(ReaderTheme.BLUE)
      }
      .padding(24).width('100%')
    }
    .width('90%').constraintSize({ maxWidth: 440, maxHeight: '85%' })
    .backgroundColor(ReaderTheme.SURFACE).borderRadius(22)
  }
}
