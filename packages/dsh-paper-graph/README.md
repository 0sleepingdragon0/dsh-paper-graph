# DSH Paper Graph

把本地 PDF 论文变成一张可查的「论文—概念」图：谁定义了这个概念、谁改进过、顺着哪几篇能摸到相关概念。图可以导出成一个断网也能双击打开的星系图 HTML。

插件提供 6 个工具，供「论文阅读」预设模式使用；也允许在其它模式里临时打开（`availableInAllPresets`）。

## 它做什么

1. **索引**：扫描一个目录里的 PDF，抽文本、解析标题/作者/年份/arXiv ID/参考文献，再用模型从正文里抽概念，并要求每个概念附上一句**原文逐字引用**作为出处（找不到原文的条目会被丢弃并计数）。
2. **归并**：跨论文按名字/别名/相似度合并同一概念，记录每篇论文与该概念的关系（定义 / 使用 / 改进 / 批评）。
3. **查询**：按概念查定义句与出处，按论文查概念与引用关系，按两个任意节点查最短路（概念↔论文交替），每条边都带证据。
4. **可视化**：导出单文件 HTML，内联数据、cytoscape 与 three.js，不依赖网络。

## 工具

| 工具 | 作用 |
| --- | --- |
| `papergraph_index` | 扫描目录建图（`path`、`links`、`force`、`maxPapers`、`concurrency`） |
| `papergraph_concept` | 查一个概念的出处、相关论文、相关概念 |
| `papergraph_paper` | 查一篇论文的概念 / 参考文献 / 被引 |
| `papergraph_path` | 两个节点之间的最短路，每跳带证据 |
| `papergraph_export` | 导出星系图 HTML |
| `papergraph_reset` | 清空图谱（需 `confirm: true`） |

## 开始使用

1. 装好插件后**重启 DSH**（补丁行里的预设需要新进程才会被组合）。
2. 新建会话 → 预设选「论文阅读」。
3. 说「把 `D:\我的论文` 建成图」，或先问「transformer 这个概念是谁定义的」。

普通模式下看不到 `papergraph_*` 是预期行为：工具挂在预设作用域里，不污染标准模式。

## 可视化面板

侧边栏左下方会出现「论文概念图」入口（所有预设模式下都在），点开是整页的交互图：

- 默认「星球」视图：节点铺在可旋转的球面上，拖拽旋转、滚轮缩放，自动缓慢自转（悬停节点、选中节点或看通路时暂停，也可点「暂停自转」），近大远小、远处渐隐；点节点看详情（论文：概念与角色、参考文献、被引；概念：定义句与出处；论文与它涉及的概念之间也有一条「论文·概念」边），双击聚焦，「重置视角」回到初始机位；
- 顶部「星球 / 平面」随时切回平面视图：拖拽平移、滚轮缩放、Cytoscape 布局与「重新布局」都照旧；WebGL 不可用时自动落回平面；
- 顶部搜索框跳转并高亮节点，左栏可按论文/概念列表、按年份区间、按 6 类边过滤（引文、论文·概念、相关、前置、发展、对比）、切「仅看邻居」；
- 左右两栏都能收起：点搜索框或「详情/通路/设置」标签行右侧的收起按钮，画布会占满整个宽度；收起后画布边缘留一个窄把手，点一下即可恢复，选择记在浏览器里（`localStorage['paper-graph:rails']`）；
- 「设为起点 / 设为终点」后点「查通路」，高亮最短路径并列出每一跳的证据；「导出 PNG」把当前视图存成图片（星球、平面各自按当前视图导出）。

面板读的是同一份图，索引/重置由工具或对话完成；打开面板即重新拉取，不用刷新页面。

`papergraph_export` 导出的离线 HTML 也默认是星球视图：three.js 与球面引擎已内联，断网双击即可用，同样能切到平面、导出 PNG。

### 导入图谱

标题栏「导出 PNG」旁边的「导入图谱」可以看**别的图**，两种来源：

- **演示图谱**：插件内置的一份快照（`assets/demo-graph.json`，来自一台本机语料：4 篇论文、108 个概念），装好就能点开，不用先建图，也不用配模型；
- **从文件导入**：选一份图谱 JSON——和「导出」HTML 里内嵌的数据同一种格式，可以是你自己导出的，也可以是别人分享的。

导入的图是**只读**的：搜索、筛选、详情、路径高亮、导出 PNG 都能用，但不会写进你的存储。头部会出现一条横幅说明当前看的是哪份图，点「返回本机图谱」或「重新加载」就回到自己的图。

演示图谱用 `node scripts/build-demo.mjs [存储目录]` 重新生成（默认读 `~/.dsh/storages/paper_graph`），生成后不用重启，路由按文件 mtime 缓存。

### 图谱库（多张图）

标题栏「新增论文」旁的「新建图谱」和标题下的「图谱：…」chip 打开**图谱库**：一张图一套数据，互不干扰。

- **新建**：起个名字点「新建」，建好即切换过去，并从空白开始；之前那张图原样保留；
- **切换**：列表里点「切换」回到任意一张图，画布立刻换成它的内容（导入预览会被收起）；
- **重命名 / 删除**：重命名就地改；删除要再点一次「确认删除」——只清掉这张图的论文、概念与关系记录，**论文目录里的 PDF 不会被删**，别的图也不受影响；
- 允许一张图都不剩：全删掉后画布是空的，再新建一张就能继续用。

论文目录、站点接入、凭据与导出设置对所有图共享；「新增论文」「检索站点」加进来的论文都进当前那张图。升级前已有的一份图会自动变成「默认图谱」，不用手动迁移。

### 新增论文

标题栏的「新增论文」可以不离开面板往图里加节点：

1. 选一份 PDF（目前只收 PDF，且必须带文本层），选目标目录——目录来自设置的「论文目录」；
2. 点「加入图谱」后，文件被写进该目录（同名不同内容自动改名，同内容重复上传只会跳过，不会重复调模型）；
3. 面板每 1.5 秒问一次进度，结束后自动重新加载图，新论文与新概念就出现在星系里。

索引是增量的：只处理这一篇，已索引且内容没变的论文不重跑。失败会显示原因，可以直接重试。

### 检索站点

标题栏的「检索站点」不用先有 PDF：直接按标题/作者/关键词搜外部站点，选中后导入。

- 打开时读「设置 → 站点接入」里启用的站点；一个都没启用时会提示去开启；
- 结果列表标出「有全文 / 无全文」。**有全文**的会下载 PDF 写进论文目录，然后走正常索引（概念、出处、引文边全都照旧）；**无全文**的只建一个 `metadata-only` 节点，面板里会明确写着「这篇只拿到了元数据」，补了 PDF 再索引才会抽出概念；
- 已经在图里的论文不会重复下载（按 DOI / arXiv / 文件哈希判断）；每天有导入条数上限，避免一次点到几百篇。
- 一次只取一页（每页条数 = 「站点接入」里的每次检索条数，默认 10）；找不满就往列表末尾的「加载更多」点，最多翻 5 页 / 50 条。追加时按 `sourceKey` 去重，已经勾选的不会掉；某一页不足一页或到第 5 页，按钮变成「已到最后一页」。
- **点一条结果就地展开详情**（勾选框仍然只负责勾选）：完整作者、摘要、DOI 与原文页链接，以及这篇到底能不能下载。条目自带的全文直接给「下载并导入」；只有元数据的（比如 Crossref）会顺手用 DOI 去 OpenAlex 查一次开放获取副本，查到了也给下载按钮，查不到就写「没有可下载的全文」并留 DOI / 原文页链接。这个按钮只处理这一篇，下载完立刻索引，不用先勾选再点「导入选中」。

内置站点：arXiv（全文）、OpenAlex（含开放获取全文链接）、Crossref（多为元数据）、Semantic Scholar（默认关闭，可选 key）、中国科技资源 PubScholar（中文期刊论文，很多可直接下载全文）。前四家**只走公开接口**，遵守各自的调用间隔；PubScholar 没有公开检索接口，走下面的「本机浏览器」通道。密钥只存本机凭据记录 `dsh-paper-graph/sources`，页面上永远只显示掩码。

### 本机浏览器通道（PubScholar）

PubScholar 的检索接口要求页面自己生成的签名和指纹，直接发 HTTP 请求会被拦。插件因此在本机临时开一个**无头 Edge/Chrome 标签页**，打开 `https://pubscholar.cn/`，把你要搜的关键词交给站点页面自己发请求，再把结果取回来；点「有全文」的结果时，PDF 链接（`file.scholarin.cn`）是公开文件，直接下载。

- **不登录**：用的是站点的匿名身份（页面自己生成并存在 `localStorage` 的指纹），不需要账号；
- **只在本机**：浏览器进程由本机 Node 拉起，跑完闲置一分钟自动关掉，你也可以在设置里关闭这个站点；
- 找不到 Edge/Chrome 时会明确报「找不到可用的浏览器」，不会偷偷下载；
- 这篇 PDF 能不能拿到，以站点给的「本地下载」链接为准；没有的按「无全文」处理。

知网（CNKI）不在接入范围：它没有可用的公开 API，需要机构订阅与授权，接入会违反其条款——详见 [docs/PLAN-source-sites.md](../docs/PLAN-source-sites.md) 的后续规划。

**怎么给图谱加节点？** 两条路都是从真实来源进来：面板「新增论文」上传 PDF，或「检索站点」导入。没有「手工新建节点/边」的功能——每条概念与关系都要求逐字原文出处，手写节点会绕开这条约束。

## 后续规划

- **更多输入格式**：txt / Markdown / docx 的论文同样进图（先补文本抽取层，概念与出处的约束不变）；
- **链接摄入**：用户给出论文链接（arXiv / DOI / 出版社页面）时自动下载 PDF 再走同一套索引流程——站点检索已经是这条路的雏形；
- **更多站点**：DBLP、ACL Anthology、IEEE、Europe PMC（按同一套适配器接口加）；
- **手工建节点**：暂不做，等有了「无原文出处也能标注」的明确规则再说；
- **设置项补齐**：导出默认路径、存储后端、预设可见性。


### 语言

面板跟随 DSH 的语言（DSH 是中文就显示中文），标题栏右侧还能单独切「跟随 DSH / 中文 / English」——这个选择只影响面板，存在浏览器本地（`paper-graph:lang`），不改 DSH 全局设置。

### 设置

标题栏的「设置」或右栏第三个标签打开设置栏，目前有：

- **API 导入**：接入任意 OpenAI 兼容接口。选「自定义接口」→ 填地址、模型名、API Key → 保存。密钥写进 DSH 凭据记录 `dsh-paper-graph/llm`（页面只显示 `sk-***abcd` 掩码），地址与模型同时写入插件配置，重启后仍生效；「清除密钥」只删密钥、保留地址。
- **论文目录**：一行一个目录，决定「新增论文」与「检索站点」能把文件放进哪里，也是不带 `path` 调用 `papergraph_index` 时扫描的目录。目录还不存在时，导入会自动创建；建不出来（无权限等）会在导入结果里写明原因。
- **站点接入**：五个站点的开关、各自的密钥（如 Semantic Scholar 的 API key）、联系邮箱（OpenAlex / Crossref 的礼貌池）、每次检索条数与每日导入上限。开关与上限立刻生效，不用重启。
- **关于与更新**：当前版本、最新版本、更新通道、上次检查时间；「检查更新」会同时问 npm、GitHub Release 与 dsh-market，三源取最大；装了 dsh-market 时「立即更新」交给它的公开 update API，没装时显示一条可复制的安装命令。
- 更多设置（导出默认值、存储后端、预设可见性等）留了位置，后续加。

## 版本与更新

-版本号在 `package.json`（当前 **0.8.0**），每次发版同时更新 `CHANGELOG.md`。面板「设置 → 关于与更新」读的就是这两处：

- 后台每天静默检查一次（`update.check`、`update.intervalHours`），只读 npm registry、GitHub Releases、dsh-market 的公开接口；
- 发现新版本时标题栏出现「· 有新版本」角标；
- 更新方式二选一：dsh-market 在时一键更新（`POST /dsh-market/api/v1/updates`，拿到 `operationId`），否则复制安装命令手动执行——命令形如 `dsh plugin --profile <你的 profile> add dsh-paper-graph@latest`，要求该版本已在 npm 上；若还没发到 npm，就按仓库 README 的「方式二：从源码装」升级。

它**不自己安装、不自动重启**：两个安装器同时写 profile 是配坏 profile 的经典原因。

## 自测

```
node scripts/build-client.mjs    # 把 client-src/*.js 拼成 client.js
node scripts/test-client.mjs     # 客户端：locale、布局确定性、通路、注册与 props
node scripts/test-route.mjs      # 宿主：/api/paper-graph/graph 的结构与裁剪
node scripts/test-pipeline.mjs   # 桩模型跑通索引→查询→路径→导出→重置
node scripts/test-offline.mjs    # 无模型/断网时的降级路径
node scripts/test-render.mjs     # 离线 HTML：结构、3D 视图与内联资源
node scripts/test-roles.mjs      # 双实例角色：host 提供服务、tools 注册 6 个工具
node scripts/test-sources.mjs    # 站点适配器：Atom/JSON 解析、限流、缓存、设置、导入
node scripts/test-import-dirs.mjs   # 导入时论文目录不存在：自动创建 / 无法创建时的明确报错
node scripts/test-sources-live.mjs  # 真实联网抽三家站点各一次（离线/限流时自动跳过）
node scripts/check-queries.mjs   # 对已有图跑 12 条模糊查询（需先建过图）
```

重新构建前先在包目录 `npm install` 安装 devDependencies（`three`、`esbuild`，只在构建时用，不进运行时依赖）。

## 配置

在设置页找到「论文概念图」（entry `dsh-paper-graph`）条目：

- `indexPaths`：默认扫描目录（也可以在调用工具时传 `path`）。
- `llmSource`：`host` 用 DSH 自己的模型通道（推荐）；`api` 用 OpenAI 兼容接口，密钥写在凭据记录 `dsh-paper-graph/llm`。
- `concepts.min` / `concepts.max`：每篇论文抽多少概念（默认 15–30）。
- `matchThreshold`：跨篇概念归并的相似度阈值（默认 0.86）。
- `storage`：`dsd` 用 DSH 的存储域；`file` 退回单个 JSON 文件。
- `llm.concurrency`：同时处理的论文数（默认 2）。
- `availableInAllPresets`：调试开关，打开后所有模式都能看到工具（默认关闭，只在「论文阅读」模式出现）。
- `sources.enabled` / `sources.mailto` / `sources.searchLimit` / `sources.dailyImportLimit` / `sources.cacheTtlMs`：站点接入的默认值，面板里改会写回这里。
- `update.check` / `update.intervalHours` / `update.registryUrl` / `update.marketOrigin` / `update.repo`：版本检查；`marketOrigin` 留空＝同源（推荐），跨源时才填 `https://…`。把 `check` 设成 `false` 就完全不联网检查。

## 数据放在哪

- `dsd` 后端：`%DSH_HOME%\storages\paper_graph\{papers,concepts,citation_edges,concept_papers,concept_edges,meta}\*.json`，一条记录一个文件；每张图谱的记录键带 `<图谱 id>\u0001` 前缀，升级前没有前缀的记录归「默认图谱」。
- `file` 后端：`%DSH_HOME%\storages\paper_graph\graphs\<图谱 id>.json`，一张图谱一个文件。
- 图谱列表在 `%DSH_HOME%\storages\paper_graph\graphs.json`（当前图、名字、创建时间）。

`papergraph_reset` / 删除图谱只清空这张图的记录，不会删除 PDF；旧版单文件 `graph.json` 会迁移成「默认图谱」并改名 `graph.json.migrated` 备份。

## 隐私与边界

- PDF 文本会发送给配置的模型（host 通道即你已登录的模型账号；`api` 模式即你填的接口）。
- 默认只读本地文件。**只有你主动用「检索站点」时**才会联网：请求发往你启用的站点（arXiv / OpenAlex / Crossref / Semantic Scholar），内容是你的搜索词和论文标识符，加上可选的联系邮箱；站点返回的 PDF 存进你的论文目录。PubScholar 走本机无头浏览器，不登录、不保存任何账号信息，只把关键词交给它的页面；浏览器闲置一分钟自动关闭。
- 站点密钥保存在 DSH 凭据里（`dsh-paper-graph/sources`），不进配置文件、不进日志、不回显明文。
- 识别不了的扫描件会标成 `no-text-layer` 并跳过，不做 OCR。
- 模型给出的概念如果没有逐字出处，会被丢弃；`papergraph_index` 会报告丢弃了多少条。
- 没有全文的站点结果只有元数据节点，不带任何概念——图上不会出现「没有出处」的结论。

更细的设计与文件结构见 [docs/DETAIL.md](docs/DETAIL.md)，站点接入的完整方案见 [docs/PLAN-source-sites.md](../docs/PLAN-source-sites.md)。
