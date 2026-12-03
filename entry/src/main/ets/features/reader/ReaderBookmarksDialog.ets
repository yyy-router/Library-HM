import { ReaderBookmarksViewModel } from './ReaderBookmarksViewModel';
import { ReaderViewModel } from './ReaderViewModel';
import { PageBookmark } from '../../domain/model/PageBookmark';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';

@CustomDialog
export struct ReaderBookmarksDialog {
  controller?: CustomDialogController;
  @ObjectLink viewModel: ReaderBookmarksViewModel;
  @ObjectLink reader: ReaderViewModel;
  onClose: () => void = () => {};
  @State private jumping: boolean = false;

  private afterDiscard(action: () => void): void {
    if (this.viewModel.saving || this.jumping) return;
    if (!this.viewModel.dirty) { action(); return; }
    const session = this.viewModel.session;
    this.getUIContext().showAlertDialog({ title: '备注尚未保存', message: '放弃修改后继续？',
      primaryButton: { value: '继续编辑', action: (): void => {} },
      secondaryButton: { value: '放弃修改', action: (): void => {
        if (session === this.viewModel.session) { this.viewModel.discardDraft(); action(); }
      } } });
  }

  private remove(item: PageBookmark): void {
    if (this.viewModel.saving || this.jumping) return;
    const session = this.viewModel.session;
    this.getUIContext().showAlertDialog({ title: `删除第 ${item.pageIndex + 1} 页书签？`, message: '该书签的备注也会删除。',
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: { value: '删除', action: (): void => {
        if (session === this.viewModel.session) this.viewModel.remove(item);
      } } });
  }

  private async jump(item: PageBookmark): Promise<void> {
    const session = this.viewModel.session;
    this.jumping = true;
    try {
      const accepted = await this.reader.goToBookmark(item);
      if (session !== this.viewModel.session) return;
      if (accepted) this.onClose(); else this.viewModel.message = '暂时无法跳转此书签，请重试。';
    } finally { this.jumping = false; }
  }

  private edit(item: PageBookmark): void {
    if (!this.viewModel.canJump(item) || item.pageIndex === this.viewModel.editorPageIndex) return;
    this.afterDiscard((): void => { this.viewModel.selectPage(item.pageIndex); });
  }

  @Builder
  textAction(label: string, action: () => void, danger: boolean = false, enabled: () => boolean = () => true) {
    Button(label, { type: ButtonType.Normal }).height(34).fontSize(13)
      .fontColor(danger ? ReaderTheme.DANGER : ReaderTheme.BLUE).backgroundColor(Color.Transparent)
      .enabled(!this.viewModel.saving && !this.jumping && enabled()).onClick(action)
  }

  @Builder
  bookmark(item: PageBookmark) {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 7 }) {
          Text(`第 ${item.pageIndex + 1} 页`).fontSize(16).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK)
          Text(item.note || '无备注').fontSize(13).lineHeight(20).fontColor(ReaderTheme.SECONDARY)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (!this.viewModel.canJump(item)) Text('超出当前文档页数').fontSize(12).fontColor(ReaderTheme.MUTED)
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 14, bottom: 14 })
      }.layoutWeight(1).backgroundColor(Color.Transparent).padding(0)
        .enabled(!this.viewModel.saving && !this.jumping && this.viewModel.canJump(item))
        .accessibilityText(`跳转到第 ${item.pageIndex + 1} 页书签`)
        .onClick(() => this.afterDiscard((): void => { this.jump(item); }))
      this.textAction('编辑', (): void => { this.edit(item); }, false, () => this.viewModel.canJump(item))
      this.textAction('删除', (): void => { this.remove(item); }, true)
    }.width('100%').border({ width: { bottom: 1 }, color: ReaderTheme.LINE })
  }

  build() {
    Column({ space: 16 }) {
      Row() {
        Text('书签与备注').fontSize(22).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK).layoutWeight(1)
        this.textAction('关闭', (): void => { this.onClose(); })
      }.width('100%')
      Scroll() {
        Column({ space: 16 }) {
          if (this.viewModel.loading) {
            LoadingProgress().width(30).height(30).color(ReaderTheme.BLUE).accessibilityText('正在读取书签')
          }
          if (this.viewModel.loaded) {
            Column({ space: 12 }) {
              Row() {
                Text(`${this.viewModel.existing ? '编辑' : '标记'}第 ${this.viewModel.editorPageIndex + 1} 页`)
                  .fontSize(16).fontColor(ReaderTheme.INK).layoutWeight(1)
                this.textAction(`当前第 ${this.viewModel.currentPageNumber} 页`, (): void => {
                  if (this.viewModel.editorPageIndex + 1 === this.viewModel.currentPageNumber) return;
                  this.afterDiscard((): void => { this.viewModel.selectCurrentPage(); });
                })
              }.width('100%')
              TextArea({ text: this.viewModel.draft, placeholder: '添加备注（可选）' })
                .id('bookmark-note').accessibilityText('书签备注')
                .height(100).width('100%').fontSize(15).fontColor(ReaderTheme.INK)
                .placeholderColor(ReaderTheme.MUTED).backgroundColor(ReaderTheme.SURFACE).borderRadius(12)
                .maxLength(PageBookmark.MAX_NOTE_LENGTH).enabled(!this.viewModel.saving && !this.jumping)
                .onChange((value: string) => { this.viewModel.draft = value; })
              Row() {
                Text(`${this.viewModel.draft.length} / ${PageBookmark.MAX_NOTE_LENGTH}`).fontSize(12).fontColor(ReaderTheme.MUTED).layoutWeight(1)
                Button(this.viewModel.saving ? '正在保存…' : '保存书签', { type: ButtonType.Normal })
                  .height(38).fontSize(14).fontColor(ReaderTheme.ON_ACCENT).backgroundColor(ReaderTheme.BLUE).borderRadius(10)
                  .enabled(!this.viewModel.saving && !this.jumping).onClick((): void => { this.viewModel.save(); })
              }.width('100%')
            }.padding(16).width('100%').backgroundColor(ReaderTheme.SUBTLE).borderRadius(16)
            Text(`全部书签 · ${this.viewModel.items.length}`).fontSize(14).fontColor(ReaderTheme.SECONDARY).width('100%')
            if (this.viewModel.items.length === 0) {
              Text('还没有书签，可以先标记当前页。').fontSize(14).fontColor(ReaderTheme.MUTED).width('100%').padding({ top: 12, bottom: 24 })
            }
            // 书签是不可变快照；备注变化时更新对应行，避免复用旧文本。
            ForEach(this.viewModel.items, (item: PageBookmark) => { this.bookmark(item) },
              (item: PageBookmark) => `${item.pageIndex}:${item.updatedAt}:${item.note}`)
          }
          if (this.viewModel.message) {
            Text(this.viewModel.message).fontSize(13).lineHeight(20).fontColor(ReaderTheme.DANGER).width('100%')
            if (!this.viewModel.loaded) this.textAction('重试读取', (): void => { this.viewModel.load(); })
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto).align(Alignment.TopStart)
    }.padding(24).width('90%').height('80%').constraintSize({ maxWidth: 560, maxHeight: 680 })
      .backgroundColor(ReaderTheme.SURFACE).borderRadius(22)
  }
}
