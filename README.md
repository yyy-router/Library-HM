# Library-HM

面向鸿蒙平板的原生阅读器，将在线找书、本地书架与 PDF / EPUB 阅读放在一起。

[![CI](https://github.com/yyy-router/Library-HM/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yyy-router/Library-HM/actions/workflows/ci.yml)
![HarmonyOS](https://img.shields.io/badge/HarmonyOS-5.0.4%2B%20%7C%20API%2016-0A59F7)
![ArkTS](https://img.shields.io/badge/ArkTS-ArkUI-3178C6)
![Native](https://img.shields.io/badge/Native-C%2B%2B17-00599C)

[功能](#功能) · [界面预览](#界面预览) · [开发](#开发) · [后续计划](#后续计划)

## 功能

- **找书与收藏**：热门图书、个性化推荐、搜索与滚动分页，查看详情后收藏到书架。
- **本地书架**：导入本地或下载 PDF / EPUB，查看阅读进度，按最近收藏或阅读排序，支持筛选、搜索和长按拖动删除。
- **PDF 阅读**：连续滚动或单页翻书，横屏自适应双页；支持缩放、跳页、页书签和备注，可选扫描件清晰度增强。
- **EPUB 阅读**：原生 Reader Kit 排版，支持目录、字号调整、滑动翻页及阅读位置恢复。
- **阅读记录**：自动保存进度；在书架顶部下拉查看本机累计阅读小时数。
- **系统主题与本地存储**：界面和阅读正文跟随系统亮暗模式；已有文件可离线阅读，书架独立于账号，会话使用鸿蒙 ASSET 安全存储。

收藏用于保存书目，下载完成后才能阅读。清晰度增强仅用于 PDF 翻书视图，默认关闭，处理不改写原文件。

在「书架 → 导入图书」选择一个不超过 1 GiB 的 PDF 或 EPUB。应用保存副本，并提取可用的书名、作者和封面。重复导入保留已有进度，副本丢失时可重新导入同一文件恢复阅读。导入和离线阅读均无需登录。

## 界面预览

| 首页 · 搜索与推荐 | 书架 · 收藏与阅读进度 |
| :---: | :---: |
| [![首页搜索与推荐](docs/screenshots/home.jpeg)](docs/screenshots/home.jpeg) | [![本地书架与阅读进度](docs/screenshots/bookshelf.jpeg)](docs/screenshots/bookshelf.jpeg) |

| PDF 单页阅读 | EPUB 阅读 | 阅读设置 |
| :---: | :---: | :---: |
| [![PDF 单页翻书视图](docs/screenshots/pdf-reading.jpeg)](docs/screenshots/pdf-reading.jpeg) | [![EPUB 原生阅读视图](docs/screenshots/epub-reading.jpeg)](docs/screenshots/epub-reading.jpeg) | [![PDF 视图与清晰度设置](docs/screenshots/pdf-settings.jpeg)](docs/screenshots/pdf-settings.jpeg) |

<details>
<summary>书籍详情</summary>

[![书籍简介、出版信息与收藏入口](docs/screenshots/details.jpeg)](docs/screenshots/details.jpeg)

</details>

## 开发

应用使用 **ArkTS + ArkUI**，采用 Stage 模型。PDF 接入 PDFKit，EPUB 接入 Reader Kit，扫描件增强在独立 Worker 中调用 C++，ARM64 使用 NEON 加速。

1. 克隆仓库：

   ```bash
   git clone https://github.com/yyy-router/Library-HM.git
   ```

2. 使用 DevEco Studio 打开仓库根目录，安装对应 HarmonyOS SDK 并同步依赖。工程兼容及目标版本为 **HarmonyOS 5.0.4（API 16）**，设备类型为平板。
3. 构建 `entry` 模块。部署到设备前配置本地签名，密钥与签名配置不提交到仓库；配置方法见 [CI/CD 与构建指南](docs/ci.md#本地调试签名)。

EPUB 阅读的运行要求见 [Reader Kit 官方说明](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/reader-introduction/)。

### 质量检查

需要 **Node.js 24–26** 与 PowerShell。Windows 使用系统自带的 Windows PowerShell 5.1；Linux / macOS 需要 PowerShell 7，并确保 `pwsh` 位于 PATH。

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run ci
```

修改原生增强算法后，另执行 `npm run test:clarity-native`，需要宿主 C++17 编译器。

GitHub Actions 提供 **Quality Gate** 与 **HarmonyOS Gate**，分别检查工程、业务逻辑与原生像素对照，以及官方 Code Linter 和 Hvigor 编译。Node.js 检查与原生构建分开执行。

更多环境要求、工具版本和签名配置见 [构建指南](docs/ci.md)，参与协作前请阅读 [项目约定](AGENTS.md)。

## 后续计划

- [ ] EPUB 书签与备注。
- [ ] 大型与异常文档兼容、阅读性能优化。

加密或需要证书的 PDF 暂不支持。
