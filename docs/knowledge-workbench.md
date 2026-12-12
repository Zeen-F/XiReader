# 知识工作台交换接口

在 Obsidian 仓库模式选中文字或区域后，点击“发送到知识库”，核对实际 PDF 页并补充想法。只导出本次选区；不发送模型请求，不修改原 PDF 或批注。工作台关闭时也能积累材料。

选文、区域和独立回答导出成功后，XiReader 提示「已导出，等待接收」。可以在萃思收集箱查看接收与审核状态。导出接口返回 201 或 200 只确认本地交换包已写好。入库以萃思把同一交换编号关联到材料的收件记录为准。旧版萃思可接收普通摘录，独立回答会留在交换目录等待升级。

入口位于桌面版和本机浏览器版的选区操作栏。Codex 原生 XiReader 阅读面板目前仍使用其已有的共享／提问入口；本轮不增加原生面板按钮。本机 `1.2.0-beta.3` Windows ZIP 已包含此功能并完成打包联调，详见[本机交付记录](history/1.2.0-beta.3.md)。GitHub 已发布的 `v1.2.0-beta.2` 包不包含它。

`POST /api/integrations/knowledge/export` 接收 `requestId`（UUID）、`documentId`、`page`（实际页，1 起）、归一化 `rects`、`quote`、`comment` 和可选 PNG `image`（base64 或 data URL，最多 20 MiB）。同一 requestId 与相同内容重试返回同一个包；改变内容必须使用新 requestId。

包位于 `<Paperdesk 子目录>/Exports/<requestId>/`：先持久化 `selection.png`，再写 `manifest.json`。清单 schema 为 `paperdesk-capture/v1`，包含 source 的文献 UUID、标题、PDF SHA-256、仓库相对路径、笔记路径、实际页、选区和引文，以及 comment 和图片 SHA-256。`.request.json` 保留未完成请求身份。消费者等待清单及附件完整且校验通过，按 id 去重，不能移除原包。

工作台与 XiReader 连接同一个 Obsidian 库。阅读笔记正文仍走 XiReader 现有带 `expectedNotesRevision` 的 PATCH 接口，生成批注和隐藏状态继续由 XiReader 维护。工作台独立记录导入材料和审核结果。

`GET /api/integrations/knowledge/status` 返回 `schema: paperdesk-knowledge/v1`、本机 `vaultPath` 和 `subdir`，供工作台核对真实库路径；仅凭同名库或相同端口不能确认身份。连同 `/api/plugin/status` 的 `libraryId` 保存绑定。

`GET /api/integrations/knowledge/source/:id` 读回原 PDF 并核对哈希，返回 `documentId`、`pdfSha256`、`pageCount`、`pdfPath`、`notePath`。工作台核对采集时哈希和实际页码后，使用 `/?document=<UUID>&page=<实际页>&pdfSha256=<SHA-256>` 打开阅读器。来自交换包的材料追加 `&capture=<requestId>`，XiReader 按采集标识读回原始归一化矩形，滚动到选区并显示蓝色来源框；不把 URL 中的坐标或工作台编辑后的引文当作原始位置。旧的 document/page 链接继续可用。源文件缺失、改变、页码无效或服务离线时，保留已保存的选区和想法，不自动跳到其他文献或第 1 页。

`GET /api/integrations/knowledge/capture/:id` 在同库绑定下读回 `paperdesk-capture/v1`，验证采集 UUID、清单请求哈希、实际页、归一化矩形、原图附件及原 PDF 哈希后返回 `{ id, documentId, pdfSha256, page, rects }`。缺失清单返回 404；损坏、不完整或改变的来源返回 409。阅读器还核对返回的文献、页和 PDF 哈希与链接一致；原包不改写，不复制或创建批注。

阅读器工具栏提供“返回上一阅读位置”和“前进下一阅读位置”，可在搜索、批注、来源选区、页码和文献之间回看。来源框可以关闭；关闭后延迟的页面渲染不会重新显示它。打开来源期间可以“取消跳转”，随后到达的旧响应不会覆盖当前阅读位置。历史只在当前窗口保留最多 100 个位置，不跨刷新保存，也不替代浏览器返回工作台的历史。

发送失败时窗口保留原输入，重试使用同一个请求标识。未完成发送会阻止切换页码及正常退出；明确点击“放弃本次发送”才丢弃当前输入。尚未提交的发送内容只保留在当前窗口，不承诺异常退出后的恢复。交换包已经落盘但回执丢失时，重试读回清单与附件后确认，损坏的包不会被当作成功保存。

验证：XiReader 的 `npm run check` 包含导出幂等、输入冲突、原图损坏及 PDF 身份校验；知识工作台的 `test:paperdesk` 在两个真实服务和浏览器界面间验证文字／区域选区、失败重试、离线导入、缺失附件等待、图片复用及来源跳页。使用原创合成 PDF 和临时库，不访问个人文献。

此功能不增加自动 OCR、库同步或后台 AI 整理。

## 独立回答交换

每轮正常完成且非空的最终回答可以单独收藏。入口在 AI 侧栏的「发送到知识库」。进度提示、中断、错误、结果未定、超出容量或最终文本为空的轮次不能发送。需要连接 Obsidian 库。原选区及原图继续使用原有接口。

1. `POST /api/integrations/knowledge/answer/preview` 只接收 `documentId`、`sessionId`、`turnRequestId` 和 `itemId`。服务端按资料库、文献、会话与轮次读取原始记录。若本轮附带阅读上下文，先重算原快照的摘要，发现不一致则终止。核对通过后返回只读回答、参考和 `previewHash`。预览不会写入交换包。已导出的轮次显示既有附言和等待接收提示，不再提供重复发送按钮。
2. `POST /api/integrations/knowledge/answer` 附加 `previewHash` 和 `comment`，重新核验原记录。拒收客户端拼接的回答、页码或选区。使用原文献、会话和轮次标识在本地派生 UUIDv8。编号与当前阅读位置无关。不同轮次的同文回答分别收藏，同轮重试只有一个包。第一次提交返回 201，已保存的相同内容返回 200，内容不符返回 409 并保留原包。
3. 仍写入 `Exports/<id>/`。先写摘要回执 `.request.json`，再原子提交 `manifest.json`。本版阅读问答只提供文字证据，无额外图片附件。不会伪造整页矩形或再发送旧版评论。交换包不附加会话、轮次、批注编号、用户提问或对话历史。

清单 `xireader-answer/v1` 包含 `id`、原轮次的 `createdAt`、`engine`、可为空的 `model`、完整 `answer`（上限 100000 个 UTF-16 码元）、独立 `comment`（上限 20000）、`evidence`、`digestScope` 和 `sha256`。未附带阅读上下文时 `evidence` 为 null，无页码或文献信息。否则保留原轮次的文献标识、PDF 摘要、标题、页码、已发送的页文字、选文或区域标记、批注、成功补读的页面、限制与截断标记。区域只标注 `imageSent: false`。不读取翻页后的选区或后来修改的批注。

`digestScope` 固定为 `manifest-except-sha256/sorted-json-utf8/v1`。去掉清单顶层的 `sha256` 字段，递归按键名排序对象，保留数组顺序，以无空白的 JSON.stringify 结果编码 UTF-8 并计算小写十六进制 SHA-256。校验范围只包括交换数据，不能证明原始 PDF 或解读结论正确。萃思校验后显示「AI 解读 · 待审核」。未升级的接收端可以保留包待后续处理。

如果只同步了 `.request.json`，缺少 `manifest.json`，重启和打开预览都不会补写。可用原附言手动重试，内容不一致时保留已有请求。单独回退 AI 组件时，旧组件沿用完整刷新和同步文献查询，仍可创建、继续和停止阅读会话。新版组件使用按需检查，连接和会话轮询保留原有加速。旧组件缺少回答导出接口时，独立回答预览与提交均返回 409，选文与区域导出仍可使用。

设置 `XIREADER_DISABLE_ANSWER_EXPORT=1` 并重启可停用独立回答提交。原会话、待接收包及原选区功能继续保留。仅在合成库验收，模拟 CLI 的测试不能确认真实服务可用性。
