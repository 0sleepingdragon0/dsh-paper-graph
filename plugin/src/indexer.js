import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { paperIdFor, normalizeArxiv, normalizeDoi } from './ids.js'
import { extractForPaper, mergeIntoGraph } from './extract.js'
import { generate } from './llm.js'
import { parseMetadata, parseReferences, extractPdf, fileSha1, scanPdfs } from './pdf.js'
import { similarity, truncate } from './text.js'

const nowIso = () => new Date().toISOString()

function usageDelta(usage) {
  if (!usage || typeof usage !== 'object') return { inputTokens: 0, outputTokens: 0 }
  const input = usage.inputTokens ?? usage.promptTokens ?? usage.prompt_tokens ?? 0
  const output = usage.outputTokens ?? usage.completionTokens ?? usage.completion_tokens ?? 0
  return { inputTokens: Number(input) || 0, outputTokens: Number(output) || 0 }
}

/** Run `worker` over `items` with at most `limit` in flight, preserving order. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

function normaliseLink(link) {
  const text = String(link ?? '').trim()
  const arxiv = normalizeArxiv(text)
  if (arxiv) return { arxivId: arxiv, doi: null, raw: text }
  const doi = normalizeDoi(text)
  if (/^10\.\d{4,9}\//.test(doi)) return { arxivId: null, doi, raw: text }
  return { arxivId: null, doi: null, raw: text }
}

async function matchReference(graph, reference, allPapers) {
  const doi = normalizeDoi(reference.doi)
  const arxiv = normalizeArxiv(reference.arxivId)
  if (doi) {
    for (const paper of allPapers) {
      if (paper.doi && normalizeDoi(paper.doi) === doi) return paper
    }
  }
  if (arxiv) {
    for (const paper of allPapers) {
      if (paper.arxivId && normalizeArxiv(paper.arxivId) === arxiv) return paper
    }
  }
  const raw = reference.raw ?? ''
  if (reference.title) {
    let best = null
    let bestScore = 0
    for (const paper of allPapers) {
      const score = similarity(reference.title, paper.title)
      if (score > bestScore) {
        bestScore = score
        best = paper
      }
    }
    if (best && bestScore >= 0.82) return best
  }
  if (raw.length > 20) {
    for (const paper of allPapers) {
      if (paper.title && raw.toLowerCase().includes(paper.title.toLowerCase().slice(0, 40))) return paper
    }
  }
  return null
}

/**
 * Index a PDF corpus into the graph.
 * @param args {path?: string, links?: string[], force?: boolean, maxPapers?: number, concurrency?: number}
 */
export async function indexCorpus(ctx, config, store, logger, args, { signal } = {}) {
  const warnings = []
  const started = nowIso()
  const roots = []
  // `paths` is the precise form (used by the panel's "add paper" flow): the
  // caller already picked exact files, so configured directories are not
  // re-scanned — otherwise adding one paper would re-read the whole corpus.
  const explicitPaths = Array.isArray(args?.paths) ? args.paths.filter((item) => typeof item === 'string' && item.trim() !== '') : []
  if (explicitPaths.length > 0) roots.push(...explicitPaths)
  else {
    if (typeof args?.path === 'string' && args.path.trim() !== '') roots.push(args.path.trim())
    for (const configured of config.indexPaths) roots.push(configured)
  }
  if (roots.length === 0) {
    throw new Error('没有可扫描的目录：请给 papergraph_index 传 path，或先在插件设置里填写 indexPaths')
  }

  const maxPapers = Math.min(2000, Math.max(1, args?.maxPapers ?? config.maxPapers))
  const concurrency = Math.min(8, Math.max(1, args?.concurrency ?? config.llm.concurrency))
  const force = args?.force === true

  const before = await store.snapshot()
  const graph = {
    papers: new Map((before.papers ?? []).map((paper) => [paper.id, paper])),
    concepts: [...(before.concepts ?? [])],
    conceptPapers: [...(before.conceptPapers ?? [])],
    conceptEdges: [...(before.conceptEdges ?? [])],
    citationEdges: [...(before.citationEdges ?? [])],
  }

  const found = []
  for (const root of roots) {
    try {
      // A root may be one exact file (`paths` from the panel) or a directory.
      const info = await stat(root)
      if (info.isFile() && /\.pdf$/i.test(root)) {
        found.push({ pdfPath: root, sha1: await fileSha1(root), bytes: info.size })
        continue
      }
      const scanned = await scanPdfs(root, { maxPapers })
      found.push(...scanned)
    } catch (error) {
      warnings.push(`扫描 ${root} 失败：${String(error?.message ?? error)}`)
    }
  }
  const unique = new Map()
  for (const item of found) {
    if (!unique.has(item.sha1)) unique.set(item.sha1, item)
  }
  const scanned = [...unique.values()].slice(0, maxPapers)
  if (scanned.length === 0) warnings.push('没有找到 PDF 文件')

  for (const link of args?.links ?? []) {
    const normalised = normaliseLink(link)
    if (!normalised.arxivId && !normalised.doi) {
      warnings.push(`忽略无法识别的 link：${truncate(String(link), 80)}`)
      continue
    }
    const id = paperIdFor({ arxivId: normalised.arxivId, doi: normalised.doi })
    if (graph.papers.has(id)) continue
    const paper = {
      id,
      title: normalised.arxivId ? `arXiv:${normalised.arxivId}` : `DOI:${normalised.doi}`,
      authors: [],
      year: null,
      venue: null,
      doi: normalised.doi,
      arxivId: normalised.arxivId,
      pdfPath: null,
      pdfSha1: null,
      textHash: null,
      abstract: null,
      concepts: [],
      refs: [],
      cites: [],
      status: 'pending',
      error: null,
      indexedAt: null,
    }
    await store.putPaper(paper)
    graph.papers.set(id, paper)
    warnings.push(`link ${normalised.raw} 只创建了占位节点，未抓取元数据`)
  }

  const parsed = await mapLimit(scanned, concurrency, async (file) => {
    const result = { pdfPath: file.pdfPath, sha1: file.sha1, paper: null, references: [], extraction: null, skipped: false, error: null }
    try {
      const extracted = await extractPdf(file.pdfPath)
      const metadata = parseMetadata({ text: extracted.text, pages: extracted.pages, fileName: file.pdfPath })
      const id = paperIdFor({ doi: metadata.doi, arxivId: metadata.arxivId, pdfSha1: file.sha1 })
      const textHash = createHash('sha1').update(extracted.text).digest('hex')
      result.references = parseReferences({ text: extracted.text, pages: extracted.pages })

      const existing = graph.papers.get(id)
      // 只有真正建过图（indexed）或确定无文本层的才跳过；failed 的论文下次要重试，
      // 否则一次 502 之类的临时故障会让这篇论文永远留在失败状态。
      const reusable = existing && existing.textHash === textHash && (existing.status === 'indexed' || existing.status === 'no-text-layer')
      if (reusable && !force) {
        result.paper = existing
        result.skipped = true
        return result
      }

      const paper = {
        id,
        title: metadata.title || existing?.title || '(untitled)',
        authors: metadata.authors ?? [],
        year: metadata.year ?? null,
        venue: metadata.venue ?? null,
        doi: metadata.doi ?? null,
        arxivId: metadata.arxivId ?? null,
        pdfPath: file.pdfPath,
        pdfSha1: file.sha1,
        textHash,
        abstract: metadata.abstract ?? null,
        concepts: existing?.concepts ?? [],
        refs: existing?.refs ?? [],
        cites: existing?.cites ?? [],
        status: extracted.hasTextLayer ? 'parsed' : 'no-text-layer',
        error: extracted.hasTextLayer ? null : 'PDF 没有文本层（扫描件），只能记录元数据',
        indexedAt: existing?.indexedAt ?? null,
      }
      await store.putPaper(paper)
      graph.papers.set(id, paper)
      result.paper = paper
      if (!extracted.hasTextLayer) return result

      try {
        const extraction = await extractForPaper(ctx, config, paper, extracted.pages, { signal })
        result.extraction = extraction
      } catch (error) {
        paper.status = 'failed'
        paper.error = truncate(String(error?.message ?? error), 500)
        await store.putPaper(paper)
        result.error = paper.error
      }
    } catch (error) {
      result.error = truncate(String(error?.message ?? error), 500)
    }
    return result
  })

  let added = 0
  let written = 0
  let skipped = 0
  let failed = 0
  const failures = []
  let conceptsCreated = 0
  let discardedNoEvidence = 0
  let calls = 0
  let inputTokens = 0
  let outputTokens = 0
  let model = null

  const touched = new Set()
  for (const result of parsed) {
    if (result.error) {
      failed += 1
      failures.push({
        title: result.paper?.title ?? result.pdfPath ?? '(unknown)',
        pdfPath: result.pdfPath ?? null,
        error: result.error,
      })
    }
    if (result.skipped) {
      skipped += 1
      continue
    }
    if (!result.paper) continue
    written += 1
    if (!result.extraction) continue
    calls += 1
    const usage = usageDelta(result.extraction.usage)
    inputTokens += usage.inputTokens
    outputTokens += usage.outputTokens
    model = result.extraction.model ?? model
    discardedNoEvidence += result.extraction.discarded.length
    const conceptIdsBefore = new Set(graph.concepts.map((concept) => concept.id))
    mergeIntoGraph(graph, result.extraction, result.paper, { matchThreshold: config.matchThreshold })
    result.paper.concepts = result.extraction.concepts
      .map((concept) => concept.canonical)
      .slice(0, 60)
    result.paper.status = 'indexed'
    result.paper.indexedAt = nowIso()
    added += 1
    result.paper.error = null
    await store.putPaper(result.paper)
    for (const concept of graph.concepts) {
      if (!conceptIdsBefore.has(concept.id)) conceptsCreated += 1
      if (!touched.has(concept.id)) {
        touched.add(concept.id)
      }
    }
  }

  for (const conceptId of touched) {
    const concept = graph.concepts.find((item) => item.id === conceptId)
    if (concept) await store.putConcept(concept)
  }
  for (const record of graph.conceptPapers) {
    if (!touched.has(record.conceptId)) continue
    await store.putConceptPaper(record)
  }
  for (const edge of graph.conceptEdges) {
    if (!touched.has(edge.a) && !touched.has(edge.b)) continue
    await store.putConceptEdge(edge)
  }

  // Citation edges: only references whose target exists in the corpus become edges.
  const allPapers = [...graph.papers.values()]
  const citationSet = new Set(graph.citationEdges.map((edge) => `${edge.from}_${edge.to}`))
  let citationEdges = 0
  for (const result of parsed) {
    if (!result.paper || result.skipped || result.references.length === 0) continue
    const matched = []
    for (const reference of result.references) {
      const target = await matchReference(graph, reference, allPapers)
      if (!target || target.id === result.paper.id) continue
      if (!matched.includes(target.id)) matched.push(target.id)
      if (!citationSet.has(`${result.paper.id}_${target.id}`)) {
        citationSet.add(`${result.paper.id}_${target.id}`)
        await store.putCitationEdge({ from: result.paper.id, to: target.id })
        graph.citationEdges.push({ from: result.paper.id, to: target.id })
        citationEdges += 1
      }
    }
    if (matched.length > 0) {
      const refs = [...new Set([...(result.paper.refs ?? []), ...matched])]
      const paper = { ...result.paper, refs }
      await store.putPaper(paper)
      graph.papers.set(paper.id, paper)
      result.paper = paper
    }
  }

  const meta = {
    schemaVersion: 1,
    createdAt: graph.papers.size > 0 ? before.meta?.createdAt ?? started : started,
    lastIndexAt: nowIso(),
    llmUsage: {
      calls: (before.meta?.llmUsage?.calls ?? 0) + calls,
      inputTokens: (before.meta?.llmUsage?.inputTokens ?? 0) + inputTokens,
      outputTokens: (before.meta?.llmUsage?.outputTokens ?? 0) + outputTokens,
      model: model ?? before.meta?.llmUsage?.model ?? null,
    },
  }
  await store.putMeta(meta)

  const after = await store.snapshot()
  return {
    added,
    written,
    skipped,
    failed,
    papers: after.papers.length,
    concepts: after.concepts.length,
    citationEdges,
    conceptEdges: after.conceptEdges.length,
    discardedNoEvidence,
    failures: failures.slice(0, 20),
    warnings,
    startedAt: started,
    finishedAt: nowIso(),
    llm: { calls, inputTokens, outputTokens, model },
  }
}

/** Probe the configured model once, so `papergraph_index` can fail fast with a clear message. */
export async function checkModel(ctx, config) {
  const result = await generate(ctx, config, {
    system: 'Reply with the single word: ok',
    user: 'ping',
  })
  return { provider: result.provider, model: result.model, sample: truncate(result.text, 40) }
}
