# CI/CD 与代码门禁

关联 [Issue #4](https://github.com/yyy-router/Library-HM/issues/4)。

## 自动门禁

工作流统一为 `.github/workflows/ci.yml`，包含两个并行检查：

- **Quality Gate**：工程与资源检查、分层检查、文件检查、纯逻辑类型检查、回归测试，以及宿主 C++ 编译与原生增强像素对照。
- **HarmonyOS Gate**：安装鸿蒙依赖、官方 Code Linter 检查、Hvigor 原生编译和产物保存。

触发条件：所有分支推送、面向 `main` 的 PR，以及手动执行。PR 新建、代码更新、重新打开、标题或描述修改、退出草稿状态时均重新检查。没有按文件路径跳过任务，也不允许忽略检查失败。

两个检查均运行在 GitHub 托管的 `ubuntu-24.04` 上，不需要自托管 runner、华为账号或签名密钥。PR 检查默认检出 GitHub 生成的合并版本；工作流使用只读 token，不保留 Git 检出凭据。

## 基础检查范围

| 检查 | 能发现的问题 |
| --- | --- |
| 工程配置 | JSON/JSON5 语法错误、模块名称不一致、缺失默认产品、Ability 入口或页面文件 |
| 资源与导入引用 | 缺失字符串/颜色/图标/页面配置、失效的相对导入、Windows 下容易遗漏的路径大小写错误 |
| 分层依赖 | 业务模型依赖 UI/SDK、数据层反向依赖页面、页面绕过仓库接口直接创建数据实现、ViewModel 直接引用 SDK |
| 文件与基础格式 | 忽略文件被强制纳入版本控制、子目录中的签名配置、大小写扩展名的私钥与证书、部分明显硬编码密钥、尾随空白、冲突标记、无效 UTF-8 |
| 工作流配置与规则 | YAML 错误、可变 Action 标签、过大的 token 写权限、缺少超时、跳过原生检查、错误的必需检查名称或来源应用 |
| PR 规范 | 中文 Conventional Commits 标题、描述中的 `Closes #<issue>`，仅在 PR 事件检查 |
| 纯逻辑类型检查 | 业务模型、仓库、演示实现、ViewModel 的严格 TypeScript 类型错误 |
| 逻辑回归 | 搜索过滤、清空后的迟到响应与错误丢弃、新搜索或登录的忙碌状态隔离、书架去重、演示导入、历史恢复、下载/重试、未下载阅读拦截、离线本地文件、登录密码清理 |
| 本地文件导入回归 | 文件选择取消、分块复制与格式校验、重复导入与进度保留、登记失败清理、导入期间的下载状态和缺失文件状态、书名与封面提取。文件操作使用桌面磁盘，鸿蒙文件选择器和图像接口使用替身 |
| 网络与会话回归 | 查询/表单/JSON、状态码、错误脱敏、取消与句柄释放、真实仓库装配、鉴权与业务失败、会话恢复/删除、ASSET SDK 契约；稀疏书目、匿名热门、封面无鉴权/缓存/去重/失败重试与体积限制 |
| API 池与迁移回归 | 精确同源白名单、有限切换与总预算、冷却及迟到完成、匿名共享探测、登录/下载链接单次提交、取消/登出隔离、ASSET 旧记录迁移、跨镜像收藏与历史保留、响应域名解析；RCP 替身检查关闭重定向、无 Cookie、字节上限和资源释放 |
| 下载与文件回归 | 流式分块、长度与大小限制、超时/取消/迟到回调、文件域名无 API 凭证、下载额度与链接错误、PDF/EPUB 基础结构、实际磁盘短写/短读、落盘登记与恢复清理；SDK 入口采用替身，不代替鸿蒙服务验收 |
| 阅读时长回归 | PDF/EPUB 就绪与前后台计时、跨日及时间变化、重复事件与迟到回调、绝对快照幂等保存、失败重试、小时格式、SQLite 迁移与回滚、删书保留及损坏/未来版本保护 |
| PDF 清晰度回归 | 不同半径 USM 与独立卷积对照、灰度路径与 RGB 等价、浅字对比度与光晕上限、噪点/深底/彩色保护、透明度/边界/大小限制、四页缓存与位图字节预算、Worker 文档复用与串行调度、PixelMap 直传与引用释放、通信失败和迟到回复回收、旧任务隔离与协作取消、前台空闲预取与缓存即时显示、同页去重和足够分辨率复用、设置回滚与关闭等待，以及输出分辨率/绘制范围一致、原生页框比例/倍率/偏移与页组选取、交互持续增强和移动中偏移同步、加载/失败遮罩及同页更新保留、几何暂缺时保持有效增强页框；不代替原生渲染检查 |
| C++ 增强像素对照 | 实际编译 C++ 核心，对照 JavaScript 参考算法检查灰度、彩色、透明、浅底与边界像素、满尺寸图像、取消与输入校验；宿主不支持 NEON 时只验证通用路径，ARM 调试包另做有界的标量/SIMD 启动校验 |
| 书架顺序回归 | 收藏与阅读统一排序、相同时间与时钟回拨、重开恢复、元数据/下载/书签不改变顺序、活动与历史原子写入、schema 3→4 迁移回滚，以及 PDF/EPUB 原位置重开后更新顺序 |
| EPUB 书签回归 | 页首书签与页尾进度分离、相同位置去重、字号调整后按原锚点跳转、备注保存失败保留草稿、旧会话隔离、schema 4→5 迁移回滚与删书清理 |
| 主题资源回归 | 亮暗资源名称对应、普通/次级/弱化文字、选中和未选中导航、按钮的实际配色对比度，图标深色版本；不代替设备渲染验证 |
| 门禁回归 | 在临时副本中故意破坏资源、页面、路径大小写、依赖方向、工作流、合并规则和 PR 信息；资源移动未暂存时检查索引中的旧路径与工作区新资源，保留凭证扫描 |
| 原生脚本回归 | 模拟依赖安装失败、Lint 工具错误、错误报告、报告缺失或损坏、编译失败、HAP 缺失或为空，验证不能误报成功 |
| SDK 完整性回归 | 模拟损坏的 SDK 下载，验证 SHA-256 不匹配时不会解压或执行工具 |

纯逻辑检查将选中的 `.ets` 文件复制到被忽略的 `.local/ci/logic/`，由 TypeScript 编译器检查并生成隔离测试模块。测试中的 `@Observed` 是无行为的替身；它不验证 ArkUI 观察机制、UI 语法、设备能力或真实渲染，也不能代替鸿蒙原生编译。凭证检查只是基础规则扫描，不是完整的泄露检测服务。

`platform/` 与 `app/platform/` 含系统 SDK，不进入纯逻辑编译。`tests/network.test.cjs` 编译实际适配器源码并注入 SDK 替身，检查参数、取消、资源释放和安全存储调用；官方 Lint 与原生编译仍检查完整工程。替身不证明真实 NetworkKit/ASSET 已在设备运行。

辅助工具使用 Node.js 24，依赖版本由 `package-lock.json` 固定，工作流使用 `npm ci --ignore-scripts`。官方 Actions 固定到完整提交 SHA。原生脚本回归使用 PowerShell 中的工具替身，只验证编排和失败处理，不代表 SDK 已实际运行。

## 官方检查与原生编译

`scripts/ci/setup-harmony.sh` 从华为云公开仓库下载固定版本的原始工具包，先核对 SHA-256，再解压执行，不使用第三方重打包 SDK：

| 项目 | 固定值 |
| --- | --- |
| Command Line Tools | `5.1.0.840`，Linux x86_64 |
| 安装包 | `https://repo.huaweicloud.com/harmonyos/ohpm/5.1.0/commandline-tools-linux-x64-5.1.0.840.zip` |
| SHA-256 | `1dcefa4741dc289277560b2802040e0c45b433898d8db453d711d5376e0478f1` |
| 工具包内 SDK | HarmonyOS `5.1.0.125`，API 18 |
| Code Linter | `5.1.140` |
| Java | Temurin 17 |

该 SDK 用于 CI 编译，应用的兼容与目标版本由 `build-profile.json5` 指定为 HarmonyOS 5.0.4（API 16）。原生任务使用工具包配套的 Node.js，与辅助检查的 Node.js 24 分开。

`scripts/ci/build-harmony.ps1` 分阶段执行：

1. **Install**：在工程根目录及 `entry` 中执行 `ohpm install --all`；失败立即停止。
2. **Lint**：按根目录 `code-linter.json5` 检查全部应用 ArkTS 源码，启用通用、性能和安全推荐规则，输出 JSON 报告。当前固定版本没有新版 `--exit-on` 选项，因此脚本解析报告：error 阻止通过，warn/suggestion 保留在报告中；工具错误、无报告、无效报告和未知告警级别同样失败。每轮检查先移除旧报告，防止沿用旧结果。
3. **Build**：运行 `hvigorw clean --no-daemon`，再编译 `entry@default` 的 debug HAP。依赖或编译失败、没有非空的未签名 HAP 均返回失败。

原生门禁最多运行 40 分钟。SDK 安装包约 2 GB，下载超时或校验失败会直接导致门禁失败，不会跳过检查。当前不缓存解压后的 SDK。

产物保留 7 天：

- `.local/ci/reports/codelinter.json`：即使后续检查失败，也尝试保存已经产生的报告。
- `entry/build/default/outputs/default/*-unsigned.hap`：仅原生检查成功后上传；缺失时失败。

产物名包含运行 ID 和重试次数，以区分重复运行。本阶段不签名、不安装到设备、不发布应用商店。

## 本地执行

安装 Node.js 24–26 和 PowerShell 后，在项目根目录执行。脚本回归在 Windows 调用系统自带的 Windows PowerShell 5.1；Linux/macOS 需要安装 PowerShell 7，并确保 `pwsh` 位于 PATH。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run ci
```

也可以分别执行 `npm run check`、`npm run build:logic` 和 `npm test`。Windows 如果限制运行 `npm.ps1`，将命令中的 `npm` 替换为 `npm.cmd`。

修改 C++ 增强核心后另运行 `npm run test:clarity-native`。参考算法仅保存在 `tests/reference/`，不参与应用构建。此命令需要宿主 C++17 编译器：Linux/macOS 使用 `CXX` 指定的编译器或 `c++`；Windows 使用 Visual Studio C++ Build Tools，由 `vswhere` 定位并初始化 x64 编译环境。产物和日志仅写入 `.local/ci/native-clarity/`。该对照步骤也在 `Quality Gate` 的 Ubuntu runner 中执行；`npm run ci` 需要上述 Node.js 与 PowerShell 环境，不要求安装鸿蒙 SDK 或宿主 C++ 编译器。

应用使用小型本地 Native 模块 `libpdf_clarity.so`，类型依赖来自 `entry/src/main/cpp/types/libpdf_clarity`，无需下载图像处理库。修改类型声明后先同步鸿蒙依赖。CMake 为 ARM64 和 x86_64 构建模块，ARM64 启用 NEON，其他架构保留通用实现；像素计算显式启用优化并关闭会改变舍入的浮点快速数学优化。完整原生门禁还会编译实际 Node-API 桥接代码。

根目录的 `package.json` 只管理 CI 开发工具，鸿蒙应用仍使用 `oh-package.json5` 和 DevEco/Hvigor 工具链。

Windows 上工程目录须位于 NTFS 分区，以支持 ohpm 依赖链接；exFAT 不支持所需的链接功能。环境要求见[华为 ohpm 系统平台说明](https://developer.huawei.com/consumer/en/doc/harmonyos-guides-V14/ide-ohpm-system-platform-V14)。迁移目录时保留源码、Git 元数据与本地配置，在新位置重新生成依赖及构建缓存。

本机已配置配套 HarmonyOS SDK、Node.js、JDK、`ohpm`、`hvigorw` 和 `codelinter` 后，可在 PowerShell 中执行原生检查：

```powershell
./scripts/ci/build-harmony.ps1
```

也可分别指定 `-Task Install`、`-Task Lint`、`-Task Build`。Lint 和 Build 单独执行前先完成 Install。Windows 支持 Windows PowerShell 5.1 或 PowerShell 7；Linux 使用 PowerShell 7。

## PDF 增强性能诊断

调试包通过 HiLog 的 `PdfClarityPerf` 标签输出分阶段耗时。DevEco 的日志窗口选择 DEBUG 级别并筛选该标签；也可使用 `hdc shell hilog -x -T PdfClarityPerf` 读取现有缓冲。正式包不输出这些诊断，日志仅包含临时任务序号、阶段、耗时和数值计数，不含书名、文件路径、书目 ID 或像素内容。

| 范围与阶段 | 含义 |
| --- | --- |
| `job / queue` | 主线程串行队列等待；`n1=1` 表示预取任务，`0` 表示当前显示所需任务 |
| `job / parse` | 打开增强处理用的独立 PDF 文档；`n1=1` 表示复用已解析文档 |
| `job / raster` | PDFKit 获取页面并栅格化为位图；`n1/n2` 为输出像素宽高 |
| `job / read` | 获取位图属性、分配缓冲与读取像素 |
| `job / alpha` | 不透明位图的 Alpha 归一化 |
| `job / contrast` | 色阶统计与浅底扫描件对比度处理 |
| `job / sharpen` | C++ 高斯 USM 锐化；`n1` 为核半径，`n2=1` 表示启用 NEON |
| `job / native` | C++ 对比度与锐化的批量调用总耗时，含桥接开销；与上述处理阶段重叠 |
| `job / simd-check` | 调试包首次处理时的小型合成图标量/SIMD 对照；`n1` 为校验组数，正式包不执行 |
| `job / bitmap` | 创建可转移的增强 PixelMap |
| `job / cleanup` | 本任务未交付原生资源的释放 |
| `job / worker-total` | Worker 本任务总时间；`n1=1` 成功、`-1` 取消、`0` 失败 |
| `job / round-trip`、`delivery` | 请求往返总时间，以及扣除 Worker 总时间后的启动、线程调度与传递合计；`delivery` 不能单独解释为像素复制耗时 |
| `job / result`、`discarded`、`skip-cancelled` | 返回有效结果、丢弃迟到/无效结果、跳过排队中已取消的任务；结果时间包含排队，不能与各阶段重复相加 |
| `job / image-ready` | 图片组件挂载至首次解码就绪事件的时间，不等同于 GPU 完成屏幕呈现 |
| `view / render-start`、`frames-ready` | 当前视图开始处理、全部位图可交付；`frames-ready` 的 `n1` 为页数，`n2` 为直接命中的缓存页数 |
| `view / frame-job` | `n1` 对应本视图使用的任务序号，可关联预取结果和显示时机 |
| `view / view-ready`、`cancelled` | 当前页组全部图片首次就绪、或等待期间被新请求取代；视图时间从书页变化或分辨率升级开始计算 |

优先比较同一任务内的各处理阶段，区分 PDF 栅格化、像素读回和 CPU 增强；再检查排队与取消次数，以及下一视图是否命中预取。总时间、往返时间、视图时间包含重叠区间，不能全部相加。处理优先使用单调时钟；阶段结果受文档、分辨率、档位和运行模式影响，Node 算法耗时不能代替设备端整段时间。

## 本地调试签名

`build-profile.json5` 是共享构建配置，必须纳入 Git，但不能包含签名密码、证书路径和密钥材料。密钥文件与本地签名配置均被忽略，不能通过 `skip-worktree` 隐藏共享文件中的凭证。

当前 DevEco Studio 26.0.0 会将自动签名配置写入共享文件。首次配置或更新签名后，按以下步骤隔离：

1. 在 IDE 的 `File > Project Structure > Project > Signing Configs` 中完成自动签名，确认目标 product 已关联对应方案。
2. 执行 `npm run signing:import`，将签名方案与产品关联移入被忽略的 `.local/signing.json`，同时清理共享文件中的签名材料。该命令使用已安装的 CI 开发工具，不上传任何内容，也不生成新证书。
3. 重新执行 IDE Run 或原生构建。`hvigorfile.ts` 使用官方构建上下文接口，在内存中加载本地签名；不会将材料写回共享配置。

导入命令拒绝覆盖已有的 `.local/signing.json`。更新证书前，先将旧文件**移动或重命名**到 `.local/` 内的其他文件名，确认原路径已空出，再导入新的配置；仅复制备份不能空出原路径。普通构建无需反复生成或导入证书。

导入在同目录的独占临时文件中写入清理后的构建配置，写完并关闭后才替换共享文件。写入或替换失败时保留原共享文件，并尝试清理本轮新建的本地签名和临时文件，以便重试；已有本地签名文件不会被覆盖或删除。

没有本地签名文件时，构建继续生成未签名 HAP，适用于 CI 和编译验证；真机运行需要配置本地签名。不要将本地签名文件或密码添加到 GitHub Actions。

工程门禁会拒绝共享构建配置中的签名方案，文件扫描同时拒绝签名材料与独立签名配置文件，即使它们被强行加入 Git 跟踪。报错不输出密码值。

实现依据：[华为 Hvigor 动态签名配置示例](https://developer.huawei.com/consumer/en/doc/HarmonyOS-Guides/ide-hvigor-config-ohos-sample/)。华为在 [26.0.1 版本说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/deveco-studio-new-features-2601/) 中新增了独立签名配置文件；当前实现兼容本机 26.0.0，不要求升级 IDE。

## 将检查设置为合并门禁

规则源文件为 `.github/rulesets/main.json`，要求：

- 通过 PR 合并到 `main`，解决全部评审讨论。
- `Quality Gate` 和 `HarmonyOS Gate` 都必须由 GitHub Actions 应用产生并通过。
- 合并前分支必须与主分支保持最新。
- 禁止删除主分支或强制推送，无绕过名单。

2026-11-25，已通过 GitHub API 创建并回读确认这组规则处于 `active` 状态：[Library-HM main quality gates](https://github.com/yyy-router/Library-HM/rules/28044300)，规则 ID 为 `28044300`。两个必需检查均绑定 GitHub Actions 应用（ID `15368`）。

本仓库仅配置流程约束，不强制额外的审批人数，以支持仓库所有者自行提交 PR；这不取消 `AGENTS.md` 中推送前的人工评审要求。

具有仓库管理权限时，可以通过 GitHub Rulesets 导入该 JSON，或调用 REST API 创建规则。更新现有规则时使用对应规则 ID 的更新接口，避免重复创建。

规则启用后，即使工作流尚未推送，PR 也必须等待两个状态检查；应在人工评审通过并明确要求推送后，再推送本分支并核对远端执行结果。创建 PR 不代表授权合并。

## 检查能力边界

- Node.js 类型检查和逻辑回归检查业务契约与异常分支；SDK 替身不代表真实系统服务，不能据此判断 ArkUI 布局或手势表现。
- 官方 Code Linter 和 Hvigor 检查完整原生工程，但编译成功不代表所有运行时行为均正确。
- 远端结果以对应 PR 最新提交的 `Quality Gate` 和 `HarmonyOS Gate` 为准，不以本地结果或旧提交状态代替。
- 当前工作流生成未签名 HAP，不执行设备安装、UI 自动化、签名发布或应用商店上架。

## 文档维护

本指南记录可复用的工具配置、执行方法、检查范围与能力边界。项目内部验收过程、设备状态和个人反馈只保存在被 Git 忽略的本地文档中，不追加到共享文档、PR 或 Issue。

参考：[华为命令行流水线说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-building-app/)、[Code Linter 配置](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-code-linter/)、[华为云工具下载目录](https://repo.huaweicloud.com/harmonyos/ohpm/5.1.0/)、[GitHub Rulesets API](https://docs.github.com/en/rest/repos/rules)。
