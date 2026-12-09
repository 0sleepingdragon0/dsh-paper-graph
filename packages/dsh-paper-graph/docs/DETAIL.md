# 设计细节

## 目标

PDF 进，图出来：回答「这个概念是谁定义的、谁改进过、顺着哪几篇能摸到相关概念」，并给出一张能离线打开的图。

非目标：DSH 内的交互面板、论文推荐、Zotero 集成、在线库检索、文件监听增量、多用户、扫描件 OCR。

## 结构

```
packages/dsh-paper-graph/
  index.js                 宿主实例（存储 + 服务）与工具实例（预设作用域）
  cordis.patch.yml         宿主行 + 「论文阅读」预设行
  src/
    config.js              默认配置与归一化
    text.js                名字归一化、trigram 相似度、单元格转义
    ids.js                 paperId / conceptId / 各种边键
    storage.js             存储域（dsd）与文件后端回退
    llm.js                 模型调用（host 通道 / OpenAI 兼容 API）
    extract.js             概念抽取、出处校验、跨篇归并
    graph.js               图索引、查询、最短路
    indexer.js             索引流水线
    tools.js               6 个工具的注册与 Markdown 渲染
    pdf.js                 PDF 文本、元数据、参考文献
    panel-data.js          面板/演示图的统一 payload（buildPanelPayload）
    settings.js            设置读写（凭据记录 + 插件配置）
    intake.js              新增论文：校验、落盘、去重、后台索引任务
    version.js             版本发现（npm / GitHub / dsh-market）与更新交接
    source-settings.js     站点开关/密钥/上限（凭据记录 + 插件配置）
    import.js              站点检索结果 → 下载 PDF 或写 metadata-only 记录
    browser.js             本机无头浏览器通道（CDP，PubScholar 用）
    sources/               站点适配器
      http.js              串行队列、限流、缓存、重试、错误码
      arxiv.js             arXiv Atom 接口（有全文）
      openalex.js          OpenAlex works（含 OA 全文链接）
      crossref.js          Crossref works（多为元数据）
      semanticscholar.js   Semantic Scholar（默认关闭，可选 key）
      pubscholar.js        PubScholar（走 browser.js 的签名通道，中文期刊全文）
      index.js             适配器注册表与 hub
    render/html.js         星系图 HTML 模板
  client-src/              面板源码，由 build-client.mjs 拼成 client.js
    10-locale.js           扁平字典（zh/en）+ 语言覆盖
    20-layout.js           确定性力导向布局、最短路
    30-view.js             canvas 渲染与交互
    35-sources-ui.js       站点设置卡片、检索/导入弹窗
    40-panel.js            整页 UI、设置栏、导入图谱、新增论文
    50-entry.js            __ModuleLoader__ 外壳与 slot 注册
  assets/cytoscape.min.js  vendored 渲染库
  assets/demo-graph.json   内置演示图谱快照
  scripts/build-demo.mjs   从存储目录重建演示图谱
  locale/{zh,en}.json      插件列表里的标题与描述
  icon.svg                 图标
```

## 两个实例，一个存储

- **宿主实例**（`role: 'host'`）：全局行。负责打开存储域、把服务 `ctx.provide('paperGraph', ...)` 暴露出去、处理设置页配置。默认不注册任何工具。
- **工具实例**（`role: 'tools'`）：挂在「论文阅读」预设的 `plugins` 里。通过 `ctx.inject(['paperGraph', 'tools'], ...)` 拿到宿主服务，再注册 6 个工具。所以工具只在这个预设模式下可见。

为什么不用 `when`：本机 build 里 `ctx.tools.register(def, { when })` 的 when 只参与 step admission，实测连可调用集合都挡不住；而 dsh-doc 明确写「Preset plugins contribute scoped tools」。用预设作用域是文档支持的做法。

## 存储

- 域 `paper_graph`，version 1，`layout: 'per-record'`，`invalidRecords: 'backup-and-skip'`。
- 表：`papers`、`concepts`、`citation_edges`、`concept_papers`、`concept_edges`、`meta`。键只能是 `[a-zA-Z0-9_-]+`（键就是文件名），所以边键用 `_` 连接：`<from>_<to>`、`<conceptId>_<paperId>`、`<a>_<b>_<type>`。
- 写之前自己校验（存储层 `put` 不校验，只有 `open` 时校验；写坏会让下次 open 失败）。
- 存储域打不开时回退到 `%DSH_HOME%\storages\paper_graph\graph.json`。

## 抽取与出处

1. 按 `maxInputTokensPerPaper` 选页（跳过参考文献页）。
2. 模型返回 `{concepts:[{name,aliases,role,quote,section,page}], relations:[...]}`。
3. 逐条校验：`quote` 必须能在原文里按「去空白、去标点」的方式定位（`looseKey`）；定位不到就丢弃并计数。
4. 少于 `min(4, concepts.min)` 条有效概念时整篇跳过（避免半成品污染图）。
5. 跨篇归并：先去大小写/标点、再比 canonical 名字、再比 trigram 相似度 ≥ `matchThreshold`；合并时保留别名、论文列表、定义句。

## 查询

- `findConcept`：精确名 → slug → 子串 → 相似度（≥0.88 且过 `isConfidentMatch`：包含判定要求两侧长度都 ≥4，多词还要满足词覆盖率）；找不到时返回与查询共享词最多的 3 个候选，便于「你是不是想问」。
- `pathBetween`：概念↔论文二部图 BFS，允许 `概念—论文(定义/使用)—论文—引用—论文—概念` 与 `概念—关系边—概念`；每个 hop 带 `{quote, section, page, paperId}`。
- 渲染统一走 Markdown，模型可以直接把出处念出来。

## 可视化

`renderHtml` 产出单文件：`<script id="graph-data" type="application/json">` 内联数据，vendored cytoscape 内联进 `<script>`，主题支持 `data-theme`。生成后不应出现任何会发起网络请求的引用（`<script src>`、`<link href>`、`@import`、`url(http...)`、`fetch(http...)`）；vendored 库注释里的 MIT 许可证 URL 不属于资源引用。

## 可视化面板（DSH 内的整页）

侧边栏「论文概念图」入口 → 中央整页，所有预设模式下都可见（面板只读图，不改图）。

- 数据通道：Host 在 `applyHost` 里用 `ctx.inject(['connection'], …)` 拿 Connection 服务，注册 `GET /api/paper-graph/graph`（`requestBody: 'buffered'`，响应 `Response.json(..., 'cache-control': no-store')`）。每次请求实时 `store.snapshot()` → 面板打开拿到的永远是最新图，不需要缓存失效逻辑。浏览器侧同源 `fetch('/api/paper-graph/graph?maxNodes=&focus=')`，登录态由浏览器自带；Node 直接请求会 401，因为 `/api/*` 在鉴权栅栏之后。
- 客户端产物：`client-src/*.js` 由 `scripts/build-client.mjs` 拼成单文件 `client.js`（`window.__ModuleLoader__.load({ id: '<包名>', factory(require) { … } })`）。`require('react')` 由浏览器模块表提供；React 元素走 `React.createElement`，不依赖 JSX/构建工具。
- 注册：`sidebar.panellist` 里注册 `{ id: 'paper-graph', order: 30, label }`（点击时 layout 用同一 id `selectPanel`），`main` 里注册 `{ name: 'main', key: 'paper-graph', inject: () => ({ t }) }`。不替换应用根，不往 `document.body` 追加节点。
- 样式：只用 `--dsw-alias-*` 主题 token（`bg-base/bg-layer-1/bg-layer-2/border-l1/border-l2/brand-primary/label-primary|secondary|tertiary` 等），明暗主题随 DSH 切换；文案走 `ctx.locale.getLocale()` + 自带的扁平字典，不依赖 Client 包。
- 画布：自写 canvas 2d（不引第三方图库）——确定性力导向布局（FNV-1a 种子、网格采样斥力 + 弹簧 + 中心引力）、滚轮以光标为中心缩放、拖拽平移、点选、双击、悬停标签、路径与邻居高亮置灰、引文箭头、导出 PNG。大图按度数裁剪，`maxNodes` 与工具导出共用配置。
- 点选聚焦：点中一个节点后，只有它和它的**一跳邻居**保持清晰（标签也只为这些节点显示），其余节点降到 12% 不透明度、边降到 8%，结构仍可见但不抢视线；度数 ≥8 的概念额外保留一条 26% 的淡标签，这样选中一篇论文时仍能读出周围萦绕着哪些概念；点空白处 `onSelect(null)` 清空选中，全部恢复。规则放在 `20-layout.js` 的 `selectionNeighbors(edges, id)`（纯函数、有单测），视图只消费结果；路径高亮期间优先走路径置灰逻辑，不再叠加点选聚焦。
- 论文·概念边：`src/panel-data.js` 除引文边（`citation`）与概念边（`related|prerequisite|extends|contrasts`）外，还为每篇论文的每条 `conceptPapers` 记录输出一条 `type: 'conceptOf'` 的二部边（id 形如 `cp_<paperId>_<conceptId>`，带 `role`）。缺了这条边，论文与概念在图上是两个互不相连的连通块——选中论文时所有概念都成了「非邻居」，整片被 ghost，看起来就是「论文和概念割裂」。布局同步把论文的初始半径并入概念云（`20-layout.js` 的 `spread` 0.55 vs 概念 0.5），弹簧力沿二部边把论文拉向它实际使用的概念。边过滤里对应「论文·概念」一档，默认勾选。客户端 `40-panel.js` 的 `ensureConceptLinks` 对**缺这条边**的 payload 兜底：按 `details[paper].concepts` 就地合成，所以 0.3.0 之前的内置快照、从文件导入的旧图谱、以及 Host 进程尚未重载新代码时，都不会再显示成两张割裂的图。
- 侧栏收起：左栏（搜索/筛选/列表）与右栏（详情/通路/设置）各有一个窄收起按钮；收起后画布占满宽度，画布左/右边缘各留一个 22×64 的悬浮把手用于恢复（`RailHandle`）。状态存 `localStorage['paper-graph:rails']`（`{ list, detail }`，缺省都展开），刷新后保持。标题栏「设置」、导入图谱、弹窗里的「打开设置」都会主动展开右栏，避免把用户正要看的设置藏起来。

### 语言与设置

- **语言**：`activeLocaleId()` 先看页面自己的覆盖（`localStorage['paper-graph:lang']`），没有就用 Client locale 的快照 `{active, locales, revision}`。早先按 `snapshot.id` 取语言，快照里没有 `id`，于是页面恒为英文——现在读 `active`，并订阅 `locale.subscribe` + 覆盖写入的通知，两者之一变化就重渲染，无需刷新。
- **设置栏**：右栏第三个标签（或标题栏「设置」）。`GET /api/paper-graph/settings` 返回有效值（凭据记录优先于插件配置）、`hasApiKey` 与掩码提示，**从不回显明文密钥**；`POST /api/paper-graph/settings` 收 `{llmSource?, baseURL?, model?, apiKey?, clearApiKey?}`，写凭据记录（`ctx.credentials.modifyRecord`）再写插件配置（`ctx.fiber.entry` + `configEditor.edit`，合并而不是覆盖整份配置）。写配置失败不回滚密钥，只在响应里给 `persisted:false` + `persistError`，页面显示“已应用到本次运行”。
- **空图也能进设置**：图还没建时，点「设置」直接整页显示设置栏，而不是被空状态挡住。
- **一个路径只能注册一条 Fetch 路由**（踩过的坑）：`connection.fetch.register` 按 pathname 做键，同一路径注册第二次会在 `owner.effect` 里抛 `… is already registered`，并且连带把已注册的第一条一起回滚，浏览器只会拿到 404。所以 `GET` 与 `POST /api/paper-graph/settings` 写在**同一条** route 的 `methods: ['GET','POST']` 里，在 handler 内按 `request.method` 分流（其它方法返回 405）。
- **按钮不要用 brand-primary 做底色**：`--dsw-alias-brand-primary` 与 `--dsw-alias-bg-base` 在某些主题下几乎同色，用「brand 底 + bg 文字」会渲染成一块空白方块（面板右上角刷新按钮就是这么白掉的）。强调靠边框与字重：`border: brand-primary` + `color: label-primary` + `font-weight: 600`。
- **canvas 拖拽的指针捕获要打在 canvas 自己身上**：`setPointerCapture` 若设在容器 div 上，而 `pointerdown/move/up` 监听在 `<canvas>`，捕获后事件被重定向到容器，canvas 收不到 `pointerup`，只能一直跟着鼠标跑。修法是 `event.currentTarget.setPointerCapture(...)`，并在 `window` 上挂 `pointerup`/`pointercancel`/`blur` 兜底清状态。

### 导入图谱（只读查看）

- 演示图谱：`scripts/build-demo.mjs [存储目录]` 从 DSD 存储目录逐表读 `<table>/<key>.json` 的 `{version, record}`，取 `.record` 拼成 snapshot，再走 `buildPanelPayload` 写成 `assets/demo-graph.json`（演示快照与真实面板走同一条数据管线，不会长偏差）。当前内置快照：论文 4 · 概念 108 · 引文边 4 · 概念边 99 · 论文·概念边 111。
- 路由：`GET /api/paper-graph/demo`——`?probe=1` 只回 `{available, stats, generatedAt, demo, bytes}`，否则回整份 payload；按 mtime 缓存，重建演示图不需要重启。文件缺失回 404 `{available:false, error}`。
- 文件导入：面板直接 `JSON.parse` 用户选的文件，只校验 `Array.isArray(nodes) && Array.isArray(edges)`，形状不合法就显示 `import.invalid`，不把坏数据塞进渲染层。
- 导入态与真实图互斥：`imported` 非空时头部出现只读横幅，`load()`（重新加载 / 返回本机图谱）会先清掉 `imported`。**导入不写存储**——存储始终是唯一事实源，避免「看着导入的图却在给本机图建索引」这类误导。

### 新增论文（上传 → 增量索引）

- 路由：`POST /api/paper-graph/add-paper`（`requestBody: 'buffered'`，PDF 字节直传，不经过 base64），文件名与目标目录走请求头 `x-paper-name` / `x-paper-dir`（`encodeURIComponent`）；`GET /api/paper-graph/index-status?id=` 查任务。
- 落盘约束：只收 `%PDF-` 开头的字节、上限 50 MB；目录必须等于 `settings.indexPaths()` 里的某一项（`resolveInside` 用 `path.dirname(resolve(dir, name)) === resolve(root)` 判定，`..` 与绝对文件名都过不去）；写 `.part` 再 `rename`，避免半截文件被扫描到。
- 去重：同目录下按 `sha1` 找同大小文件；命中就返回 `duplicate: true` 与原文件名，**不创建任务、不调模型**。
- 索引：任务在内存里排队（`MAX_JOBS = 20`，重启清空），每个任务调 `indexCorpus(..., { paths: [file], maxPapers: 1 }, {})`。`indexer.js` 的 `args.paths` 是精确模式——有它就不再叠加 `config.indexPaths`，否则「加一篇」会变成重扫整库。`scanPdfs` 前先 `stat`，路径本身是 `.pdf` 文件就直接进候选，所以传单文件也成立。
- 状态：`running / done / failed`，`done` 且 `added>0` 表示真的新建了节点，`skipped>0` 表示这篇已经在图里；失败带 `failures[0]` 的原因，面板可以直接重试。
- 面板：`AddPaperDialog` 选目录（多目录时下拉）→ 选文件 → 上传 → 每 1.5 秒轮询 `index-status` → 完成后回调 `load()` 重新拉图。没有配置目录时不静默失败，而是给一个「去设置」的入口；目录在设置栏新增的「论文目录」分区里编辑（一行一个）。

### 检索站点（外部来源 → 同一套索引）

设计全文见仓库里的 [PLAN-source-sites.md](../../docs/PLAN-source-sites.md)。实现要点：

- **适配器**：每个站点一个对象 `{id, name, description, homepage, limits, providesPdf, credentialFields, search(query, helpers)}`，返回 `{results, total?}`，结果字段统一为 `{sourceKey, title, authors, year, venue, doi, arxivId, abstract, pdfUrl, pageUrl}`。加站点只需在 `src/sources/index.js` 的 `ADAPTERS` 里登记。
- **礼貌调用**（`src/sources/http.js`）：按站点串行排队 + `minIntervalMs`（arXiv 3000、OpenAlex/Crossref 1000、S2 4000），相同 URL 5 分钟内命中缓存，`AbortController` 30s 超时；429 先按 `Retry-After`（缺省 3s）礼貌重试**一次**，再次 429 就报 `RATE_LIMITED`（arXiv 的突发限流通常几秒就消，硬退避反而更糟）；5xx 重试 2 次，4xx 直接抛。UA 带插件名与仓库地址，OpenAlex/Crossref 支持 `mailto` 进入礼貌池。
- **PDF 链接的筛选**（`src/sources/openalex.js` 的 `pickPdf`）：`best_oa_location.pdf_url` 不一定是 PDF——NeurIPS 条目给的是 `…-Abstract.html`，`oa_url` 有时是 `doi.org` 重定向。这类链接会被过滤，宁可显示「无全文」也不浪费一次下载再报「不是 PDF」。
- **本机浏览器通道**（`src/browser.js`，PubScholar 专用）：站点的检索接口要求页面自己生成的 `signature`（`sha1(salt + timestamp + nonce)`）和 `x-finger` 指纹，裸 HTTP 一律 403/A0500。适配器声明 `requiresBrowser: true` 后，hub 用 `edge.exe --headless=new --remote-debugging-port=0` 起一个临时标签页打开 `https://pubscholar.cn/`，通过 CDP 的 `Runtime.evaluate` 在页面里 `fetch` 同源接口，请求头由 `makeSignature()` 现算；主进程只和 CDP 的 WebSocket 说话（Node ≥22 自带 `WebSocket`，零依赖）。关键词按站点自己的 `strategy`（`TS=词 AND TS=词`，URL 编码）+ `user_id` 指纹提交；闲置 60s 关浏览器、进程退出兜底。找不到 Edge/Chrome 时抛 `UPSTREAM` 并在提示里给出安装建议。
- **三个路由**：`GET/POST /api/paper-graph/sources`（站点状态与设置，GET 与 POST 合并成一条 route——一条 path 只能注册一次）、`GET /api/paper-graph/search`、`POST /api/paper-graph/import`。错误经 `sourceErrorResponse` 映射：`BAD_QUERY`/`NOT_ENABLED` → 400、`RATE_LIMITED` → 429、`NO_PDF` → 422、其它 → 502，响应体带 `code`。
- **导入的两条结局**（`src/import.js`）：有 `pdfUrl` → 先查每日额度，再下载校验 `%PDF-` 与 50 MB，交给 `intake.add` 落盘并起索引任务（`queued`）；没有 `pdfUrl` → 写 `status: 'metadata-only'` 记录（带 `sourceId`、`pageUrl`），**不调模型**，`concepts` 保留旧值。已在图里的（`indexed`/`parsed`/`extracted`）按 `paperIdFor` 判重后跳过。
- **身份与去重**：`paperId` 由 DOI / arXiv id 重算，浏览器传来的 `paperId` 一律不信任；两者都没有时用 `sha1('src:<sourceId>:<sourceKey>')` 兜底，保证同一站点结果反复导入落到同一节点。
- **开关实时性**：hub 每次读 `sourceSettings.enabledIds()`，面板里改开关或条数立刻生效，不需要重载插件。
- **密钥**：站点密钥存凭据记录 `dsh-paper-graph/sources` 的 `payload.secrets['<adapterId>.<fieldKey>']`，`read()` 只回 `sk-***1234` 形式的掩码。

### 版本与自动更新（`src/version.js`）

- **三个只读来源**：npm（`registry.npmjs.org/dsh-paper-graph/latest`）、GitHub Release（`api.github.com/repos/<repo>/releases/latest`，取 `tag_name` 去掉 `v`）、dsh-market（`/dsh-market/api/v1/capabilities` → 确认 `schema === 'dsh-market/update-api/v1'` → `/updates/summary` 里找同名包的 `latestVersion`）。三源并发，取解析成功的最大版本；结果缓存 5 分钟，`?force=1` 绕过。
- **`marketOrigin` 的坑**：留空＝同源，代码把 `origin` 归一成空串再拼 `/dsh-market/api/v1`；写 `/dsh-market` 会拼成 `/dsh-market/dsh-market/api/...`。
- **更新交接**：`POST /dsh-market/api/v1/updates`，body `{packageName, force}`，返回 `operationId`；市场不可用 / 版本太旧没有 `features.update` 时返回 `{ok:false, reason:'market_unverified', install:{command}}`，所以面板永远有兜底路径。**本插件不执行包管理器**——两个安装器同时写 profile 会互相踩。
- **后台检查**：`start()` 在 8 秒后首次运行（避开启动高峰），之后按 `update.intervalHours`（1–168，默认 24）跑；定时器 `unref()`，失败只写 `logger.debug`；`update.check=false` 完全不跑。
- **路由**：`GET /api/paper-graph/version`（含 `?force=1`）与 `GET/POST /api/paper-graph/update`，都进 `routeStatus`（面板设置栏能显示「接口注册失败」）。
- **发布**：`package.json` 的 `version` + `CHANGELOG.md` 是唯一事实来源；发版流程是改版本 → 写 CHANGELOG → `npm publish` → 打 `vX.Y.Z` tag 推 Release。市场条目只声明 `icon`（`assets/icon-180.png`，栅格）与 `screenshots.json`（1–8 张，相对该文件）。

## 失败与降级

| 情况 | 行为 |
| --- | --- |
| PDF 没有文本层 | 标记 `no-text-layer`，跳过，不 OCR |
| 模型不可用 / 没登录 | 整篇 `failed`，在索引结果里计数并给出原因 |
| 存储域打不开 | 回退文件后端 |
| 概念没有逐字出处 | 丢弃并计入 `discardedNoEvidence` |
| 图里没有这个概念 | 明确说没有，附 3 个候选 |
| 站点被限流（429） | 按 `Retry-After` 礼貌重试一次，仍 429 就返回 `RATE_LIMITED`，面板提示稍后再试 |
| 站点 5xx | 重试 2 次（1.5s / 4s 退避），仍失败报 `UPSTREAM` |
| 站点返回的不是 PDF | 丢弃并报错（常见于被重定向到登录页） |
| 站点结果没有全文 | 建 `metadata-only` 节点，不带概念，面板标注「只拿到元数据」 |
| 未启用站点 / 空查询 | 400 `NOT_ENABLED` / `BAD_QUERY` |
| 版本检查失败（离线 / 被墙） | 面板显示「未知」，不影响任何功能；后台检查静默 |
| dsh-market 不在 / 版本太旧 | 更新按钮降级为「复制命令」，不尝试私有路由 |

## 已知限制

- 元数据来自 PDF 自身：非 arXiv、无版权行的 PDF 可能没有年份；`venue` 只有首页明确写了会议/期刊才能识别。
- 跨篇归并依赖阈值，同义异名（如「self-attention」与「intra-attention」）需要它们出现在同一篇的 `aliases` 里才能合并。
- 索引是同步长任务（单篇一次模型调用，并发默认 2）。
- 站点检索只返回各站公开接口给的东西：Crossref 大多没有全文链接，Semantic Scholar 不给全文时也只剩元数据；CNKI 需要机构订阅与授权，不接入。
- 站点的搜索相关性由对方决定，插件不做二次排序；换个关键词通常比调参数更有效。
