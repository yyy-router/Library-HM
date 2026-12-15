import { Book } from '../../domain/model/Book';
import { DownloadState } from '../../domain/model/ShelfEntry';
import { ReaderTheme } from '../theme/ReaderTheme';
import { BookCover } from './BookCover';
import { CoverImageRepository } from '../../domain/service/CoverImageRepository';
import { BookItemViewModel } from './BookItemViewModel';

@Component
export struct BookItem {
  @ObjectLink viewModel: BookItemViewModel;
  @Prop actionEnabled: boolean = true;
  coverImages: CoverImageRepository | undefined = undefined;
  @Prop lastRead: boolean = false;
  @Prop bookWidth: number = 190;
  @Prop dragEnabled: boolean = true;
  onAction: (book: Book) => void = () => {};
  onDownload: (book: Book) => void = () => {};
  onCancel: (book: Book) => void = () => {};
  onDragBook: (book: Book) => void = () => {};
  onDragBookEnd: () => void = () => {};

  @Builder
  draggingBookPreview() {
    Text(this.viewModel.book.title)
      .fontSize(14).fontColor(ReaderTheme.INK)
      .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      .width(180).padding(16).backgroundColor(ReaderTheme.SURFACE).borderRadius(12)
      .border({ width: 1, color: ReaderTheme.LINE })
  }

  private actionLabel(): string {
    if (this.viewModel.book.hasLocalFile()) return this.viewModel.progress > 0 ? '继续阅读' : '开始阅读';
    if (!this.viewModel.book.source && !this.viewModel.book.isDemo) return '重新导入';
    if (this.viewModel.download.state === DownloadState.Saving) return '正在保存';
    if (this.viewModel.download.state === DownloadState.Canceling) return '正在取消';
    if (this.viewModel.download.state === DownloadState.Downloading) return this.viewModel.download.progress < 0 ?
      `取消下载${this.viewModel.download.receivedBytes > 0 ? ` · ${(this.viewModel.download.receivedBytes / 1048576).toFixed(1)} MB` : ''}` :
      `取消下载 · ${Math.round(this.viewModel.download.progress * 100)}%`;
    return this.viewModel.download.state === DownloadState.Failed ? '重试下载' : '下载';
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.TopEnd }) {
        BookCover({ book: this.viewModel.book, fixedRatio: 0.75, coverImages: this.coverImages })
        if (this.lastRead) {
          Text('上次读到')
            .fontSize(12)
            .fontColor(ReaderTheme.ON_ACCENT)
            .padding({ top: 8, bottom: 10, left: 9, right: 9 })
            .backgroundColor(ReaderTheme.BLUE)
            .borderRadius({ bottomLeft: 6, bottomRight: 6 })
            .margin({ right: 10 })
        }
      }
      .width('100%')
      Column({ space: 5 }) {
        Text(this.viewModel.book.title)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(ReaderTheme.INK)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Text(this.viewModel.book.author)
          .fontSize(12)
          .fontColor(ReaderTheme.MUTED)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Blank()
        Row() {
          Text(this.viewModel.progress >= 1 ? '已读完' : this.viewModel.progress > 0 ? `已读 ${Math.round(this.viewModel.progress * 100)}%` :
            this.viewModel.book.hasLocalFile() ? '还未翻开' : !this.viewModel.book.source && !this.viewModel.book.isDemo ? '文件缺失' : '未下载')
            .fontSize(12)
            .fontColor(this.viewModel.progress > 0 ? ReaderTheme.BLUE : ReaderTheme.MUTED)
            .layoutWeight(1)
          if (this.viewModel.book.formatLabel) {
            Text(this.viewModel.book.formatLabel)
              .maxLines(1)
              .constraintSize({ maxWidth: 66 })
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .fontSize(12)
              .fontColor(ReaderTheme.MUTED)
          }
        }
        .width('100%')
        Button(this.actionLabel(), { type: ButtonType.Normal })
          .width('100%')
          .height(30)
          .fontSize(12)
          .fontColor(ReaderTheme.BLUE)
          .backgroundColor(ReaderTheme.BLUE_TINT)
          .borderRadius(6)
          .enabled(this.viewModel.download.state !== DownloadState.Saving && this.viewModel.download.state !== DownloadState.Canceling)
          .accessibilityText(`${this.actionLabel()}《${this.viewModel.book.title}》`)
          .onClick(() => {
            if (this.viewModel.download.state === DownloadState.Downloading) this.onCancel(this.viewModel.book);
            else if (this.viewModel.book.hasLocalFile()) this.onAction(this.viewModel.book);
            else this.onDownload(this.viewModel.book);
          })
      }
      .height(148)
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 14, right: 12, top: 14, bottom: 14 })
      .backgroundColor(ReaderTheme.SUBTLE)
      Progress({ value: (this.viewModel.download.state === DownloadState.Downloading ?
        Math.max(0, this.viewModel.download.progress) : this.viewModel.progress) * 100, total: 100, type: ProgressType.Linear })
        .width('100%')
        .height(4)
        .style({ strokeWidth: 4 })
        .color(ReaderTheme.BLUE)
        .backgroundColor(ReaderTheme.TRACK)
        .accessibilityText(this.viewModel.download.state === DownloadState.Downloading ?
          this.viewModel.download.progress < 0 ? `已下载 ${(this.viewModel.download.receivedBytes / 1048576).toFixed(1)} MB，总大小未知` :
            `下载进度 ${Math.round(this.viewModel.download.progress * 100)}%` : `阅读进度 ${Math.round(this.viewModel.progress * 100)}%`)
    }
    .width(this.bookWidth)
    .border({ width: 1, color: ReaderTheme.LINE })
    .borderRadius({ topLeft: 3, topRight: 8, bottomLeft: 3, bottomRight: 7 })
    .backgroundColor(ReaderTheme.SURFACE)
    .clip(true)
    .shadow({ radius: 9, color: ReaderTheme.SHADOW, offsetX: 4, offsetY: 5 })
    .enabled(this.actionEnabled)
    .draggable(this.actionEnabled && this.dragEnabled)
    .onDragStart((_event: DragEvent): DragItemInfo => {
      this.onDragBook(this.viewModel.book);
      return { builder: () => { this.draggingBookPreview(); } };
    })
    .onDragEnd(() => this.onDragBookEnd())
    .accessibilityDescription(this.viewModel.book.hasLocalFile() ? '已有本地文件' :
      !this.viewModel.book.source && !this.viewModel.book.isDemo ? '本地文件缺失，请重新导入' : '已收藏，下载后可阅读')
  }
}
