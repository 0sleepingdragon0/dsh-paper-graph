# 更新日志

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：`MAJOR.MINOR.PATCH`。

- **MINOR**（0.x → 0.y）：新增能力，例如新的检索站点、新的面板功能；
- **PATCH**（0.x.y → 0.x.z）：修 bug、改文案、调主题，不改变用法；
- **MAJOR**：破坏性变更（工具参数、存储结构、配置项改名）。

每次发版都要：改 `package.json` 的 `version` → 在本文件顶部加一节 → 打 `vX.Y.Z` tag 并推 Release。面板里的「关于与更新」读的就是这里的 `version` 与 GitHub Release / npm 的最新版。

## [0.8.1] - 2026-12-19

浅色主题下，「星球」视图不再被浅灰背景洗淡。

### Fixed

- **浅色主题的星球背景改为纯黑**：DSH 浅色主题下只有 3D 星球的底色变为 `#000000`，节点、连线与标签的配色照旧；标签描边与 PNG 导出同步黑底。切回深色主题立即还原，平面视图和离线导出 HTML 不受影响。

## [0.8.0] - 2026-12-19

网络图从平面升级成一颗可以转的「论文星球」：节点铺在球面上，默认 3D，仍可一键切回平面。

### Added

- **球面星球视图（默认）**：论文/概念节点用确定性的球面力导向布局铺在球面上（关联越紧越靠近，同一个种子每次生成同一颗球）；three.js WebGL 渲染，近大远小、远处渐隐的景深；拖拽旋转，滚轮缩放，自动缓慢自转（悬停 / 选中 / 看通路时暂停，也可点「暂停自转」）；点节点看详情，双击聚焦，「重置视角」回到初始机位。
- **星球 / 平面切换**：顶栏一键切换；平面视图保留原有拖拽平移、滚轮缩放、Cytoscape 布局与「重新布局」。筛选、搜索、路径高亮在两种视图下同步；WebGL 不可用时自动落回平面视图。
- **离线导出 HTML 同步升级**：导出的单文件 HTML 内联 three.js 与球面引擎（零 CDN，断网双击可用），同样默认星球视图，可切平面、可导出 PNG。
- **主题跟随**：球面的节点、边、标签读取 DSH 的主题色变量，切换亮/暗色无需刷新；导出 HTML 自带的亮/暗主题也同步。

### Changed

- 构建期新增 devDependencies `three` 与 `esbuild`：`scripts/build-client.mjs` 用 esbuild 把 three.js 裁成 `assets/three.bundle.min.js`，内联进 `client.js` 与离线 HTML；**运行时依赖没有新增**。
- 测试：`scripts/test-client.mjs` 增加球面布局（确定性、单位球面、邻接高亮、尺寸随度数增长）断言；`scripts/test-render.mjs` 增加 3D 结构与内联资源断言；并用无头 Edge 实测拖拽旋转、滚轮缩放、筛选、切平面与主题切换。

## [0.7.1] - 2026-12-09

站点下载总是失败：配置里的论文目录不存在，导入时写文件直接 ENOENT。

### Fixed

- **论文目录缺失不再让下载失败**：导入前检查「设置 → 论文目录」里的每个目录，不存在就自动 `mkdir -p` 建出来；真的建不出来（无权限、父路径是文件等）时，条目失败原因写明「论文目录不存在且无法创建：<路径>（<原因>）」，而不是一句 `ENOENT`。
- **面板看得到失败原因**：单条下载的失败文案改读导入接口的 `error` 字段（之前读的是并不存在的 `reason`，所以永远只显示「失败」没细节）；导入汇总里每条也带上失败原因或「只收录元数据」的说明。

## [0.7.0] - 2026-12-09

一张图不够用了：面板里加了「图谱库」，可以新建、切换、重命名、删除多张互不干扰的图。

### Added

- **图谱库**：标题栏「新建图谱」或标题下的「图谱：…」chip 打开。新建（起名、建好即切换、从空白开始）、切换（画布立刻换成该图）、重命名、删除（再点一次确认；只清这张图的记录，不动论文目录里的 PDF）；允许一张都不剩，空库时提示先新建。
- **每图独立存储**：`dsd` 后端按 `<图谱 id>\u0001` 前缀隔离记录，`file` 后端一张图一个 `graphs/<id>.json`；图谱列表在 `graphs.json`。
- **旧数据自动迁移**：升级前的那份图变成「默认图谱」（`file` 后端把 `graph.json` 改名 `graph.json.migrated` 备份）。
- 路由 `GET/POST /api/paper-graph/graphs`（`create` / `select` / `rename` / `delete`）。
- 测试：新增 `scripts/test-storage.mjs`（30 项：隔离、切换、重命名、删除回落、允许零图、迁移、DSD 前缀），路由测试补图谱接口 9 项。

### Changed

- `store` 门面在原有 API 上增加 `library()` / `createGraph()` / `selectGraph()` / `renameGraph()` / `deleteGraph()`；`snapshot` 与各 `put*` 只作用于当前图，空库写入会明确报错而不是静默丢数据。
- 论文目录、站点接入、凭据、导出设置对所有图共享。
- 文档：README 新增「图谱库」一节并更新「数据放在哪」。

## [0.6.0] - 2026-12-09

检索结果不再只是「有全文 / 无全文」一行字：点卡片就地展开详情，能下载的直接给一个「下载并导入」按钮。

### Added

- **卡片详情**：点结果条目的标题区就地展开（勾选框照旧只负责勾选），显示完整作者、摘要（限高可滚动）、DOI 与原文页链接，以及这篇的下载状态。
- **单篇「下载并导入」**：展开后按钮直接下载并索引这一篇，不用先勾选；进行中显示「下载中… / 索引中」，完成后在展开区显示「已在图中 / 仅元数据 / 已完成 / 失败原因」，并把该条标记成「有全文」。
- **开放副本回退**：条目只有元数据时（如 Crossref），面板自动 `POST /api/paper-graph/pdf-status`，`hub.resolvePdf()` 按 DOI 查 OpenAlex 的 `best_oa_location.pdf_url`（退而取 `open_access.oa_url`），带 5 分钟缓存；查不到就明确写「没有可下载的全文」，不出现下载按钮。

### Changed

- 导入流程不变（`/api/paper-graph/import` 单条复用），`%PDF-` 校验、论文目录、每日上限与「已在图中」去重全部照旧。
- 文档：README「检索站点」补详情与单篇下载；`docs/PLAN-source-sites.md` §12 补 0.6.0 一节（不做批量「全部下载」、PDF 在线预览、登录态下载）。

## [0.5.0] - 2026-12-09

「检索站点」不再只给第一页：结果列表末尾多了「加载更多」，五个站点都能往后翻，最多 5 页 / 50 条。

### Added

- **分页（加载更多）**：`/api/paper-graph/search` 接受 `page`（默认 1，上限 20），`hub.search()` 与 `normaliseQuery()` 把页码一路带到适配器——arXiv 用 `start`、OpenAlex 用 `page`、Crossref 用 `offset`、Semantic Scholar 用 `offset`、PubScholar 写进请求体 `page`。适配器缓冲 key 带上页码，翻页不会串缓存。
- 面板结果列表末尾加全宽按钮「加载更多（第 N/5 页）」：追加下一页并按 `sourceKey` 去重（`src/sources/merge.js` 的 `mergeSourceResults` / `pageHasMore`，面板与测试共用同一份实现），已勾选项保留；到第 5 页或某页不足一页时按钮变成「已到最后一页」。
- 测试：新增 4 项分页检查（页码收敛、四站参数映射、PubScholar 请求体、追加去重与满页判断），`scripts/test-sources-live.mjs` 改为每站实测第 1/2 页并报告跨页重复。

### Changed

- 结果列表下方的提示补一句「每次加载一页（当前 N 条），最多 5 页 / 50 条」，中英文案同步。

## [0.4.0] - 2026-12-09

「检索站点」多了第五家：中科院 PubScholar——中文期刊论文，很多不用登录就能直接下全文。

### Added

- **PubScholar 站点适配器**（`src/sources/pubscholar.js`）：按站点自己的 `strategy`（`TS=词 AND TS=词`）检索中文期刊论文，结果映射成统一的 `{title, authors, year, venue, doi, abstract, pdfUrl, pageUrl}`；站点给出的「本地下载」链接（`file.scholarin.cn/preview2?...pdf`）作为 `pdfUrl`，导入时下载后走原有索引流程。默认开启，设置里可关。
- **本机浏览器通道**（`src/browser.js`）：站点的检索接口要求页面生成的 `signature` 与 `x-finger` 指纹，裸 HTTP 请求会被拦（403 / `A0500`）。插件用本机 Edge/Chrome 起一个临时无头标签页打开站点，通过 CDP 在页面里发同源请求，签名由 `sha1(salt+timestamp+nonce)` 现算，指纹取页面自己的匿名 `client_finger`；不登录、不保存账号信息，闲置 60 秒自动关浏览器，也不引入任何新依赖（Node ≥22 自带 `WebSocket`）。
- 浏览器探测：设置里能看到浏览器通道状态；找不到 Edge/Chrome 时搜索会明确报「找不到可用的浏览器」，不会静默失败。
- 测试：`scripts/test-sources.mjs` 新增 7 项 PubScholar 检查（签名、nonce、去高亮、全文链接筛选、作者去重、空标题丢弃、无浏览器返回 null）。

### Changed

- 作者映射优先用站点的 `author` 字符串数组（`authors` 是机构对象、没有名字）。
- 站点目录、面板文案、README / DETAIL 同步到五个站点。

## [0.3.0] - 2026-12-09

论文与概念终于连在一起：面板新增「论文·概念」二部边，选中论文时能看到它用到的概念。

### Added

- **论文·概念边**：`src/panel-data.js` 为每篇论文的每条概念记录输出一条 `type: 'conceptOf'` 的边（带角色 `role`），边过滤多一档「论文·概念」，默认勾选。此前论文与概念在图上互不相连，选中论文时所有概念都被压暗，看起来像两张割裂的图。
- **旧数据兜底**：payload 里没有 `conceptOf` 边时（0.3.0 之前的内置快照、从文件导入的旧图谱，或 Host 进程还没重载新代码），面板从 `details[paper].concepts` 就地合成二部边，刷新页面即可看到连线。
- 布局把论文节点并入概念云（初始半径 `spread` 0.75 → 0.55），二部边把每篇论文拉向它实际使用的概念。

### Changed

- 点选聚焦的 ghost 透明度 5% → 12%，度数 ≥8 的概念在 ghost 状态下保留一条 26% 的淡标签，选中论文时不再是「概念凭空消失」。
- `scripts/test-route.mjs` 的版本断言改为读 `package.json`，不再把版本号硬编码在测试里。

## [0.2.0] - 2026-12-08

面板左右两栏都能收起，画布可以占满整页。

### Added

- **侧栏收起**：左栏（搜索/筛选/列表）与右栏（详情/通路/设置）各带一个窄收起按钮；收起后画布占满宽度，画布左/右边缘各留一个悬浮把手，点一下即可恢复。选择记在浏览器里（`localStorage['paper-graph:rails']`），刷新后保持；标题栏「设置」、导入图谱、弹窗里的「打开设置」会自动展开右栏。

## [0.1.0] - 2026-12-04

首个可安装版本。

### Added

- **Host Bundle + 「论文阅读」预设模式**：能力层（`role: host`）负责配置、存储域与模型通道，预设层（`role: tools`）只注册 6 个 `papergraph_*` 工具，因此标准模式的工具列表不被污染。
- **建图流水线**：扫描目录 → PDF 文本/元数据/参考文献 → 模型抽概念（强制逐字出处，无出处即丢弃）→ 跨篇归并 → 引文边与概念边。
- **6 个工具**：`papergraph_index`、`papergraph_concept`、`papergraph_paper`、`papergraph_path`、`papergraph_export`、`papergraph_reset`。
- **Web GUI 整页面板**（侧边栏「论文概念图」，所有预设下可见）：力导向星系图、点选聚焦、搜索、年份区间、5 类边过滤、仅看邻居、路径高亮、导出 PNG、内置演示图谱导入、文件导入、新增论文上传、语言切换（跟随 DSH / 中文 / English）。
- **站点接入**：arXiv / OpenAlex / Crossref（Semantic Scholar 默认关闭）检索并导入 PDF；拿不到全文时只建 `metadata-only` 节点并标注「无全文」。
- **离线导出**：单文件 HTML 星系图，内联 cytoscape 与数据，断网可双击打开。
- **关于与更新**：面板内显示当前版本，可检查 npm / GitHub Release / dsh-market 三个通道的最新版；装了 dsh-market 可一键更新，否则给出可复制的安装命令。后台每天静默检查一次（可关），**不会自动安装、不自动重启**。

### Changed

- 仓库结构改为 monorepo：插件本体在 `packages/dsh-paper-graph/`（市场条目与 npm 包都以它为根）。
- 依赖随包提交（`node_modules` 含 `unpdf`、`Schemastery`、`cosmokit`、`@standard-schema/spec`），因为 DSH 只在安装目录内解析模块。

### Notes

- 数据落在 `%DSH_HOME%\storages\paper_graph\`，一条记录一个 JSON 文件，删目录即清空。
- 只读本地 PDF；只有主动检索站点时联网；论文正文文本会发给你配置的模型。
- 0.1 是第一个版本，工具参数与存储字段仍可能小幅调整（会按 MINOR 处理）。
