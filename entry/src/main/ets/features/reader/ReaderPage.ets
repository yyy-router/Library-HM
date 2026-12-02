import { ReaderViewModel } from './ReaderViewModel';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';
import { ReaderSettingsDialog } from './ReaderSettingsDialog';
import { PdfViewMode } from '../../domain/service/PdfReader';

@Component
export struct ReaderPage {
  @ObjectLink viewModel: ReaderViewModel;
  @Prop pageWidth: number = 1000;
  @Prop closing: boolean = false;
  @BuilderParam document: () => void = this.emptyDocument;
  onBack: () => void = () => {};
  @State private jumpPage: string = '';
  private settingsController: CustomDialogController = new CustomDialogController({
    builder: ReaderSettingsDialog({ viewModel: this.viewModel, onClose: (): void => { this.settingsController.close(); } }),
    customStyle: true, alignment: DialogAlignment.Center, autoCancel: true
  });

  aboutToDisappear(): void { this.settingsController.close(); }

  @Builder
  emptyDocument() { Blank() }

  @Builder
  action(label: string, enabled: () => boolean, callback: () => void) {
    Button(label, { type: ButtonType.Normal })
      .height(36).fontSize(14).fontColor(ReaderTheme.BLUE)
      .backgroundColor(ReaderTheme.BLUE_TINT).borderRadius(10)
      .padding({ left: 14, right: 14 }).enabled(enabled() && !this.closing && !this.viewModel.pageTurning)
      .onClick(callback)
  }

  @Builder
  zoomControls() {
    Row({ space: 8 }) {
      this.action('−', () => this.viewModel.ready, () => this.viewModel.changeZoom(1 / 1.25))
      Text(`${Math.round(this.viewModel.zoom * 100)}%`).fontSize(13).fontColor(ReaderTheme.SECONDARY)
        .width(48).textAlign(TextAlign.Center)
      this.action('＋', () => this.viewModel.ready, () => this.viewModel.changeZoom(1.25))
      if (this.viewModel.viewMode === PdfViewMode.Book) {
        this.action('适应页面', () => this.viewModel.ready, () => this.viewModel.fitWidth())
      } else {
        this.action('适应宽度', () => this.viewModel.ready, () => this.viewModel.fitWidth())
      }
    }
  }

  @Builder
  pageControls() {
    Row({ space: 8 }) {
      this.action('上一页', () => this.viewModel.ready && this.viewModel.hasPreviousPage,
        () => this.viewModel.turnPage(-1))
      TextInput({ text: this.jumpPage, placeholder: this.viewModel.ready ? `${this.viewModel.pageIndex + 1}` : '页码' })
        .type(InputType.Number).enterKeyType(EnterKeyType.Go).maxLength(8)
        .width(64).height(36).fontSize(14).fontColor(ReaderTheme.INK)
        .placeholderColor(ReaderTheme.MUTED).backgroundColor(ReaderTheme.SUBTLE).borderRadius(10)
        .enabled(this.viewModel.ready && !this.closing)
        .accessibilityText('跳转页码')
        .onChange((value: string) => { this.jumpPage = value; })
        .onSubmit(() => this.jump())
      this.action('跳转', () => this.viewModel.ready, () => this.jump())
      this.action('下一页', () => this.viewModel.ready && this.viewModel.hasNextPage,
        () => this.viewModel.turnPage(1))
    }
  }

  private jump(): void {
    this.viewModel.goToPage(/^\d+$/.test(this.jumpPage.trim()) ? Number(this.jumpPage.trim()) : 0);
    this.jumpPage = '';
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        this.action('返回书架', () => true, () => this.onBack())
        Text(this.viewModel.book.title).fontSize(17).fontWeight(FontWeight.Medium)
          .fontColor(ReaderTheme.INK).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (this.viewModel.ready) {
          Text(this.viewModel.pageLabel)
            .fontSize(13).fontColor(ReaderTheme.SECONDARY)
        }
        this.action('阅读设置', () => this.viewModel.ready, (): void => { this.settingsController.open(); })
      }
      .width('100%').height(60).padding({ left: 16, right: 16 })
      .backgroundColor(ReaderTheme.SURFACE)
      Stack() {
        this.document()
        if (!this.viewModel.ready) {
          Column({ space: 18 }) {
            if (this.viewModel.busy || !this.viewModel.message) {
              LoadingProgress().width(36).height(36).color(ReaderTheme.BLUE).accessibilityText('正在打开 PDF')
            } else {
              Text(this.viewModel.message).fontSize(15).lineHeight(24).fontColor(ReaderTheme.INK)
                .textAlign(TextAlign.Center).constraintSize({ maxWidth: 420 })
              this.action('重新打开', () => true, () => this.viewModel.retry())
            }
          }
          .width('100%').height('100%').justifyContent(FlexAlign.Center).padding(24)
          .backgroundColor(ReaderTheme.BACKGROUND)
        }
      }
      .width('100%').layoutWeight(1).clip(true).enabled(!this.closing)
      .backgroundColor(ReaderTheme.SUBTLE)
      .onAreaChange((_oldArea: Area, area: Area) => {
        this.viewModel.updateViewport(Number(area.width), Number(area.height));
      })
      Column({ space: 8 }) {
        if (this.viewModel.ready && (this.viewModel.message || this.viewModel.settingsMessage)) {
          Row({ space: 12 }) {
            Text(this.viewModel.message || this.viewModel.settingsMessage).fontSize(12).fontColor(ReaderTheme.DANGER).layoutWeight(1)
            if (this.viewModel.saveFailed) this.action('重试保存', () => true, () => { this.viewModel.saveProgress(); })
          }.width('100%')
        }
        if (this.pageWidth >= 720) {
          Row() {
            this.pageControls()
            Blank()
            this.zoomControls()
          }.width('100%')
        } else {
          this.pageControls()
          this.zoomControls()
        }
      }
      .width('100%').padding({ left: 16, right: 16, top: 10, bottom: 12 })
      .backgroundColor(ReaderTheme.SURFACE)
    }
    .width('100%').height('100%').backgroundColor(ReaderTheme.BACKGROUND)
  }
}
