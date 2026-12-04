import { EpubReaderViewModel } from './EpubReaderViewModel';
import { EpubTocItem } from '../../domain/service/EpubReader';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';

@CustomDialog
export struct EpubContentsDialog {
  controller: CustomDialogController;
  @ObjectLink viewModel: EpubReaderViewModel;
  onClose: () => void = () => {};
  build() {
    Column({ space: 16 }) {
      Row() {
        Text('目录').fontSize(20).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK).layoutWeight(1)
        Button('关闭', { type: ButtonType.Normal }).fontColor(ReaderTheme.BLUE).backgroundColor(Color.Transparent)
          .enabled(!this.viewModel.navigating).onClick(() => this.onClose())
      }.width('100%')
      if (!this.viewModel.toc.length) {
        Text('这本书未提供目录，可左右翻页阅读。').fontSize(14).fontColor(ReaderTheme.SECONDARY)
      }
      List({ space: 4 }) {
        ForEach(this.viewModel.toc, (item: EpubTocItem, index: number) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Text(item.title).fontSize(16).fontColor(ReaderTheme.INK).width('100%').maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).padding({ left: 14 + item.depth * 16, right: 14, top: 14, bottom: 14 })
            }.width('100%').borderRadius(12).backgroundColor(ReaderTheme.SUBTLE)
              .enabled(this.viewModel.ready && !this.viewModel.navigating && !this.viewModel.settingsSaving)
              .onClick(async () => { if (await this.viewModel.goToToc(item)) this.onClose(); })
          }
        }, (item: EpubTocItem, index: number) => `${index}:${item.path}:${item.domPos}`)
      }.width('100%').layoutWeight(1)
      if (this.viewModel.navigating) {
        LoadingProgress().width(28).height(28).color(ReaderTheme.BLUE)
      } else if (this.viewModel.message) {
        Text(this.viewModel.message).fontSize(13).fontColor(ReaderTheme.DANGER)
      }
    }.padding(24).width('86%').constraintSize({ maxWidth: 540 }).height('76%')
      .backgroundColor(ReaderTheme.SURFACE).borderRadius(24)
  }
}
