import { EpubReaderViewModel } from './EpubReaderViewModel';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';

@CustomDialog
export struct EpubSettingsDialog {
  controller: CustomDialogController;
  @ObjectLink viewModel: EpubReaderViewModel;
  onClose: () => void = () => {};
  build() {
    Column({ space: 24 }) {
      Row() {
        Text('阅读设置').fontSize(20).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK).layoutWeight(1)
        Button('关闭', { type: ButtonType.Normal }).fontColor(ReaderTheme.BLUE).backgroundColor(Color.Transparent)
          .onClick(() => this.onClose())
      }.width('100%')
      Row({ space: 20 }) {
        Text('正文字号').fontSize(16).fontColor(ReaderTheme.INK).layoutWeight(1)
        Button('−', { type: ButtonType.Normal }).width(44).height(40).borderRadius(12)
          .backgroundColor(ReaderTheme.BLUE_TINT).fontColor(ReaderTheme.BLUE)
          .accessibilityText('缩小 EPUB 字号')
          .enabled(!this.viewModel.settingsSaving && this.viewModel.fontSize > 16)
          .onClick(() => this.viewModel.changeFontSize(this.viewModel.fontSize - 2))
        Text(`${this.viewModel.fontSize}`).fontSize(16).fontColor(ReaderTheme.INK)
        Button('＋', { type: ButtonType.Normal }).width(44).height(40).borderRadius(12)
          .backgroundColor(ReaderTheme.BLUE_TINT).fontColor(ReaderTheme.BLUE)
          .accessibilityText('放大 EPUB 字号')
          .enabled(!this.viewModel.settingsSaving && this.viewModel.fontSize < 32)
          .onClick(() => this.viewModel.changeFontSize(this.viewModel.fontSize + 2))
      }.width('100%')
      Row({ space: 20 }) {
        Text('显示翻页按钮').fontSize(16).fontColor(ReaderTheme.INK).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.viewModel.showPageButtons })
          .selectedColor(ReaderTheme.BLUE).accessibilityText('显示翻页按钮')
          .enabled(this.viewModel.ready && !this.viewModel.navigating && !this.viewModel.settingsSaving)
          .onChange((visible: boolean) => { this.viewModel.changePageButtons(visible); })
      }.width('100%')
      Text('左右滑动即可翻页，外观跟随系统').fontSize(14).fontColor(ReaderTheme.SECONDARY).width('100%')
      if (this.viewModel.settingsMessage) {
        Text(this.viewModel.settingsMessage).fontSize(13).fontColor(ReaderTheme.DANGER)
      }
      if (this.viewModel.fontSaveFailed) {
        Button('重试保存字号', { type: ButtonType.Normal }).fontColor(ReaderTheme.BLUE).backgroundColor(ReaderTheme.BLUE_TINT)
          .enabled(!this.viewModel.settingsSaving && !this.viewModel.navigating)
          .onClick(() => { this.viewModel.retryFontSave(); })
      }
    }.padding(28).width('86%').constraintSize({ maxWidth: 460 }).backgroundColor(ReaderTheme.SURFACE).borderRadius(24)
  }
}
