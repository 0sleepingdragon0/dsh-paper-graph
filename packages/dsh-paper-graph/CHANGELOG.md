# 更新日志

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：`MAJOR.MINOR.PATCH`。

- **MINOR**（0.x → 0.y）：新增能力，例如新的检索站点、新的面板功能；
- **PATCH**（0.x.y → 0.x.z）：修 bug、改文案、调主题，不改变用法；
- **MAJOR**：破坏性变更（工具参数、存储结构、配置项改名）。

每次发版都要：改 `package.json` 的 `version` → 在本文件顶部加一节 → 打 `vX.Y.Z` tag 并推 Release。面板里的「关于与更新」读的就是这里的 `version` 与 GitHub Release / npm 的最新版。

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
