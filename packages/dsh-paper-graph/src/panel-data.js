/**
 * Builds the payload the Web GUI panel renders.
 *
 * The export tool writes a self-contained HTML file, so it assembles its own
 * data; the panel needs the same shape over HTTP, and this module is the single
 * place that shape is defined. Keep it free of Node-only APIs so the client
 * half can be tested against a fixture.
 */
import { buildGraph, graphStats, conceptPapersOf, relatedConcepts } from './graph.js'

/** Node id prefixes stay stable so the client can tell kinds apart without details. */
export function panelNode({ kind, id, label, year, degree, venue }) {
  const node = { id, kind, label, degree: degree ?? 0 }
  if (year != null && year > 0) node.year = year
  if (venue) node.venue = venue
  return node
}

export function paperPanelNode(paper) {
  return panelNode({
    kind: 'paper',
    id: paper.id,
    label: paper.title || paper.id,
    year: paper.year,
    degree: (paper.concepts?.length ?? 0) + (paper.cites?.length ?? 0),
    venue: paper.venue,
  })
}

export function conceptPanelNode(concept) {
  return panelNode({
    kind: 'concept',
    id: concept.id,
    label: concept.name,
    year: concept.firstSeenYear,
    degree: concept.degree,
  })
}

/**
 * Assemble nodes, edges, per-node details and header stats from a store
 * snapshot. `maxNodes` trims by degree so a huge corpus still renders.
 */
export function buildPanelPayload(snapshot, { maxNodes = 3000, focusConcept } = {}) {
  const graph = buildGraph(snapshot)
  const stats = graphStats(graph)

  let keep = new Set([...graph.papers.keys(), ...graph.concepts.keys()])
  if (focusConcept) {
    const focus = new Set([focusConcept])
    let frontier = [focusConcept]
    for (let hop = 0; hop < 2; hop += 1) {
      const next = []
      for (const id of frontier) {
        for (const paperId of graph.cpByConcept.get(id) ?? []) {
          if (!focus.has(paperId)) {
            focus.add(paperId)
            next.push(paperId)
          }
        }
        for (const entry of graph.conceptAdj.get(id) ?? []) {
          if (!focus.has(entry.conceptId)) {
            focus.add(entry.conceptId)
            next.push(entry.conceptId)
          }
        }
      }
      frontier = next
    }
    keep = new Set([...keep].filter((id) => focus.has(id)))
  }

  const nodes = []
  for (const paper of graph.papers.values()) if (keep.has(paper.id)) nodes.push(paperPanelNode(paper))
  for (const concept of graph.concepts.values()) if (keep.has(concept.id)) nodes.push(conceptPanelNode(concept))
  let trimmed = false
  if (nodes.length > maxNodes) {
    nodes.sort((left, right) => right.degree - left.degree)
    nodes.length = maxNodes
    trimmed = true
  }

  const nodeIds = new Set(nodes.map((node) => node.id))
  const edges = []
  for (const edge of graph.citationEdges ?? []) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue
    edges.push({ id: `c_${edge.from}_${edge.to}`, source: edge.from, target: edge.to, type: 'citation' })
  }
  for (const edge of snapshot.conceptEdges ?? []) {
    if (!nodeIds.has(edge.a) || !nodeIds.has(edge.b)) continue
    edges.push({
      id: `k_${edge.a}_${edge.b}_${edge.type}`,
      source: edge.a,
      target: edge.b,
      type: edge.type,
      evidence: edge.rationale ?? '',
    })
  }
  // Papers and concepts are two projections of the same corpus, so the canvas
  // needs the bipartite link too: without it the two halves of the graph never
  // touch and a paper selection ghosts every concept into invisibility.
  for (const paper of graph.papers.values()) {
    if (!nodeIds.has(paper.id)) continue
    for (const conceptId of graph.cpByPaper.get(paper.id) ?? []) {
      if (!nodeIds.has(conceptId)) continue
      const record = graph.cpIndex.get(`${conceptId}_${paper.id}`)
      edges.push({
        id: `cp_${paper.id}_${conceptId}`,
        source: paper.id,
        target: conceptId,
        type: 'conceptOf',
        role: record?.role ?? 'uses',
      })
    }
  }

  const details = {}
  for (const node of nodes) {
    if (node.kind === 'paper') {
      const paper = graph.papers.get(node.id)
      if (!paper) continue
      const concepts = []
      for (const conceptId of graph.cpByPaper.get(paper.id) ?? []) {
        const concept = graph.concepts.get(conceptId)
        if (!concept) continue
        const record = graph.cpIndex.get(`${conceptId}_${paper.id}`)
        concepts.push({
          id: concept.id,
          name: concept.name,
          role: record?.role ?? 'uses',
          quote: record?.quote ?? '',
          section: record?.section ?? '',
          page: record?.page ?? null,
        })
      }
      details[node.id] = {
        kind: 'paper',
        title: paper.title,
        authors: paper.authors ?? [],
        year: paper.year,
        venue: paper.venue,
        doi: paper.doi,
        arxivId: paper.arxivId,
        abstract: paper.abstract,
        pdfPath: paper.pdfPath,
        status: paper.status,
        sourceId: paper.sourceId ?? null,
        pageUrl: paper.pageUrl ?? null,
        concepts,
        refs: [...(graph.citationOut.get(paper.id) ?? [])],
        cites: [...(graph.citationIn.get(paper.id) ?? [])],
      }
    } else {
      const concept = graph.concepts.get(node.id)
      if (!concept) continue
      details[node.id] = {
        kind: 'concept',
        name: concept.name,
        aliases: concept.aliases ?? [],
        degree: concept.degree,
        firstSeenYear: concept.firstSeenYear,
        papers: conceptPapersOf(graph, concept.id).map(({ paper, record }) => ({
          paperId: paper.id,
          title: paper.title,
          year: paper.year,
          role: record.role,
          quote: record.quote ?? '',
          section: record.section ?? '',
          page: record.page ?? null,
        })),
        related: relatedConcepts(graph, concept.id).map((item) => ({
          conceptId: item.concept.id,
          name: item.concept.name,
          type: item.type,
          rationale: item.edge?.rationale ?? '',
          evidencePaperIds: item.edge?.evidencePaperIds ?? [],
        })),
      }
    }
  }

  const meta = snapshot.meta ?? {}
  return {
    generatedAt: new Date().toISOString(),
    stats,
    trimmed,
    maxNodes,
    nodes,
    edges,
    details,
    meta: {
      schemaVersion: meta.schemaVersion ?? 1,
      lastIndexAt: meta.lastIndexAt ?? null,
      model: meta.llmUsage?.model ?? null,
      calls: meta.llmUsage?.calls ?? 0,
      inputTokens: meta.llmUsage?.inputTokens ?? 0,
      outputTokens: meta.llmUsage?.outputTokens ?? 0,
    },
  }
}
