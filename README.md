# DSH Paper Graph

把本地的一堆 PDF 论文，变成一张**可查的「论文—概念」图**：谁定义了这个概念、谁改进过、顺着哪几篇能摸到相关概念——每条结论都带原文出处。

给 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）用的插件：一个 Host Bundle + 一个「论文阅读」预设模式 + 一个侧边栏整页面板。

```
PDF 语料 → 文本/元数据/参考文献 → 模型抽概念（强制逐字出处） → 跨篇归并 → 概念图
                                                                  ↓
                                        6 个对话工具 · 交互式面板 · 离线星系图 HTML
```

## 界面预览

导出到单文件 HTML 的星系图（离线可开，此图用的是 `samples/` 里 4 篇论文 + 76 个概念）：

![导出的离线星系图（深色）](packages/dsh-paper-graph/assets/screenshots/export-dark.png)

浅色主题：

![导出的离线星系图（浅色）](packages/dsh-paper-graph/assets/screenshots/export-light.png)

## 它能做什么

- **索引**：扫一个目录里的 PDF，抽标题/作者/年份/arXiv ID/参考文献，用模型从正文抽概念，每个概念必须附一句**逐字原文引用**；找不到原文的条目直接丢弃并计数（不会出现凭空捏造的概念）。
- **归并**：跨论文按名字/别名/相似度合并同一个概念，记录每篇论文与它的关系（定义 / 使用 / 改进 / 批评）。
- **查询**：问概念 → 定义句 + 出处（《标题》(年份) §节: 原句）；问论文 → 概念、参考文献、被引；问任意两个节点 → 概念↔论文交替的最短路，每一跳都带证据。
- **可视化**：DSH 里的整页交互面板（默认可旋转的 3D 星球、可切回平面；搜索、筛选、点节点看详情、路径高亮、导出 PNG），以及一份**断网可双击打开**的单文件 HTML 星系图。

## 安装

前置条件：DSH 桌面版（本插件在 `0.2.2-rc.5` 系列的包上验证）、一份带文本层的 PDF 语料、一条可用的模型通道（用你自己的 DSH 账号即可，也支持 OpenAI 兼容接口）。

**从插件市场装（推荐）**：在 DSH 里打开插件市场搜「论文概念图」。收录是靠这个 GitHub 仓库（目录里的一个条目），所以市场页能直接跳到这里；装的时候用下面两种方式之一。

**方式一：一条命令（要求 npm 上已有这个包）**

```bash
npm view dsh-paper-graph version     # 有版本号输出才可用
dsh plugin --profile <你的 profile> add dsh-paper-graph
```

> 说明：npm 包按版本发布，仓库被市场收录**不依赖**它。如果 `npm view` 报 `E404`，说明那一版还没发到 npm，用方式二。

**方式二：从源码装（任何情况都能用）**

```bash
git clone https://github.com/0sleepingdragon0/dsh-paper-graph.git
```

然后在 DSH 的会话里让助手安装 **`packages/dsh-paper-graph` 子目录**（不是仓库根目录）：

> 把 `D:\path\to\dsh-paper-graph\packages\dsh-paper-graph` 装成插件

等价于调用 `plugin_manager` 的 `install_bundle`，target 填该目录的绝对路径（也可以直接指向 GitHub Release 里附带的 `.tgz`）。安装完成后**重启 DSH**（补丁里的预设行需要新进程才会被组合）。

依赖（`unpdf`、`@deepseek-ai/schemastery`、`@deepseek-ai/cosmokit`、`@standard-schema/spec`）写在 `package.json` 的 `dependencies` 里：从 npm 装时自动拉齐；从源码装（git clone）时它们也随包提交在 `packages/dsh-paper-graph/node_modules`，**不需要**再 `npm install`。

重启后：

1. 新建会话 → 预设选「**论文阅读**」；
2. 说「把 `D:\我的论文` 建成图」；
3. 侧边栏左下的「**论文概念图**」随时打开整页面板（所有预设模式下都在）。

## 版本与更新

当前版本见 [CHANGELOG](packages/dsh-paper-graph/CHANGELOG.md) 顶部（面板右上角显示正在运行的版本号）。点「设置 → 关于与更新」可以：

- 检查 npm、GitHub Release、dsh-market 三个通道的最新版（三源取最大，只读公开接口；npm 上还没发布的那一版会被自动跳过，不算错误）；
- 装了 dsh-market 时一键更新（交给它公开的 update API，返回操作 id），没装时给一条可复制的安装命令；
- 后台每天静默检查一次（`update.check` 可关，`update.intervalHours` 可调）。

它**不会**自己安装、也不会自动重启 DSH：升级后需要你手动重启，版本号才会变。

## 第一次使用

建图（首次会调模型，20 篇大约 2–5 分钟、几分钱量级）：

> 把 `D:\我的论文` 建成图

拿到图之后，可以这样问：

- 「transformer 这个概念是谁定义的？」
- 「BERT 用了哪些概念？引用了谁？」
- 「从 attention 到 residual connection 有路径吗？」
- 「导出成星系图」

也可以在面板里点「**导入图谱**」→「演示图谱」，先看看别人的图长什么样（内置一份 4 篇论文 / 108 个概念的快照），不需要先建图、不需要配模型。

想往图里加论文，不用离开面板：标题栏「**新增论文**」→ 选 PDF → 等着看进度。索引是增量的，已索引且内容没变的论文不会重跑。

## 工具

「论文阅读」预设下提供 6 个工具（其它预设模式看不到，避免污染标准模式的工具列表）：

| 工具 | 作用 |
| --- | --- |
| `papergraph_index` | 扫描目录建图（`path`、`links`、`force`、`maxPapers`、`concurrency`） |
| `papergraph_concept` | 查概念的定义句、出处、相关论文与相关概念 |
| `papergraph_paper` | 查论文的概念 / 参考文献 / 被引 |
| `papergraph_path` | 两个节点之间的最短路，逐跳带证据 |
| `papergraph_export` | 导出离线星系图 HTML |
| `papergraph_reset` | 清空图谱（需 `confirm: true`，不删 PDF） |

## 可视化面板

侧边栏「论文概念图」→ 中央整页，所有预设模式下可见：

- 默认「星球」视图：节点铺在可旋转的球面上，拖拽旋转、滚轮缩放，自动缓慢自转（悬停 / 选中 / 看通路时暂停，也可手动暂停），景深远大远小；点节点看详情，双击聚焦，「重置视角」复位；
- 顶部「星球 / 平面」可切回平面视图：拖拽平移、滚轮缩放、Cytoscape 布局与「重新布局」照旧；WebGL 不可用时自动落回平面；
- 点中节点后只保留它和一跳邻居，其余淡成残影，点空白恢复；
- 搜索跳转、论文/概念列表、年份区间、5 类边过滤、「仅看邻居」；
- 「设为起点 / 设为终点」→「查通路」高亮最短路径并列出每跳证据；
- 「导出 PNG」「导入图谱」「新增论文」；
- 语言跟随 DSH，也可单独切中文/English；设置栏里可配模型接口与论文目录。

## 配置

设置页搜「论文概念图」（entry `dsh-paper-graph`）：`indexPaths`、`llmSource`（`host` / `api`）、`concepts.min|max`、`matchThreshold`、`storage`、`llm.concurrency` 等。API 密钥写在 DSH 凭据记录 `dsh-paper-graph/llm`，页面只显示掩码。

完整配置项、面板细节、踩坑记录见 [packages/dsh-paper-graph/README.md](packages/dsh-paper-graph/README.md) 与 [packages/dsh-paper-graph/docs/DETAIL.md](packages/dsh-paper-graph/docs/DETAIL.md)。

## 数据与隐私

- 数据存在 `%DSH_HOME%\storages\paper_graph\`（默认 `C:\Users\<你>\.dsh\storages\paper_graph`），一条记录一个 JSON 文件。
- 默认只读本地 PDF：**不上传 PDF 本身**；只有你在面板里主动「检索站点」时才联网（arXiv / OpenAlex / Crossref 的公开接口；PubScholar 则交给本机临时开的无头浏览器，不登录）。
- **论文正文文本会发给你配置的模型**（host 通道＝你登录的账号；`api` 模式＝你填的接口）。
- 扫描件（无文本层）会被标成 `no-text-layer` 跳过，不做 OCR。
- `papergraph_reset` 只清图谱记录，不动你的 PDF。

## 仓库结构

```
packages/dsh-paper-graph/   插件本体（bundle 根目录，安装时指向它；也是 npm 包根）
  index.js                   宿主实例（存储 + 服务 + 路由）与工具实例（预设作用域）
  src/                       索引流水线、抽取、图查询、存储、设置、站点适配器、面板数据
  client-src/                面板源码，由 scripts/build-client.mjs 拼成 client.js
  assets/                    离线渲染库、演示图谱快照、图标与截图
  scripts/                   自测脚本 + 构建脚本
  CHANGELOG.md               版本记录
  screenshots.json           市场详情页截图清单
docs/                        设计文档（含站点接入方案）
samples/                     4 篇样例论文（.gitignore 未收录，仅本地）
```

开发自测（在 `packages/dsh-paper-graph/` 下）：

```bash
node scripts/build-client.mjs      # 面板产物
node scripts/test-client.mjs       # 客户端：locale、布局、注册
node scripts/test-render.mjs       # 离线 HTML：结构、3D 视图与内联资源
node scripts/test-route.mjs        # 宿主路由：图 / 演示 / 设置 / 上传 / 站点 / 版本
node scripts/test-pipeline.mjs     # 桩模型跑通 索引→查询→路径→导出→重置
node scripts/test-offline.mjs      # 无模型/断网时的降级
node scripts/test-roles.mjs        # 双实例角色隔离
node scripts/test-sources.mjs      # 站点解析、限流、导入
node scripts/test-sources-live.mjs # 真实联网（arxiv / openalex / crossref）
```

重新构建前先在 `packages/dsh-paper-graph/` 里 `npm install` 拉齐构建用的 devDependencies（`three`、`esbuild`）；运行时依赖仍随包提交，不需要安装。

## 许可

[MIT](LICENSE) © 2026 0sleepingdragon0 —— 可自由使用、修改、分发、商用，保留版权与许可声明即可。

## 已知限制

- 只吃 PDF（txt / Markdown / docx 与论文链接摄入在规划中）；
- 概念归并靠「精确同名 → 别名 → 相似度 ≥ 0.86」，叫法差异很大的概念可能各留一个节点；
- 没有手工建节点/建边的功能——每条概念都要求逐字出处，手写节点会绕开这条约束；
- 大图（节点 > 3000）按度数裁剪，避免浏览器画不动。
