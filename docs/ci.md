# CI/CD 与代码门禁

关联 [Issue #4](https://github.com/yyy-router/Library-HM/issues/4)。

## 自动门禁

工作流统一为 `.github/workflows/ci.yml`，包含两个并行检查：

- **Quality Gate**：工程与资源检查、分层检查、文件检查、纯逻辑类型检查和回归测试。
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
| 网络与会话回归 | 查询/表单/JSON、状态码、错误脱敏、取消与句柄释放、真实仓库装配、鉴权与业务失败、会话恢复/删除、ASSET SDK 契约；稀疏书目、匿名热门、封面无鉴权/缓存/去重/失败重试与体积限制 |
| 下载与文件回归 | 流式分块、长度与大小限制、超时/取消/迟到回调、文件域名无 API 凭证、下载额度与链接错误、PDF/EPUB 基础结构、实际磁盘短写/短读、落盘登记与恢复清理；SDK 入口采用替身，不代替鸿蒙服务验收 |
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

该 SDK 用于 CI 编译，应用的兼容与目标版本仍由 `build-profile.json5` 指定为 HarmonyOS 5.0.0（API 12）。原生任务使用工具包配套的 Node.js，与辅助检查的 Node.js 24 分开。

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

使用 Node.js 24–26，在项目根目录执行：

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run ci
```

也可以分别执行 `npm run check`、`npm run build:logic` 和 `npm test`。Windows 如果限制运行 `npm.ps1`，将命令中的 `npm` 替换为 `npm.cmd`。

根目录的 `package.json` 只管理 CI 开发工具，鸿蒙应用仍使用 `oh-package.json5` 和 DevEco/Hvigor 工具链。

本机已配置配套 HarmonyOS SDK、Node.js、JDK、`ohpm`、`hvigorw` 和 `codelinter` 后，可在 PowerShell 中执行原生检查：

```powershell
./scripts/ci/build-harmony.ps1
```

也可分别指定 `-Task Install`、`-Task Lint`、`-Task Build`。Lint 和 Build 单独执行前先完成 Install。Windows 支持 Windows PowerShell 5.1 或 PowerShell 7；Linux 使用 PowerShell 7。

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

## 验证状态与边界

2026-11-30，在本地 Windows 环境实际执行；下表标明此前阶段的设备记录不代表本轮安装验证：

| 命令或阶段 | 结果 |
| --- | --- |
| `npm run ci` | 工程、资源、分层、文件及工作流检查通过；45 个纯逻辑源文件类型检查通过；176 项测试全部通过 |
| `scripts/run-harmony.local.ps1 -Task Lint` | 使用根目录源码执行官方 Code Linter，本轮 PR #23 评审修复为 0 个 error、3 个 warn |
| `.local/ci/run-local-signing.mjs`（已忽略） | 使用本地已安装依赖运行 Hvigor 原生编译与签名，`BUILD SUCCESSFUL`；本轮未执行 clean 或重新安装依赖 |
| 原生 HAP | 生成未签名 HAP（2,008,182 字节）与调试签名 HAP（2,051,957 字节），位于 `entry/build/default/outputs/default/` |
| 此前平板真机横屏 | `9a7ea85` 阶段的 2800×1840 截图与 UI 树复核个人推荐、20 条“机器学习”搜索结果、真实封面和滚动；卡片原始边界未跨出所属列。本次评审修复未重新安装到设备 |
| Issue #15 胶囊导航 | 已安装调试包并在横屏首页截图：胶囊 412×131px，边界 `[1194,1626][1606,1757]`，在 2800px 宽的屏幕中居中；首页内容区下沿由此前的 1556px 延伸至 1738px。设备随后锁屏，书架切换与列表末尾仍待解锁后检查 |
| Issue #17 书籍详情 | 本地回归、官方 Lint、ArkTS/ArkUI 编译及调试签名通过。桌面匿名请求热门和详情均为 HTTP 200，生产仓库解析出 1603 字简介及出版信息。已安装到平板，2800×1840 横屏连续截图确认原列表、纯 loading、完整详情的顺序，系统返回后首页与胶囊恢复；未下载图书文件 |
| Issue #17 首页联调 | 平板横屏验证推荐滚动后搜索回顶、搜索滚动后再次搜索回顶、返回推荐恢复原位置；收藏成功提示在 3.3 秒后的 UI 树中消失 |
| PR #18 详情提示评审修复 | 新增 4 项逻辑回归，官方 Lint、原生编译与调试签名通过；当前未连接设备，未安装本轮修复 |
| Issue #19 书架持久化 | 新增 12 项回归，使用真实桌面 SQLite 执行仓库和 SDK 适配器 SQL；官方 Lint、原生编译和调试签名通过，未连接设备，尚未安装验证鸿蒙数据库服务与收藏按钮 |
| PR #20 三项评审修复 | 再新增 10 项回归，覆盖缺失元数据补全、UTF-8 限额、插入顺序、失败重试及并发文件登记；官方 Lint、原生编译及调试签名通过，未连接设备 |
| Issue #21 下载与文件保存 | 最初新增 20 项下载测试，再补 2 项稳定卡片回归。使用 SDK 替身、合成 PDF/EPUB 和桌面磁盘；已更新平板调试包，连续刷新书架时四张封面节点和边界保持。本轮未触发新的上游图书下载 |
| Issue #22 长按拖动删除 | 新增 12 项回归：桌面 SQLite 的历史原子清理、旧 schema、并发登记及迟到历史；ViewModel 的下载/保存期间删除、失败重试、不确定提交、孤立文件与共享引用。平板横屏验证拖到区外、拖入确认和取消后保留；未确认删除既有用户书籍 |
| PR #23 十项评审修复 | 新增 10 项回归并加强取消回调、保留其他书目历史的现有断言；流式读取超时、同名响应头、EPUB 尺寸/重叠/ZIP64、文件失效与迟到校验、内存及演示仓库迟到历史保护通过。本轮 `hdc list targets` 为空，未安装修复到设备 |

本次使用 DevEco Studio 26 自带的 Windows 工具：Node.js `24.14.1`、ohpm `26.0.0.630`、Hvigor `6.26.9`、Code Linter `6.0.240`、JBR `25.0.2`、SDK `26.0.0.105`（API 26）。本机私有脚本 `scripts/run-harmony.local.ps1` 已被 Git 忽略，仅临时设置进程环境，执行结束后恢复。

三条 Lint 警告建议简单组件优先使用 `@Builder`，按当前策略不阻止通过。当前下载卡片使用可观察状态和 `@ObjectLink`，不再通过改变行 key 重建控件。11 月 29 日已安装调试包并检查平板横屏，本轮评审修复未做真机验证；竖屏和完整亮暗切换尚未验收。旧下载逻辑测试使用文件适配器替身；Issue #21 另以实际文件适配器源码执行桌面落盘测试，但仍不代表鸿蒙服务或上游文件下载验收。本地导入与阅读引擎未实现。

书籍详情在保留原首页节点的覆盖层中显示。请求期间仅显示居中 loading；详情、书架状态查询和封面准备结束后淡入详情页，封面失败不阻断正文。连续截图在约 844ms 捕获到纯 loading，在约 1308ms 已显示完整简介与出版信息，后续截图保持一致；这些时间仅是该次采样点，不是性能基准，也未逐帧覆盖 180ms 淡入。系统返回已确认恢复首页和两个底部入口。截图留在被忽略的 `.local/ci/screenshots/`，不提交用户账号相关画面。

待真机操作：分别从热门、个人推荐与搜索结果进入；精确核对滚动位置；收藏后前往书架与重复打开已收藏书籍；取消等待后的迟到响应；网络超时与错误重试；竖屏、系统亮暗切换和长标题。详情连接等待由 10 秒延长至 30 秒，读取由 30 秒延长至 60 秒，不增加自动重试；回归同时断言搜索仍使用默认超时，不将业务拒绝视为普通超时。

详情及首页在 PR #18 中累计新增 23 项回归，包含映射、鉴权、迟到响应、收藏、封面与缓存、真实错误状态，以及搜索/发现版本隔离、失败或迟到搜索不重置视口、成功消息到期与旧消息计时隔离。详情缓存只保存公开信息，本地文件状态采用当前书籍。图书 id/hash 不代表已下载文件。

Issue #19 的 `tests/bookshelf.test.cjs` 使用 Node.js 自带 SQLite，在被忽略的临时目录中执行真实表结构和参数化 SQL，并替换鸿蒙 SDK 入口：关闭连接后重新打开恢复收藏顺序、来源和文件元数据；并发和稀疏书目去重不覆盖文件与历史；记录使用当前书目；失败写入、初始化回滚、未来版本和损坏数据保留原内容并允许安全重试。首页回归覆盖已有收藏不发起重复写入、热门/推荐/搜索与退出账号后状态、详情返回刷新、迟到查询隔离、失败不报告成功。它们不等于鸿蒙数据库服务或 ArkUI 运行验证；本地没有连接设备。

提交拆为书架持久化、首页收藏状态与文档三组。前两组按各自实际暂存内容导出独立快照，分别通过 `npm run ci` 的 118、122 项测试；测试文件中的存储与首页用例随对应实现提交，未改写最终工作区源码。最新原生构建包含移除“仅在本次运行中保留”的书架旧提示。

产物、数据库及其日志文件保持忽略，不纳入 Git。设备验收需检查：收藏后强制结束并重启应用仍保留书架；三个首页列表均显示已收藏且不能重复点击；详情收藏后返回首页更新而不跳动列表；退出账户保留本地收藏；分别检查横竖屏和亮暗主题。文件选择导入与真实文档阅读尚未实现。

### Issue #21 下载验收边界

`tests/download.test.cjs` 编译实际 `HarmonyHttpTransport` 和 `HarmonyBookFileStore` 源码，仅替换 SDK 调用。桌面磁盘测试覆盖部分写入/读取、flush 后重命名、格式识别、取消与清理、孤立文件恢复，以及退出账号后重开书架仍能通过本地文件检查。网络回归覆盖大于 5 MiB 的分块传输、状态与 dataEnd 两种回调顺序、长度不一致、1 GiB 应用上限、SDK 超时和看门狗、无鉴权文件请求。ViewModel 回归覆盖重复点击、保存期间禁止阅读/取消、旧进度隔离、数据库失败和不确定提交、文件丢失与迟到加载。合成文件不包含真实书籍内容或账号信息。

文件检查是下载入库前的基础检查：PDF 头和结束标记；EPUB 的 mimetype、ZIP 目录边界和条目一致性、容器文件与路径。不进行全文 PDF 解析、EPUB XML 语义验证、解压或 CRC 校验，不把这些检查描述成阅读引擎或完整性证明。上游 `hash` 仅为接口标识，不是文件校验摘要。

实现基于 [华为 HTTP 流式接口](https://developer.huawei.com/consumer/en/doc/harmonyos-references-V5/js-apis-http-V5/)。API 12 的重定向由 SDK 处理，适配器检查收到的 Location，拒绝可观察到的非 HTTPS 跳转；不声称可以逐跳控制 SDK 的自动重定向。独立文件客户端从一开始就不携带 API 凭证或 Cookie。文件数据直接写入临时文件，不设置普通小响应的 5 MiB 缓冲上限。[OpenHarmony 5.0 官方源码的 OnWritingMemoryBody](https://github.com/openharmony/communication_netstack/blob/OpenHarmony-5.0-Release/frameworks/js/napi/http/http_exec/src/http_exec.cpp#L1047) 在流式分支返回后才处理普通响应的 maxLimit；这是开源实现依据，仍不能用源码核对或 SDK 替身替代实际鸿蒙设备的大文件测试。

待真机操作：登录后收藏 PDF/EPUB，在书架点击下载，检查进度、取消和重新获取链接的重试；下载完成前不能打开，保存完成后重启并退出账号仍能通过文件检查。断网、额度不足、可用空间不足和中途结束进程后检查失败状态与残留清理；确认已有收藏和历史不丢失。申请链接可能消耗额度，不通过自动重试反复消耗。横竖屏及系统亮暗模式均需检查下载按钮、书架层板和底部胶囊的可见性。阅读器当前仍显示明确占位提示，不宣称可渲染正文。

### Issue #22 删除与稳定卡片验证

删除的 SQL 使用旧元数据快照比较；如果文件登记并发更新，重新读取后再删，并返回最新文件引用。`shelf_books_delete_history` 触发器在同一条删除语句中清理历史，历史清理被故障注入拒绝时，收藏删除一起回滚。schema 1 的已有数据库仅补建触发器，既有书目和历史不重建；迟到的阅读写入通过条件插入防止恢复孤立历史。原生文件只在数据库确认删除且无其他引用后清理，失败保留孤立文件并交下次启动恢复。

封面闪烁原因为行 key 包含百分比、已下载字节和状态，导致进度变化时整行销毁。现在行 key 只含成员 ID，卡片用稳定的 `BookItemViewModel` 和 `@ObjectLink` 更新；回归同时验证进度、取消、保存、完成和元数据/历史刷新，避免稳定 key 后状态停止更新。平板横屏三个刷新采样中四张封面节点及边界保持；这验证刷新时的节点复用，不能替代持续下载动画验收。

拖动时底部导航替换为同尺寸的删除胶囊；移入后浅红反馈，松手弹出确认，取消/拖出恢复导航。设备脚本仅测试拖放和取消，未对既有用户文件确认删除；实际删除和故障处理由 SQLite、文件适配器和 ViewModel 回归覆盖。截图、UI 树及报告位于被忽略的 `.local/ci/screenshots/`。下载中删除、保存中删除与文件清理失败仍需真机验收。

### PR #23 评审修复验证

按[评审记录](https://github.com/yyy-router/Library-HM/pull/23#pullrequestreview-6102281993)修复全部 10 条意见，新增 10 项测试并加强两处既有断言：

- 流式请求分别保留显式 `readTimeoutMs` 与 `transferTimeoutMs`，SDK 读取超时不再被总传输时限覆盖，看门狗同时约束两者。默认仍为 5 分钟，不自动重试。测试检查 SDK 实参、传输端口和看门狗时间，不以真实等待代替断言。
- `responseHeader()` 合并大小写不同的同名键及数组值，任何冲突均报错。回归交换 `Content-Length` 的插入顺序，覆盖多个变体、数组和 Location，保留相同重复值的兼容性。
- EPUB 检查本地记录及数据区间不重叠；Stored 条目的压缩/解压尺寸必须相等，未使用数据描述符时本地与中央目录尺寸必须一致。数据描述符模式接受合法零占位，覆盖 Stored 与 Deflate。
- ZIP64 目录、locator、64 位尺寸和偏移扩展字段按安全整数读取；保留 1 GiB 与 50,000 条目的应用限制。覆盖经典字段与 ZIP64 一致性、仅偏移扩展、最大注释、缺失或截断扩展及不安全整数。另在忽略目录生成 32 组 ZIP 测试文件，用 Python `zipfile` 独立解压并验证 CRC，确认测试样例有效；生产校验器仍不解压或验证 CRC、XML 语义。
- 打开时发现文件不存在或大小变化，立即把对应缓存书目恢复成未下载，保留数据库引用、收藏和历史；仅在文件 URI 与大小仍匹配时失效，迟到结果不能清除新下载。回归覆盖稳定卡片、无需重启的重新下载、旧校验隔离，以及历史读取失败不误判文件丢失。
- 内存和演示仓库拒绝为已移除书目保存迟到历史，重新收藏不恢复孤立记录。持久化删除测试为另一书目保存不同历史，并在删除、重开和重新收藏后确认其记录完整，防止误删全部历史的实现通过测试。
- 取消传输后的迟到数据回调使用写入计数断言零次，避免仅在 sink 内抛错却被适配器捕获而造成测试假通过。

本轮本地 CI、官方 Lint、原生编译及调试签名均通过。修复前 `5b93f57` 的远端 `Quality Gate` 和 `HarmonyOS Gate` 已通过，不能作为当前修复的远端验证结果；推送后以新提交的双门禁为准，评审线程未自动回复或标记解决。设备未连接，缺失文件后的按钮恢复与重下载仍需真机操作验收。

PR #20 的三项评审修复：

- [缺失 hash 补全](https://github.com/yyy-router/Library-HM/pull/20#discussion_r4730221925)：首次收藏的 id 和顺序保持不变，之后接受的热门、个人推荐、搜索及详情独立补齐同源空缺字段；不会添加新收藏或替换已知字段。重启后原书目可生成有效详情路径，文件和历史保留。失败时列表仍可显示，详情提供重试；迟到失败不覆盖下一本书。比较原快照后更新，元数据和文件登记两种先后顺序均验证保留对方写入。
- [单条记录大小](https://github.com/yyy-router/Library-HM/pull/20#discussion_r4730221922)：新写入书目按 UTF-8 计算快照、id、收藏标识及列开销，总计最多 1 MiB，为 RDB 读取窗口留余量。[官方 RDB 文档](https://developer.huawei.com/consumer/en/doc/harmonyos-references-V5/js-apis-data-relationalstore-V5/) 说明超出 2 MB 的记录可能写入后无法读取。测试覆盖中文、emoji、JSON 转义、超长主键、收藏/补全/文件登记三种写入失败以及重试；旧的可读大记录不因新写入上限被当作损坏数据。桌面 SQLite 不具备鸿蒙的 2 MB 共享内存限制，测试只验证应用写入前的限制，不声称真机复现该限制。
- [时钟回拨排序](https://github.com/yyy-router/Library-HM/pull/20#discussion_r4730221924)：以 `rowid DESC` 恢复插入顺序，模拟回拨与相同时间值后仍是新收藏优先；重复收藏和补全不修改原 rowid 或收藏时间。

修复前提交 `622a9e6` 的远端双门禁已通过，本轮本地修复不能沿用该结果；未发送评审回复或合并 PR。

[PR #18 的提示评论](https://github.com/yyy-router/Library-HM/pull/18#discussion_r4717690283) 对应详情页收藏成功信息持续显示的问题。首页与详情页现在共用 `StatusMessage`，界面负责安排计时与卸载时取消，ViewModel 保持纯逻辑。详情提示用到期时间与消息版本共同校验，约 3 秒后清除成功信息，保留收藏状态与错误；关闭页面或切换书籍使旧回调失效。新增回归覆盖到期前后、相同截止时间下切换书籍、新错误保护及关闭重开；这些是逻辑契约验证，不等于 ArkUI 定时器的真机验证。远端双门禁已通过的 `09fa31b` 为修复前版本，修复结果须以最新提交的门禁为准。

首页实际设备验证使用已有登录态，不读取或输出会话密钥：发现列表滚动后首项原始上沿为 65px；搜索“机器学习”后，结果首项与 WaterFlow 上沿均为 789px；滚动结果再搜索后仍均为 789px；返回推荐后原节点与 65px 上沿均保持。随后点击收藏，捕获成功提示，等待 3.3 秒再读 UI 树确认已消失。记录在 `.local/ci/screenshots/home-smoke-*.json`。真实登录/退出的消息消失未通过清除现有账号来验证，其过期规则由逻辑测试覆盖。

loading 层有 120ms 退场动画，移除后仍会短暂保留节点。此前按 `detailsPreparing === false` 直接选择错误分支，导致成功跳转也可能显示“取消 / 重试”。现仅在准备已结束且 `hasLoadError` 确认详情缺失、请求已结束、确有错误信息时显示错误面板；成功退场和取消仍保持普通 loading 的外观。新增两项测试验证这些状态，不将 Node 测试描述为 ArkUI 动画仿真；修复已通过原生编译并更新到平板。

评审修复见 Issue #11。签名导入回归只操作临时目录中的合成配置，覆盖本地签名写入、临时文件写入和替换失败：原共享文件逐字节保留，清理本轮新建文件后可重试；临时路径冲突不删除原有文件。真实本地签名不用于故障注入。

PR #14 的 `9a7ea85` 已通过远端 `Quality Gate` 和 `HarmonyOS Gate`；三项评审修复须通过最新提交的远端门禁，不能沿用该提交的结果。

Issue #12 的网络改动已纳入 PR #14。本机匿名请求 `https://z-lib.gd/eapi/info`、`https://z-lib.gl/eapi/info`、`https://article.sk/eapi/info` 均得到 HTTP 200 且解析出 JSON `success: 1`；服务响应的 Content-Type 不保证写成 JSON，不能仅依赖该头判断。此检查没有账户凭证，也不是原生设备请求；设备搜索与推荐证据见下文，会话长期恢复仍待验收。

Issue #13 匿名热门与封面验证：`https://z-lib.gd/eapi/book/most-popular` 返回 HTTP 200、`success: 1`、100 条书目，首条字段没有 `extension`；`/eapi/user/book/recommended` 无凭证时返回 HTTP 403、`success: 0`。抽取一张真实封面以无鉴权客户端读取，得到 HTTP 200、JPEG 魔数与 10185 字节正文。匿名探测不代表个人推荐验证，后者已按下段在真实登录态设备上检查。回归覆盖登录/退出与迟到列表响应竞争，竖屏验收仍未完成。

后续连接设备复核发现：FlowItem 每列约 605px，而卡片的百分比宽度被解析为整个 WaterFlow 的 2576px，导致相邻卡片覆盖封面与文本。改为读取实际内容区并传入明确列宽后，首页和搜索的截图恢复正常，滚动后的 UI 树分别检查 8 张卡片，原始边界均位于各自列内。设备显示真实个人推荐，搜索得到 20 条且格式可显示 PDF/EPUB；缺失格式字段的卡片按用户要求隐藏标签，简介实体转义也已处理。截图和 UI 树保留在被忽略的 `.local/ci/screenshots/`，不携带到 Git；未读取或输出会话密钥。

本次 PR #14 评审修复增加 4 项测试并扩充文本用例，完整测试共 87 项：存储写入期间发出的旧凭据请求在新会话发布后返回 HTTP 401、登录错误 JSON 403 或传输层 401，均不能清除新会话；过期存储读取不能覆盖待保存会话；失败保存保留当前凭据版本；登录失效恢复等待期间的新登录或搜索提示不被旧错误覆盖。比较表达式、带引号属性、常规标签和注释分别验证，仍使用纯逻辑及 SDK 契约替身，不使用真实账号作故障注入。

2026-11-25，[PR #5](https://github.com/yyy-router/Library-HM/pull/5) 在提交 `22b81af` 上首次完成了 [GitHub Actions 验证](https://github.com/yyy-router/Library-HM/actions/runs/45545986654)：`Quality Gate` 和 `HarmonyOS Gate` 均通过。Linux runner 成功安装并校验 Command Line Tools `5.1.0.840`，Code Linter 为 0 个 error、0 个 warn，Hvigor 原生编译成功，Lint 报告和未签名 HAP 两份 artifact 均已上传。

仍需区分：

- 工作流 Actionlint 检查此前已在本地通过。
- 已查询并核对华为云发布的 SDK SHA-256，以及固定工具包中的 SDK 元数据与 Code Linter 命令参数、JSON 报告结构。
- 远端执行结果以对应 PR 的 `Quality Gate` 和 `HarmonyOS Gate` 状态为准。
- 本地通过的是 Windows DevEco 26 工具链；GitHub 使用固定的 Linux Command Line Tools `5.1.0.840`，不能用本地结果代替该工具链的远端验证。
- 当前不包含模拟器/真机 UI 测试、横竖屏自动验证或签名发布；后续接入真实阅读能力和发布流程时补充。

参考：[华为命令行流水线说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-building-app/)、[Code Linter 配置](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-code-linter/)、[华为云工具下载目录](https://repo.huaweicloud.com/harmonyos/ohpm/5.1.0/)、[GitHub Rulesets API](https://docs.github.com/en/rest/repos/rules)。
