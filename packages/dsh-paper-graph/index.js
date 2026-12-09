import Schema from '@deepseek-ai/schemastery'
import { readFile, stat } from 'node:fs/promises'
import { resolveConfig } from './src/config.js'
import { buildGraph, graphStats } from './src/graph.js'
import { isConfigured, resolveHostRoute } from './src/llm.js'
import { buildPanelPayload } from './src/panel-data.js'
import { createSettings, jsonError } from './src/settings.js'
import { createSourceSettings } from './src/source-settings.js'
import { createSourceHub } from './src/sources/index.js'
import { createBrowserBridge } from './src/browser.js'
import { SourceError, SOURCE_ERRORS } from './src/sources/http.js'
import { createImporter } from './src/import.js'
import { createIntake } from './src/intake.js'
import { indexCorpus } from './src/indexer.js'
import { openStore } from './src/storage.js'
import { registerTools } from './src/tools.js'
import { createVersionService } from './src/version.js'

/** Public plugin name; the bundle row id and this name shape the entry id. */
export const name = 'paper-graph'
export const inject = ['tools']

/**
 * Registration outcomes of the panel Fetch routes, reported inside the graph
 * payload so a broken route shows its reason in the panel instead of a bare 404.
 * @type {{ graph: string, settings: string, demo: string, errors: Array<{ route: string, message: string }> }}
 */
const routeStatus = {
  graph: 'pending',
  settings: 'pending',
  demo: 'pending',
  intake: 'pending',
  sources: 'pending',
  search: 'pending',
  import: 'pending',
  version: 'pending',
  update: 'pending',
  errors: [],
}

function recordRouteStatus(route, message) {
  routeStatus[route] = 'failed'
  routeStatus.errors.push({ route, message: String(message ?? '') })
}

/**
 * Registers one authenticated Fetch route, converting a registration failure
 * (the Connection registry keys routes by pathname and throws on duplicates)
 * into a recorded diagnostic instead of an exception that would abort apply().
 */
function registerFetchRoute(connection, label, route) {
  try {
    connection.fetch.register(route)
    routeStatus[label] = 'ok'
  } catch (error) {
    recordRouteStatus(label, error?.message ?? error)
  }
}

/**
 * Path of the bundled demo graph. It is a plain panel payload frozen by
 * `scripts/build-demo.mjs`, so the panel can open it exactly like a file the
 * user imported, without any parsing difference between the two.
 */
const DEMO_GRAPH_URL = new URL('./assets/demo-graph.json', import.meta.url)

/** @type {{ text: string, mtimeMs: number }} */
let demoCache = { text: '', mtimeMs: 0 }

/**
 * Reads the bundled demo, re-reading only when the file changes so rebuilding
 * it takes effect without a restart and repeated opens stay cheap.
 */
async function readDemoGraph() {
  const info = await stat(DEMO_GRAPH_URL)
  if (demoCache.text && demoCache.mtimeMs === info.mtimeMs) return demoCache.text
  const text = await readFile(DEMO_GRAPH_URL, 'utf8')
  demoCache = { text, mtimeMs: info.mtimeMs }
  return text
}

export const Config = Schema.object({
  role: Schema.union([Schema.const('host'), Schema.const('tools')])
    .default('host')
    .description('host 负责配置、存储与模型通道；tools 由预设挂载，只注册六个工具。'),
  enabled: Schema.boolean().default(true).description('关闭后不注册任何工具，保留已建好的图。'),
  indexPaths: Schema.array(Schema.string())
    .default([])
    .description('默认扫描的 PDF 目录（可留空，改为在工具调用里传 path）。'),
  availableInAllPresets: Schema.boolean()
    .default(false)
    .description('调试用：在所有预设模式下都显示工具（正常使用请保持关闭）。'),
  llmSource: Schema.union([Schema.const('host'), Schema.const('api')])
    .default('host')
    .description('host 用 DSH 自己的模型通道（推荐）；api 用 OpenAI 兼容接口 + 凭据记录。'),
  matchThreshold: Schema.number()
    .min(0.5)
    .max(1)
    .default(0.86)
    .description('跨篇概念归并的相似度阈值。'),
  maxPapers: Schema.number().min(1).max(2000).default(500).description('一次索引最多处理的 PDF 数。'),
  storage: Schema.union([Schema.const('dsd'), Schema.const('file')])
    .default('dsd')
    .description('dsd 用 DSH 存储域（推荐）；file 退化为单个 JSON 文件。'),
  concepts: Schema.object({
    min: Schema.number().min(1).max(60).default(15).description('每篇最少概念数（低于会提示）。'),
    max: Schema.number().min(5).max(80).default(30).description('每篇最多概念数。'),
  })
    .default({ min: 15, max: 30 })
    .description('每篇论文抽取的概念数量范围。'),
  llm: Schema.object({
    provider: Schema.string().default('').description('DSH 模型 provider（留空自动选择 deepseek-account 或第一个可用项）。'),
    model: Schema.string().default('').description('模型 id；留空时 host 模式下用 provider 的默认模型（deepseek-account 为 deepseek-flash）。'),
    baseURL: Schema.string().default('https://api.openai.com/v1').description('llmSource=api 时的接口地址。'),
    temperature: Schema.number().min(0).max(2).default(0.1).description('采样温度。'),
    concurrency: Schema.number().min(1).max(8).default(2).description('并发模型调用数。'),
    maxInputTokensPerPaper: Schema.number()
      .min(8000)
      .max(400000)
      .default(60000)
      .description('单篇论文送入模型的 token 上限。'),
    timeoutMs: Schema.number().min(15000).max(900000).default(120000).description('单次模型调用超时（毫秒）。'),
  })
    .default({
      provider: '',
      model: 'deepseek-flash',
      baseURL: 'https://api.openai.com/v1',
      temperature: 0.1,
      concurrency: 2,
      maxInputTokensPerPaper: 60000,
      timeoutMs: 120000,
    })
    .description('模型调用参数。'),
  export: Schema.object({
    maxNodes: Schema.number().min(50).max(6000).default(3000).description('导出 HTML 的节点上限。'),
    defaultPath: Schema.string().default('').description('默认导出路径（留空用工作区 ./paper-graph/paper-graph.html）。'),
  })
    .default({ maxNodes: 3000, defaultPath: '' })
    .description('星系图导出设置。'),
  sources: Schema.object({
    enabled: Schema.array(Schema.string())
      .default(['arxiv', 'openalex', 'crossref'])
      .description('启用的论文站点（arxiv / openalex / crossref / semanticscholar）。'),
    mailto: Schema.string().default('').description('联系邮箱（进入 OpenAlex/Crossref 的礼貌池，可留空）。'),
    searchLimit: Schema.number().min(1).max(50).default(20).description('一次搜索默认返回多少条。'),
    searchLimitMax: Schema.number().min(1).max(50).default(50).description('单次结果条数的硬上限。'),
    dailyImportLimit: Schema.number().min(1).max(500).default(50).description('每天最多从站点导入多少篇 PDF。'),
    cacheTtlMs: Schema.number().min(0).max(3600000).default(300000).description('相同搜索的缓存时长（毫秒）。'),
  })
    .default({
      enabled: ['arxiv', 'openalex', 'crossref'],
      mailto: '',
      searchLimit: 20,
      searchLimitMax: 50,
      dailyImportLimit: 50,
      cacheTtlMs: 300000,
    })
    .description('外部论文站点接入设置。'),
  update: Schema.object({
    check: Schema.boolean()
      .default(true)
      .description('每天在后台静默检查一次新版本（只检查、不安装，可在面板里关掉）。'),
    intervalHours: Schema.number().min(1).max(168).default(24).description('后台检查的间隔（小时）。'),
    registryUrl: Schema.string()
      .default('https://registry.npmjs.org')
      .description('npm 注册表地址（用于读取最新版本号）。'),
    marketOrigin: Schema.string()
      .default('')
      .description('dsh-market 所在源；留空表示同源（推荐），跨源时才需要写 https://…。'),
    repo: Schema.string()
      .default('0sleepingdragon0/dsh-paper-graph')
      .description('GitHub 仓库（owner/name），用于读取最新 Release。'),
  })
    .default({
      check: true,
      intervalHours: 24,
      registryUrl: 'https://registry.npmjs.org',
      marketOrigin: '',
      repo: '0sleepingdragon0/dsh-paper-graph',
    })
    .description('版本检查与更新设置。'),
  selfTest: Schema.boolean().default(false).description('注册 papergraph_selftest 诊断工具（排查环境用）。'),
})

/**
 * Host row: owns configuration, the storage domain, and the shared runtime, and
 * publishes it as the `paperGraph` service so the preset row can register tools
 * without opening a second store.
 */
function applyHost(ctx, config) {
  let storePromise = null
  const runtime = {
    store() {
      if (!storePromise) {
        storePromise = openStore(ctx, config, ctx.logger).catch((error) => {
          storePromise = null
          throw error
        })
      }
      return storePromise
    },
    config,
  }

  ctx.effect(() => () => {
    const pending = storePromise
    storePromise = null
    if (pending) pending.then((store) => store.close()).catch(() => {})
  })

  const api = {
    runtime,
    config,
    logger: ctx.logger,
    toolsMounted: false,
    mountTools(toolCtx) {
      if (api.toolsMounted) return () => {}
      api.toolsMounted = true
      const disposers = registerTools({ ctx: toolCtx, config: runtime.config, runtime, logger: ctx.logger })
      return () => {
        api.toolsMounted = false
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            // already disposed
          }
        }
      }
    },
  }
  ctx.provide('paperGraph', api)

  // One settings facade for every route: the panel's directory list and the
  // intake route must observe the same effective value right after a save.
  const settings = createSettings({ ctx, config })
  // PubScholar's search is behind a browser check, so one headless tab is kept
  // around as a signing proxy. It is lazy: nothing spawns until a search asks.
  const browser = createBrowserBridge({
    executablePath: config.sources?.browserPath ?? '',
    headless: config.sources?.browserHeadless !== false,
    idleMs: Number.isFinite(config.sources?.browserIdleMs) ? config.sources.browserIdleMs : 180000,
    logger: ctx.logger,
  })
  ctx.effect(() => () => browser.stop('dispose'))
  const sourceSettings = createSourceSettings({ ctx, config, browser })
  const hub = createSourceHub({
    config,
    sourceSettings,
    readCredentials: () => sourceSettings.hubCredentials(),
    browser,
    logger: ctx.logger,
  })
  const intake = createIntake({ ctx, config, runtime, settings, logger: ctx.logger, indexCorpus })
  const importer = createImporter({ ctx, config, runtime, settings, intake, hub, logger: ctx.logger })
  const versionService = createVersionService({
    ctx,
    config,
    registryUrl: config.update?.registryUrl,
    repo: config.update?.repo,
    marketOrigin: config.update?.marketOrigin,
    logger: ctx.logger,
  })
  ctx.effect(() => () => versionService.stop())

  registerPanelRoute(ctx, config, runtime)
  registerSettingsRoute(ctx, config, settings)
  registerGraphLibraryRoute(ctx, runtime)
  registerDemoRoute(ctx)
  registerIntakeRoutes(ctx, runtime, intake)
  registerSourceRoutes(ctx, sourceSettings, hub, importer)
  registerVersionRoutes(ctx, versionService)
  // Daily, silent, and disabled by config: it only warms the cache the panel
  // reads, so a network failure can never surface as an error in the UI.
  versionService.start()

  if (config.availableInAllPresets) {
    api.mountTools(ctx)
    ctx.logger?.info?.('paper-graph: tools exposed in every preset (debug setting)')
  }

  if (config.selfTest) registerSelfTest(ctx, config, runtime)
}

/**
 * Preset row: runs inside the paper-reading preset only, so its registrations
 * never reach another mode.
 */
function applyTools(ctx) {
  ctx.inject(['paperGraph', 'tools'], (toolCtx) => {
    const api = toolCtx.get('paperGraph')
    if (!api || typeof api.mountTools !== 'function') return
    toolCtx.effect(() => api.mountTools(toolCtx))
  })
}

/**
 * Serves the Web GUI panel's data. The route lives inside the Connection's
 * authentication fence, so the browser's own session authorises it; the payload
 * is rebuilt from the live store on every request, which is what makes the
 * panel follow the graph without a manual export.
 */
function registerPanelRoute(ctx, config, runtime) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('graph', 'connection 服务不可用')
      return
    }
    registerFetchRoute(connection, 'graph', {
      path: '/api/paper-graph/graph',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url)
          const maxNodes = Number(url.searchParams.get('maxNodes') ?? '') || config.export.maxNodes
          const focus = url.searchParams.get('focus') ?? undefined
          const store = await runtime.store()
          const snapshot = await store.snapshot()
          const payload = buildPanelPayload(snapshot, { maxNodes, focusConcept: focus })
          // The panel reads its settings from a second route; surfacing that
          // route's state here turns a silent 404 into a visible reason.
          payload.meta = { ...(payload.meta ?? {}), routes: { ...routeStatus } }
          return Response.json(payload, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return Response.json(
            { error: String(error?.message ?? error) },
            { status: 500, headers: { 'cache-control': 'no-store' } },
          )
        }
      },
    })
  })
}

/**
 * Serves the panel's settings rail: read the effective API settings, then write
 * them back (credential record + config). Both routes sit behind the same
 * Connection fence as the graph route, so the browser session authorises them.
 */
function registerSettingsRoute(ctx, config, settings) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('settings', 'connection 服务不可用')
      return
    }
    // One Fetch route per path: the registry keys routes by pathname and throws
    // on a second registration, so GET and POST are dispatched here instead.
    registerFetchRoute(connection, 'settings', {
      path: '/api/paper-graph/settings',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') {
            return Response.json(await settings.read(), { headers: { 'cache-control': 'no-store' } })
          }
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          let body
          try {
            body = await request.json()
          } catch {
            throw Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400 })
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw Object.assign(new Error('请求体必须是 JSON 对象'), { statusCode: 400 })
          }
          return Response.json(await settings.write(body), { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return jsonError(error)
        }
      },
    })
  })
}

/**
 * The graph library: list the graphs on disk, and create / switch / rename /
 * delete them. The route registry keys routes by pathname, so POST carries an
 * `action` instead of using one path per verb. Settings (paper directory, source
 * sites, credentials, export) stay global: only the graph data is per library entry.
 * Deleting a graph removes its records and the PDFs in the paper directory are
 * left untouched.
 */
function registerGraphLibraryRoute(ctx, runtime) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('graphs', 'connection 服务不可用')
      return
    }
    registerFetchRoute(connection, 'graphs', {
      path: '/api/paper-graph/graphs',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const store = await runtime.store()
          if (request.method === 'GET') {
            return Response.json(await store.library(), { headers: { 'cache-control': 'no-store' } })
          }
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          let body
          try {
            body = await request.json()
          } catch {
            throw Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400 })
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw Object.assign(new Error('请求体必须是 JSON 对象'), { statusCode: 400 })
          }
          const action = typeof body.action === 'string' ? body.action : ''
          const id = typeof body.id === 'string' ? body.id : ''
          const name = typeof body.name === 'string' ? body.name : ''
          if (action === 'create') {
            await store.createGraph(name)
          } else if (action === 'select') {
            if (!id) throw Object.assign(new Error('缺少图谱 id'), { statusCode: 400 })
            await store.selectGraph(id)
          } else if (action === 'rename') {
            if (!id) throw Object.assign(new Error('缺少图谱 id'), { statusCode: 400 })
            if (!name.trim()) throw Object.assign(new Error('图谱名不能为空'), { statusCode: 400 })
            await store.renameGraph(id, name)
          } else if (action === 'delete') {
            if (!id) throw Object.assign(new Error('缺少图谱 id'), { statusCode: 400 })
            await store.deleteGraph(id)
          } else {
            throw Object.assign(new Error(`不支持的操作：${action || '(空)'}`), { statusCode: 400 })
          }
          return Response.json(await store.library(), { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return jsonError(error)
        }
      },
    })
  })
}

/**
 * Serves the bundled demo graph so the panel's import dialog can open it with
 * one click. `?probe=1` returns only the header stats, which the dialog shows
 * before the user commits to loading the whole thing.
 */
function registerDemoRoute(ctx) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('demo', 'connection 服务不可用')
      return
    }
    registerFetchRoute(connection, 'demo', {
      path: '/api/paper-graph/demo',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const text = await readDemoGraph()
          if (new URL(request.url).searchParams.get('probe') === '1') {
            const payload = JSON.parse(text)
            return Response.json(
              {
                available: true,
                stats: payload.stats ?? null,
                generatedAt: payload.generatedAt ?? null,
                demo: payload.meta?.demo ?? null,
                bytes: Buffer.byteLength(text),
              },
              { headers: { 'cache-control': 'no-store' } },
            )
          }
          return new Response(text, {
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          })
        } catch (error) {
          const missing = error?.code === 'ENOENT'
          return Response.json(
            { available: false, error: missing ? '内置演示图谱尚未生成' : String(error?.message ?? error) },
            { status: missing ? 404 : 500, headers: { 'cache-control': 'no-store' } },
          )
        }
      },
    })
  })
}

/**
 * Panel intake: upload one PDF into a configured paper directory, then index it.
 * The upload answers with a job id and the panel polls the status route, so a
 * 20–90 s model run never has to survive inside one fetch.
 */
function registerIntakeRoutes(ctx, runtime, intake) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('intake', 'connection 服务不可用')
      return
    }

    registerFetchRoute(connection, 'intake', {
      path: '/api/paper-graph/add-paper',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          const fileName = decodeURIComponent(request.headers.get('x-paper-name') ?? '')
          const targetDir = decodeURIComponent(request.headers.get('x-paper-dir') ?? '')
          const bytes = new Uint8Array(await request.arrayBuffer())
          const result = await intake.add({ bytes, fileName, dir: targetDir })
          return Response.json(
            {
              file: result.file,
              dir: result.dir,
              duplicate: result.duplicate,
              job: result.job,
              indexPaths: intake.directories(),
            },
            { headers: { 'cache-control': 'no-store' } },
          )
        } catch (error) {
          return jsonError(error)
        }
      },
    })

    registerFetchRoute(connection, 'intake', {
      path: '/api/paper-graph/index-status',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const id = new URL(request.url).searchParams.get('id') ?? ''
          const job = intake.status(id)
          if (!job) return Response.json({ error: '没有这个任务（可能已过期，重启后任务记录会清空）' }, { status: 404 })
          return Response.json({ job }, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return jsonError(error)
        }
      },
    })
  })
}

/** Parses a JSON request body into a plain object, with 400s for the obvious mistakes. */
async function readJsonBody(request) {
  let body
  try {
    body = await request.json()
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('请求体必须是 JSON 对象'), { statusCode: 400 })
  }
  return body
}

/** Maps a source-layer failure onto the response the panel can explain. */
function sourceErrorResponse(error) {
  if (!(error instanceof SourceError)) return jsonError(error)
  const status =
    error.code === SOURCE_ERRORS.BAD_QUERY
      ? 400
      : error.code === SOURCE_ERRORS.NOT_ENABLED
        ? 400
        : error.code === SOURCE_ERRORS.RATE_LIMITED
          ? 429
          : error.code === SOURCE_ERRORS.NO_PDF
            ? 422
            : 502
  return Response.json(
    { error: error.message, code: error.code, sourceId: error.sourceId ?? null },
    { status, headers: { 'cache-control': 'no-store' } },
  )
}

/**
 * External sites: catalogue + toggles, one search proxy, one import call.
 *
 * The browser never talks to arXiv/OpenAlex directly — everything goes through
 * these routes so the polite rate limits, caching and credential handling stay
 * server-side, and so the panel works behind whatever network the DSH host has.
 */
function registerSourceRoutes(ctx, sourceSettings, hub, importer) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('sources', 'connection 服务不可用')
      recordRouteStatus('search', 'connection 服务不可用')
      recordRouteStatus('import', 'connection 服务不可用')
      return
    }

    registerFetchRoute(connection, 'sources', {
      path: '/api/paper-graph/sources',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') {
            const payload = await sourceSettings.read()
            return Response.json({ ...payload, browser: hub.browserStatus?.() ?? null }, { headers: { 'cache-control': 'no-store' } })
          }
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          const body = await readJsonBody(request)
          return Response.json(await sourceSettings.write(body), { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return jsonError(error)
        }
      },
    })

    registerFetchRoute(connection, 'search', {
      path: '/api/paper-graph/search',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url)
          const sourceId = String(url.searchParams.get('source') ?? '').trim()
          const text = url.searchParams.get('q') ?? ''
          const rawLimit = Number(url.searchParams.get('limit') ?? '')
          const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined
          const rawPage = Number(url.searchParams.get('page') ?? '')
          const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1
          const found = await hub.search(sourceId, { text, limit, page })
          return Response.json(
            { ...found, quota: importer.quotaState() },
            { headers: { 'cache-control': 'no-store' } },
          )
        } catch (error) {
          return sourceErrorResponse(error)
        }
      },
    })

    registerFetchRoute(connection, 'pdf-status', {
      path: '/api/paper-graph/pdf-status',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          const body = await readJsonBody(request)
          const resolved = await hub.resolvePdf(body?.item ?? null)
          return Response.json(resolved, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return jsonError(error)
        }
      },
    })

    registerFetchRoute(connection, 'import', {
      path: '/api/paper-graph/import',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          const body = await readJsonBody(request)
          const result = await importer.importItems({
            sourceId: String(body.sourceId ?? '').trim(),
            items: body.items,
            dir: typeof body.dir === 'string' ? body.dir : '',
            limits: sourceSettings.limits(),
          })
          return Response.json(result, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          return sourceErrorResponse(error)
        }
      },
    })
  })
}

/**
 * Version + update surface. Both are read-only unless the user presses the
 * update button, and the update itself is delegated to dsh-market: this plugin
 * never runs a package manager against the profile it lives in.
 */
function registerVersionRoutes(ctx, versionService) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.get('connection')
    if (!connection?.fetch?.register) {
      recordRouteStatus('version', 'connection 服务不可用')
      recordRouteStatus('update', 'connection 服务不可用')
      return
    }

    registerFetchRoute(connection, 'version', {
      path: '/api/paper-graph/version',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method !== 'GET') {
          return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
        }
        try {
          const url = new URL(request.url)
          const force = url.searchParams.get('force') === '1'
          const payload = await versionService.check({ force })
          const market = await versionService.discoverMarket()
          return Response.json(
            { ...payload, market: { available: market.available === true, error: market.error ?? null } },
            { headers: { 'cache-control': 'no-store' } },
          )
        } catch (error) {
          return jsonError(error)
        }
      },
    })

    registerFetchRoute(connection, 'update', {
      path: '/api/paper-graph/update',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') {
            const info = await versionService.check({ force: false })
            return Response.json(
              {
                current: info.current,
                latest: info.latest,
                hasUpdate: info.hasUpdate,
                install: info.install,
                market: info.details?.market ?? null,
              },
              { headers: { 'cache-control': 'no-store' } },
            )
          }
          if (request.method !== 'POST') {
            return Response.json({ error: `不支持的方法 ${request.method}` }, { status: 405 })
          }
          const body = await readJsonBody(request)
          return Response.json(
            await versionService.update({
              packageName: typeof body.packageName === 'string' && body.packageName ? body.packageName : 'dsh-paper-graph',
              force: body.force === true,
            }),
            { headers: { 'cache-control': 'no-store' } },
          )
        } catch (error) {
          return jsonError(error)
        }
      },
    })
  })
}

function registerSelfTest(ctx, config, runtime) {
  ctx.tools.register({
    name: 'papergraph_selftest',
    description:
      'Reports paper-graph runtime diagnostics: storage backend, graph size, model route, and where the tools are mounted.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    isConcurrencySafe: () => false,
    timeoutMs: 60000,
    async execute() {
      const report = { config: { ...config, llm: { ...config.llm } } }
      try {
        const store = await runtime.store()
        report.backend = store.backend
        report.path = store.path ?? null
        const snapshot = await store.snapshot()
        report.stats = graphStats(buildGraph(snapshot))
      } catch (error) {
        report.storageError = String(error?.message ?? error)
      }
      try {
        report.hostRoute = await resolveHostRoute(ctx, config)
      } catch (error) {
        report.hostRouteError = String(error?.message ?? error)
      }
      report.llmConfigured = await isConfigured(ctx, config)
      const providers = ctx.get('llm')?.listProviders?.() ?? []
      report.providers = providers
        .map((item) => (typeof item === 'string' ? item : item?.name ?? item?.id))
        .filter(Boolean)
      report.availableInAllPresets = config.availableInAllPresets
      return report
    },
  })
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  if (!config.enabled) {
    ctx.logger?.info?.('paper-graph: disabled by configuration')
    return
  }
  if (config.role === 'tools') {
    applyTools(ctx, config)
    return
  }
  applyHost(ctx, config)
}
