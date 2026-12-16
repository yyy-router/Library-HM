import { EpubReaderViewModel } from './EpubReaderViewModel';
import { EpubContentsDialog } from './EpubContentsDialog';
import { EpubSettingsDialog } from './EpubSettingsDialog';
import { EpubBookmarksDialog } from './EpubBookmarksDialog';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';

@Component
export struct EpubReaderPage {
  @ObjectLink viewModel: EpubReaderViewModel;
  @Prop closing: boolean = false;
  @BuilderParam document: () => void = this.emptyDocument;
  onBack: () => void = () => {};
  private contents: CustomDialogController = new CustomDialogController({
    builder: EpubContentsDialog({ viewModel: this.viewModel, onClose: (): void => { this.contents.close(); } }),
    customStyle: true, alignment: DialogAlignment.Center, autoCancel: false
  });
  private settings: CustomDialogController = new CustomDialogController({
    builder: EpubSettingsDialog({ viewModel: this.viewModel, onClose: (): void => { this.settings.close(); } }),
    customStyle: true, alignment: DialogAlignment.Center, autoCancel: true
  });
  private bookmarks: CustomDialogController = new CustomDialogController({
    builder: EpubBookmarksDialog({ viewModel: this.viewModel.bookmarks, reader: this.viewModel,
      onClose: (): void => { this.requestCloseBookmarks(); } }),
    customStyle: true, alignment: DialogAlignment.Center, autoCancel: false,
    onWillDismiss: (): void => { this.requestCloseBookmarks(); }
  });

  aboutToDisappear(): void { this.contents.close(); this.settings.close(); this.closeBookmarks(); }

  private closeBookmarks(): void {
    this.bookmarks.close();
    this.viewModel.bookmarks.close();
  }

  private requestCloseBookmarks(): void {
    const model = this.viewModel.bookmarks;
    if (model.working) return;
    if (!model.dirty) { this.closeBookmarks(); return; }
    const session = model.session;
    this.getUIContext().showAlertDialog({ title: '备注尚未保存', message: '放弃修改并关闭书签？',
      primaryButton: { value: '继续编辑', action: (): void => {} },
      secondaryButton: { value: '放弃修改', action: (): void => {
        if (model.session === session && !model.working) this.closeBookmarks();
      } } });
  }
  @Builder
  emptyDocument() { Blank() }
  @Builder
  action(label: string, enabled: () => boolean, callback: () => void) {
    Button(label, { type: ButtonType.Normal }).height(36).fontSize(14).fontColor(ReaderTheme.BLUE)
      .backgroundColor(ReaderTheme.BLUE_TINT).borderRadius(10).padding({ left: 14, right: 14 })
      .enabled(enabled() && !this.closing).onClick(callback)
  }
  build() {
    Column() {
      Row({ space: 12 }) {
        this.action('返回书架', () => true, () => this.onBack())
        Text(this.viewModel.book.title).fontSize(17).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        this.action('目录', () => this.viewModel.ready && !this.viewModel.navigating && !this.viewModel.settingsSaving, (): void => { this.contents.open(); })
        this.action('书签', () => this.viewModel.canOpenBookmarks, (): void => {
          if (this.viewModel.openBookmarks()) this.bookmarks.open();
        })
        this.action('阅读设置', () => this.viewModel.ready && !this.viewModel.navigating, (): void => { this.settings.open(); })
      }.width('100%').height(60).padding({ left: 16, right: 16 }).backgroundColor(ReaderTheme.SURFACE)
      Stack() {
        this.document()
        if (!this.viewModel.ready || this.viewModel.navigating) {
          Column({ space: 18 }) {
            if (this.viewModel.busy || this.viewModel.navigating || !this.viewModel.message) {
              LoadingProgress().width(36).height(36).color(ReaderTheme.BLUE).accessibilityText('正在打开 EPUB')
            } else {
              Text(this.viewModel.message).fontSize(15).lineHeight(24).fontColor(ReaderTheme.INK)
                .textAlign(TextAlign.Center).constraintSize({ maxWidth: 420 })
              this.action('重新打开', () => true, () => this.viewModel.retry())
            }
          }.width('100%').height('100%').justifyContent(FlexAlign.Center).padding(24).backgroundColor(ReaderTheme.SURFACE)
        }
      }.width('100%').layoutWeight(1).clip(true).enabled(!this.closing).backgroundColor(ReaderTheme.SURFACE)
      Column({ space: 8 }) {
        if (this.viewModel.ready && this.viewModel.message) {
          Row({ space: 12 }) {
            Text(this.viewModel.message).fontSize(12).fontColor(ReaderTheme.DANGER).layoutWeight(1)
            if (this.viewModel.saveFailed) this.action('重试保存', () => true, () => { this.viewModel.flush(); })
            if (this.viewModel.renderFailed) this.action('重新打开', () => !this.viewModel.navigating && !this.viewModel.settingsSaving, () => this.viewModel.retry())
          }.width('100%')
        }
        Row({ space: 12 }) {
          if (this.viewModel.showPageButtons) {
            this.action('上一页', () => this.viewModel.ready && !this.viewModel.navigating && !this.viewModel.settingsSaving && this.viewModel.hasPreviousPage,
              () => this.viewModel.turnPage(false))
          }
          Text(this.viewModel.chapterTitle).fontSize(13).fontColor(ReaderTheme.INK).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).textAlign(TextAlign.Center)
          if (this.viewModel.showPageButtons) {
            this.action('下一页', () => this.viewModel.ready && !this.viewModel.navigating && !this.viewModel.settingsSaving,
              () => this.viewModel.turnPage(true))
          }
        }.width('100%')
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 12 }).backgroundColor(ReaderTheme.SURFACE)
    }.width('100%').height('100%').backgroundColor(ReaderTheme.BACKGROUND)
  }
}
