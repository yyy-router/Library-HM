import { EpubBookmark } from '../../domain/model/EpubBookmark';
import { ReaderTheme } from '../../shared/theme/ReaderTheme';
import { EpubBookmarksViewModel } from './EpubBookmarksViewModel';
import { EpubReaderViewModel } from './EpubReaderViewModel';

@CustomDialog
export struct EpubBookmarksDialog {
  controller?: CustomDialogController;
  @ObjectLink viewModel: EpubBookmarksViewModel;
  @ObjectLink reader: EpubReaderViewModel;
  onClose: () => void = () => {};

  private afterDiscard(action: () => void): void {
    if (this.viewModel.working) return;
    if (!this.viewModel.dirty) { action(); return; }
    const session = this.viewModel.session;
    this.getUIContext().showAlertDialog({ title: '备注尚未保存', message: '放弃修改后继续？',
      primaryButton: { value: '继续编辑', action: (): void => {} },
      secondaryButton: { value: '放弃修改', action: (): void => {
        if (session !== this.viewModel.session || this.viewModel.working) return;
        this.viewModel.discardDraft();
        action();
      } } });
  }

  private confirmRemoval(mark: EpubBookmark): void {
    const session = this.viewModel.session;
    const message = this.viewModel.editorLocator === mark.locator && this.viewModel.dirty ?
      '书签及尚未保存的备注修改都会删除。' : '该书签的备注也会删除。';
    this.getUIContext().showAlertDialog({ title: '删除书签？', message,
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: { value: '删除', action: (): void => {
        if (session === this.viewModel.session) this.viewModel.remove(mark);
      } } });
  }

  private async jump(mark: EpubBookmark): Promise<void> {
    const session = this.viewModel.session;
    const jumped = await this.viewModel.jump(mark, (item: EpubBookmark) => this.reader.goToBookmark(item));
    if (jumped && session === this.viewModel.session) this.onClose();
  }

  @Builder
  textAction(label: string, action: () => void, enabled: () => boolean = () => true, danger: boolean = false) {
    Button(label, { type: ButtonType.Normal }).height(34).fontSize(13)
      .fontColor(danger ? ReaderTheme.DANGER : ReaderTheme.BLUE).backgroundColor(Color.Transparent)
      .enabled(!this.viewModel.working && enabled()).onClick(action)
  }

  @Builder
  bookmarkRow(mark: EpubBookmark) {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 6 }) {
          Text(mark.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (mark.note) {
            Text(mark.note).fontSize(13).lineHeight(20).fontColor(ReaderTheme.SECONDARY)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          Text(new Date(mark.createdAt).toLocaleString()).fontSize(12).fontColor(ReaderTheme.MUTED)
          if (!this.reader.hasBookmarkChapter(mark)) Text('该章节已不可用').fontSize(12).fontColor(ReaderTheme.MUTED)
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 12, bottom: 12 })
      }.layoutWeight(1).backgroundColor(Color.Transparent).padding(0)
        .enabled(!this.viewModel.working && this.reader.hasBookmarkChapter(mark))
        .accessibilityDescription('跳转到书签')
        .onClick((): void => {
          if (this.reader.hasBookmarkChapter(mark)) this.afterDiscard((): void => { this.jump(mark); });
        })
      this.textAction('编辑', (): void => { this.afterDiscard((): void => { this.viewModel.edit(mark); }); },
        () => this.viewModel.editorLocator !== mark.locator)
      this.textAction('删除', (): void => { this.confirmRemoval(mark); }, () => true, true)
    }.width('100%').border({ width: { bottom: 1 }, color: ReaderTheme.LINE })
  }

  @Builder
  noteEditor() {
    Column({ space: 10 }) {
      Row() {
        Text(this.viewModel.existing ? '编辑书签' : '标记当前位置').fontSize(16).fontColor(ReaderTheme.INK).layoutWeight(1)
        if (!this.viewModel.editingCurrent) {
          this.textAction('当前位置', (): void => { this.afterDiscard((): void => { this.viewModel.selectCurrent(); }); })
        }
      }.width('100%')
      Text(this.viewModel.editorTitle).fontSize(13).fontColor(ReaderTheme.SECONDARY).width('100%')
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      TextArea({ text: this.viewModel.draft, placeholder: '添加备注（可选）' })
        .height(100).width('100%').fontSize(15).fontColor(ReaderTheme.INK)
        .placeholderColor(ReaderTheme.MUTED).backgroundColor(ReaderTheme.SURFACE).borderRadius(12)
        .accessibilityText('书签备注').maxLength(EpubBookmark.MAX_NOTE_LENGTH).enabled(!this.viewModel.working)
        .onChange((value: string) => { this.viewModel.draft = value; })
      Row() {
        Text(`${this.viewModel.draft.length} / ${EpubBookmark.MAX_NOTE_LENGTH}`).fontSize(12).fontColor(ReaderTheme.MUTED).layoutWeight(1)
        Button(this.viewModel.saving ? '正在保存…' : '保存书签', { type: ButtonType.Normal })
          .height(38).fontSize(14).fontColor(ReaderTheme.ON_ACCENT).backgroundColor(ReaderTheme.BLUE).borderRadius(10)
          .enabled(!this.viewModel.working).onClick((): void => { this.viewModel.save(); })
      }.width('100%')
    }.padding(16).width('100%').backgroundColor(ReaderTheme.SUBTLE).borderRadius(16)
  }

  build() {
    Column({ space: 16 }) {
      Row() {
        Text('书签与备注').fontSize(22).fontWeight(FontWeight.Medium).fontColor(ReaderTheme.INK).layoutWeight(1)
        this.textAction('关闭', (): void => { this.onClose(); })
      }.width('100%')
      Scroll() {
        Column({ space: 14 }) {
          if (this.viewModel.loading || this.viewModel.jumping) {
            LoadingProgress().width(28).height(28).color(ReaderTheme.BLUE)
              .accessibilityText(this.viewModel.jumping ? '正在跳转到书签' : '正在读取书签')
          }
          if (this.viewModel.loaded) {
            this.noteEditor()
            Text(`全部书签 · ${this.viewModel.items.length}`).fontSize(14).fontColor(ReaderTheme.SECONDARY).width('100%')
            if (!this.viewModel.items.length) Text('还没有书签，可以先标记当前位置。').fontSize(14).fontColor(ReaderTheme.MUTED).width('100%')
            ForEach(this.viewModel.items, (mark: EpubBookmark) => { this.bookmarkRow(mark) },
              (mark: EpubBookmark) => `${mark.locator}:${mark.updatedAt}:${mark.title}:${mark.note}`)
          }
          if (this.viewModel.message) {
            Text(this.viewModel.message).fontSize(13).fontColor(ReaderTheme.DANGER).width('100%')
            if (!this.viewModel.loaded) this.textAction('重试读取', (): void => { this.viewModel.load(); })
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto).align(Alignment.TopStart)
    }.padding(24).width('90%').height('80%').constraintSize({ maxWidth: 560, maxHeight: 680 })
      .backgroundColor(ReaderTheme.SURFACE).borderRadius(22)
  }
}
