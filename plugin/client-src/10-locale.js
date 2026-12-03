/**
 * Locale dictionaries for the paper-graph panel. The Client locale service owns
 * the active language; every visible string goes through `t`.
 */
const LOCALE_NS = 'paper-graph-panel'

/** localStorage key of the panel's own language override (empty = follow DSH). */
const LANG_KEY = 'paper-graph:lang'
const langListeners = new Set()

function safeStorage() {
  try {
    const store = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined
    return store && typeof store.getItem === 'function' ? store : null
  } catch {
    return null
  }
}

/** @returns {'zh'|'en'|null} the override, or null when the panel follows DSH. */
function readLangOverride() {
  const store = safeStorage()
  if (!store) return null
  try {
    const raw = store.getItem(LANG_KEY)
    return raw === 'zh' || raw === 'en' ? raw : null
  } catch {
    return null
  }
}

/** Persists the override (`null` clears it) and notifies every mounted panel. */
function writeLangOverride(value) {
  const store = safeStorage()
  const next = value === 'zh' || value === 'en' ? value : null
  try {
    if (store) {
      if (next) store.setItem(LANG_KEY, next)
      else store.removeItem(LANG_KEY)
    }
  } catch {
    // a blocked storage keeps the change in memory only
  }
  for (const listener of [...langListeners]) {
    try {
      listener(next)
    } catch {
      // a broken listener must not stop the others
    }
  }
  return next
}

function subscribeLangOverride(listener) {
  langListeners.add(listener)
  return () => {
    langListeners.delete(listener)
  }
}

/**
 * The Client locale service returns a snapshot (`{active, locales, revision}`),
 * so the language id is `active`; older shapes expose `id`. The panel's own
 * override wins, which is how the page can be Chinese while DSH stays English.
 */
function activeLocaleId(getLocale) {
  const override = readLangOverride()
  if (override) return override
  const snapshot = getLocale?.()
  const id = snapshot?.active ?? snapshot?.id ?? (typeof snapshot === 'string' ? snapshot : 'en')
  return String(id ?? 'en')
}

const DICT = {
  zh: {
    'panel.title': '论文图',
    'panel.subtitle': '论文—概念星系图',
    'panel.refresh': '重新加载',
    'panel.loading': '正在读取图谱…',
    'panel.error': '读取失败：{message}',
    'panel.empty.title': '图里还没有内容',
    'panel.empty.body': '先用「论文阅读」模式对一个 PDF 目录运行 papergraph_index，或让 Agent 建图，然后回到这里点「重新加载」。',
    'panel.empty.reload': '重新加载',
    'stats.papers': '论文',
    'stats.concepts': '概念',
    'stats.citation': '引文边',
    'stats.conceptEdges': '概念边',
    'stats.updated': '更新于 {time}',
    'stats.trimmed': '已裁剪到 {count} 个节点',
    'path.start': '起点：{label}',
    'path.end': '· 终点：{label}',
    'search.placeholder': '搜索概念或论文…',
    'search.hit': '命中 {count} 个节点',
    'search.none': '没有匹配的节点',
    'list.papers': '论文',
    'list.concepts': '概念',
    'list.empty': '当前筛选下没有节点',
    'filter.title': '筛选',
    'filter.years': '年份',
    'filter.edgeTypes': '边类型',
    'filter.neighbors': '仅看选中节点的邻居',
    'filter.reset': '清除选择',
    'edge.citation': '引文',
    'edge.related': '相关',
    'edge.prerequisite': '前置',
    'edge.extends': '发展',
    'edge.contrasts': '对比',
    'action.exportPng': '导出 PNG',
    'action.importGraph': '导入图谱',
    'import.title': '导入图谱',
    'import.close': '关闭',
    'import.demo.title': '演示图谱',
    'import.demo.body': '内置示例：{papers} 篇论文 · {concepts} 个概念 · {edges} 条边，来自本机语料的一次快照。',
    'import.demo.name': '演示图谱',
    'import.demo.open': '打开演示图谱',
    'import.demo.loading': '正在读取演示图谱…',
    'import.demo.missing': '暂未内置演示图谱（还没有生成 assets/demo-graph.json）。',
    'import.file.title': '从文件导入',
    'import.file.body': '选择一份图谱 JSON——与「导出」HTML 里内嵌的数据同一种格式，可以是你导出的，也可以是别人分享的。',
    'import.invalid': '这不是有效的图谱文件：{message}',
    'import.hint': '导入的图谱只用于查看：搜索、筛选、详情、路径高亮都能用，但不会写入你的存储。要回到本机图谱，点「返回本机图谱」或「重新加载」。',
    'import.active': '正在查看导入的图谱：{source}',
    'import.readonly': '只读',
    'import.exit': '返回本机图谱',
    'action.addPaper': '新增论文',
    'add.title': '新增论文',
    'add.close': '关闭',
    'add.body': '选一个 PDF，上传到下面这个论文目录，然后只索引这一篇——已有的论文会跳过，不会重复消耗模型调用。',
    'add.noDirs': '还没有配置论文目录。先去「设置 → 论文目录」填一个目录，再回来添加论文。',
    'add.openSettings': '去设置里填目录',
    'add.dirLabel': '目标目录',
    'add.targetDir': '将写入：{dir}',
    'add.fileLabel': 'PDF 文件',
    'add.picked': '已选：{name}（{size}）',
    'add.noFile': '还没有选文件',
    'add.upload': '上传并索引',
    'add.uploading': '上传中…',
    'add.indexing': '正在索引「{file}」…',
    'add.indexingHint': '一篇通常要 20–90 秒，完成后图会自动刷新；关掉这个窗口索引也会在后台继续。',
    'add.done': '已加入图谱：{title}',
    'add.doneStats': '新增 {concepts} 个概念、{edges} 条边。',
    'add.duplicate': '目录里已有同一份文件（{file}），已跳过，没有重复调用模型。',
    'add.failed': '添加失败：{message}',
    'add.failedUnknown': '宿主没有返回任务编号',
    'add.again': '再加一篇',
    'add.retry': '重试',
    'add.hint': '文件会写进你配置的论文目录；插件不会改动你自己的原文件。',
    'dir.title': '论文目录',
    'dir.body': '这些目录是建图的默认扫描范围，也是「新增论文」上传的落点。一行一个，写成 D:\\papers 这样的本机绝对路径。',
    'dir.empty': '还没有目录。至少填一个，才能在面板里新增论文。',
    'dir.save': '保存目录',
    'dir.saved': '已保存',
    'action.markFrom': '设为起点',
    'action.markTo': '设为终点',
    'action.clearPath': '清除通路',
    'action.resetView': '重置视图',
    'path.title': '通路',
    'path.none': '没有通路',
    'path.empty': '先点一个节点设为起点，再点另一个节点设为终点。',
    'path.hops': '{count} 跳',
    'path.found': '找到从「{from}」到「{to}」的 {count} 跳通路',
    'path.notFound': '这两个节点之间没有 {max} 跳以内的通路。',
    'detail.title': '详情',
    'detail.none': '点一个节点查看详情',
    'detail.year': '年份',
    'detail.venue': '发表地',
    'detail.authors': '作者',
    'detail.arxiv': 'arXiv',
    'detail.doi': 'DOI',
    'detail.status': '状态',
    'detail.pdf': '文件',
    'detail.abstract': '摘要',
    'detail.concepts': '涉及的概念',
    'detail.definitions': '原文出处',
    'detail.related': '相关概念',
    'detail.refs': '图内引用的论文',
    'detail.cites': '被这些论文引用',
    'detail.role.defines': '定义',
    'detail.role.uses': '使用',
    'detail.role.extends': '发展',
    'detail.role.criticizes': '批评',
    'detail.quoteMissing': '该论文本身没有提供该概念的原句',
    'detail.firstSeen': '首次出现 {year}',
    'detail.degree': '关联度 {degree}',
    'detail.number': '{count} 个',
    'kind.paper': '论文',
    'kind.concept': '概念',
    'zoom.hint': '滚轮缩放 · 拖动空白平移 · 点节点看详情',
    'lang.label': '语言',
    'lang.follow': '跟随 DSH',
    'settings.title': '设置',
    'settings.open': '设置',
    'settings.sections': '设置项',
    'settings.api.title': 'API 导入',
    'settings.api.desc': '接入任意 OpenAI 兼容接口（地址 + 模型 + API Key）。密钥写进 DSH 的凭据记录，不进配置文件。',
    'settings.api.source': '模型来源',
    'settings.api.sourceHost': 'DSH 自带通道（推荐）',
    'settings.api.sourceApi': '自定义接口',
    'settings.api.baseURL': '接口地址',
    'settings.api.model': '模型名',
    'settings.api.key': 'API Key',
    'settings.api.keyPlaceholder': 'sk-…（留空表示不修改）',
    'settings.api.keySaved': '已保存 {hint}',
    'settings.api.keyMissing': '未配置密钥',
    'settings.api.keyClear': '清除密钥',
    'settings.api.keyCleared': '密钥已清除',
    'settings.api.save': '保存',
    'settings.api.saving': '保存中…',
    'settings.api.saved': '已保存',
    'settings.api.loading': '正在读取设置…',
    'settings.api.error': '保存失败：{message}',
    'settings.api.loadError': '读取设置失败：{message}',
    'settings.api.routeFailed': '接口注册失败：{message}',
    'settings.api.badURL': '接口地址需要以 http:// 或 https:// 开头',
    'settings.api.persisted': '已写入 profile，重启后仍然有效',
    'settings.api.runtimeOnly': '已应用到本次运行（当前环境不能写配置文件）',
    'settings.api.hintHost': '当前使用 DSH 的模型通道，不需要 API Key。',
    'settings.api.hintApi': '索引时会调用这个接口；地址、模型留空则沿用插件设置。',
    'settings.coming.title': '更多设置',
    'settings.coming.body': '在这里继续加：导出默认值、存储后端、预设可见性。论文链接（URL）摄入也排在这里，见插件文档的「后续规划」。',
  },
  en: {
    'panel.title': 'Paper graph',
    'panel.subtitle': 'Paper · concept galaxy',
    'panel.refresh': 'Reload',
    'panel.loading': 'Reading the graph…',
    'panel.error': 'Could not load: {message}',
    'panel.empty.title': 'The graph is empty',
    'panel.empty.body': 'Run papergraph_index on a folder of PDFs in the paper-reading preset, then reload here.',
    'panel.empty.reload': 'Reload',
    'stats.papers': 'papers',
    'stats.concepts': 'concepts',
    'stats.citation': 'citation edges',
    'stats.conceptEdges': 'concept edges',
    'stats.updated': 'updated {time}',
    'stats.trimmed': 'trimmed to {count} nodes',
    'path.start': 'from {label}',
    'path.end': '· to {label}',
    'search.placeholder': 'Search concepts or papers…',
    'search.hit': '{count} nodes match',
    'search.none': 'No matching nodes',
    'list.papers': 'Papers',
    'list.concepts': 'Concepts',
    'list.empty': 'No nodes under the current filters',
    'filter.title': 'Filters',
    'filter.years': 'Years',
    'filter.edgeTypes': 'Edge types',
    'filter.neighbors': 'Only neighbours of the selection',
    'filter.reset': 'Clear selection',
    'edge.citation': 'citation',
    'edge.related': 'related',
    'edge.prerequisite': 'prerequisite',
    'edge.extends': 'extends',
    'edge.contrasts': 'contrasts',
    'action.exportPng': 'Export PNG',
    'action.importGraph': 'Import graph',
    'import.title': 'Import a graph',
    'import.close': 'Close',
    'import.demo.title': 'Demo graph',
    'import.demo.body': 'Built-in sample: {papers} papers · {concepts} concepts · {edges} edges, a snapshot of this machine’s corpus.',
    'import.demo.name': 'Demo graph',
    'import.demo.open': 'Open demo graph',
    'import.demo.loading': 'Loading the demo graph…',
    'import.demo.missing': 'No demo graph bundled yet (assets/demo-graph.json has not been generated).',
    'import.file.title': 'Import from a file',
    'import.file.body': 'Pick a graph JSON — the same shape the exported HTML embeds, so you can import your own export or one someone shared.',
    'import.invalid': 'Not a valid graph file: {message}',
    'import.hint': 'An imported graph is read-only here: search, filters, details and path highlighting all work, but nothing is written to your store. Use “Back to local graph” or “Reload” to return.',
    'import.active': 'Viewing imported graph: {source}',
    'import.readonly': 'read-only',
    'import.exit': 'Back to local graph',
    'action.addPaper': 'Add paper',
    'add.title': 'Add a paper',
    'add.close': 'Close',
    'add.body': 'Pick one PDF, upload it into the paper directory below, and only that paper is indexed — papers already in the corpus are skipped, so no model calls are wasted.',
    'add.noDirs': 'No paper directory is configured yet. Open Settings → Paper directories, add one, then come back.',
    'add.openSettings': 'Open settings',
    'add.dirLabel': 'Target directory',
    'add.targetDir': 'Will be written to: {dir}',
    'add.fileLabel': 'PDF file',
    'add.picked': 'Selected: {name} ({size})',
    'add.noFile': 'No file selected yet',
    'add.upload': 'Upload and index',
    'add.uploading': 'Uploading…',
    'add.indexing': 'Indexing “{file}”…',
    'add.indexingHint': 'One paper usually takes 20–90 s and the graph refreshes when it is done; closing this dialog lets indexing continue in the background.',
    'add.done': 'Added to the graph: {title}',
    'add.doneStats': 'New: {concepts} concepts, {edges} edges.',
    'add.duplicate': 'That exact file is already in the directory ({file}) — skipped without calling the model.',
    'add.failed': 'Could not add the paper: {message}',
    'add.failedUnknown': 'The host did not return a job id',
    'add.again': 'Add another',
    'add.retry': 'Retry',
    'add.hint': 'The file is written into your configured paper directory; the plugin never touches your original copy.',
    'dir.title': 'Paper directories',
    'dir.body': 'These directories are the default scan roots and where “Add paper” writes uploads. One per line, as absolute local paths such as D:\\papers.',
    'dir.empty': 'No directory yet. Add at least one to enable adding papers from the panel.',
    'dir.save': 'Save directories',
    'dir.saved': 'Saved',
    'action.markFrom': 'Set as start',
    'action.markTo': 'Set as end',
    'action.clearPath': 'Clear path',
    'action.resetView': 'Reset view',
    'path.title': 'Path',
    'path.none': 'No path',
    'path.empty': 'Select a node as the start, then another as the end.',
    'path.hops': '{count} hops',
    'path.found': 'Found a {count}-hop path from “{from}” to “{to}”',
    'path.notFound': 'No path within {max} hops connects these nodes.',
    'detail.title': 'Details',
    'detail.none': 'Select a node to read its details',
    'detail.year': 'Year',
    'detail.venue': 'Venue',
    'detail.authors': 'Authors',
    'detail.arxiv': 'arXiv',
    'detail.doi': 'DOI',
    'detail.status': 'Status',
    'detail.pdf': 'File',
    'detail.abstract': 'Abstract',
    'detail.concepts': 'Concepts',
    'detail.definitions': 'Evidence',
    'detail.related': 'Related concepts',
    'detail.refs': 'Papers cited in the graph',
    'detail.cites': 'Cited by these papers',
    'detail.role.defines': 'defines',
    'detail.role.uses': 'uses',
    'detail.role.extends': 'extends',
    'detail.role.criticizes': 'criticizes',
    'detail.quoteMissing': 'This paper provides no verbatim sentence for the concept',
    'detail.firstSeen': 'first seen {year}',
    'detail.degree': 'degree {degree}',
    'detail.number': '{count}',
    'kind.paper': 'paper',
    'kind.concept': 'concept',
    'zoom.hint': 'Wheel to zoom · drag to pan · click a node for details',
    'lang.label': 'Language',
    'lang.follow': 'Follow DSH',
    'settings.title': 'Settings',
    'settings.open': 'Settings',
    'settings.sections': 'Sections',
    'settings.api.title': 'API import',
    'settings.api.desc': 'Connect any OpenAI-compatible endpoint (URL + model + API key). The key is stored in a DSH credential record, never in the config file.',
    'settings.api.source': 'Model source',
    'settings.api.sourceHost': 'DSH built-in channel (recommended)',
    'settings.api.sourceApi': 'Custom endpoint',
    'settings.api.baseURL': 'Endpoint URL',
    'settings.api.model': 'Model',
    'settings.api.key': 'API key',
    'settings.api.keyPlaceholder': 'sk-… (leave empty to keep the current key)',
    'settings.api.keySaved': 'Saved {hint}',
    'settings.api.keyMissing': 'No key configured',
    'settings.api.keyClear': 'Clear key',
    'settings.api.keyCleared': 'Key cleared',
    'settings.api.save': 'Save',
    'settings.api.saving': 'Saving…',
    'settings.api.saved': 'Saved',
    'settings.api.loading': 'Loading settings…',
    'settings.api.error': 'Could not save: {message}',
    'settings.api.loadError': 'Could not load settings: {message}',
    'settings.api.routeFailed': 'Route registration failed: {message}',
    'settings.api.badURL': 'The endpoint must start with http:// or https://',
    'settings.api.persisted': 'Written to the profile; still applied after a restart',
    'settings.api.runtimeOnly': 'Applied to this run only (the profile is not writable here)',
    'settings.api.hintHost': 'The DSH model channel is in use, so no API key is needed.',
    'settings.api.hintApi': 'Indexing calls this endpoint; empty URL or model falls back to the plugin settings.',
    'settings.coming.title': 'More settings',
    'settings.coming.body': 'Coming here later: export defaults, storage backend, preset visibility — plus paper-URL ingestion, tracked in the plugin docs.',
  },
}

function makeTranslate(getLocale) {
  return function t(key, params) {
    const locale = activeLocaleId(getLocale).toLowerCase()
    const table = DICT[locale] ?? DICT[locale.split('-')[0]] ?? DICT.en
    let text = table[key] ?? DICT.en[key] ?? key
    if (params) {
      for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value))
    }
    return text
  }
}
