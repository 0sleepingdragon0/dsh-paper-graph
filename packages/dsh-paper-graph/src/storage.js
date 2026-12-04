import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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

function emptyGraph() {
  return { papers: [], concepts: [], citationEdges: [], conceptPapers: [], conceptEdges: [], meta: null }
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

async function openDsdStore(ctx, logger) {
  const service = ctx.get('storageDomain')
  if (!service) throw new Error('storageDomain service is unavailable in this profile')
  const domain = await service.open(DOMAIN_SPEC)
  const table = (name) => domain.table(name)
  const queue = serialise()

  return {
    backend: 'dsd',
    async snapshot() {
      const graph = emptyGraph()
      for (const value of table(TABLES.papers).entries()) graph.papers.push(value[1])
      for (const value of table(TABLES.concepts).entries()) graph.concepts.push(value[1])
      for (const value of table(TABLES.citationEdges).entries()) graph.citationEdges.push(value[1])
      for (const value of table(TABLES.conceptPapers).entries()) graph.conceptPapers.push(value[1])
      for (const value of table(TABLES.conceptEdges).entries()) graph.conceptEdges.push(value[1])
      for (const value of table(TABLES.meta).entries()) graph.meta = value[1]
      return graph
    },
    putPaper(value) {
      const record = paperSchema.parse(value)
      return queue(async () => {
        await table(TABLES.papers).put(record.id, record)
        return record
      })
    },
    putConcept(value) {
      const record = conceptSchema.parse(value)
      return queue(async () => {
        await table(TABLES.concepts).put(record.id, record)
        return record
      })
    },
    putCitationEdge(value) {
      const record = citationEdgeSchema.parse(value)
      return queue(async () => {
        await table(TABLES.citationEdges).put(citationEdgeKey(record.from, record.to), record)
        return record
      })
    },
    putConceptPaper(value) {
      const record = conceptPaperSchema.parse(value)
      return queue(async () => {
        await table(TABLES.conceptPapers).put(conceptPaperKey(record.conceptId, record.paperId), record)
        return record
      })
    },
    putConceptEdge(value) {
      const record = conceptEdgeSchema.parse(value)
      return queue(async () => {
        await table(TABLES.conceptEdges).put(conceptEdgeKey(record.a, record.b, record.type), record)
        return record
      })
    },
    putMeta(value) {
      const record = metaSchema.parse(value)
      return queue(async () => {
        await table(TABLES.meta).put('schema', record)
        return record
      })
    },
    deletePaper(id) {
      return queue(() => table(TABLES.papers).delete(id))
    },
    deleteCitationEdge(from, to) {
      return queue(() => table(TABLES.citationEdges).delete(citationEdgeKey(from, to)))
    },
    async reset() {
      await queue(async () => {
        for (const name of Object.values(TABLES)) {
          const kv = table(name)
          const keys = [...kv.keys()]
          if (keys.length > 0) await kv.deleteMany(keys)
        }
      })
      logger?.info?.('paper-graph: storage cleared')
    },
    async close() {
      await queue(async () => {})
      await domain.close()
    },
  }
}

async function openFileStore(ctx, logger) {
  const path = join(dshHome(), 'storages', DOMAIN_NAME, 'graph.json')
  const queue = serialise()
  let state = emptyGraph()
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'))
    state = {
      papers: (raw.papers ?? []).map((item) => paperSchema.parse(item)),
      concepts: (raw.concepts ?? []).map((item) => conceptSchema.parse(item)),
      citationEdges: (raw.citationEdges ?? []).map((item) => citationEdgeSchema.parse(item)),
      conceptPapers: (raw.conceptPapers ?? []).map((item) => conceptPaperSchema.parse(item)),
      conceptEdges: (raw.conceptEdges ?? []).map((item) => conceptEdgeSchema.parse(item)),
      meta: raw.meta ? metaSchema.parse(raw.meta) : null,
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') logger?.warn?.(`paper-graph: could not read ${path}: ${String(error?.message ?? error)}`)
  }

  const flush = async () => {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(state), 'utf8')
    await rename(tmp, path)
  }
  const upsert = (list, key, record) => {
    const index = list.findIndex((item) => key(item) === key(record))
    if (index >= 0) list[index] = record
    else list.push(record)
  }

  return {
    backend: 'file',
    path,
    async snapshot() {
      return {
        papers: [...state.papers],
        concepts: [...state.concepts],
        citationEdges: [...state.citationEdges],
        conceptPapers: [...state.conceptPapers],
        conceptEdges: [...state.conceptEdges],
        meta: state.meta,
      }
    },
    putPaper(value) {
      const record = paperSchema.parse(value)
      return queue(async () => {
        upsert(state.papers, (item) => item.id, record)
        await flush()
        return record
      })
    },
    putConcept(value) {
      const record = conceptSchema.parse(value)
      return queue(async () => {
        upsert(state.concepts, (item) => item.id, record)
        await flush()
        return record
      })
    },
    putCitationEdge(value) {
      const record = citationEdgeSchema.parse(value)
      return queue(async () => {
        upsert(state.citationEdges, (item) => `${item.from}_${item.to}`, record)
        await flush()
        return record
      })
    },
    putConceptPaper(value) {
      const record = conceptPaperSchema.parse(value)
      return queue(async () => {
        upsert(state.conceptPapers, (item) => `${item.conceptId}_${item.paperId}`, record)
        await flush()
        return record
      })
    },
    putConceptEdge(value) {
      const record = conceptEdgeSchema.parse(value)
      return queue(async () => {
        upsert(state.conceptEdges, (item) => conceptEdgeKey(item.a, item.b, item.type), record)
        await flush()
        return record
      })
    },
    putMeta(value) {
      const record = metaSchema.parse(value)
      return queue(async () => {
        state.meta = record
        await flush()
        return record
      })
    },
    deletePaper(id) {
      return queue(async () => {
        const before = state.papers.length
        state.papers = state.papers.filter((item) => item.id !== id)
        await flush()
        return before !== state.papers.length
      })
    },
    deleteCitationEdge(from, to) {
      return queue(async () => {
        const key = `${from}_${to}`
        const before = state.citationEdges.length
        state.citationEdges = state.citationEdges.filter((item) => `${item.from}_${item.to}` !== key)
        await flush()
        return before !== state.citationEdges.length
      })
    },
    async reset() {
      await queue(async () => {
        state = emptyGraph()
        await flush()
      })
      logger?.info?.(`paper-graph: cleared ${path}`)
    },
    async close() {
      await queue(async () => {})
    },
  }
}

/**
 * Open the graph store. Tries the DSH storage domain first and falls back to a
 * single JSON document when the service is missing or refuses to open.
 */
export async function openStore(ctx, config, logger) {
  const wantFile = config.storage === 'file'
  if (!wantFile) {
    try {
      return await openDsdStore(ctx, logger)
    } catch (error) {
      logger?.warn?.(`paper-graph: storage domain unavailable (${String(error?.message ?? error)}), falling back to a JSON file`)
    }
  }
  return openFileStore(ctx, logger)
}
