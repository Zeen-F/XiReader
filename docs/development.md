# 开发指南

## 环境与首次安装

需要 Node.js 24.0.0 或更新版本，推荐 `.nvmrc` / `.node-version` 指定的 24 LTS。`package-lock.json` 固定依赖解析结果，首次安装依赖与 Chromium 需要网络。

```sh
npm ci
npx playwright install chromium
```

`npm ci` 安装项目依赖，Chromium 用于自动浏览器回归；只进行日常阅读时不必安装测试浏览器。

VS Code 或兼容编辑器可打开根目录的 `PDF_Vibecoding.code-workspace`。其中任务对应开发启动、完整检查和日常启动，使用相同的 npm 入口。

## 启动方式

| 用途 | 命令 | 页面 | 默认文献库 |
| --- | --- | --- | --- |
| 开发 | `npm run dev` | `http://127.0.0.1:5173` | `.local/dev-data/` |
| 日常使用 | `npm run build` 后 `npm start` | `http://127.0.0.1:4317` | `data/` |
| Mac 日常使用 | 双击 `启动纸间.command` | `http://127.0.0.1:4317` | `data/` |
| Windows 日常使用 | 双击 `启动纸间.cmd` | `http://127.0.0.1:4317` | `data/` |

开发命令同时管理 Vite 界面和 4318 端口上的 API，结束时按 Control+C。界面固定使用严格端口 5173，冲突时停止并提示。不要为了消除报错随意终止不明进程。

| 环境变量 | 适用入口 | 含义 |
| --- | --- | --- |
| `DEV_API_PORT` | `npm run dev` | 修改开发 API 端口，默认 4318 |
| `DEV_DATA_DIR` | `npm run dev` | 修改开发文献库，默认 `.local/dev-data/` |
| `PORT` | `npm start` / Mac、Windows 启动器 | 修改日常使用端口，默认 4317 |
| `PAPERDESK_DATA_DIR` | `npm start` / Mac、Windows 启动器 | 独立文献库目录，默认 `data/`；仓库模式用于库外索引和翻译设置 |
| `PAPERDESK_VAULT_DIR` | `npm start` | 连接已存在的 Obsidian 知识库根目录；省略时使用独立文献库 |
| `PAPERDESK_VAULT_SUBDIR` | `npm start` | 仓库内单层管理文件夹名，默认 `Paperdesk` |

`npm run dev` 使用独立的 `DEV_DATA_DIR`，不沿用生产 `PAPERDESK_DATA_DIR`，并清除继承的 `PAPERDESK_VAULT_DIR`／`PAPERDESK_VAULT_SUBDIR`，避免关联正式知识库。检查仓库模式时使用隔离的合成知识库，按 [仓库模式说明](obsidian-vault.md#源码浏览器版) 显式启动。自定义数据目录应位于项目的忽略目录或仓库外，不能放在 `src/`、`public/`、`dist/` 等源码或静态资源位置；仓库模式的缓存也必须位于整个知识库之外。按启动输出访问对应地址。

Mac 和 Windows 启动器会在缺少依赖或构建产物时准备运行；已有 `dist/` 时不会自动判断源码是否更新，因此修改代码后应重新构建。已有服务只有在库身份、产品版本、启动协议与健康状态均匹配时才复用；旧服务缺少身份协议、不同库或非 XiReader 服务会明确拒绝。服务启动先占用本机端口，再打开数据库，避免绑定竞争先迁移目标库。Windows 的 PowerShell 使用 `npm.cmd` / `npx.cmd`，无需放宽执行策略；桌面打包入口和资料位置见 [Windows 指南](windows.md)。

## 检查

1.2.0-beta.1 包含 Obsidian 仓库与个人页面书签。API 回归覆盖旧库在 DDL 前的一致性备份、schema 5 迁移、书签 CRUD／版本冲突、原位 PDF／外部导入、正式 v1／v2／v3 Markdown 兼容及索引重建；浏览器回归覆盖两种存储模式的添加、命名、跳转、草稿保护及迟到响应。`node scripts/test-vault-desktop.mjs` 另外检查真实 Electron 的仓库、外部导入、书签保存、正常退出和重开跳转；打包后追加 `--packaged <应用路径>`。所有资料均使用隔离临时库，默认结束后清理；仅需留证时通过 `PAPERDESK_ACCEPTANCE_DIR` 指定忽略的 `.local/` 内专用目录。以上是检查范围，[本版变更记录](history/1.2.0-beta.1.md) 保留原发布验收结果，当前 Windows 检查另记在本机摘要中。

macOS Apple Silicon 桌面开发使用 `npm run desktop`。安装包由 `npm run desktop:dist` 生成，`npm run test:desktop` 检查独立窗口；打包后运行 `npm run test:desktop -- --packaged release/mac-arm64/XiReader.app` 再验收。所有桌面测试使用临时用户设置和文献库。构建与发布顺序见 [桌面预览版](desktop-release.md)。

四项可靠性修复另用 `npm run test:desktop:reliability` 验证真实 Electron 的评论草稿、响应丢失重试、阅读位置保存及关闭／退出保护。测试库、配置和截图默认置于临时目录并在结束时清理；仅需留证时指定 `PAPERDESK_ACCEPTANCE_DIR` 到 `.local/` 内专用目录，保留必要截图和摘要，合成库仍清理。安装包使用同一命令追加 `-- --packaged <应用路径>`，Windows 可指定 `release/win-unpacked/Paperdesk.exe`。这项测试会在隔离库注入保存故障和受控异常退出；异常退出前已刷新浏览器存储，不能据此声称断电恢复。主动测试刷新只批准当次页面卸载，原生关闭和退出仍使用产品实际保存确认流程。

| 命令 | 范围 |
| --- | --- |
| `npm test` / `npm run test:api` | API 集成测试 |
| `npm run build` | 准备本地 PDF 资源并构建生产界面 |
| `npm run test:browser` | Chromium 浏览器回归；需要已有生产构建 |
| `npm run typecheck` | 基于 JSDoc 与 `tsconfig.json` 对 `shared/`、`src/api.js` 等核心契约做零构建静态类型检查 |
| `npm run check` | 依次执行 API 测试、生产构建和浏览器回归 |
| `npm run test:desktop` | 真实 Electron 基础流程；使用 `-- --packaged <应用路径>` 检查打包应用 |
| `npm run test:desktop:reliability` | 四项可靠性回归；默认清理临时资料，需要保留证据时才设置 `PAPERDESK_ACCEPTANCE_DIR`；打包应用追加 `-- --packaged <应用路径>` |
| `node scripts/test-vault-desktop.mjs` | 真实 Electron 的 Obsidian 原位 PDF、外部导入和个人书签；打包应用追加 `--packaged <应用路径>` |
| `npm run browser:dist` | 构建带生产界面的本机浏览器 ZIP，并生成独立校验文件；见 [浏览器发布包](browser-release.md) |
| `npm run plugin:setup` | 核对当前阅读服务，绑定仓库外的本机插件配置 |
| `npm run plugin:install` | 完成绑定并向本机 Codex 安装/启用 XiReader 插件 |

API 与浏览器测试使用自有临时文献库和随机端口，不连接常驻正式库。自动浏览器检查包括 20 项选文回归（含竖排边注与横排正文分离、缩放和旋转下的行宽校准），以及示例导入、单一笔记保存、导出与刷新恢复；目录回归使用原创生成 PDF，检查多级书签、折叠、筛选、正确跳页、窄窗面板互斥、笔记搜索、文献切换及手动／自动页码校正。另现场生成超过 50 MiB 的原创 PDF，通过文件选择器实际导入与渲染，防止旧文件大小限制回归；大文件不会作为二进制材料提交。CI 使用 Node.js 24，并安装 Chromium 后运行完整检查；工作流存在不等于当前提交已通过远端运行。

笔记兼容回归先用 API 写入旧版两个非空字段，验证单个编辑区完整显示、未修改保存及导出不写回旧字段；编辑后统一保存，再刷新检查无重复。本轮草稿使用已确认的 libraryId、documentId 和窗口 owner 隔离。旧的无库身份草稿只作为折叠的只读待核对材料，不自动恢复、提交或删除；新格式草稿仍需核对基准版本并遵守保存冲突保护。对应浏览器用例已更新，但必须实际运行后才能声称本轮 UI 验收通过。历史保存竞态脚本的编辑器名称已同步为“笔记”，其运行仍需要原定的隔离浏览器工具环境。

开发服务启动后可打开 `/tests/selection-harness.html`，点击 “Run selection tests” 单独查看选文结果；此页不访问文献库。旧的 `tests/notes-race.browser.mjs` 属于特定浏览器工具环境的历史辅助脚本，不应直接对正式笔记运行。

涉及视觉位置或复杂 PDF 的变更，还需用可共享材料人工核对实际引文和高亮位置。仅查看历史通过记录不能替代检查当前分支。

区域回归使用原创生成的两页纯图形 PDF，确保没有隐藏文字层；通过真实指针覆盖正反拖选、小框与取消、预览保存、编辑、搜索、导出、刷新、页面跳转，以及缩放／收起文献栏后的坐标一致性。另验证文献栏状态恢复与搜索快捷键。文字批注通过真实 PDF 拖选和保存继续验证，不能仅依靠 17 项 DOM 选区测试代替集成流程。

插件回归使用独立资料库：API 检查会话过期、隐藏/多窗口行为、PNG 校验、笔记版本冲突、旧字段和幂等重试；MCP 通过真实 stdio client 启动临时安装缓存，核对工具和资源、身份错误、分页及文本/图片返回。浏览器流程验证主动共享、切页取消、选区提问快照、消息能力降级、外部追加刷新、保存队列与冲突草稿恢复。模拟宿主测试只验证面板协议，不替代当前 Work／Codex 对话中的原生显示和回答验收。具体步骤见 [Codex 插件](codex-plugin.md)。

0.8.0 需在隔离库验证 schema 3 从旧版迁移、幂等重启、失败回滚和高版本拒绝；检查创建／重命名／删除分类、文献归属与四套主题保存。浏览器及原生回归还应覆盖实际拖动、键盘移动、分页后文献分类、错误保留状态、草稿保护与重新打开恢复主题；主题不能改变 PDF 页图。安装检查需单独核对 17 个工具（其中 9 个 app-only）、`reader-v8` 资源和实际客户端流程。历史通过数不计入本轮结果；当前进度见 [0.8.0 变更记录](history/codex-plugin-0.8.0.md)。

## AI 侧栏连接与独立回答回归

- `node scripts/test-isolated.mjs --test tests/codex-api.test.mjs tests/codex-runtime.test.mjs tests/antigravity-cli.test.mjs` 在独立合成库验证连接复用、强制重检、账号变更、工具隔离、恢复及原轮次导出。耗时样例给两个发现请求各注入 60 毫秒延迟，断言调用次数，避免将绝对耗时作为跨设备通过标准。
- 构建后用 `node scripts/test-isolated.mjs scripts/test-codex-chat.mjs` 验证输入、发送、流式显示、停止和切换会话。两端构建完成后，在萃思仓库运行 `npm run test:answer-exchange -- <XiReader 源码目录>` 验证翻页收藏、丢回执重试、关闭后重开与收件结果。
- 在含历史提交的萃思源码仓库运行 `npm run test:exchange-recovery -- <XiReader 源码目录>`。用 Git 中的 XiReader `f0a9dee`、萃思 `28f65f7`、萃思复核版本 `b4f7e99` 和两端当前服务演练混合版本、离线导入、重启、回退与重新升级。单独回退 AI 组件时，检查停止、会话隔离和未完成的写入不会重放。全部使用合成资料，详见萃思 `docs/implementation.md` 第一阶段 1.8 记录。
- 2026-12-12 在临时空配置、无继承服务的本机 CLI 上，对照 `901e096` 各运行三次。隔离进程启动至工具清单核验完成的中位数由 250 ms 降至 96 ms。未访问用户会话或发起模型轮次。此数据不覆盖网络、账号登录、继承服务或首字生成。

## 阅读与 AI 性能基线（第二阶段 2.1）

与萃思源码仓库配合使用。在萃思仓库运行 `npm run --silent bench:baseline -- <XiReader 源码目录>`。两端均需安装开发依赖。末尾可追加 `--quick` 检查环境，完整测量省略此参数。统一脚本负责建立和删除临时目录、计时和计数，调用本仓库的 [阅读场景](../scripts/benchmark-reading.mjs)。此脚本只在测试进程运行，不接入正式资料库或真实模型。

2026-12-12 的基线对应 XiReader `77d5003` 和萃思 `595373a`。每个场景先预热两次，然后分别计时七次和计数七次。以下均为本机请求耗时中位数，单位为毫秒。

| 文献数 | 静读心跳 | 非当前笔记打开次数 | 保存位置 | AI 连接状态 | AI 复用连接发送 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2.64 | 0 | 7.95 | 1.13 | 33.30 |
| 25 | 23.44 | 72 | 31.37 | 15.41 | 73.48 |
| 100 | 91.58 | 297 | 103.75 | 60.63 | 210.29 |
| 250 | 227.27 | 747 | 254.29 | 153.26 | 484.70 |

非当前笔记打开次数对应一次静读心跳。发送计入按当前页面重新生成预览和提交问题，两步都执行原有来源检查。模拟 CLI 在稳定会话中不再请求账号和模型列表。数据不含网络和模型推理时间。所有场景的最小值、中位数、最大值及文件和 SQL 计数见萃思 `docs/performance-baseline.md`。下文给出同一脚本的优化后复测。

## 当前文献核对与 AI 轮询（第二阶段 2.2、2.3）

2026-12-13 复测中，250 篇合成文献的静读心跳中位数为 0.61 毫秒，其他文献的笔记打开次数为 0。复用连接发送一次模拟问题的本地处理时间中位数为 29.32 毫秒。查看[完整对照、回退开关与验收范围](reading-performance.md)。

## 目录与数据纪律

```text
src/                  界面与阅读交互
server/               本地 API 和存储
scripts/              启动与资源准备
tests/                回归测试与测试材料
public/examples/      可共享的原创阅读示例
plugins/paperdesk/     本机 Codex 插件源码
.agents/plugins/      本仓库插件市场定义
docs/                 项目背景、架构和开发说明
data/                 浏览器服务独立库的默认位置，不提交；实际存储模式以配置为准
.local/               开发数据、迁移清单和备份，不提交
dist/                 生成的生产界面，不提交
public/pdf-assets/    生成的 PDF.js 资源，不提交
```

提交前检查暂存内容。Git 忽略规则不能阻止所有人为误操作，不要使用强制添加把私人文件带入版本历史。开发库和测试库只放可丢弃的材料。

备份或恢复前正常停止使用该文献库的服务，再复制完整目录。若必须在服务运行时备份，使用 SQLite 在线备份机制并验证数据库与其引用的 PDF 一致。迁移细节和个人来源记录保存在 `.local/`。

schema 3 增加文件夹、可空文献归属和皮肤偏好，包含旧版批注类型的兼容迁移。首次启动 0.8.0 前先正常停止旧服务并备份完整库；自动迁移在事务中执行，旧文献默认未分类、主题默认森林，重复启动不重复修改。应用不降级更高版本数据库。回退旧程序需要恢复升级前完整备份，不要手工删表、删列或只修改 `user_version`。

1.1.0-beta.5 的主库 schema 4 在同一迁移事务中增加批注幂等请求和阅读位置 writer/sequence 记录，不改写旧文献内容或 PDF。升级前停止服务并备份完整库；验证从 schema 3 升级、失败回滚、幂等重启、原记录/PDF 读回和更高版本拒绝。回退到 schema 3 程序使用升级前完整备份，不能仅删除新增表或降低 `user_version`。

1.2.0-beta.1 的 schema 5 增加个人页面书签。对已有低版本数据库，先检查已建立库结构，再在任何 DDL 前用 `VACUUM INTO` 创建包含已提交 WAL 内容的一致性备份，读回 `quick_check` 与原 `user_version` 并刷新备份到磁盘；失败停止迁移。备份位于数据目录的 `recoveries/migrations/`，之后才进入迁移事务。新建空库不需要旧库备份，更高版本库不降级。自动数据库快照不包含 PDF 或管理 Markdown，不能替代完整资料备份。

桌面默认／已记住库在启动时升级；菜单“打开已有文献库…”只读校验完整 schema 4／5 库，schema 4 库随后启动时备份并升级。新选择 schema 3 或更早库前，使用 beta.1 源码／浏览器服务指定 `PAPERDESK_DATA_DIR` 升级，读回并正常停止后再选择。旧仓库 v1／v2 Markdown 可读，成功写入升级为 v3，保留原位或副本来源与自定义属性；v3 持久化实际 PDF 页书签。回退旧程序同时恢复升级前完整管理目录、关联 PDF 与库外数据库。步骤见 [升级到 1.2.0-beta.1](desktop-release.md#升级到-120-beta1)。

可靠性回归包括评论编辑切标签和切文献、刷新后的确切选区恢复、独立窗口草稿、保存成功清除/失败保留及冲突核对；批注三类变更在第二条写入故障时整体回滚、新建 requestId 重试/并发/重启不重复；启动器同库兼容服务复用与异库/旧版/占用竞争拒绝；阅读位置请求延迟、合并、跨文献和跨刷新序号检查。所有故障注入和浏览器流程只运行隔离合成库。阅读位置序号只拒绝同一 writer 的旧请求，没有实现多个窗口的全局排序；同一文献建议只在一个窗口编辑。模拟桌面 flush 或 Codex 宿主只能报告协议验证，不能代替实际 Electron 窗口、安装包或真实 Codex 验收。

## 本机验收材料与清理

空间保留与清理遵循 [工作区约定](../AGENTS.md#空间管理)。临时测试资料、配置、运行日志和截图默认在系统临时目录，成功、失败与正常中断都关闭本次进程并清理。明确留证时才指定忽略的 `.local/` 目录；摘要注明版本或提交、测试入口、实际结果和未验证范围，不把私人路径、文献或密钥写入公开验收文档。测试结束后先确认本任务的应用及测试服务已停止、镜像已卸载，再整理材料。

- 只保留最新版本所需分发包、校验值及精简验收证据；验收结束后清理可再生成的解包应用、重复下载、浏览器安装副本、合成文献库和测试缓存。
- 不把测试证据目录当作长期文献库或自动备份目录，不复制 Obsidian 原始 PDF 做测试。核对实际在用的文献库，保护用户资料与尚未提交的源码，不重新建立用户已明确弃用的备份和副本。
- 清单仅记录保留文件的用途、版本、必要校验值及清理条件，不嵌入资料全文。清理后核对实际占用和保留内容；移入废纸篓须单独说明仍占磁盘空间。

公开源码中只记录流程；具体本机目录、空间统计和恢复映射保存在忽略的 `.local/`，不提交 Git。

## 常见情况

- **端口已被占用：** 启动器拒绝不同文献库、旧版或无法确认的服务。核对后正常停止正确的旧实例，或明确设置另一个 `PORT`，不要终止身份不明的进程。
- **界面尚未构建：** 日常使用先运行 `npm run build`；开发使用 `npm run dev` 显示的地址。
- **浏览器回归缺少 Chromium：** 运行 `npx playwright install chromium` 后重试。
- **笔记保存失败：** 保留当前窗口，检查服务、磁盘空间和权限，恢复后确认“已保存到本机”；草稿提示不等于正式保存成功。
- **笔记版本冲突：** 自动保存已暂停，编辑区保留草稿。核对后使用“保留草稿并载入已保存笔记”，再从保留草稿中手动合并；不要移除版本检查或自动覆盖。
- **分类或皮肤保存失败：** 保留当前页面与笔记草稿，确认服务恢复后刷新文献库；不要把失败时的临时选择当作已保存。其他窗口的分类或主题变更需刷新后读回。
- **插件无法连接：** 先启动当前版本阅读服务，核对本机 profile 和资料库身份。不要通过切换到新空库、放宽 Origin 或覆盖旧配置消除错误。
- **选文不正确：** 保存前核对预览；报告可复现页码、缩放和选区，尽量提供可共享的最小材料。
- **扫描件无法选中文字：** 使用“区域批注”框选并添加评论；这不会执行 OCR，图中文字仍不能全文检索。
- **目录无法跳页：** 核对来源是书签还是目录页识别。文字目录印刷页码未确认时，需要设置“PDF 页数减印刷页数”的偏移；无有效目标、未映射罗马页码或无文字层目录不会自动猜页。

## 翻译开发与验收

0.9.0 增加软件直接调用多种 API 的选区翻译，操作说明见 [软件内翻译](translation.md)。测试必须注入受控翻译响应并使用临时库，不使用真实密钥、不发送个人 PDF 内容。分别验证签名和编码、持久化缓存、保守用量上限、并发和超时、错误脱敏、密钥移除及选区切换时的响应归属。原生面板共 18 个工具，其中 10 个 app-only；资源为 `reader-v9`。翻译操作不产生模型消息或上下文更新，保存配置不能代替真实外部调用验收。

翻译数据单独保存为 `translation.sqlite`，包含凭据、用量和缓存。备份时与主库一起完整保存，运行中分别用 SQLite 在线备份，或正常停止后复制完整库目录；不要只复制运行中的数据库主文件。

0.10.0 的设置内试译需独立验证：候选参数不保存／不启用；固定示例、每次真实调用、失败用量、四类接口、缓存绕过、错误脱敏、0 上限及排队失效。测试一律注入响应且使用临时库，严禁自动使用用户真实密钥。原生工具数量仍为 18／10 app-only，资源为 `reader-v10`；试译元数据仅在组件内显示。

## 搜索性能回归

`node scripts/benchmark-search.mjs` 使用可重复的临时合成库比较索引前后搜索，并断言结果一致；详见 [本机索引搜索](search.md)。不读取正式资料，不需要浏览器。

## Reader-inspired workflow regression

`npm run check` includes bounded MCP search/grant tests, selection translation confirmation/revision tests, and browser flows for source-return viewport restoration and explicit selected-text preview/retry confirmation. Use only synthetic fixtures and injected translation responses. `PAPERDESK_CHROMIUM_EXECUTABLE` optionally selects an already installed Chromium executable for the browser runner; the default remains the Playwright-managed browser. Set `PAPERDESK_ACCEPTANCE_DIR=.local/reader-upgrade-evidence` only when screenshots need to be retained. Browser and native desktop results must be reported separately; a successful build does not establish visual acceptance.

UI refinement coverage adds `reader-ui-state.test.mjs` for transient panel visibility and `reader-ui-refinement.browser.mjs` for display disclosure, keyboard dismissal, draft/preference preservation and narrow-window bounds. Existing display tests now explicitly open the disclosure instead of forcing hidden selects. Translation browser coverage includes card focus, hidden duplicate actions and Escape focus return. Browser scripts remain unverified until they execute in an eligible environment.
