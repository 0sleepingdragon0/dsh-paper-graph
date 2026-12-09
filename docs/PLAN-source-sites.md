# 站点接入（Source Sites）设计方案

> 状态：**待确认**（确认后进入 M1）
> 目标读者：本仓库维护者
> 相关文档：[DETAIL.md](../packages/dsh-paper-graph/docs/DETAIL.md) · [README](../README.md)

## 1. 背景与已定决策

现状：论文进图只有一条路——PDF 已经躺在本地目录里。用户补充论文时要先自己找到 PDF、下载、放进目录，再从面板上传。

要解决的是**入口**问题：像截图里那种「站点卡片 + 开关 + 凭据 + 检查连通 + 节奏设置」的接入面板，让用户直接在 DSH 里检索论文平台、挑论文、拽进图。

已确认的三个决策（来自本轮问答）：

| 决策 | 结论 | 理由 |
| --- | --- | --- |
| 接入哪些站点 | **只接公开 API**：arXiv、OpenAlex、Crossref（Semantic Scholar 可选） | 无需登录、条款风险低、接口稳定；CNKI 进「后续规划」 |
| 拿不到全文怎么办 | 建**论文节点 + 元数据**（`metadata-only`），不抽概念，面板标注「无全文」 | 与现有「每条概念必须有逐字出处」的约束一致；补 PDF 后能续抽 |
| 交付节奏 | 先方案 → 确认 → 实现 | 站点、限流、合规要一起想清楚 |

**为什么不做 CNKI**：它没有公开检索 API；抓取需要登录态 Cookie，违反其服务条款且可能封号；全文还要机构订阅。插件侧要复制浏览器登录态、维护随改版失效的解析规则，维护成本与风险都不匹配这个功能的价值。写给用户的替代路径见 §12。

## 2. 目标与非目标

**目标**

1. 面板出现「站点接入」分区，每个站点一张卡片（开关 / 凭据 / 检查连通 / 节奏设置），状态可持久化。
2. 面板出现「从站点导入」入口：选站点 → 搜关键词/DOI/arXiv ID → 结果列表 → 勾选 → 导入。
3. 导入时能拿到 PDF 的（arXiv、OpenAlex 的 OA 链接）下载到**已配置论文目录**并走现有增量索引；拿不到全文的只写论文记录。
4. 网络失败、限流、无结果都能给出可读原因，不崩面板、不卡死索引。

**非目标**

- 不做 CNKI / 万方 / 维普等需要登录态的站点（见 §12）。
- 不做「按摘要抽概念」——摘要不算逐字出处，会稀释证据强度。
- 不做引用订阅、作者影响力、推荐系统。
- 不做后台定时批量抓取（截图里的「定时自己去刷」不做），只在用户点击时请求。

## 3. 站点适配器（核心抽象）

新增 `packages/dsh-paper-graph/src/sources/`：

```
packages/dsh-paper-graph/src/sources/
  index.js         注册表：list() / get(id) / 按配置过滤启用项
  http.js          统一请求层：超时、UA、重试、每站点串行节流、结果缓存
  types.js         JSDoc 类型（SearchQuery / SearchResult / SourceAdapter）
  arxiv.js         Atom XML 解析 + PDF 链接推导
  openalex.js      JSON，OA 位置解析
  crossref.js      JSON，DOI 归一与元数据补全
  semanticscholar.js  JSON（可选，无 key 也能用但更慢）
```

适配器接口（鸭子类型，便于以后加站点）：

```js
/**
 * @typedef {Object} SourceAdapter
 * @property {string} id                       // 'arxiv' | 'openalex' | ...
 * @property {{ zh: string, en: string }} name
 * @property {{ zh: string, en: string }} description
 * @property {string} homepage
 * @property {boolean} providesPdf             // 能否给出可直接下载的 PDF
 * @property {{ minIntervalMs: number }} limits
 * @property {CredentialField[]} credentialFields   // 空数组 = 无需凭据
 * @property {(query: SearchQuery, io: SourceIO) => Promise<SearchResult[]>} search
 * @property {boolean} [probe]                 // 实现则支持「检查连通」
 */

/**
 * @typedef {Object} SearchResult
 * @property {string} sourceId
 * @property {string} sourceKey      // 站点内稳定 ID：arXiv id / DOI / OpenAlex work id
 * @property {string} title
 * @property {string[]} authors
 * @property {number|null} year
 * @property {string|null} venue
 * @property {string|null} doi
 * @property {string|null} arxivId
 * @property {string|null} abstract
 * @property {string} pageUrl        // 人类可点的落地页
 * @property {string|null} pdfUrl    // 能直接下 PDF 才给
 */

/**
 * @typedef {Object} SearchQuery
 * @property {string} text           // 关键词；或 DOI / arXiv ID（各适配器自行识别）
 * @property {number} limit          // 默认 20，上限 50
 */
```

统一错误码（`packages/dsh-paper-graph/src/sources/http.js` 抛，路由翻成 HTTP 状态）：

| 码 | 含义 | HTTP |
| --- | --- | --- |
| `BAD_QUERY` | 空查询、超长、limit 越界 | 400 |
| `NOT_ENABLED` | 站点开关关闭 | 409 |
| `RATE_LIMITED` | 命中本地节流或站点 429 | 429 |
| `UPSTREAM` | 站点 5xx / 网络错误 | 502 |
| `PARSE` | 响应不是预期格式 | 502 |
| `NO_PDF` | 选中条目没有可下载 PDF | 200（走 `metadata-only`） |

**限流与礼貌请求**（这是这类功能的成败点）

- 每站点一个串行队列：arXiv `minIntervalMs = 3000`（其官方要求约每 3 秒一次），OpenAlex / Crossref `1000`，Semantic Scholar `2000`（无 key 时 `4000`）。
- `User-Agent: dsh-paper-graph/0.1 (+https://github.com/0sleepingdragon0/dsh-paper-graph)`。
- OpenAlex 支持 `mailto=` 进入 polite pool：配置项留空则不加。
- 请求超时 30s，5xx 与网络错误重试 2 次（1.5s/4s 退避）；429 直接返回 `RATE_LIMITED`，不回退重试。
- 搜索结果内存缓存 5 分钟（键：`sourceId + text + limit`），同一查询连续点两次不重复打站点。

## 4. 站点能力矩阵（首版）

| 站点 | 检索 | 元数据 | 直接 PDF | 凭据 | 备注 |
| --- | --- | --- | --- | --- | --- |
| **arXiv** | ✅ `export.arxiv.org/api/query` | ✅ Atom | ✅ `arxiv.org/pdf/<id>` | 无 | 官方建议 ≤1 请求 / 3s |
| **OpenAlex** | ✅ `/works?search=` | ✅ 最全（含 OA 位置） | ⚠️ 仅 OA 论文 | `mailto` 可选 | 覆盖 2.5 亿作品，是「找得到」的主力 |
| **Crossref** | ✅ `query.bibliographic` | ✅ DOI 权威 | ❌ 基本不给 PDF | 无 | 主要做 DOI 归一、补全 venue/年份 |
| **Semantic Scholar** | ✅ `/graph/v1/paper/search` | ✅ | ⚠️ `openAccessPdf` | key 可选 | 无 key 限流很紧，默认关闭 |

OpenAlex 的 `open_access.oa_url` 若指向仓库页而不是 PDF，导入时按「无全文」处理，同时把落地页记进详情，方便用户自己点开下载。

**为什么不接 Europe PMC / PubMed**：它们开放的是 JATS XML 全文，不是 PDF；接进来意味着要再加一条「文本来源」通路（与只收 PDF 的现有流水线冲突），放 §12 后续。

## 5. 数据流

```
面板「从站点导入」
   → GET /api/paper-graph/search?source=arxiv&q=diffusion+model&limit=20
   → 用户勾选 N 条
   → POST /api/paper-graph/import { source, items:[{sourceKey, pdfUrl, meta}] }
        ├─ 有 pdfUrl → 下载（≤50MB，%PDF- 校验）→ 写进配置目录（.part + rename）
        │               → 走现有 intake 任务：indexCorpus({ paths:[file] })
        └─ 无 pdfUrl → 直接写 paper 记录 status='metadata-only'
   → GET /api/paper-graph/index-status?id=<job>   （复用现有轮询）
   → 面板刷新图
```

**去重规则**（按优先级）

1. `paperId` 相同（DOI → arXiv → PDF sha1 的稳定哈希）视为同一篇：已有记录就**补全**元数据，不重复建。
2. 已有 `metadata-only` 记录且这次拿到了 PDF → 升级为完整记录并抽概念。
3. 同一 PDF 在同一目录已存在（sha1 + 大小）→ 跳过下载，直接索引入图。

**`metadata-only` 记录**：`paperSchema` 增加该状态；`pdfPath: null`、`textHash: null`、`concepts: []`；`indexer` 永不尝试解析它。图上它是一个正常论文节点，详情页显示「无全文 · 未抽取概念」并给出落地页链接。

## 6. 路由与配置

复用现有 `connection.fetch.register` 单 path 多方法的写法（**一条 path 只能注册一次**，这是已踩过的坑）。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/paper-graph/sources` | 站点清单 + 启停 + 凭据是否已配置（不含明文）+ 节流参数 |
| POST | `/api/paper-graph/sources` | 保存启停、凭据、`mailto`、节奏设置 |
| GET | `/api/paper-graph/search` | `source`、`q`、`limit` → 统一结果 |
| POST | `/api/paper-graph/import` | 导入选中条目，返回 job 与逐条状态 |

配置项（并入 `packages/dsh-paper-graph/src/config.js` 的 `sources` 节）：

```js
sources: {
  enabled: ['arxiv', 'openalex', 'crossref'],   // 默认开启的公开站点
  mailto: '',                                    // OpenAlex polite pool，可空
  searchLimit: 20,                               // 单次结果上限（1–50）
  dailyImportLimit: 50,                          // 每日最多导入多少篇（防误操作刷量）
  requestTimeoutMs: 30000,
  cacheTtlMs: 300000,
}
```

凭据（不走配置）：`ctx.credentials` 记录 `dsh-paper-graph/sources`，`payload = { semanticscholar: { apiKey } }`；读取只回掩码，与现有 `dsh-paper-graph/llm` 一致。

## 7. 面板 UI（对齐截图范式）

**设置栏 → 「站点接入」分区**，每站点一张卡片：

```
┌────────────────────────────────────────────────────────────┐
│  arXiv                                        [ ●——— ]  开 │
│  预印本首选，直接给 PDF。每 3 秒最多 1 次请求。              │
│                                                            │
│  无法全文的条目：仅收录元数据，不抽概念。                     │
│  「检查连通」  ● 已连通 · 312 ms · 3 秒/次                   │
└────────────────────────────────────────────────────────────┘
```

- 顶部总开关（关闭时卡片体变灰、按钮禁用）。
- 凭据输入：只在 `credentialFields` 非空时出现；已配置时占位符是「已保存（结尾 …a1b2），留空不改」，旁边「显示 / 清空」——与现有 LLM 密钥交互一致。
- 「检查连通」：调一次轻量检索（`limit: 1`），显示 `已连通 · 320 ms` 或错误码的中文解释。
- 节奏设置（卡片底部，可选展开）：单次结果上限、每日导入上限。

**主面板 → 标题栏「从站点导入」** → 搜索弹窗：

```
┌ 从站点导入 ───────────────────────────────────  ✕ ┐
│ [arXiv] [OpenAlex] [Crossref]                     │
│ [ 搜索标题 / 作者 / DOI / arXiv ID      ] [搜索]   │
│ ┌───────────────────────────────────────────┐    │
│ │ ☑ Attention Is All You Need               │    │
│ │   2017 · Vaswani et al. · NeurIPS 2017    │    │
│ │   [PDF 可用]                               │    │
│ ├───────────────────────────────────────────┤    │
│ │ ☑ Denoising Diffusion Probabilistic Models│    │
│ │   2020 · Ho et al. · NeurIPS 2020         │    │
│ │   [PDF 可用]                               │    │
│ ├───────────────────────────────────────────┤    │
│ │ ☐ BERT: Pre-training of …                 │    │
│ │   2018 · Devlin et al.                    │    │
│ │   [仅元数据 · 图上标「无全文」]              │    │
│ └───────────────────────────────────────────┘    │
│ 已选 2 篇                      [加入图谱]         │
└──────────────────────────────────────────────────┘
```

导入后：弹窗内显示逐条进度（下载中 / 已入队 / 已存在 / 无全文 / 失败原因），全部结束自动关窗并刷新图；失败条目可重试。

新增 locale 键（zh/en 各一份）：`sources.title / sources.check / sources.ok / sources.error.* / sources.enabled / sources.limit.* / search.* / import.status.*`，沿用现有扁平点号键约定。

## 8. 安全与合规

- **只访问公开接口**，遵守各站点的 `robots.txt` 与速率建议；不发任何本地路径、图内容、用户凭据给站点。
- 下载内容仅写入用户显式配置的论文目录，`resolveInside` 校验（沿用 intake 的实现），文件名去危险字符，`≤50MB`，只收 `%PDF-`。
- 不实现定时后台抓取，避免无意中构成批量采集。
- 界面上明确一句：「按各平台条款，下载的论文仅供个人研究使用」。
- 站点请求与模型请求分离：检索不需要模型；导入后索引才用模型（计费点单一）。

## 9. 里程碑

| # | 内容 | 交付 | 估时 |
| --- | --- | --- | --- |
| M1 | 适配器框架 + arXiv/OpenAlex/Crossref + 统一 HTTP 层（节流/重试/缓存）+ `sources`/`search` 路由 | 可在 curl/测试里搜到结果 | 1 天 |
| M2 | `import` 路由：下载、去重、`metadata-only` 写入、复用 intake 任务与轮询 | 无 UI 也能导入 | 1 天 |
| M3 | 面板：设置栏站点卡片 + 搜索弹窗 + 导入进度 + 无全文标注 | 全流程可用 | 1 天 |
| M4 | 文档（README/DETAIL/PLAN）、测试补齐、真站点手工验收 | 可交付 | 0.5 天 |

测试策略：站点 HTTP 全部走依赖注入的 `fetch`，用固定 JSON/XML 夹具断言解析、限流间隔（假时钟）、错误映射；**不**在 CI 里打真实站点。

## 10. 验收清单

1. 设置栏出现 3 张站点卡片，开关与节奏设置刷新后保持；关闭全部时搜索入口禁用并说明原因。
2. arXiv 搜 `diffusion model` 返回 ≥10 条，字段完整，PDF 可下；连续两次请求间隔 ≥3s。
3. 导入 2 篇（含 1 篇有 PDF、1 篇仅元数据）→ PDF 落在配置目录 → 图新增 2 个论文节点 → 有 PDF 的那篇出现概念节点，另一篇标注「无全文」。
4. 重复导入同一篇：提示「已在图里」，不重复下载、不重复调模型。
5. 断网/站点 5xx：面板给出可读错误，不产生半截 PDF，不影响已索引数据。
6. 现有 6 个测试套件全绿；新增 `test-sources`（适配器解析 + 限流 + 错误映射 + 导入去重）。

## 11. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 站点改版/字段变动 | 适配器隔离 + 错误码 `PARSE` 不崩流程；测试夹具覆盖 |
| 被站点限流封 IP | 严格节流、缓存、只在用户点击时请求；429 直接提示 |
| 用户以为「搜到=能抽概念」 | 结果条目与详情页都显式标「无全文 · 仅元数据」 |
| PDF 链接指向付费墙 | 只下 `content-type: application/pdf` 且 `%PDF-` 校验，否则降级为元数据 |
| 导入大量论文花掉模型费用 | 每日导入上限（默认 50）+ 导入前显示「将调用模型 N 次」预估 |

## 12. 后续规划

0. **PubScholar（已接入，0.4.0）**：中科院公益学术平台，中文期刊论文很多可以不登录直接下全文。它没有公开检索 API、接口带页面生成的签名与指纹，裸 HTTP 会被拦；接入方式是「本机无头浏览器通道」（`src/browser.js`）：临时开一个无头 Edge/Chrome 标签页打开站点，在页面里发同源请求，签名现算、指纹用页面自己的匿名身份，不登录、不保存账号，闲置自动关。知网/万方/维普的付费全文仍不做抓取。
1. **CNKI / 万方 / 维普**：需要登录态与机构订阅，且抓取违反平台条款——不做抓取。可选替代：用户手动下载 PDF 后走「新增论文」上传；或未来做一个「浏览器端书签工具/剪贴板导入」，由用户在浏览器里自己完成下载。
2. **Europe PMC / PubMed**：JATS XML 全文（不是 PDF），需要新增「文本来源」通路；价值在生物医学领域，单独评估。
3. **更多站点**：DBLP（CS 会议）、ACL Anthology、IEEE/ACM（多为付费）、bioRxiv/medRxiv、SSRN。凡是「有稳定公开 API 或可直接下 PDF」的都能套适配器。
4. **引用补全**：用 OpenAlex/Crossref 给图里的论文补「被引数、作者机构」，让面板可按影响力排序。
5. **按作者/机构建图**：现有图是「论文—概念」，作者维度是新图表类型，另开设计。
6. **分页（已做，0.5.0）**：五站都支持 `page`，「加载更多」每次追加一页（= 每次检索条数），最多 5 页 / 50 条，追加时按 `sourceKey` 去重。
   - **不做的部分**：无限滚动、游标（cursor）深翻页、自动把所有页一次性拉完。原因：Crossref 的相关度排序在跨页时并不稳定（实测第 2 页会重复第 1 页的条目），OpenAlex 的 `page` 深翻页有上限，PubScholar 深翻页会明显加重限流；无限滚动与「自动拉完」还会让每日导入上限与模型费用在用户不知情时被触发。要做深翻页，得先按站点实现游标（OpenAlex cursor、Crossref 无法游标化），收益与复杂度不匹配。
7. **卡片详情与单篇下载（已做，0.6.0）**：点结果卡片就地展开摘要、作者、DOI / 原文页，并用 `hub.resolvePdf` 判断这篇能不能下载：条目自带 `pdfUrl` 直接用，只有元数据的按 DOI 查 OpenAlex `best_oa_location.pdf_url` / `open_access.oa_url`（缓存 5 分钟）。能下载的按钮走 `/api/paper-graph/pdf-status` + 现有单条导入。
   - **不做的部分**：批量「全部下载」、PDF 在线预览、需要登录态的下载（知网/万方/维普依旧不做）。原因：批量下载会绕过用户对模型费用的确认；预览要在面板里再嵌一个 PDF 渲染器，与「下载即可索引」的目标无关；登录态下载是 §1 已经排除的风险面。
8. **图谱库（已做，0.7.0）**：一张图一套数据，面板里可新建 / 切换 / 重命名 / 删除。`dsd` 后端用 `<图谱 id>\u0001` 键前缀隔离，`file` 后端一张图一个 `graphs/<id>.json`，列表在 `graphs.json`；升级前的单图自动变成「默认图谱」。论文目录、站点接入、凭据、导出设置**全局共享**；删除图谱只清这张图的记录，不动 PDF。
   - **不做的部分**：跨图复制 / 移动论文、图的合并、导出分享单张图谱、每图独立配置（论文目录 / 站点 / 凭据）。原因：跨图搬运与合并要处理 id 冲突和概念重名，收益不明；独立配置会让「检索站点」读哪一份设置变得含糊，用户也很难对齐两份 PDF 目录。

## 13. 待拍板 / 默认假设

- Semantic Scholar 是否进首版：**默认进，但默认关闭**（无 key 限流很紧）。
- 每日导入上限 50：默认值，可配置。
- `metadata-only` 论文在导出 HTML 里的样式：**浅灰 + 详情页提示「无全文」**，与 `failed` 区分。
- 是否允许「只导入元数据」时跳过 PDF：允许，这正是本次决策 2 的产物。

---

确认后从 M1 开始。若某处判断与你的预期不同（尤其是「不做 CNKI」与「默认关闭 Semantic Scholar」），指出来我改这一节再开工。
