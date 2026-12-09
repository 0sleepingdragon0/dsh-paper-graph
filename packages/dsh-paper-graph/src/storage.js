import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { citationEdgeKey, conceptEdgeKey, conceptPaperKey } from './ids.js'

export const DOMAIN_NAME = 'paper_graph'
const TABLES = {
  papers: 'papers',
  concepts: 'concepts',
  citationEdges: 'citation_edges',
  conceptPapers: 'concept_papers',
  conceptEdges: 'concept_edges',
  meta: 'meta',
}

/** Domain table name → key of the in-memory graph document (camelCase). */
const STATE_KEY = {
  [TABLES.papers]: 'papers',
  [TABLES.concepts]: 'concepts',
  [TABLES.citationEdges]: 'citationEdges',
  [TABLES.conceptPapers]: 'conceptPapers',
  [TABLES.conceptEdges]: 'conceptEdges',
}

const PAPER_STATUS = new Set(['pending', 'parsed', 'extracted', 'indexed', 'failed', 'no-text-layer', 'metadata-only'])
const ROLES = new Set(['defines', 'uses', 'extends', 'criticizes'])
const EDGE_TYPES = new Set(['related', 'prerequisite', 'extends', 'contrasts'])

function fail(what, message) {
  const error = new Error(`${what}: ${message}`)
  error.code = 'invalid-record'
  throw error
}

function asString(value, what, { optional = false, max = 4000 } = {}) {
  if (value === null || value === undefined) {
    if (optional) return null
    fail(what, 'must be a string')
  }
  if (typeof value !== 'string') fail(what, `must be a string, got ${typeof value}`)
  if (value.length > max) return value.slice(0, max)
  return value
}

function asStringArray(value, what, max = 500) {
  if (value === null || value === undefined) return []
  if (!Array.isArray(value)) fail(what, 'must be an array')
  return value
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .slice(0, max)
    .map((item) => item.slice(0, 400))
}

function asYear(value, what) {
  if (value === null || value === undefined) return null
  const year = typeof value === 'number' ? value : Number.parseInt(String(value), 10)
  if (!Number.isFinite(year) || year < 1400 || year > 2200) fail(what, `must be a plausible year, got ${String(value)}`)
  return Math.trunc(year)
}

function asNumber(value, what, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) fail(what, `must be a number, got ${String(value)}`)
  return num
}

function asEnum(value, allowed, what) {
  if (!allowed.has(value)) fail(what, `must be one of ${[...allowed].join(', ')}, got ${String(value)}`)
  return value
}

const evidence = (value, what) => {
  if (value == null) return null
  if (typeof value !== 'object') fail(what, 'must be an object when present')
  return {
    quote: asString(value.quote, `${what}.quote`, { optional: true, max: 2000 }),
    section: asString(value.section, `${what}.section`, { optional: true, max: 200 }),
    page: value.page == null ? null : Math.max(1, Math.trunc(asNumber(value.page, `${what}.page`, 1))),
  }
}

export const paperSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object') fail('paper', 'must be an object')
    if (typeof value.id !== 'string' || !value.id) fail('paper.id', 'must be a non-empty string')
    return {
      id: value.id,
      title: asString(value.title, 'paper.title', { max: 400 }) || '(untitled)',
      authors: asStringArray(value.authors, 'paper.authors', 60),
      year: asYear(value.year, 'paper.year'),
      venue: asString(value.venue, 'paper.venue', { optional: true, max: 200 }),
      doi: asString(value.doi, 'paper.doi', { optional: true, max: 200 }),
      arxivId: asString(value.arxivId, 'paper.arxivId', { optional: true, max: 40 }),
      pdfPath: asString(value.pdfPath, 'paper.pdfPath', { optional: true, max: 1000 }),
      pdfSha1: asString(value.pdfSha1, 'paper.pdfSha1', { optional: true, max: 60 }),
      textHash: asString(value.textHash, 'paper.textHash', { optional: true, max: 60 }),
      abstract: asString(value.abstract, 'paper.abstract', { optional: true, max: 6000 }),
      concepts: asStringArray(value.concepts, 'paper.concepts', 500),
      refs: asStringArray(value.refs, 'paper.refs', 1000),
      cites: asStringArray(value.cites, 'paper.cites', 5000),
      status: asEnum(value.status ?? 'pending', PAPER_STATUS, 'paper.status'),
      error: asString(value.error, 'paper.error', { optional: true, max: 2000 }),
      indexedAt: asString(value.indexedAt, 'paper.indexedAt', { optional: true, max: 40 }),
      // Provenance for papers that came from an external site rather than a local
      // file: keeps a clickable landing page even when no PDF was downloaded.
      sourceId: asString(value.sourceId, 'paper.sourceId', { optional: true, max: 40 }),
      pageUrl: asString(value.pageUrl, 'paper.pageUrl', { optional: true, max: 1000 }),
    }
  },
}

export const conceptSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object') fail('concept', 'must be an object')
    if (typeof value.id !== 'string' || !value.id) fail('concept.id', 'must be a non-empty string')
    const definitions = Array.isArray(value.definitions)
      ? value.definitions
          .filter((item) => item && typeof item === 'object' && typeof item.paperId === 'string')
          .slice(0, 500)
          .map((item) => ({
            paperId: item.paperId,
            quote: asString(item.quote, 'definition.quote', { optional: true, max: 2000 }),
            section: asString(item.section, 'definition.section', { optional: true, max: 200 }),
            page: item.page == null ? null : Math.max(1, Math.trunc(asNumber(item.page, 'definition.page', 1))),
            role: ROLES.has(item.role) ? item.role : 'uses',
          }))
      : []
    return {
      id: value.id,
      name: asString(value.name, 'concept.name', { max: 200 }),
      aliases: asStringArray(value.aliases, 'concept.aliases', 60),
      paperIds: asStringArray(value.paperIds, 'concept.paperIds', 5000),
      definitions,
      firstSeenYear: asYear(value.firstSeenYear, 'concept.firstSeenYear'),
      degree: Math.max(0, Math.trunc(asNumber(value.degree, 'concept.degree', 0))),
    }
  },
}

export const citationEdgeSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object') fail('citation edge', 'must be an object')
    return {
      from: asString(value.from, 'citation.from', { max: 80 }),
      to: asString(value.to, 'citation.to', { max: 80 }),
    }
  },
}

export const conceptPaperSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object') fail('concept-paper', 'must be an object')
    return {
      conceptId: asString(value.conceptId, 'conceptPaper.conceptId', { max: 120 }),
      paperId: asString(value.paperId, 'conceptPaper.paperId', { max: 80 }),
      role: asEnum(value.role ?? 'uses', ROLES, 'conceptPaper.role'),
      weight: Math.min(1, Math.max(0, asNumber(value.weight, 'conceptPaper.weight', 0.5))),
      ...evidence(value.evidence ?? value, 'conceptPaper.evidence'),
    }
  },
}

export const conceptEdgeSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object') fail('concept edge', 'must be an object')
    if (typeof value.a !== 'string' || typeof value.b !== 'string') fail('concept edge', 'needs a and b')
    return {
      a: value.a,
      b: value.b,
      type: asEnum(value.type, EDGE_TYPES, 'conceptEdge.type'),
      rationale: asString(value.rationale, 'conceptEdge.rationale', { optional: true, max: 1200 }),
      evidencePaperIds: asStringArray(value.evidencePaperIds, 'conceptEdge.evidencePaperIds', 50),
    }
  },
}

export const metaSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object') fail('meta', 'must be an object')
    const usage = value.llmUsage ?? {}
    return {
      schemaVersion: 1,
      createdAt: asString(value.createdAt, 'meta.createdAt', { optional: true, max: 40 }),
      lastIndexAt: asString(value.lastIndexAt, 'meta.lastIndexAt', { optional: true, max: 40 }),
      llmUsage: {
        calls: Math.max(0, Math.trunc(asNumber(usage.calls, 'meta.llmUsage.calls', 0))),
        inputTokens: Math.max(0, Math.trunc(asNumber(usage.inputTokens, 'meta.llmUsage.inputTokens', 0))),
        outputTokens: Math.max(0, Math.trunc(asNumber(usage.outputTokens, 'meta.llmUsage.outputTokens', 0))),
        model: asString(usage.model, 'meta.llmUsage.model', { optional: true, max: 200 }),
      },
    }
  },
}

export const DOMAIN_SPEC = {
  name: DOMAIN_NAME,
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: {
    [TABLES.papers]: { valueSchema: paperSchema },
    [TABLES.concepts]: { valueSchema: conceptSchema },
    [TABLES.citationEdges]: { valueSchema: citationEdgeSchema },
    [TABLES.conceptPapers]: { valueSchema: conceptPaperSchema },
    [TABLES.conceptEdges]: { valueSchema: conceptEdgeSchema },
    [TABLES.meta]: { valueSchema: metaSchema },
  },
}
function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/**
 * Graph library layout, shared by both backends:
 *   storages/paper_graph/graphs.json           registry: active id + [{id,name,createdAt,updatedAt}]
 *   storages/paper_graph/graphs/<id>.json      file backend: one document per graph
 *   storages/paper_graph/graph.json            legacy single graph, migrated to graphs/default.json
 * The DSD backend keeps every record inside the one domain and namespaces each key with its
 * graph id; records written before this library existed carry no prefix and belong to
 * `default`, so an upgrade shows the old graph without a data move.
 */
const GRAPH_REGISTRY_VERSION = 1
const DEFAULT_GRAPH_ID = 'default'
const DEFAULT_GRAPH_NAME = '默认图谱'
const KEY_SEP = '\u0001'
const NO_GRAPH_MESSAGE = '还没有图谱：请先在面板「图谱库」里新建一张图谱'

const libraryDir = () => join(dshHome(), 'storages', DOMAIN_NAME)
const legacyGraphPath = () => join(libraryDir(), 'graph.json')
const registryPath = () => join(libraryDir(), 'graphs.json')
const graphPath = (id) => join(libraryDir(), 'graphs', `${id}.json`)

const isLegacyKey = (key) => !String(key).includes(KEY_SEP)
const ownKey = (graphId, key) => `${graphId}${KEY_SEP}${key}`

/** Which graph a table key belongs to; unprefixed (pre-library) keys belong to `default`. */
function keyGraphId(key) {
  const text = String(key)
  const at = text.indexOf(KEY_SEP)
  return at < 0 ? DEFAULT_GRAPH_ID : text.slice(0, at)
}

function emptyGraph() {
  return { papers: [], concepts: [], citationEdges: [], conceptPapers: [], conceptEdges: [], meta: null }
}

/** Parse a stored document; a missing or foreign shape degrades to an empty graph. */
function hydrateGraph(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const parseList = (list, schema) => (Array.isArray(list) ? list.map((item) => schema.parse(item)) : [])
  return {
    papers: parseList(source.papers, paperSchema),
    concepts: parseList(source.concepts, conceptSchema),
    citationEdges: parseList(source.citationEdges, citationEdgeSchema),
    conceptPapers: parseList(source.conceptPapers, conceptPaperSchema),
    conceptEdges: parseList(source.conceptEdges, conceptEdgeSchema),
    meta: source.meta ? metaSchema.parse(source.meta) : null,
  }
}

/** Serialise store mutations so concurrent tool calls cannot interleave writes. */
function serialise() {
  let tail = Promise.resolve()
  return (task) => {
    const run = tail.then(task, task)
    tail = run.catch(() => {})
    return run
  }
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(value), 'utf8')
  await rename(tmp, path)
}

function cleanGraphName(value, fallback) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return text.slice(0, 80) || fallback
}

function normaliseGraph(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id) return null
  return {
    id: value.id,
    name: cleanGraphName(value.name, DEFAULT_GRAPH_NAME),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : null,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
  }
}

async function readRegistry(logger) {
  try {
    const raw = JSON.parse(await readFile(registryPath(), 'utf8'))
    const graphs = Array.isArray(raw?.graphs) ? raw.graphs.map(normaliseGraph).filter(Boolean) : []
    const known = graphs.some((graph) => graph.id === raw?.activeId)
    return { activeId: known ? raw.activeId : (graphs[0]?.id ?? null), graphs }
  } catch (error) {
    if (error?.code !== 'ENOENT') logger?.warn?.(`paper-graph: 图谱库注册表读不出来（${String(error?.message ?? error)}）`)
    return null
  }
}

const writeRegistry = (registry) =>
  writeJsonAtomic(registryPath(), {
    version: GRAPH_REGISTRY_VERSION,
    activeId: registry.activeId ?? null,
    graphs: registry.graphs,
  })

function newGraphId() {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/** File backend: one JSON document per graph, cached for the active graph only. */
function createFileAdapter(logger) {
  let cache = { id: null, state: null }
  const flatKey = {
    [TABLES.papers]: (item) => item.id,
    [TABLES.concepts]: (item) => item.id,
    [TABLES.citationEdges]: (item) => `${item.from}_${item.to}`,
    [TABLES.conceptPapers]: (item) => `${item.conceptId}_${item.paperId}`,
    [TABLES.conceptEdges]: (item) => conceptEdgeKey(item.a, item.b, item.type),
  }
  const stateOf = async (id) => {
    if (cache.id === id) return cache.state
    let state = emptyGraph()
    const path = graphPath(id)
    try {
      state = hydrateGraph(JSON.parse(await readFile(path, 'utf8')))
    } catch (error) {
      if (error?.code !== 'ENOENT') logger?.warn?.(`paper-graph: 读不出 ${path}（${String(error?.message ?? error)}）`)
    }
    cache = { id, state }
    return state
  }
  const flush = async (id) => {
    if (cache.id !== id) return
    await writeJsonAtomic(graphPath(id), cache.state)
  }
  return {
    backend: 'file',
    path: () => (cache.id ? graphPath(cache.id) : null),
    async hasLegacy() {
      try {
        await access(legacyGraphPath())
        return true
      } catch {
        return false
      }
    },
    async migrateLegacy(id) {
      const legacy = legacyGraphPath()
      let state = emptyGraph()
      try {
        state = hydrateGraph(JSON.parse(await readFile(legacy, 'utf8')))
      } catch (error) {
        logger?.warn?.(`paper-graph: 迁移旧图谱失败（${String(error?.message ?? error)}），以空图继续`)
      }
      await writeJsonAtomic(graphPath(id), state)
      try {
        await rename(legacy, `${legacy}.migrated`)
      } catch {
        // keeping the original is harmless: the file backend never reads it again
      }
      cache = { id, state }
    },
    async snapshot(id) {
      const state = await stateOf(id)
      return {
        papers: [...state.papers],
        concepts: [...state.concepts],
        citationEdges: [...state.citationEdges],
        conceptPapers: [...state.conceptPapers],
        conceptEdges: [...state.conceptEdges],
        meta: state.meta,
      }
    },
    async putRecord(id, table, record) {
      const state = await stateOf(id)
      const list = state[STATE_KEY[table] ?? table]
      const key = flatKey[table](record)
      const index = list.findIndex((item) => flatKey[table](item) === key)
      if (index >= 0) list[index] = record
      else list.push(record)
      await flush(id)
    },
    async putMeta(id, record) {
      const state = await stateOf(id)
      state.meta = record
      await flush(id)
    },
    async deleteRecord(id, table, key) {
      const state = await stateOf(id)
      const listKey = STATE_KEY[table] ?? table
      const list = state[listKey]
      const next = list.filter((item) => flatKey[table](item) !== key)
      state[listKey] = next
      await flush(id)
      return next.length !== list.length
    },
    async clearGraph(id) {
      cache = { id, state: emptyGraph() }
      await flush(id)
    },
    async dropGraph(id) {
      if (cache.id === id) cache = { id: null, state: null }
      try {
        await unlink(graphPath(id))
      } catch {
        // already gone
      }
    },
    async countPapers(id) {
      return (await stateOf(id)).papers.length
    },
    async close() {},
  }
}

/** DSD backend: one domain, every key namespaced by graph id. */
function createDsdAdapter(domain, logger) {
  const table = (name) => domain.table(name)
  const keysOf = (name) => [...table(name).keys()]
  const recordKey = (name, record) => {
    if (name === TABLES.papers || name === TABLES.concepts) return record.id
    if (name === TABLES.citationEdges) return citationEdgeKey(record.from, record.to)
    if (name === TABLES.conceptPapers) return conceptPaperKey(record.conceptId, record.paperId)
    return conceptEdgeKey(record.a, record.b, record.type)
  }
  const clearGraph = async (id) => {
    for (const name of Object.values(TABLES)) {
      const kv = table(name)
      const targets = [...kv.keys()].filter((key) => keyGraphId(key) === id)
      if (targets.length > 0) await kv.deleteMany(targets)
    }
    logger?.info?.(`paper-graph: storage cleared for graph ${id}`)
  }
  return {
    backend: 'dsd',
    async hasLegacy() {
      for (const name of Object.values(TABLES)) {
        if (keysOf(name).some(isLegacyKey)) return true
      }
      return false
    },
    async migrateLegacy() {
      // Legacy records are read as `default` through keyGraphId(); nothing to move.
    },
    async snapshot(id) {
      const graph = emptyGraph()
      for (const [key, value] of table(TABLES.papers).entries()) if (keyGraphId(key) === id) graph.papers.push(value)
      for (const [key, value] of table(TABLES.concepts).entries()) if (keyGraphId(key) === id) graph.concepts.push(value)
      for (const [key, value] of table(TABLES.citationEdges).entries()) if (keyGraphId(key) === id) graph.citationEdges.push(value)
      for (const [key, value] of table(TABLES.conceptPapers).entries()) if (keyGraphId(key) === id) graph.conceptPapers.push(value)
      for (const [key, value] of table(TABLES.conceptEdges).entries()) if (keyGraphId(key) === id) graph.conceptEdges.push(value)
      for (const [key, value] of table(TABLES.meta).entries()) if (keyGraphId(key) === id) graph.meta = value
      return graph
    },
    async putRecord(id, name, record) {
      await table(name).put(ownKey(id, recordKey(name, record)), record)
    },
    async putMeta(id, record) {
      await table(TABLES.meta).put(ownKey(id, 'schema'), record)
    },
    async deleteRecord(id, name, key) {
      const kv = table(name)
      const existing = new Set([...kv.keys()])
      const targets = [ownKey(id, key)]
      if (id === DEFAULT_GRAPH_ID && existing.has(key)) targets.push(key)
      const hits = targets.filter((target) => existing.has(target))
      if (hits.length > 0) await kv.deleteMany(hits)
      return hits.length > 0
    },
    clearGraph,
    async dropGraph(id) {
      await clearGraph(id)
    },
    async countPapers(id) {
      return keysOf(TABLES.papers).filter((key) => keyGraphId(key) === id).length
    },
    async close() {
      await domain.close()
    },
  }
}

/** Wrap a backend in the graph library: registry, active graph, and the unchanged store API. */
async function openLibrary(adapter, logger) {
  let registry = await readRegistry(logger)
  if (!registry) {
    registry = { activeId: null, graphs: [] }
    if (await adapter.hasLegacy()) {
      const now = new Date().toISOString()
      await adapter.migrateLegacy(DEFAULT_GRAPH_ID)
      registry.graphs.push({ id: DEFAULT_GRAPH_ID, name: DEFAULT_GRAPH_NAME, createdAt: now, updatedAt: now })
      registry.activeId = DEFAULT_GRAPH_ID
      logger?.info?.('paper-graph: 旧图谱已迁移为「默认图谱」')
    }
    await writeRegistry(registry)
  }

  const queue = serialise()
  const active = () => registry.graphs.find((graph) => graph.id === registry.activeId) ?? null
  const requireActive = () => {
    const graph = active()
    if (!graph) throw new Error(NO_GRAPH_MESSAGE)
    return graph
  }
  const touch = (graph) => {
    graph.updatedAt = new Date().toISOString()
    return graph
  }
  const findGraph = (id) => {
    const graph = registry.graphs.find((entry) => entry.id === id)
    if (!graph) throw new Error(`没有这张图谱：${id}`)
    return graph
  }

  return {
    backend: adapter.backend,
    get path() {
      return adapter.path ? adapter.path() : null
    },
    async library() {
      const graphs = []
      for (const graph of registry.graphs) {
        graphs.push({ ...graph, active: graph.id === registry.activeId, paperCount: await adapter.countPapers(graph.id) })
      }
      const current = active()
      return { activeId: registry.activeId, active: current ? { ...current } : null, graphs }
    },
    createGraph(name) {
      return queue(async () => {
        const now = new Date().toISOString()
        const graph = {
          id: newGraphId(),
          name: cleanGraphName(name, `图谱 ${registry.graphs.length + 1}`),
          createdAt: now,
          updatedAt: now,
        }
        registry.graphs.push(graph)
        registry.activeId = graph.id
        await adapter.dropGraph(graph.id)
        await writeRegistry(registry)
        logger?.info?.(`paper-graph: created graph ${graph.name} (${graph.id})`)
        return { ...graph }
      })
    },
    selectGraph(id) {
      return queue(async () => {
        const graph = touch(findGraph(id))
        registry.activeId = graph.id
        await writeRegistry(registry)
        return { ...graph }
      })
    },
    renameGraph(id, name) {
      return queue(async () => {
        const graph = findGraph(id)
        graph.name = cleanGraphName(name, graph.name)
        await writeRegistry(registry)
        return { ...touch(graph) }
      })
    },
    deleteGraph(id) {
      return queue(async () => {
        const index = registry.graphs.findIndex((graph) => graph.id === id)
        const graph = findGraph(id)
        registry.graphs.splice(index, 1)
        await adapter.dropGraph(id)
        if (registry.activeId === id) {
          registry.activeId = registry.graphs[index]?.id ?? registry.graphs[index - 1]?.id ?? null
        }
        await writeRegistry(registry)
        logger?.info?.(`paper-graph: deleted graph ${graph.name} (${graph.id})`)
        return { ...graph }
      })
    },
    async snapshot() {
      const graph = active()
      if (!graph) return emptyGraph()
      return adapter.snapshot(graph.id)
    },
    putPaper(value) {
      const record = paperSchema.parse(value)
      return queue(async () => {
        await adapter.putRecord(requireActive().id, TABLES.papers, record)
        return record
      })
    },
    putConcept(value) {
      const record = conceptSchema.parse(value)
      return queue(async () => {
        await adapter.putRecord(requireActive().id, TABLES.concepts, record)
        return record
      })
    },
    putCitationEdge(value) {
      const record = citationEdgeSchema.parse(value)
      return queue(async () => {
        await adapter.putRecord(requireActive().id, TABLES.citationEdges, record)
        return record
      })
    },
    putConceptPaper(value) {
      const record = conceptPaperSchema.parse(value)
      return queue(async () => {
        await adapter.putRecord(requireActive().id, TABLES.conceptPapers, record)
        return record
      })
    },
    putConceptEdge(value) {
      const record = conceptEdgeSchema.parse(value)
      return queue(async () => {
        await adapter.putRecord(requireActive().id, TABLES.conceptEdges, record)
        return record
      })
    },
    putMeta(value) {
      const record = metaSchema.parse(value)
      return queue(async () => {
        await adapter.putMeta(requireActive().id, record)
        return record
      })
    },
    deletePaper(id) {
      return queue(() => adapter.deleteRecord(requireActive().id, TABLES.papers, id))
    },
    deleteCitationEdge(from, to) {
      return queue(() => adapter.deleteRecord(requireActive().id, TABLES.citationEdges, citationEdgeKey(from, to)))
    },
    reset() {
      return queue(async () => {
        await adapter.clearGraph(requireActive().id)
      })
    },
    async close() {
      await queue(async () => {})
      await adapter.close()
    },
  }
}

/**
 * Open the graph library. Tries the DSH storage domain first and falls back to one
 * JSON document per graph when the service is missing or refuses to open.
 */
export async function openStore(ctx, config, logger) {
  if (config.storage !== 'file') {
    try {
      const service = ctx?.get ? ctx.get('storageDomain') : null
      if (!service) throw new Error('storageDomain service is unavailable in this profile')
      const domain = await service.open(DOMAIN_SPEC)
      return openLibrary(createDsdAdapter(domain, logger), logger)
    } catch (error) {
      logger?.warn?.(`paper-graph: storage domain unavailable (${String(error?.message ?? error)}), falling back to a JSON file`)
    }
  }
  return openLibrary(createFileAdapter(logger), logger)
}
