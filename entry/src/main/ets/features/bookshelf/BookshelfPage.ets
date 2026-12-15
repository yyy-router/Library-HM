import { Book } from '../../domain/model/Book';
import { ReadingTimeViewModel } from '../statistics/ReadingTimeViewModel';
import { ShelfFilter, ShelfSort } from '../../domain/model/ShelfEntry';
import { BookItem } from '../../shared/components/BookItem';
import { BookItemRow, BookItemViewModel } from '../../shared/components/BookItemViewModel';
import { EmptyState } from '../../shared/components/EmptyState';
import { ReaderIcon } from '../../shared/components/ReaderIcon';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';
import { BookshelfViewModel } from './BookshelfViewModel';
import { CoverImageRepository } from '../../domain/service/CoverImageRepository';

@Component
export struct BookshelfPage {
  @ObjectLink readingTime: ReadingTimeViewModel;
  @ObjectLink viewModel: BookshelfViewModel;
  @Prop pageWidth: number = 1000;
  coverImages: CoverImageRepository | undefined = undefined;
  onOpenBook: (book: Book) => void = () => {};
  onDragStateChange: (dragging: boolean) => void = () => {};
  @State private draggedBook: Book | undefined = undefined;
  @State private deleteHovered: boolean = false;

  aboutToDisappear(): void { this.endDrag(); }

  private beginDrag(book: Book): void {
    this.draggedBook = book;
    this.onDragStateChange(true);
  }

  private endDrag(): void {
    const dragging = this.draggedBook !== undefined;
    this.draggedBook = undefined;
    this.deleteHovered = false;
    if (dragging) this.onDragStateChange(false);
  }

  private confirmDelete(book: Book): void {
    this.getUIContext().showAlertDialog({
      title: '从书架删除？',
      message: `《${book.title}》的收藏、阅读历史和本地文件将被移除。`,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '删除', fontColor: ReaderTheme.DANGER,
        action: () => { this.viewModel.removeBook(book); } }
    });
  }

  @Builder
  deleteTarget() {
    Row() {
      Text(this.deleteHovered ? '松手删除' : '拖到这里删除')
        .fontSize(14).fontWeight(FontWeight.Medium)
        .fontColor(this.deleteHovered ? ReaderTheme.DANGER : ReaderTheme.SECONDARY)
    }
    .width(176).height(56)
    .justifyContent(FlexAlign.Center)
    .backgroundColor(this.deleteHovered ? ReaderTheme.DANGER_SURFACE : ReaderTheme.SURFACE)
    .border({ width: 0.5, color: ReaderTheme.LINE }).borderRadius(28)
    .shadow({ radius: 18, color: ReaderTheme.SHADOW, offsetY: 5 })
    .margin({ bottom: 8 })
    .animation({ duration: 160, curve: Curve.EaseOut })
    .transition(TransitionEffect.OPACITY.animation({ duration: 120 }))
    .onDragEnter(() => { this.deleteHovered = true; })
    .onDragMove(() => { this.deleteHovered = true; })
    .onDragLeave(() => { this.deleteHovered = false; })
    .onDrop((event: DragEvent) => {
      const book = this.draggedBook;
      this.endDrag();
      event.setResult(book ? DragResult.DRAG_SUCCESSFUL : DragResult.DRAG_FAILED);
      if (book) this.confirmDelete(book);
    })
  }

  private columns(): number { return this.pageWidth > 1100 ? 4 : this.pageWidth > 600 ? 3 : 2; }
  private gap(): number { return this.pageWidth > 1100 ? 42 : 24; }
  private bookWidth(): number {
    const inset = this.pageWidth > 840 ? 96 : 48;
    return Math.min(190, (Math.min(this.pageWidth, 1280) - inset - 40 -
      (this.columns() - 1) * this.gap()) / this.columns());
  }

  private emptySlots(row: BookItemRow): number[] {
    return [0, 1, 2, 3].slice(0, this.columns() - row.items.length);
  }

  @Builder
  filterButton(label: string, filter: ShelfFilter) {
    Column({ space: 14 }) {
      Row({ space: 6 }) {
        Text(label)
          .fontSize(14)
          .fontWeight(this.viewModel.filter === filter ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.viewModel.filter === filter ? ReaderTheme.INK : ReaderTheme.MUTED)
        if (filter === ShelfFilter.All) {
          Text(`${this.viewModel.books.length}`)
            .fontSize(12)
            .fontColor(ReaderTheme.MUTED)
            .padding({ left: 5, right: 5, top: 2, bottom: 2 })
            .backgroundColor(ReaderTheme.SUBTLE)
            .borderRadius(5)
        }
      }
      Rect().width('100%').height(3)
        .fill(this.viewModel.filter === filter ? ReaderTheme.BLUE : Color.Transparent)
        .radius(2)
    }
    .width(filter === ShelfFilter.All ? 92 : filter === ShelfFilter.Reading ? 82 : 60)
    .padding({ top: 14 })
    .onClick(() => this.viewModel.setFilter(filter))
    .accessibilityText(label)
    .accessibilityDescription(this.viewModel.filter === filter ? '已选中' : '未选中')
  }

  @Builder
  shelfToolbar() {
    Flex({ direction: FlexDirection.Row, wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween,
      alignItems: ItemAlign.Center }) {
      Row({ space: this.pageWidth > 600 ? 28 : 22 }) {
        this.filterButton('全部图书', ShelfFilter.All)
        this.filterButton('正在阅读', ShelfFilter.Reading)
        this.filterButton('已读完', ShelfFilter.Finished)
      }
      Row({ space: 10 }) {
        TextInput({ placeholder: '在书架中搜索', text: this.viewModel.query })
          .fontSize(12)
          .width(this.pageWidth > 600 ? 160 : 145)
          .height(36)
          .fontColor(ReaderTheme.INK)
          .placeholderColor(ReaderTheme.MUTED)
          .backgroundColor(ReaderTheme.SUBTLE)
          .borderRadius(9)
          .onChange((value: string) => this.viewModel.setQuery(value))
        Select([{ value: '最近收藏/阅读' }, { value: '书名排序' }, { value: '阅读进度' }])
          .selected(this.viewModel.sort)
          .value(this.viewModel.sort === ShelfSort.Title ? '书名排序' :
            this.viewModel.sort === ShelfSort.Progress ? '阅读进度' : '最近收藏/阅读')
          .font({ size: 12 })
          .fontColor(ReaderTheme.MUTED)
          .backgroundColor(ReaderTheme.SURFACE)
          .onSelect((index: number) => this.viewModel.setSort(index))
      }
      .padding({ top: 7, bottom: 7 })
    }
    .width('100%')
    .border({ width: { bottom: 1 }, color: ReaderTheme.LINE })
  }

  @Builder
  shelfRow(row: BookItemRow) {
    Column() {
      Row({ space: this.gap() }) {
        ForEach(row.items, (item: BookItemViewModel) => {
          Column() {
            BookItem({ viewModel: item, coverImages: this.coverImages,
              lastRead: item.book.id === this.viewModel.lastReadBookId,
              bookWidth: this.bookWidth(), actionEnabled: !this.viewModel.busy && this.viewModel.removingBookId !== item.book.id,
              dragEnabled: !this.viewModel.removingBookId,
              onAction: (book: Book) => this.onOpenBook(book),
              onDownload: (book: Book) => { this.viewModel.downloadBook(book); },
              onCancel: (book: Book) => this.viewModel.cancelDownload(book),
              onDragBook: (book: Book) => this.beginDrag(book), onDragBookEnd: () => this.endDrag() })
          }
          .layoutWeight(1)
        }, (item: BookItemViewModel) => item.book.id)
        ForEach(this.emptySlots(row), (slot: number) => {
          Blank().layoutWeight(1)
        }, (slot: number) => `${slot}`)
      }
      .width('100%')
      .alignItems(VerticalAlign.Bottom)
      .padding({ left: 20, right: 20, top: 28 })
      // Rect's default black fill would cover the gradient background on device.
      Row()
        .width('100%')
        .height(14)
        .borderRadius(3)
        .backgroundColor(ReaderTheme.SHELF_MIDDLE)
        .linearGradient({ angle: 180, colors: [[ReaderTheme.SHELF_TOP, 0], [ReaderTheme.SHELF_MIDDLE, 0.5], [ReaderTheme.SHELF_BOTTOM, 1]] })
        .shadow({ radius: 8, color: ReaderTheme.SHADOW, offsetY: 5 })
    }
    .width('100%')
    .linearGradient({ angle: 180, colors: [[ReaderTheme.SURFACE, 0], [ReaderTheme.SUBTLE, 1]] })
    .borderRadius(12)
    .margin({ bottom: 32 })
  }

  @Builder
  readingSummary() {
    Column() {
      Text(this.readingTime.label).fontSize(23).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%').height(112).justifyContent(FlexAlign.Center)
    .padding({ left: 24, right: 24 }).backgroundColor(ReaderTheme.SURFACE)
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
    Refresh({ refreshing: false, builder: (): void => { this.readingSummary(); } }) {
    Scroll() {
      Column({ space: 18 }) {
        Row({ space: 12 }) {
          Column({ space: 8 }) {
            Text('我的书架').fontSize(32).fontWeight(FontWeight.Bold).fontColor(ReaderTheme.INK)
            Text(`共 ${this.viewModel.books.length} 本图书 · ${this.viewModel.readingCount} 本正在阅读`)
              .fontSize(13).fontColor(ReaderTheme.SECONDARY)
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          Button({ type: ButtonType.Normal }) {
            Row({ space: 8 }) {
              if (this.viewModel.importing) {
                LoadingProgress().width(19).height(19).color(ReaderTheme.ON_ACCENT)
              } else {
                ReaderIcon({ name: 'plus', iconSize: 19 })
              }
              Text(this.viewModel.importing ? this.viewModel.importProgress < 0 ? '选择文件' :
                this.viewModel.importProgress >= 1 ? '正在保存' : `导入中 ${Math.round(this.viewModel.importProgress * 100)}%` : '导入图书')
                .fontSize(14).fontColor(ReaderTheme.ON_ACCENT)
            }
          }
          .height(46)
          .padding({ left: 20, right: 20 })
          .backgroundColor(ReaderTheme.BLUE)
          .borderRadius(12)
          .enabled(!this.viewModel.busy && !this.viewModel.loadFailed && !this.viewModel.removingBookId)
          .onClick(() => { this.viewModel.importBook(); })
        }
        .width('100%')
        .margin({ bottom: 8 })
        this.shelfToolbar()
        if (this.readingTime.message) {
          Row({ space: 12 }) {
            Text(this.readingTime.message).fontSize(13).fontColor(ReaderTheme.DANGER).layoutWeight(1)
            Button('重试统计', { type: ButtonType.Normal }).fontSize(13).fontColor(ReaderTheme.BLUE)
              .backgroundColor(ReaderTheme.BLUE_TINT).borderRadius(10).enabled(!this.readingTime.busy)
              .onClick(() => { this.readingTime.load(); })
          }.width('100%')
        }
        if (this.viewModel.message.length > 0) {
          Text(this.viewModel.message).fontSize(13).fontColor(ReaderTheme.BLUE).width('100%')
        }
        if (this.viewModel.loadFailed) {
          Button('重试加载书架').backgroundColor(ReaderTheme.BLUE).fontColor(ReaderTheme.ON_ACCENT)
            .onClick(() => { this.viewModel.load(); })
        } else if (this.viewModel.busy && this.viewModel.entries.length === 0) {
          LoadingProgress().width(30).height(30).color(ReaderTheme.BLUE)
        } else if (this.viewModel.entries.length === 0) {
          EmptyState({ title: this.viewModel.books.length > 0 ? '没有符合条件的图书' : '书架还是空的',
            description: this.viewModel.books.length > 0 ? '换个关键词或阅读状态试试。' : '导入图书，或从首页搜索结果加入书架。' })
        } else {
          Column() {
            ForEach(this.viewModel.cardRows(this.columns()), (row: BookItemRow) => {
              this.shelfRow(row)
            }, (row: BookItemRow) => row.id)
          }
          .width('100%')
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 1280 })
      .alignItems(HorizontalAlign.Start)
      .padding({ left: this.pageWidth > 840 ? 48 : 24, right: this.pageWidth > 840 ? 48 : 24, top: 32, bottom: 96 })
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Auto)
    .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
    }
    .width('100%').height('100%').clip(true)
    .refreshOffset(112).pullToRefresh(false).pullDownRatio(0.7)
      if (this.draggedBook) this.deleteTarget()
    }
    .width('100%').height('100%')
  }
}
