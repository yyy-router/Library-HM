import { PdfView, pdfService, pdfViewManager } from '@kit.PDFKit';

// 原生文档节点只接收稳定控制器，页码、增强和触摸状态不驱动其重新配置。
@Component
export struct HarmonyPdfSurface {
  @StorageProp('appDarkMode') private darkMode: boolean = false;
  controller: pdfViewManager.PdfController | undefined = undefined;
  onReady: () => void = () => {};

  build() {
    if (this.controller) {
      PdfView({ controller: this.controller, pageLayout: pdfService.PageLayout.LAYOUT_SINGLE,
        isContinuous: true, showScroll: true, pageFit: pdfService.PageFit.FIT_WIDTH })
        .width('100%').height('100%')
        .renderGroup(this.darkMode)
        .invert(this.darkMode ? 0.9 : 0)
        .hueRotate(this.darkMode ? 180 : 0)
        .onAppear(() => this.onReady())
    }
  }
}
