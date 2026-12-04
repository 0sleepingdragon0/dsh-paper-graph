import { canonicalConceptName, conceptIdFor } from './ids.js'
import { similarity } from './text.js'

const nodeKey = (kind, id) => (kind === 'paper' ? `p:${id}` : `c:${id}`)

/** In-memory index over the persisted tables; rebuilt per tool call. */
export function buildGraph(snapshot) {
  const papers = new Map()
  for (const paper of snapshot.papers ?? []) papers.set(paper.id, paper)
  const concepts = new Map()
  const aliases = new Map()
  for (const concept of snapshot.concepts ?? []) {
    concepts.set(concept.id, concept)
    aliases.set(canonicalConceptName(concept.name), concept.id)
    for (const alias of concept.aliases ?? []) aliases.set(canonicalConceptName(alias), concept.id)
  }

  const citationOut = new Map()
  const citationIn = new Map()
  for (const edge of snapshot.citationEdges ?? []) {
    if (!citationOut.has(edge.from)) citationOut.set(edge.from, new Set())
    citationOut.get(edge.from).add(edge.to)
    if (!citationIn.has(edge.to)) citationIn.set(edge.to, new Set())
    citationIn.get(edge.to).add(edge.from)
  }

  const cpByConcept = new Map()
  const cpByPaper = new Map()
  const cpIndex = new Map()
  for (const record of snapshot.conceptPapers ?? []) {
    cpIndex.set(`${record.conceptId}_${record.paperId}`, record)
    if (!cpByConcept.has(record.conceptId)) cpByConcept.set(record.conceptId, new Set())
    cpByConcept.get(record.conceptId).add(record.paperId)
    if (!cpByPaper.has(record.paperId)) cpByPaper.set(record.paperId, new Set())
    cpByPaper.get(record.paperId).add(record.conceptId)
  }

  const conceptEdges = new Map()
  const conceptAdj = new Map()
  for (const edge of snapshot.conceptEdges ?? []) {
    const key = `${edge.a}_${edge.b}_${edge.type}`
    conceptEdges.set(key, edge)
    for (const [self, other] of [[edge.a, edge.b], [edge.b, edge.a]]) {
      if (!conceptAdj.has(self)) conceptAdj.set(self, [])
      conceptAdj.get(self).push({ conceptId: other, type: edge.type, edge })
    }
  }

  return {
    papers,
    concepts,
    aliases,
    citationOut,
    citationIn,
    citationEdges: snapshot.citationEdges ?? [],
    cpByConcept,
    cpByPaper,
    cpIndex,
    conceptEdges,
    conceptAdj,
    meta: snapshot.meta ?? null,
  }
}

export function graphStats(graph) {
  return {
    papers: graph.papers.size,
    concepts: graph.concepts.size,
    citationEdges: [...graph.citationOut.values()].reduce((sum, set) => sum + set.size, 0),
    conceptEdges: graph.conceptEdges.size,
    conceptPapers: graph.cpIndex.size,
    lastIndexAt: graph.meta?.lastIndexAt ?? null,
    schemaVersion: graph.meta?.schemaVersion ?? null,
  }
}

/** Ids of papers that cite the given paper. */
export function citingPapers(graph, paperId) {
  return [...(graph.citationIn.get(paperId) ?? [])].map((id) => graph.papers.get(id)).filter(Boolean)
}

/** Ids of papers the given paper references that are present in the corpus. */
export function referencedPapers(graph, paperId) {
  return [...(graph.citationOut.get(paperId) ?? [])].map((id) => graph.papers.get(id)).filter(Boolean)
}

function candidateList(concepts, limit = 3) {
  return [...concepts].slice(0, limit).map((concept) => concept.name)
}

/** Word-level overlap of two canonical names, 0..1 (1 = same words). */
function wordOverlap(left, right) {
  const a = new Set(left.split(' ').filter(Boolean))
  const b = new Set(right.split(' ').filter(Boolean))
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const word of a) if (b.has(word)) shared += 1
  return shared / Math.min(a.size, b.size)
}

/**
 * Substring matching only makes sense for names long enough to be meaningful:
 * a one-letter alias such as "d" would otherwise match any query containing "d".
 */
function isSubstringMatch(left, right) {
  if (Math.min(left.length, right.length) < 4) return false
  return left.includes(right) || right.includes(left)
}

/**
 * Decide whether a fuzzy hit is trustworthy. Character-level similarity alone
 * accepts wrong neighbours ("diffusion model" → "discriminative model d"), so a
 * multi-word query also needs shared words unless the names are nearly identical.
 */
function isConfidentMatch(canonical, candidateName, score) {
  const other = canonicalConceptName(candidateName)
  if (other === canonical) return true
  if (isSubstringMatch(canonical, other)) return true
  const words = wordOverlap(canonical, other)
  const singleWord = !canonical.includes(' ') && !other.includes(' ')
  if (singleWord) return score >= 0.88
  return score >= 0.95 && words >= 0.34 ? true : score >= 0.9 && words >= 0.5
}

/** Resolve a free-text concept query to a concept, with near misses for the "not found" path. */
export function findConcept(graph, query) {
  const text = typeof query === 'string' ? query.trim() : ''
  if (!text) return { concept: null, candidates: [] }
  const canonical = canonicalConceptName(text)

  const directId = graph.aliases.get(canonical)
  if (directId) return { concept: graph.concepts.get(directId) ?? null, candidates: [] }

  const slug = conceptIdFor(canonical)
  if (graph.concepts.has(slug)) return { concept: graph.concepts.get(slug), candidates: [] }

  const all = [...graph.concepts.values()]
  const scored = []
  for (const concept of all) {
    const names = [concept.name, ...(concept.aliases ?? [])]
    let score = 0
    for (const name of names) {
      const canonicalName = canonicalConceptName(name)
      if (canonicalName === canonical) score = Math.max(score, 1)
      else if (isSubstringMatch(canonical, canonicalName)) score = Math.max(score, 0.95)
      else score = Math.max(score, similarity(canonical, canonicalName) * (wordOverlap(canonical, canonicalName) >= 0.5 ? 1 : 0.75))
    }
    if (score > 0) scored.push({ concept, score })
  }
  scored.sort((left, right) => right.score - left.score)
  const best = scored[0]
  if (best && best.score >= 0.88 && isConfidentMatch(canonical, best.concept.name, best.score)) {
    return { concept: best.concept, candidates: nearestCandidates(scored.slice(1), canonical) }
  }
  return { concept: null, candidates: nearestCandidates(scored, canonical) }
}

/** Closest concepts to offer when nothing matched, preferring names that share a word. */
function nearestCandidates(scored, canonical, limit = 3) {
  const words = new Set(canonical.split(' ').filter(Boolean))
  const sharing = scored.filter((item) =>
    canonicalConceptName(item.concept.name)
      .split(' ')
      .some((word) => words.has(word)),
  )
  const pool = sharing.length > 0 ? sharing : scored
  return candidateList(pool.slice(0, limit).map((item) => item.concept))
}

/** Definition/usage rows for one concept, newest sorted by year then title. */
export function conceptPapersOf(graph, conceptId) {
  const rows = []
  for (const paperId of graph.cpByConcept.get(conceptId) ?? []) {
    const paper = graph.papers.get(paperId)
    const record = graph.cpIndex.get(`${conceptId}_${paperId}`)
    if (!paper || !record) continue
    rows.push({ paper, record })
  }
  rows.sort((left, right) => {
    const yearDiff = (left.paper.year ?? 9999) - (right.paper.year ?? 9999)
    return yearDiff !== 0 ? yearDiff : left.paper.title.localeCompare(right.paper.title)
  })
  return rows
}

/** Concept neighbours with their relation evidence. */
export function relatedConcepts(graph, conceptId) {
  return (graph.conceptAdj.get(conceptId) ?? [])
    .map((entry) => ({ concept: graph.concepts.get(entry.conceptId), type: entry.type, edge: entry.edge }))
    .filter((entry) => entry.concept)
}

/** Query papers by id, title fragment, author, DOI or arXiv id. */
export function findPapers(graph, query) {
  const text = typeof query === 'string' ? query.trim() : ''
  if (!text) return []
  if (graph.papers.has(text)) return [graph.papers.get(text)]
  const lower = text.toLowerCase()
  const hits = []
  for (const paper of graph.papers.values()) {
    const haystack = [paper.title, paper.doi, paper.arxivId, ...(paper.authors ?? [])].filter(Boolean).join(' ').toLowerCase()
    if (haystack.includes(lower)) hits.push(paper)
  }
  hits.sort((left, right) => right.title.length - left.title.length)
  return hits.slice(0, 8)
}

function stepEvidence(record, paper) {
  return {
    quote: record?.quote ?? null,
    section: record?.section ?? null,
    page: record?.page ?? null,
    paperId: paper?.id,
    paperTitle: paper?.title,
    paperYear: paper?.year ?? null,
  }
}

function labelFor(graph, kind, id) {
  if (kind === 'paper') return graph.papers.get(id)?.title ?? id
  return graph.concepts.get(id)?.name ?? id
}

/**
 * Bipartite breadth-first search between a paper and/or a concept. Returns one
 * shortest path with per-hop evidence, capped by `maxHops`.
 */
export function pathBetween(graph, from, to, maxHops = 4) {
  const startKind = graph.papers.has(from.id) ? 'paper' : 'concept'
  const goalKind = graph.papers.has(to.id) ? 'paper' : 'concept'
  const start = { kind: startKind, id: from.id }
  const goal = { kind: goalKind, id: to.id }
  if (start.kind === goal.kind && start.id === goal.id) return { path: [], explored: 0 }

  const queue = [{ node: start, depth: 0 }]
  const seen = new Map([[nodeKey(start.kind, start.id), null]])
  let explored = 0
  const goalKey = nodeKey(goal.kind, goal.id)

  const expand = (node) => {
    const out = []
    if (node.kind === 'paper') {
      for (const conceptId of graph.cpByPaper.get(node.id) ?? []) {
        const record = graph.cpIndex.get(`${conceptId}_${node.id}`)
        out.push({
          node: { kind: 'concept', id: conceptId },
          via: 'concept-of-paper',
          evidence: stepEvidence(record, graph.papers.get(node.id)),
          label: `论文《${graph.papers.get(node.id)?.title ?? node.id}》使用概念「${graph.concepts.get(conceptId)?.name ?? conceptId}」`,
        })
      }
      for (const citedId of graph.citationOut.get(node.id) ?? []) {
        out.push({
          node: { kind: 'paper', id: citedId },
          via: 'cites',
          evidence: { paperId: node.id, paperTitle: graph.papers.get(node.id)?.title },
          label: `《${graph.papers.get(node.id)?.title ?? node.id}》引用了《${graph.papers.get(citedId)?.title ?? citedId}》`,
        })
      }
      for (const citingId of graph.citationIn.get(node.id) ?? []) {
        out.push({
          node: { kind: 'paper', id: citingId },
          via: 'cited-by',
          evidence: { paperId: citingId, paperTitle: graph.papers.get(citingId)?.title },
          label: `《${graph.papers.get(citingId)?.title ?? citingId}》引用了《${graph.papers.get(node.id)?.title ?? node.id}》`,
        })
      }
    } else {
      for (const paperId of graph.cpByConcept.get(node.id) ?? []) {
        const record = graph.cpIndex.get(`${node.id}_${paperId}`)
        out.push({
          node: { kind: 'paper', id: paperId },
          via: 'paper-of-concept',
          evidence: stepEvidence(record, graph.papers.get(paperId)),
          label: `概念「${graph.concepts.get(node.id)?.name ?? node.id}」出现在《${graph.papers.get(paperId)?.title ?? paperId}》`,
        })
      }
      for (const entry of graph.conceptAdj.get(node.id) ?? []) {
        out.push({
          node: { kind: 'concept', id: entry.conceptId },
          via: `concept-${entry.type}`,
          evidence: {
            rationale: entry.edge.rationale ?? null,
            evidencePaperIds: entry.edge.evidencePaperIds ?? [],
          },
          label: `概念「${graph.concepts.get(node.id)?.name ?? node.id}」与「${graph.concepts.get(entry.conceptId)?.name ?? entry.conceptId}」为 ${entry.type} 关系`,
        })
      }
    }
    return out
  }

  while (queue.length > 0) {
    const current = queue.shift()
    if (current.depth >= maxHops) continue
    for (const edge of expand(current.node)) {
      explored += 1
      const key = nodeKey(edge.node.kind, edge.node.id)
      if (seen.has(key)) continue
      seen.set(key, { from: current.node, edge })
      if (key === goalKey) {
        const steps = []
        let cursor = { kind: edge.node.kind, id: edge.node.id }
        while (true) {
          const previous = seen.get(nodeKey(cursor.kind, cursor.id))
          if (!previous) break
          steps.unshift({
            from: { kind: previous.from.kind, id: previous.from.id, label: labelFor(graph, previous.from.kind, previous.from.id) },
            to: { kind: cursor.kind, id: cursor.id, label: labelFor(graph, cursor.kind, cursor.id) },
            via: previous.edge.via,
            label: previous.edge.label,
            evidence: previous.edge.evidence,
          })
          cursor = previous.from
        }
        return { path: steps, explored }
      }
      queue.push({ node: edge.node, depth: current.depth + 1 })
    }
  }
  return { path: null, explored }
}
