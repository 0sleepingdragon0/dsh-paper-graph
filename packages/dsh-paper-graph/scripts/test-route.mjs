/**
 * Exercises the Host half in Node: `apply` is run against a fake ctx whose
 * storage domain returns a fixed graph, then the registered panel route is
 * called the way the browser calls it. This is the only place the HTTP payload
 * shape is checked end to end.
 */
import { apply } from '../index.js'
import { paperIdFor } from '../src/ids.js'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// The route reports the package version, so read it instead of pinning a copy
// here: a version bump must not require a test edit.
const CURRENT_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const papersDir = await mkdtemp(path.join(tmpdir(), 'pg-route-'))
// The graph library keeps its registry under DSH_HOME; point it at a temp home so
// the test never touches the developer's real graph list.
const homeDir = await mkdtemp(path.join(tmpdir(), 'pg-route-home-'))
process.env.DSH_HOME = homeDir

// Version checks probe three public endpoints. Stub fetch before `apply` runs so
// the service captures the stub, the test stays offline, and the result does not
// drift with whatever npm shipped today. The stub always advertises a far newer
// major so "an update is available" never depends on the package version.
const STUB_VERSION = '99.0.0'
globalThis.fetch = async (url) => {
  const href = String(url)
  if (href.includes('registry.npmjs.org')) {
    return new Response(JSON.stringify({ version: STUB_VERSION, dist: { tarball: `https://example.org/dsh-paper-graph-${STUB_VERSION}.tgz` } }), { status: 200 })
  }
  if (href.includes('api.github.com')) {
    return new Response(JSON.stringify({ tag_name: 'v0.1.5', html_url: 'https://example.org/release' }), { status: 200 })
  }
  // No dsh-market in this profile: every market call answers 404.
  return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
}

const failures = []
const check = (name, condition, detail) => {
  if (condition) console.log(`ok   ${name}`)
  else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const paper = {
  id: 'p_attention',
  title: 'Attention Is All You Need',
  authors: ['Ashish Vaswani', 'Noam Shazeer'],
  year: 2017,
  venue: 'NeurIPS 2017',
  doi: null,
  arxivId: '1706.03762',
  pdfPath: 'D:/samples/attention.pdf',
  pdfSha1: 'x',
  textHash: 'h',
  abstract: 'The dominant sequence transduction models are based on complex recurrent networks.',
  concepts: ['c_transformer'],
  refs: [],
  cites: [],
  status: 'indexed',
  error: null,
  indexedAt: '2026-01-01T00:00:00.000Z',
}
const concept = {
  id: 'c_transformer',
  name: 'transformer',
  aliases: ['Transformers'],
  paperIds: ['p_attention'],
  definitions: [{ paperId: 'p_attention', quote: 'the Transformer', section: 'Abstract', page: 1 }],
  firstSeenYear: 2017,
  degree: 1,
}
const conceptPaper = {
  conceptId: 'c_transformer',
  paperId: 'p_attention',
  role: 'defines',
  weight: 1,
  quote: 'We propose a new simple network architecture, the Transformer',
  section: 'Abstract',
  page: 1,
}
const meta = { schemaVersion: 1, createdAt: '2026-01-01T00:00:00.000Z', lastIndexAt: '2026-01-02T00:00:00.000Z', llmUsage: { calls: 4, inputTokens: 1000, outputTokens: 200, model: 'deepseek-flash' } }

const tables = {
  papers: new Map([[paper.id, paper]]),
  concepts: new Map([[concept.id, concept]]),
  citation_edges: new Map(),
  concept_papers: new Map([[`${conceptPaper.conceptId}_${conceptPaper.paperId}`, conceptPaper]]),
  concept_edges: new Map([['c_transformer_c_attention_related', { a: 'c_attention', b: 'c_transformer', type: 'related', rationale: 'r', evidencePaperIds: [paper.id] }]]),
  meta: new Map([['schema', meta]]),
}

let routes = []
let injectedServices = []
let credentialRecord = { kind: 'grant', payload: { apiKey: 'sk-test-placeholder-0000', baseURL: 'https://old.example/v1', model: 'old-model' } }
const sourceRecords = new Map()
let configEdits = []
const fakeCtx = {
  logger: { info() {}, warn() {}, error() {} },
  fiber: { entry: { id: 'dsh-paper-graph' } },
  effect(factory) {
    return factory()
  },
  provide(name) {
    injectedServices.push(name)
  },
  get(name) {
    if (name === 'storageDomain') {
      return {
        async open(spec) {
          check('opens the paper_graph domain', spec?.name === 'paper_graph', spec?.name)
          return {
            name: spec.name,
            async close() {},
            table(name) {
              const store = tables[name]
              if (!store) throw new Error(`unknown table ${name}`)
              return {
                size: store.size,
                get: (key) => store.get(key),
                entries: () => store.entries(),
                keys: () => store.keys(),
                async put(key, value) {
                  store.set(key, value)
                },
                async delete(key) {
                  return store.delete(key)
                },
                async deleteMany(keys) {
                  for (const key of keys) store.delete(key)
                },
                async update(key, mutate) {
                  const next = mutate(store.get(key))
                  store.set(key, next)
                  return next
                },
              }
            },
          }
        },
      }
    }
    if (name === 'credentials') {
      return {
        async readRecord(key) {
          return key === 'dsh-paper-graph/llm' ? credentialRecord : sourceRecords.get(key)
        },
        async modifyRecord(key, mutate) {
          if (key === 'dsh-paper-graph/llm') {
            const next = await mutate(credentialRecord)
            credentialRecord = next
            return next
          }
          const next = await mutate(sourceRecords.get(key))
          if (next === undefined) sourceRecords.delete(key)
          else sourceRecords.set(key, next)
          return next
        },
      }
    }
    if (name === 'configEditor') {
      return {
        async edit(entry, change) {
          const next = await change({ role: 'host', llmSource: 'host', llm: { baseURL: '', model: 'deepseek-flash', temperature: 0.1 } })
          configEdits.push({ entry, next })
          return next
        },
      }
    }
    return undefined
  },
  inject(names, callback) {
    if (names.includes('connection')) {
      callback({
        get: (name) =>
          name === 'connection'
            ? {
                fetch: {
                  // Mirrors dsh-client-connection: routes are keyed by pathname
                  // and a second registration for the same path throws, which
                  // is exactly what made the settings rail answer 404 before.
                  register(options) {
                    if (routes.some((route) => route.path === options.path)) {
                      throw new Error(`connection: exact Fetch route ${JSON.stringify(options.path)} is already registered`)
                    }
                    routes.push(options)
                    return () => {}
                  },
                },
              }
            : undefined,
      })
    }
  },
  tools: {
    register() {
      return () => {}
    },
  },
}

const config = {
  role: 'host',
  enabled: true,
  indexPaths: [papersDir],
  availableInAllPresets: false,
  llmSource: 'host',
  matchThreshold: 0.86,
  maxPapers: 500,
  storage: 'dsd',
  concepts: { min: 15, max: 30 },
  llm: { provider: 'deepseek-account', model: 'deepseek-flash', baseURL: '', temperature: 0.1, concurrency: 2, maxInputTokensPerPaper: 60000, timeoutMs: 120000 },
  export: { maxNodes: 3000, defaultPath: '' },
  selfTest: false,
}

apply(fakeCtx, config)
const routeOf = (method, path) => routes.find((route) => route.path === path && route.methods?.includes(method))
const graphRoute = routeOf('GET', '/api/paper-graph/graph')
const settingsRoute = routes.find((route) => route.path === '/api/paper-graph/settings')
const settingsGet = settingsRoute
const settingsPost = settingsRoute
check('publishes the paperGraph service', injectedServices.includes('paperGraph'))
check('registers the panel route', Boolean(graphRoute), graphRoute?.path)
check('route accepts GET only', Array.isArray(graphRoute?.methods) && graphRoute.methods.join() === 'GET')
check(
  'registers one settings route for GET and POST',
  Boolean(settingsRoute) && settingsRoute.methods.join() === 'GET,POST',
  String(settingsRoute?.methods?.join()),
)

const response = await graphRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graph'))
check('route answers 200', response.status === 200, String(response.status))
const payload = await response.json()
check('payload carries one paper node', payload.nodes.filter((n) => n.kind === 'paper').length === 1)
check('payload carries the concept node', payload.nodes.some((n) => n.id === 'c_transformer' && n.kind === 'concept'))
check('payload has paper details', payload.details.p_attention?.title === 'Attention Is All You Need')
check('paper details include the evidence quote', payload.details.p_attention?.concepts?.[0]?.quote?.startsWith('We propose'))
check('paper details know the role', payload.details.p_attention?.concepts?.[0]?.role === 'defines')
check('payload has concept details', payload.details.c_transformer?.name === 'transformer')
check('concept details list the defining paper', payload.details.c_transformer?.papers?.[0]?.role === 'defines')
check('payload reports stats', payload.stats?.papers === 1 && payload.stats?.concepts === 1, JSON.stringify(payload.stats))
check('payload reports llm usage', payload.meta?.model === 'deepseek-flash' && payload.meta?.calls === 4)
check(
  'payload reports the route status so a broken settings route is diagnosable',
  payload.meta?.routes?.graph === 'ok' && payload.meta?.routes?.settings === 'ok' && payload.meta?.routes?.demo === 'ok',
  JSON.stringify(payload.meta?.routes),
)
check(
  'payload links the paper to the concepts it uses',
  payload.edges.some(
    (edge) => edge.type === 'conceptOf' && edge.source === 'p_attention' && edge.target === 'c_transformer' && edge.role === 'defines',
  ),
  JSON.stringify(payload.edges.filter((edge) => edge.type === 'conceptOf')),
)
check(
  'concept edge ends survive even when the peer is absent',
  Array.isArray(payload.edges) && payload.edges.every((edge) => payload.nodes.some((n) => n.id === edge.source) && payload.nodes.some((n) => n.id === edge.target)),
)

const trimmed = await graphRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graph?maxNodes=1'))
const trimmedPayload = await trimmed.json()
check('maxNodes caps the node count', trimmedPayload.nodes.length === 1 && trimmedPayload.trimmed === true, `${trimmedPayload.nodes.length}`)

const bad = await graphRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graph?focus=does-not-exist'))
check('unknown focus still answers', bad.status === 200, String(bad.status))

// ---- demo route ----

const demoRoute = routeOf('GET', '/api/paper-graph/demo')
check('registers the demo route', Boolean(demoRoute), demoRoute?.path)
const demoProbe = await demoRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/demo?probe=1'))
check('demo probe answers 200', demoProbe.status === 200, String(demoProbe.status))
const probeInfo = await demoProbe.json()
check('demo probe reports stats', probeInfo.available === true && (probeInfo.stats?.papers ?? 0) >= 1, JSON.stringify(probeInfo.stats))
const demoFull = await demoRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/demo'))
check('demo payload answers 200', demoFull.status === 200, String(demoFull.status))
const demoPayload = await demoFull.json()
check(
  'demo payload carries nodes, edges and details',
  Array.isArray(demoPayload.nodes) &&
    demoPayload.nodes.length > 0 &&
    Array.isArray(demoPayload.edges) &&
    Object.keys(demoPayload.details ?? {}).length > 0,
  `${demoPayload.nodes?.length} nodes`,
)

// ---- settings route ----

const initial = await (await settingsGet.fetch(new Request('http://127.0.0.1/api/paper-graph/settings'))).json()
check('settings expose the stored endpoint', initial.baseURL === 'https://old.example/v1', initial.baseURL)
check('settings expose the stored model', initial.model === 'old-model', initial.model)
check('settings report a stored key', initial.hasApiKey === true)
check('settings mask the key', typeof initial.apiKeyHint === 'string' && initial.apiKeyHint.includes('***') && !initial.apiKeyHint.includes('1234567890'), initial.apiKeyHint)
check('settings declare the credential record', initial.credentialKey === 'dsh-paper-graph/llm', initial.credentialKey)
check('settings expose the paper directories', Array.isArray(initial.indexPaths) && initial.indexPaths[0] === papersDir, JSON.stringify(initial.indexPaths))
check('settings report the profile as editable', initial.configEditable === true)

const posted = await settingsPost.fetch(
  new Request('http://127.0.0.1/api/paper-graph/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ llmSource: 'api', baseURL: 'https://api.example/v1', model: 'gpt-test', apiKey: 'sk-fake-placeholder-1111' }),
  }),
)
check('settings POST answers 200', posted.status === 200, String(posted.status))
const saved = await posted.json()
check('settings POST reports persistence', saved.persisted === true)
check('settings POST applies the source', saved.llmSource === 'api', saved.llmSource)
check('settings POST applies the endpoint', saved.baseURL === 'https://api.example/v1', saved.baseURL)
check('settings POST masks the new key', saved.apiKeyHint.includes('***') && saved.apiKeyHint.endsWith('1111'), saved.apiKeyHint)
check('settings POST records the key in the credential store', credentialRecord?.payload?.apiKey === 'sk-fake-placeholder-1111')
check('settings POST keeps the endpoint in the credential payload', credentialRecord?.payload?.baseURL === 'https://api.example/v1')
check('settings POST wrote the plugin config once', configEdits.length === 1, String(configEdits.length))
check('settings POST persists llmSource into the config', configEdits[0]?.next?.llmSource === 'api')
check('settings POST keeps the other config fields', configEdits[0]?.next?.role === 'host' && configEdits[0]?.next?.llm?.temperature === 0.1)

const rejected = await settingsPost.fetch(
  new Request('http://127.0.0.1/api/paper-graph/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseURL: 'ftp://nope' }),
  }),
)
check('settings POST rejects a non-http endpoint', rejected.status === 400, String(rejected.status))

const notJson = await settingsPost.fetch(new Request('http://127.0.0.1/api/paper-graph/settings', { method: 'POST', body: 'not json' }))
check('settings POST rejects a malformed body', notJson.status === 400, String(notJson.status))

const wrongMethod = await settingsPost.fetch(
  new Request('http://127.0.0.1/api/paper-graph/settings', { method: 'PUT', body: '{}' }),
)
check('settings route rejects other methods', wrongMethod.status === 405, String(wrongMethod.status))

const cleared = await (await settingsPost.fetch(
  new Request('http://127.0.0.1/api/paper-graph/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clearApiKey: true }),
  }),
)).json()
check('clearing removes the key', cleared.hasApiKey === false && cleared.apiKeyHint === '')
check('clearing keeps the endpoint', cleared.baseURL === 'https://api.example/v1', cleared.baseURL)

// ---- paper directories through settings ----

const savedDirs = await (await settingsPost.fetch(
  new Request('http://127.0.0.1/api/paper-graph/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Trailing blank line and a duplicate must both be normalised away.
    body: JSON.stringify({ indexPaths: [`${papersDir}`, '', papersDir, 'D:/papers-2'] }),
  }),
)).json()
check('settings save normalises the directory list', savedDirs.indexPaths?.join('|') === `${papersDir}|D:/papers-2`, JSON.stringify(savedDirs.indexPaths))
check('settings save persists the directories', configEdits.at(-1)?.next?.indexPaths?.join('|') === `${papersDir}|D:/papers-2`)

const badDirs = await settingsPost.fetch(
  new Request('http://127.0.0.1/api/paper-graph/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ indexPaths: 'not-an-array' }),
  }),
)
check('settings reject a non-array directory list', badDirs.status === 400, String(badDirs.status))

// ---- intake routes ----

const addRoute = routeOf('POST', '/api/paper-graph/add-paper')
const statusRoute = routeOf('GET', '/api/paper-graph/index-status')
check('registers the add-paper route', Boolean(addRoute), addRoute?.path)
check('registers the index-status route', Boolean(statusRoute), statusRoute?.path)

const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1')
const upload = (name, dir, bytes = pdfBytes) =>
  addRoute.fetch(
    new Request('http://127.0.0.1/api/paper-graph/add-paper', {
      method: 'POST',
      headers: { 'x-paper-name': encodeURIComponent(name), 'x-paper-dir': encodeURIComponent(dir) },
      body: bytes,
    }),
  )

const uploaded = await upload('Tiny Paper.pdf', papersDir)
const uploadedPayload = await uploaded.json()
check('add-paper answers 200', uploaded.status === 200, JSON.stringify(uploadedPayload).slice(0, 120))
check('add-paper reports the stored file', typeof uploadedPayload.file === 'string' && uploadedPayload.file.endsWith('Tiny Paper.pdf'), uploadedPayload.file)
check('add-paper created a job', typeof uploadedPayload.job?.id === 'string', uploadedPayload.job?.id)
const filesAfterUpload = await readdir(papersDir)
check('add-paper wrote the file into the configured directory', filesAfterUpload.includes('Tiny Paper.pdf'), filesAfterUpload.join(','))

const duplicate = await (await upload('Another Name.pdf', papersDir)).json()
check('add-paper detects the same bytes', duplicate.duplicate === true)
check('add-paper keeps the existing file name', duplicate.file?.endsWith('Tiny Paper.pdf'), duplicate.file)
const filesAfterDuplicate = await readdir(papersDir)
check('add-paper did not write a second copy', filesAfterDuplicate.filter((name) => name.endsWith('.pdf')).length === 1, filesAfterDuplicate.join(','))

const statusOfJob = await (await statusRoute.fetch(new Request(`http://127.0.0.1/api/paper-graph/index-status?id=${uploadedPayload.job.id}`))).json()
check('index-status returns the job', ['running', 'done', 'failed'].includes(statusOfJob.job?.state), statusOfJob.job?.state)
check('index-status names the file', statusOfJob.job?.file === 'Tiny Paper.pdf', statusOfJob.job?.file)

const unknownJob = await statusRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/index-status?id=nope'))
check('index-status answers 404 for an unknown job', unknownJob.status === 404, String(unknownJob.status))

const notPdf = await upload('notes.pdf', papersDir, Buffer.from('hello world', 'latin1'))
check('add-paper rejects a non-PDF body', notPdf.status === 400, String(notPdf.status))

const outside = await upload('escape.pdf', path.join(papersDir, 'sub'))
check('add-paper rejects a directory outside the config', outside.status === 400, String(outside.status))

const traversal = await upload('../../escape.pdf', papersDir)
const traversalPayload = await traversal.json()
check('add-paper never escapes the directory', !String(traversalPayload.file ?? '').includes('..'), String(traversalPayload.file))

// ---- source routes ----

const sourcesRoute = routes.find((route) => route.path === '/api/paper-graph/sources')
const searchRoute = routeOf('GET', '/api/paper-graph/search')
const importRoute = routeOf('POST', '/api/paper-graph/import')
check('registers one sources route for GET and POST', Boolean(sourcesRoute) && String(sourcesRoute.methods) === 'GET,POST', sourcesRoute?.methods?.join(','))
check('registers the search route', Boolean(searchRoute), searchRoute?.path)
check('registers the import route', Boolean(importRoute), importRoute?.path)

const sitesPayload = await (await sourcesRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/sources'))).json()
check('sites list five adapters', sitesPayload.sites?.length === 5, sitesPayload.sites?.map((site) => site.id).join(','))
check('four sites are on by default', sitesPayload.enabled?.join(',') === 'arxiv,openalex,crossref,pubscholar', sitesPayload.enabled?.join(','))
check('semanticscholar stays off', sitesPayload.sites?.find((site) => site.id === 'semanticscholar')?.enabled === false)

const sitesSaved = await (await sourcesRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/sources', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ enabled: ['arxiv', 'semanticscholar'], mailto: 'me@example.com', searchLimit: 8, dailyImportLimit: 9 }),
}))).json()
check('sites save returns the new state', sitesSaved.enabled?.join(',') === 'arxiv,semanticscholar', sitesSaved.enabled?.join(','))
check('sites save keeps the mailto', sitesSaved.mailto === 'me@example.com', sitesSaved.mailto)
check('sites save persists config', configEdits.at(-1)?.next?.sources?.searchLimit === 8, JSON.stringify(configEdits.at(-1)?.next?.sources))

const sitesBadMail = await sourcesRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/sources', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ mailto: 'not-an-email' }),
}))
check('sites reject a bad mailto', sitesBadMail.status === 400, String(sitesBadMail.status))

const sitesPut = await sourcesRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/sources', { method: 'PUT' }))
check('sites reject other methods', sitesPut.status === 405, String(sitesPut.status))

const disabledSearch = await searchRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/search?source=openalex&q=attention'))
const disabledPayload = await disabledSearch.json()
check('search refuses a disabled site', disabledSearch.status === 400 && disabledPayload.code === 'NOT_ENABLED', JSON.stringify(disabledPayload))

const emptySearch = await searchRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/search?source=arxiv&q='))
check('search rejects an empty query', emptySearch.status === 400, String(emptySearch.status))

// The duplicate case needs a paper the importer can recognise by identity, so
// seed one whose id is what `paperIdFor` will compute from the arXiv id.
const indexedId = paperIdFor({ arxivId: '2402.00002' })
tables.papers.set(indexedId, {
  ...paper,
  id: indexedId,
  arxivId: '2402.00002',
  title: 'A Paper Already Indexed',
  status: 'indexed',
})

const importPayload = await (await importRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/import', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    sourceId: 'arxiv',
    dir: papersDir,
    items: [
      {
        sourceKey: 'arxiv:2401.00001',
        title: 'A Paper Without Full Text',
        authors: ['Ada Lovelace'],
        year: 2024,
        venue: 'arXiv',
        abstract: 'Abstract.',
        pdfUrl: '',
        pageUrl: 'https://arxiv.org/abs/2401.00001',
        doi: '',
        arxivId: '2401.00001',
      },
      {
        sourceKey: 'arxiv:2402.00002',
        title: 'A Paper Already Indexed',
        pdfUrl: 'https://example.org/x.pdf',
        pageUrl: 'https://arxiv.org/abs/2402.00002',
        arxivId: '2402.00002',
      },
    ],
  }),
}))).json()
check('import reports a metadata-only node', importPayload.metadataOnly === 1, JSON.stringify(importPayload.results?.map((item) => item.status)))
check('import reports a duplicate', importPayload.duplicates === 1, JSON.stringify(importPayload.results?.map((item) => item.status)))
const stored = [...tables.papers.values()].find((paper) => paper.title === 'A Paper Without Full Text')
check('metadata-only paper is stored', stored?.status === 'metadata-only', stored?.status)
check('metadata-only paper keeps its source', stored?.sourceId === 'arxiv' && stored?.pageUrl === 'https://arxiv.org/abs/2401.00001', JSON.stringify({ sourceId: stored?.sourceId, pageUrl: stored?.pageUrl }))

await rm(papersDir, { recursive: true, force: true })

// ---- version + update routes ----
// fetch is stubbed above, before `apply`, so the service already uses it.

const versionGet = routes.find((route) => route.path === '/api/paper-graph/version')
check('registers the version route', Boolean(versionGet), versionGet?.path)
check('version route is GET only', versionGet?.methods?.join(',') === 'GET', versionGet?.methods?.join(','))
const versionPayload = await (await versionGet.fetch(new Request('http://127.0.0.1/api/paper-graph/version?force=1'))).json()
check('version route reports the running version', versionPayload.current === CURRENT_VERSION, versionPayload.current)
check('version route picks the newest channel', versionPayload.latest === STUB_VERSION && versionPayload.channel === 'npm', JSON.stringify({ latest: versionPayload.latest, channel: versionPayload.channel }))
check('version route reports an available update', versionPayload.hasUpdate === true, String(versionPayload.hasUpdate))
check('version route reports the market as missing', versionPayload.market?.available === false, JSON.stringify(versionPayload.market))
check('version route offers an install command', String(versionPayload.install?.command ?? '').includes('dsh plugin'), versionPayload.install?.command)
const versionPut = await versionGet.fetch(new Request('http://127.0.0.1/api/paper-graph/version', { method: 'PUT' }))
check('version route rejects other methods', versionPut.status === 405, String(versionPut.status))

const updateRoute = routes.find((route) => route.path === '/api/paper-graph/update')
check('registers one update route for GET and POST', updateRoute?.methods?.join(',') === 'GET,POST', updateRoute?.methods?.join(','))
const updateInfo = await (await updateRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/update'))).json()
check('update route reports the current version', updateInfo.current === CURRENT_VERSION && updateInfo.hasUpdate === true, JSON.stringify({ current: updateInfo.current, hasUpdate: updateInfo.hasUpdate }))
const updateFallback = await (await updateRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/update', { method: 'POST', body: '{}' }))).json()
check('update falls back to a command without the market', updateFallback.ok === false && updateFallback.reason === 'market_unverified', JSON.stringify(updateFallback))
check('update fallback carries a runnable command', String(updateFallback.install?.command ?? '').includes('dsh-paper-graph'), updateFallback.install?.command)
const updatePut = await updateRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/update', { method: 'PUT', body: '{}' }))
check('update route rejects other methods', updatePut.status === 405, String(updatePut.status))

// ---- graph library route ----
// Runs last: creating a graph switches the active one, which would empty the
// payload every earlier assertion reads.
const graphsRoute = routes.find((route) => route.path === '/api/paper-graph/graphs')
check('registers one graphs route for GET and POST', graphsRoute?.methods?.join(',') === 'GET,POST', graphsRoute?.methods?.join(','))
const graphsRequest = (body) =>
  graphsRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graphs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const lib0 = await (await graphsRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graphs'))).json()
check('library lists the migrated default graph', lib0.graphs?.length === 1 && lib0.active?.name === '默认图谱', JSON.stringify(lib0))
const libCreated = await (await graphsRequest({ action: 'create', name: '路由测试图' })).json()
check('create adds a graph and switches to it', libCreated.graphs?.length === 2 && libCreated.active?.name === '路由测试图', JSON.stringify(libCreated.active))
const newGraphId = libCreated.active?.id
const emptyPayload = await (await graphRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graph'))).json()
check('the new graph starts empty on the canvas route', emptyPayload.stats?.papers === 0 && (emptyPayload.nodes?.length ?? 0) === 0, JSON.stringify(emptyPayload.stats))
const defaultId = lib0.active?.id
const libBack = await (await graphsRequest({ action: 'select', id: defaultId })).json()
check('select switches back to the default graph', libBack.active?.id === defaultId && libBack.graphs.find((graph) => graph.id === defaultId)?.active === true, JSON.stringify(libBack.active))
const backPayload = await (await graphRoute.fetch(new Request('http://127.0.0.1/api/paper-graph/graph'))).json()
check('default graph data survives the round trip', backPayload.stats?.papers >= 1, JSON.stringify(backPayload.stats))
const libRenamed = await (await graphsRequest({ action: 'rename', id: newGraphId, name: '改名后' })).json()
check('rename updates the entry name', libRenamed.graphs.some((graph) => graph.id === newGraphId && graph.name === '改名后'), JSON.stringify(libRenamed.graphs.map((graph) => graph.name)))
const libDeleted = await (await graphsRequest({ action: 'delete', id: newGraphId })).json()
check('delete drops the entry and keeps the active one', libDeleted.graphs.length === 1 && libDeleted.active?.id === defaultId, JSON.stringify(libDeleted.graphs.map((graph) => graph.name)))
const badAction = await graphsRequest({ action: 'nope' })
check('unknown action answers 400', badAction.status === 400, String(badAction.status))
const emptyName = await graphsRequest({ action: 'rename', id: defaultId, name: '  ' })
check('an empty graph name answers 400', emptyName.status === 400, String(emptyName.status))

await rm(homeDir, { recursive: true, force: true })

if (failures.length > 0) {
  console.log(`\n${failures.length} CHECK(S) FAILED`)
  process.exitCode = 1
} else {
  console.log('\nALL ROUTE CHECKS PASSED')
}
