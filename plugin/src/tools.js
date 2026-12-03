import { readFile } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { buildGraph, conceptPapersOf, findConcept, findPapers, graphStats, pathBetween, relatedConcepts, citingPapers, referencedPapers } from './graph.js'
import { indexCorpus } from './indexer.js'
import { renderHtml, loadCytoscapeSource } from './render/html.js'
import { mdCell, truncate } from './text.js'

const TEXT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (args, value) => [{ type: 'text', text: value.markdown ?? JSON.stringify(value, null, 2) }],
}

function header(lines) {
  return lines.filter(Boolean).join('\n')
}

function paperLine(paper, extra = '') {
  const year = paper.year ? `(${paper.year})` : ''
  const venue = paper.venue ? ` · ${paper.venue}` : ''
  const suffix = extra ? ` · ${extra}` : ''
  return `《${paper.title}》${year}${venue}${suffix}`
}

function cite(paper, record) {
  const where = [record?.section ? `§${record.section}` : null, record?.page ? `p.${record.page}` : null].filter(Boolean).join(' · ')
  const quote = record?.quote ? `\n  > ${record.quote}` : ''
  return `${paperLine(paper)}${where ? ` — ${where}` : ''}${quote}`
}

function conceptMarkdown(payload, limit) {
  if (!payload.found) {
    const lines = [`**图里没有「${payload.query}」这个概念。**`]
    if (payload.candidates?.length) {
      lines.push('', '最接近的概念：')
      for (const candidate of payload.candidates.slice(0, 3)) lines.push(`- ${candidate}`)
      lines.push('', '可以换一个说法再查，或先用 `papergraph_index` 把相关论文放进图里。')
    } else {
      lines.push('', '图里还没有任何概念：先运行 `papergraph_index`。')
    }
    return lines.join('\n')
  }
  const concept = payload.concept
  const lines = [
    `## ${concept.name}`,
    header([
      concept.aliases?.length ? `别名：${concept.aliases.slice(0, 6).join('、')}` : null,
      concept.firstSeenYear ? `首见：${concept.firstSeenYear}` : null,
      `相关论文 ${payload.definitions?.length ?? 0} 篇`,
      `度 ${concept.degree ?? 0}`,
    ]),
  ]
  if (payload.definitions?.length) {
    lines.push('', '### 定义与出处')
    payload.definitions.slice(0, limit).forEach((definition, index) => {
      lines.push(`${index + 1}. **${definition.role ?? 'uses'}** ${cite(definition, definition)}`)
    })
    if (payload.definitions.length > limit) lines.push(`…还有 ${payload.definitions.length - limit} 条，加大 limit 查看。`)
  }
  if (payload.related?.length) {
    lines.push('', '### 关联概念')
    for (const related of payload.related.slice(0, limit)) {
      const evidence = related.rationale ? ` — ${related.rationale}` : ''
      const papers = related.evidencePaperIds?.length ? `（证据论文 ${related.evidencePaperIds.length} 篇）` : ''
      lines.push(`- **${related.name}** · ${related.type}${papers}${evidence}`)
    }
  }
  if (payload.candidates?.length) {
    lines.push('', `其他相近概念：${payload.candidates.slice(0, 5).join('、')}`)
  }
  return lines.join('\n')
}

function paperMarkdown(payload) {
  if (!payload.found) {
    const lines = [`**图里没有匹配「${payload.query}」的论文。**`]
    if (payload.candidates?.length) {
      lines.push('', '最接近的论文：')
      for (const candidate of payload.candidates.slice(0, 5)) lines.push(`- 《${candidate}》`)
    }
    return lines.join('\n')
  }
  const paper = payload.paper
  const lines = [
    `## ${paperLine(paper)}`,
    header([
      paper.authors?.length ? `作者：${paper.authors.slice(0, 8).join('、')}` : null,
      paper.arxivId ? `arXiv:${paper.arxivId}` : null,
      paper.doi ? `DOI:${paper.doi}` : null,
      paper.status ? `状态：${paper.status}` : null,
      paper.indexedAt ? `入库：${paper.indexedAt.slice(0, 10)}` : null,
    ]),
  ]
  if (paper.abstract) lines.push('', `> ${truncate(paper.abstract, 600)}`)
  if (payload.concepts?.length) {
    lines.push('', '### 概念')
    for (const concept of payload.concepts) {
      const definition = concept.record
      lines.push(`- **${concept.name}** · ${definition?.role ?? 'uses'}${definition?.quote ? `\n  > ${truncate(definition.quote, 180)}` : ''}`)
    }
  }
  if (payload.references?.length) {
    lines.push('', '### 引用的图内论文')
    for (const item of payload.references) lines.push(`- ${paperLine(item)}`)
  }
  if (payload.citedBy?.length) {
    lines.push('', '### 被图内论文引用')
    for (const item of payload.citedBy) lines.push(`- ${paperLine(item)}`)
  }
  return lines.join('\n')
}

function pathMarkdown(payload) {
  if (!payload.found) {
    const lines = [`**没有找到从「${payload.fromLabel}」到「${payload.toLabel}」的路径（最多 ${payload.maxHops} 跳）。**`]
    if (payload.hint) lines.push('', payload.hint)
    return lines.join('\n')
  }
  const lines = [`## ${payload.fromLabel} → ${payload.toLabel}`, '', `${payload.hops} 跳：`]
  payload.path.forEach((step, index) => {
    lines.push('', `${index + 1}. ${step.label}`)
    const evidence = step.evidence ?? {}
    if (evidence.quote) {
      const where = [evidence.section ? `§${evidence.section}` : null, evidence.page ? `p.${evidence.page}` : null].filter(Boolean).join(' · ')
      lines.push(`   > ${truncate(evidence.quote, 220)}${where ? `  — ${where}` : ''}`)
    }
    if (evidence.rationale) lines.push(`   理由：${evidence.rationale}`)
    if (evidence.paperTitle && evidence.via !== 'concept-of-paper' && evidence.via !== 'paper-of-concept') {
      lines.push(`   证据论文：《${evidence.paperTitle}》`)
    }
  })
  return lines.join('\n')
}

function indexMarkdown(payload) {
  const lines = [
    '## 索引完成',
    `- 成功建图：**${payload.added}** 篇（写入记录 ${payload.written ?? payload.added} 篇），跳过：${payload.skipped} 篇，失败：${payload.failed} 篇`,
    `- 图规模：论文 ${payload.papers} · 概念 ${payload.concepts} · 引文边 ${payload.citationEdges} · 概念边 ${payload.conceptEdges}`,
    `- 因缺少原文出处被丢弃的概念：${payload.discardedNoEvidence}`,
    payload.llm?.calls ? `- 模型调用：${payload.llm.calls} 次（${payload.llm.model ?? 'unknown'}），tokens ${payload.llm.inputTokens}/${payload.llm.outputTokens}` : null,
    `- 用时：${Math.round((new Date(payload.finishedAt) - new Date(payload.startedAt)) / 1000)} 秒`,
  ]
  if (payload.failures?.length) {
    lines.push('', '### 失败原因')
    for (const item of payload.failures.slice(0, 8)) {
      lines.push(`- 《${item.title}》：${truncate(String(item.error ?? ''), 200)}`)
    }
    if (payload.failures.length > 8) lines.push(`- …还有 ${payload.failures.length - 8} 篇`)
  }
  if (payload.warnings?.length) {
    lines.push('', '### 提示')
    for (const warning of payload.warnings.slice(0, 12)) lines.push(`- ${warning}`)
    if (payload.warnings.length > 12) lines.push(`- …还有 ${payload.warnings.length - 12} 条`)
  }
  return header(lines)
}

function exportMarkdown(payload) {
  const lines = [
    '## 星系图已导出',
    `- 文件：\`${payload.outputPath}\``,
    `- 节点：${payload.nodes} 个（论文 ${payload.paperNodes} / 概念 ${payload.conceptNodes}），边：${payload.edges} 条`,
    `- 体积：${(payload.bytes / 1024).toFixed(0)} KiB`,
    '- 断网双击即可打开，数据与 cytoscape 已内联。',
  ]
  if (payload.warnings?.length) {
    lines.push('', '### 提示')
    for (const warning of payload.warnings.slice(0, 8)) lines.push(`- ${warning}`)
  }
  return lines.join('\n')
}

function conceptNode(concept) {
  return {
    id: concept.id,
    kind: 'concept',
    label: concept.name,
    degree: concept.degree,
    year: concept.firstSeenYear,
  }
}

function paperNode(paper) {
  return {
    id: paper.id,
    kind: 'paper',
    label: paper.title,
    year: paper.year,
    venue: paper.venue,
    degree: (paper.concepts?.length ?? 0) + (paper.cites?.length ?? 0),
  }
}

/**
 * All six paper-graph tools. The caller decides the scope: the preset row
 * registers them inside the paper-reading preset, so other modes never see
 * them, while the host row can expose them everywhere for debugging.
 * @returns a disposer that unregisters every tool.
 */
export function registerTools({ ctx, config, runtime, logger }) {
  const disposers = []
  const register = (definition) => {
    disposers.push(ctx.tools.register(definition))
  }

  const openGraph = async () => {
    const store = await runtime.store()
    const snapshot = await store.snapshot()
    return { store, graph: buildGraph(snapshot), snapshot }
  }

  register({
      name: 'papergraph_index',
      description:
        'Scans local PDF folders, extracts each paper’s concepts and citations with original-quote evidence, and stores the result in the persistent paper–concept graph. Re-running is cheap: unchanged PDFs are skipped unless force is set.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder (or single PDF) to scan. Omit to use the configured indexPaths.' },
          links: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional arXiv ids or DOIs to create placeholder nodes for, e.g. ["2005.14165", "10.1038/nature14539"].',
          },
          force: { type: 'boolean', description: 'Re-extract papers whose text hash is unchanged.' },
          maxPapers: { type: 'number', description: 'Upper bound on PDFs indexed in this run (default from settings, max 2000).' },
          concurrency: { type: 'number', description: 'Parallel model calls, 1–8.' },
        },
        additionalProperties: false,
      },
      output: { ...TEXT_OUTPUT, render: (args, value) => [{ type: 'text', text: value.markdown }] },
      isConcurrencySafe: () => false,
      timeoutMs: 600000,
      async execute(args, exec) {
        const store = await runtime.store()
        const payload = await indexCorpus(ctx, config, store, logger, args, { signal: exec?.signal })
        return { ...payload, markdown: indexMarkdown(payload) }
      },
    })

  register({
      name: 'papergraph_concept',
      description:
        'Looks up one concept in the graph: who defined, extended or used it, each row with a verbatim quote and its section/page, plus related concepts and near-miss names when the concept is absent.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Concept name, alias, or abbreviation, e.g. "multi-head attention".' },
          includeDefinitions: { type: 'boolean', description: 'Include definition/usage quotes (default true).' },
          depth: { type: 'number', description: 'How many concept-relation hops to include (default 1, max 3).' },
          limit: { type: 'number', description: 'Max rows per section (default 10, max 50).' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      timeoutMs: 120000,
      async execute(args) {
        const limit = Math.min(50, Math.max(1, args.limit ?? 10))
        const depth = Math.min(3, Math.max(1, args.depth ?? 1))
        const { graph } = await openGraph()
        const { concept, candidates } = findConcept(graph, args.name)
        const payload = { found: Boolean(concept), query: args.name, candidates }
        if (concept) {
          const rows = conceptPapersOf(graph, concept.id)
          payload.concept = {
            id: concept.id,
            name: concept.name,
            aliases: concept.aliases,
            degree: concept.degree,
            firstSeenYear: concept.firstSeenYear,
          }
          if (args.includeDefinitions !== false) {
            payload.definitions = rows.slice(0, limit).map(({ paper, record }) => ({
              paperId: paper.id,
              title: paper.title,
              year: paper.year,
              venue: paper.venue,
              role: record.role,
              quote: record.quote,
              section: record.section,
              page: record.page,
            }))
          }
          const related = relatedConcepts(graph, concept.id)
          if (depth > 1) {
            const seen = new Set(related.map((item) => item.concept.id))
            for (const item of related) {
              for (const second of relatedConcepts(graph, item.concept.id)) {
                if (seen.has(second.concept.id) || second.concept.id === concept.id) continue
                seen.add(second.concept.id)
                related.push(second)
                if (related.length > limit * 2) break
              }
            }
          }
          payload.related = related.slice(0, limit * 2).map((item) => ({
            id: item.concept.id,
            name: item.concept.name,
            type: item.type,
            rationale: item.edge.rationale,
            evidencePaperIds: item.edge.evidencePaperIds,
          }))
          payload.alsoUsedIn = rows.slice(0, limit).map(({ paper, record }) => ({
            paperId: paper.id,
            title: paper.title,
            year: paper.year,
            role: record.role,
          }))
        }
        return { ...payload, markdown: conceptMarkdown(payload, limit) }
      },
    })

  register({
      name: 'papergraph_paper',
      description:
        'Answers questions about one paper in the graph: its concepts (with the definition quotes it contributed), which corpus papers it cites, and which corpus papers cite it.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Paper id, title fragment, author, DOI, or arXiv id.' },
          section: {
            type: 'string',
            enum: ['concepts', 'references', 'citedBy', 'all'],
            description: 'Which section to return (default all).',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      timeoutMs: 120000,
      async execute(args) {
        const { graph } = await openGraph()
        const matches = findPapers(graph, args.query)
        const paper = matches[0]
        if (!paper) {
          const payload = {
            found: false,
            query: args.query,
            candidates: [...graph.papers.values()].slice(0, 5).map((item) => item.title),
          }
          return { ...payload, markdown: paperMarkdown(payload) }
        }
        const section = args.section ?? 'all'
        const payload = { found: true, query: args.query, paper }
        if (section === 'concepts' || section === 'all') {
          const conceptIds = [...(graph.cpByPaper.get(paper.id) ?? [])]
          payload.concepts = conceptIds
            .map((conceptId) => {
              const concept = graph.concepts.get(conceptId)
              return concept ? { id: concept.id, name: concept.name, record: graph.cpIndex.get(`${conceptId}_${paper.id}`) } : null
            })
            .filter(Boolean)
        }
        if (section === 'references' || section === 'all') payload.references = referencedPapers(graph, paper.id)
        if (section === 'citedBy' || section === 'all') payload.citedBy = citingPapers(graph, paper.id)
        return { ...payload, markdown: paperMarkdown(payload) }
      },
    })

  register({
      name: 'papergraph_path',
      description:
        'Finds the shortest evidence-bearing path between two papers and/or concepts (concept ↔ paper ↔ citation), so a reader can see which papers to follow to reach a related concept.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Concept name or paper title/id to start from.' },
          to: { type: 'string', description: 'Concept name or paper title/id to reach.' },
          maxHops: { type: 'number', description: 'Maximum hops (default 4, max 6).' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      timeoutMs: 120000,
      async execute(args) {
        const maxHops = Math.min(6, Math.max(1, args.maxHops ?? 4))
        const { graph } = await openGraph()
        const fromConcept = findConcept(graph, args.from).concept
        const toConcept = findConcept(graph, args.to).concept
        const fromPaper = fromConcept ? null : findPapers(graph, args.from)[0]
        const toPaper = toConcept ? null : findPapers(graph, args.to)[0]
        const from = fromConcept ? { kind: 'concept', id: fromConcept.id } : fromPaper ? { kind: 'paper', id: fromPaper.id } : null
        const to = toConcept ? { kind: 'concept', id: toConcept.id } : toPaper ? { kind: 'paper', id: toPaper.id } : null
        if (!from || !to) {
          const payload = {
            found: false,
            fromLabel: args.from,
            toLabel: args.to,
            maxHops,
            hint:
              (!from ? `图里没有「${args.from}」。` : '') +
              (!to ? `图里没有「${args.to}」。` : '') +
              ' 先用 papergraph_concept 或 papergraph_paper 确认名字，必要时用 papergraph_index 补充语料。',
          }
          return { ...payload, markdown: pathMarkdown(payload) }
        }
        const fromNode = from.kind === 'concept' ? { id: from.id } : { id: from.id }
        const toNode = to.kind === 'concept' ? { id: to.id } : { id: to.id }
        const result = pathBetween(graph, fromNode, toNode, maxHops)
        const label = (node) =>
          node.kind === 'concept' ? `概念「${graph.concepts.get(node.id)?.name ?? node.id}」` : `《${graph.papers.get(node.id)?.title ?? node.id}》`
        const payload = {
          found: Array.isArray(result.path),
          fromLabel: label(from),
          toLabel: label(to),
          maxHops,
          hops: result.path?.length ?? 0,
          explored: result.explored,
          path: result.path ?? undefined,
        }
        if (!payload.found) payload.hint = '这两个节点可能不在同一连通分量里：试试更大的 maxHops，或先补充引用这些论文的语料。'
        return { ...payload, markdown: pathMarkdown(payload) }
      },
    })

  register({
      name: 'papergraph_export',
      description:
        'Exports the whole graph as one self-contained HTML file (cytoscape inlined, no network) that can be opened offline for exploration, filtering, and detail reading.',
      parameters: {
        type: 'object',
        properties: {
          outputPath: { type: 'string', description: 'Destination .html path (default <workspace>/paper-graph/paper-graph.html).' },
          yearFrom: { type: 'number', description: 'Drop papers published before this year.' },
          minDegree: { type: 'number', description: 'Drop nodes below this degree.' },
          focusConcept: { type: 'string', description: 'Keep only nodes within 2 hops of this concept.' },
          maxNodes: { type: 'number', description: 'Node cap (default from settings, max 6000).' },
        },
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      timeoutMs: 120000,
      async execute(args) {
        const { graph, snapshot } = await openGraph()
        const maxNodes = Math.min(6000, Math.max(50, args.maxNodes ?? config.export.maxNodes))
        const warnings = []
        const stats = graphStats(graph)

        let keep = new Set([...graph.papers.keys(), ...graph.concepts.keys()])
        if (args.yearFrom != null) {
          for (const paper of graph.papers.values()) {
            if ((paper.year ?? 0) > 0 && (paper.year ?? 0) < args.yearFrom) keep.delete(paper.id)
          }
        }
        if (args.minDegree != null) {
          for (const paper of graph.papers.values()) {
            const degree = (paper.concepts?.length ?? 0) + (paper.cites?.length ?? 0)
            if (degree < args.minDegree) keep.delete(paper.id)
          }
          for (const concept of graph.concepts.values()) {
            if ((concept.degree ?? 0) < args.minDegree) keep.delete(concept.id)
          }
        }
        if (args.focusConcept) {
          const { concept } = findConcept(graph, args.focusConcept)
          if (!concept) throw new Error(`图上没有「${args.focusConcept}」这个概念，无法按焦点导出`)
          const focus = new Set([concept.id])
          let frontier = [concept.id]
          for (let hop = 0; hop < 2; hop += 1) {
            const next = []
            for (const conceptId of frontier) {
              for (const paperId of graph.cpByConcept.get(conceptId) ?? []) {
                if (!focus.has(paperId)) {
                  focus.add(paperId)
                  next.push(paperId)
                }
              }
              for (const entry of graph.conceptAdj.get(conceptId) ?? []) {
                if (!focus.has(entry.conceptId)) {
                  focus.add(entry.conceptId)
                  next.push(entry.conceptId)
                }
              }
            }
            frontier = next
          }
          for (const id of [...keep]) if (!focus.has(id)) keep.delete(id)
        }

        const nodes = []
        for (const paper of graph.papers.values()) if (keep.has(paper.id)) nodes.push(paperNode(paper))
        for (const concept of graph.concepts.values()) if (keep.has(concept.id)) nodes.push(conceptNode(concept))
        if (nodes.length > maxNodes) {
          const ranked = [...nodes].sort((left, right) => (right.degree ?? 0) - (left.degree ?? 0))
          nodes.length = 0
          nodes.push(...ranked.slice(0, maxNodes))
          warnings.push(`节点超过 ${maxNodes}，已按度数裁剪`)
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
            evidence: edge.rationale,
          })
        }

        const details = {}
        for (const node of nodes) {
          if (node.kind === 'paper') {
            const paper = graph.papers.get(node.id)
            if (!paper) continue
            details[node.id] = {
              kind: 'paper',
              title: paper.title,
              authors: paper.authors,
              year: paper.year,
              venue: paper.venue,
              doi: paper.doi,
              arxivId: paper.arxivId,
              abstract: paper.abstract,
              pdfPath: paper.pdfPath,
              status: paper.status,
              concepts: (graph.cpByPaper.get(paper.id) ? [...graph.cpByPaper.get(paper.id)] : [])
                .map((conceptId) => {
                  const concept = graph.concepts.get(conceptId)
                  const record = graph.cpIndex.get(`${conceptId}_${paper.id}`)
                  return concept ? { id: concept.id, name: concept.name, role: record?.role ?? 'uses' } : null
                })
                .filter(Boolean),
              refs: [...(graph.citationOut.get(paper.id) ?? [])],
              cites: [...(graph.citationIn.get(paper.id) ?? [])],
            }
          } else {
            const concept = graph.concepts.get(node.id)
            if (!concept) continue
            details[node.id] = {
              kind: 'concept',
              name: concept.name,
              aliases: concept.aliases,
              degree: concept.degree,
              firstSeenYear: concept.firstSeenYear,
              papers: conceptPapersOf(graph, concept.id).map(({ paper, record }) => ({
                paperId: paper.id,
                title: paper.title,
                year: paper.year,
                role: record.role,
                quote: record.quote,
                section: record.section,
                page: record.page,
              })),
              related: relatedConcepts(graph, concept.id).map((item) => ({
                conceptId: item.concept.id,
                name: item.concept.name,
                type: item.type,
                rationale: item.edge.rationale,
                evidencePaperIds: item.edge.evidencePaperIds,
              })),
            }
          }
        }

        const outputPath = resolvePath(
          args.outputPath ?? (config.export.defaultPath || `${process.cwd()}/paper-graph/paper-graph.html`),
        )
        const html = renderHtml({
          nodes,
          edges,
          details,
          meta: {
            generatedAt: new Date().toISOString(),
            papers: stats.papers,
            concepts: stats.concepts,
            citationEdges: stats.citationEdges,
            conceptEdges: stats.conceptEdges,
            focusConcept: args.focusConcept ?? null,
            corpus: config.indexPaths.join(', '),
          },
          cytoscapeSource: await loadCytoscapeSource(),
        })
        const { mkdir, writeFile } = await import('node:fs/promises')
        const { dirname } = await import('node:path')
        await mkdir(dirname(outputPath), { recursive: true })
        await writeFile(outputPath, html, 'utf8')
        const payload = {
          outputPath,
          nodes: nodes.length,
          paperNodes: nodes.filter((node) => node.kind === 'paper').length,
          conceptNodes: nodes.filter((node) => node.kind === 'concept').length,
          edges: edges.length,
          bytes: Buffer.byteLength(html, 'utf8'),
          warnings,
        }
        return { ...payload, markdown: exportMarkdown(payload) }
      },
    })

  register({
      name: 'papergraph_reset',
      description: 'Deletes every paper, concept, edge and statistic from the paper-graph storage. Requires confirm: true.',
      parameters: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', description: 'Must be true; anything else aborts.' },
        },
        required: ['confirm'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value) => [{ type: 'text', text: value.markdown }],
      },
      isConcurrencySafe: () => false,
      timeoutMs: 120000,
      async execute(args) {
        if (args.confirm !== true) throw new Error('需要 confirm: true 才会清空图谱')
        const store = await runtime.store()
        const before = await store.snapshot()
        const counts = {
          papers: before.papers.length,
          concepts: before.concepts.length,
          citationEdges: before.citationEdges.length,
          conceptEdges: before.conceptEdges.length,
        }
        await store.reset()
        return {
          cleared: true,
          counts,
          markdown: `已清空图谱：论文 ${counts.papers} 篇、概念 ${counts.concepts} 个、引文边 ${counts.citationEdges} 条、概念边 ${counts.conceptEdges} 条。`,
        }
      },
    })

  return disposers
}
