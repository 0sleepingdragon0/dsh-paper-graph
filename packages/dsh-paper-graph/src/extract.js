import { canonicalConceptName, conceptIdFor } from './ids.js'
import { generate, parseJsonLoose } from './llm.js'
import { collapseWhitespace, looseKey, similarity, truncate } from './text.js'

const SYSTEM_PROMPT = `You extract the concept glossary of one academic paper.

Return ONE JSON object and nothing else:
{
  "concepts": [
    { "name": "concept name as written in the paper", "aliases": ["optional alternates"], "role": "defines|uses|extends|criticizes", "quote": "verbatim sentence from the paper", "section": "section heading", "page": 1 }
  ],
  "relations": [
    { "a": "concept name", "b": "another concept name from this list", "type": "related|prerequisite|extends|contrasts", "rationale": "one short sentence grounded in the paper" }
  ]
}

Rules:
- 15 to 30 concepts. Prefer named techniques, architectures, objectives, datasets, and metrics over generic words.
- "role" is defines when the paper introduces or coins the concept, extends when it improves an existing one, criticizes when it argues against it, uses otherwise.
- "quote" MUST be copied verbatim from the provided text (same wording, same word order, at most 200 characters) and MUST contain the concept name or its abbreviation. Never paraphrase and never invent a quote.
- "section" is the heading the quote appears under; "page" is the 1-based page number when known, otherwise null.
- relations must connect two concepts from your own list; omit rather than guess.
- Write the JSON in the same language as the concept names. Never include text outside the JSON object.`

const SKIP_SECTION = /(references|bibliography|acknowledg|appendix)/i
const KEEP_SECTION = /(abstract|introduction|related work|background|method|approach|model|experiment|result|analysis|discussion|conclusion)/i

/** Cheap character budget guard: ~4 characters per token. */
function budgetChars(config) {
  return Math.max(20000, config.llm.maxInputTokensPerPaper * 4)
}

/** Collect pages, dropping reference-heavy tail pages, until the budget is spent. */
function selectPages(pages, maxChars) {
  const kept = []
  let total = 0
  for (const page of pages) {
    const text = page.text ?? ''
    if (SKIP_SECTION.test(text.slice(0, 200))) continue
    if (total + text.length > maxChars) {
      kept.push({ index: page.index, text: text.slice(0, Math.max(0, maxChars - total)) })
      break
    }
    kept.push({ index: page.index, text })
    total += text.length
  }
  return kept
}

function renderPages(pages) {
  return pages.map((page) => `--- page ${page.index} ---\n${page.text}`).join('\n')
}

function sectionAt(text, offset) {
  const before = text.slice(Math.max(0, offset - 4000), offset)
  const lines = before.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (line.length === 0 || line.length > 90) continue
    if (/^\d+(?:\.\d+)*\.?\s+[A-Z]/.test(line) || (/^[A-Z][A-Za-z -]{2,60}$/.test(line) && KEEP_SECTION.test(line))) {
      return truncate(line, 120)
    }
  }
  return null
}

/**
 * Locate a quote inside the extracted text. Returns the page and section when the
 * quote can be found; `null` when the model paraphrased it.
 */
export function verifyQuote(quote, pages) {
  const needle = looseKey(quote)
  if (needle.length < 12) return null
  for (const page of pages) {
    const haystack = looseKey(page.text ?? '')
    if (haystack.includes(needle)) {
      const rawIndex = (page.text ?? '').toLowerCase().indexOf(quote.toLowerCase().slice(0, 24))
      return {
        quote: collapseWhitespace(quote).slice(0, 400),
        page: page.index,
        section: rawIndex >= 0 ? sectionAt(page.text ?? '', rawIndex) : null,
      }
    }
  }
  return null
}

const BAD_NAME = /^(?:the|a|an|this|these|those|figure|table|eq\.?|equation|section|appendix|paper|work|approach|method|result)s?$/i

function cleanName(input) {
  if (typeof input !== 'string') return ''
  const name = input.replace(/^[\s"'`([{]+|[\s"'`)\]}.,;:]+$/g, '').replace(/\s+/g, ' ').trim()
  if (name.length < 2 || name.length > 80) return ''
  if (BAD_NAME.test(name)) return ''
  if (!/[a-zA-Z\u4e00-\u9fa5]/.test(name)) return ''
  return name
}

/**
 * Turn a model payload into graph records, discarding anything whose evidence
 * cannot be located verbatim in the paper text.
 */
export function normaliseExtraction(payload, pages, { limitMax = 30 } = {}) {
  const concepts = []
  const discarded = []
  const seen = new Set()
  const raw = Array.isArray(payload?.concepts) ? payload.concepts : []
  for (const item of raw) {
    if (concepts.length >= limitMax) break
    const name = cleanName(item?.name)
    if (!name) {
      discarded.push({ name: String(item?.name ?? ''), reason: 'invalid-name' })
      continue
    }
    const canonical = canonicalConceptName(name)
    if (!canonical || seen.has(canonical)) continue
    const quote = typeof item?.quote === 'string' ? item.quote : ''
    const evidence = quote === '' ? null : verifyQuote(quote, pages)
    if (!evidence) {
      discarded.push({ name, reason: 'no-verbatim-quote' })
      continue
    }
    const role = ['defines', 'uses', 'extends', 'criticizes'].includes(item?.role) ? item.role : 'uses'
    const aliases = Array.isArray(item?.aliases)
      ? item.aliases
          // 单字母缩写（如 "d"）会把「查 diffusion model」错接到「discriminative model d」上
          .filter((alias) => typeof alias === 'string' && alias.trim().length >= 3 && alias.length <= 60)
          .slice(0, 8)
      : []
    seen.add(canonical)
    concepts.push({
      name,
      canonical,
      aliases,
      role,
      quote: evidence.quote,
      section: typeof item?.section === 'string' && item.section.trim() !== '' ? truncate(item.section.trim(), 120) : evidence.section,
      page: Number.isFinite(item?.page) ? Math.max(1, Math.trunc(item.page)) : evidence.page,
    })
  }

  const byCanonical = new Map(concepts.map((concept) => [concept.canonical, concept]))
  const relations = []
  const rawRelations = Array.isArray(payload?.relations) ? payload.relations : []
  for (const item of rawRelations.slice(0, 120)) {
    const a = byCanonical.get(canonicalConceptName(String(item?.a ?? '')))
    const b = byCanonical.get(canonicalConceptName(String(item?.b ?? '')))
    if (!a || !b || a.canonical === b.canonical) continue
    const type = ['related', 'prerequisite', 'extends', 'contrasts'].includes(item?.type) ? item.type : 'related'
    relations.push({
      a: a.canonical,
      b: b.canonical,
      type,
      rationale: typeof item?.rationale === 'string' ? truncate(item.rationale.trim(), 400) : null,
    })
  }
  return { concepts, relations, discarded }
}

function paperContext(paper) {
  const lines = [`Title: ${paper.title}`]
  if (paper.authors?.length) lines.push(`Authors: ${paper.authors.slice(0, 12).join(', ')}`)
  if (paper.year) lines.push(`Year: ${paper.year}`)
  if (paper.venue) lines.push(`Venue: ${paper.venue}`)
  if (paper.arxivId) lines.push(`arXiv: ${paper.arxivId}`)
  if (paper.doi) lines.push(`DOI: ${paper.doi}`)
  if (paper.abstract) lines.push(`Abstract: ${truncate(paper.abstract, 1800)}`)
  return lines.join('\n')
}

/** One model call per paper: concepts plus intra-paper relations. */
export async function extractForPaper(ctx, config, paper, pages, { signal } = {}) {
  const selected = selectPages(pages, budgetChars(config))
  if (selected.length === 0) throw new Error('PDF 没有可抽取的正文页')
  const prompt = [
    paperContext(paper),
    '',
    'Paper text (verbatim, may be noisy):',
    renderPages(selected),
    '',
    `Return ${config.concepts.min} to ${config.concepts.max} concepts as JSON, following the schema and the quote rules.`,
  ].join('\n')
  const result = await generate(ctx, config, { system: SYSTEM_PROMPT, user: prompt, signal })
  const payload = parseJsonLoose(result.text)
  const normalised = normaliseExtraction(payload, selected.length > 0 ? pages : pages, { limitMax: config.concepts.max })
  const minimum = Math.min(4, config.concepts.min)
  if (normalised.concepts.length < minimum) {
    throw new Error(`模型只给出 ${normalised.concepts.length} 个带原文出处的概念（少于 ${minimum}），已跳过`)
  }
  return { ...normalised, usage: result.usage, provider: result.provider, model: result.model }
}

/**
 * Fold newly extracted concepts into the graph model, merging by canonical name,
 * alias, or trigram similarity above `matchThreshold`.
 */
export function mergeIntoGraph({ concepts, conceptPapers, conceptEdges: relations = [] }, extraction, paper, { matchThreshold }) {
  const conceptIndex = new Map(concepts.map((concept) => [concept.id, concept]))
  const byName = new Map()
  for (const concept of concepts) {
    byName.set(canonicalConceptName(concept.name), concept)
    for (const alias of concept.aliases ?? []) byName.set(canonicalConceptName(alias), concept)
  }

  const resolve = (canonical, aliases) => {
    if (byName.has(canonical)) return byName.get(canonical)
    let best = null
    let bestScore = 0
    for (const concept of concepts) {
      for (const candidate of [concept.name, ...(concept.aliases ?? [])]) {
        const score = similarity(canonical, canonicalConceptName(candidate))
        if (score > bestScore) {
          bestScore = score
          best = concept
        }
      }
    }
    if (best && bestScore >= matchThreshold) return best
    for (const alias of aliases) {
      const aliasCanonical = canonicalConceptName(alias)
      if (byName.has(aliasCanonical)) return byName.get(aliasCanonical)
    }
    return null
  }

  const touched = new Map()
  for (const item of extraction.concepts) {
    let concept = resolve(item.canonical, item.aliases)
    if (!concept) {
      const id = conceptIdFor(item.canonical)
      concept = conceptIndex.get(id)
    }
    if (!concept) {
      concept = {
        id: conceptIdFor(item.canonical),
        name: item.canonical,
        aliases: [],
        paperIds: [],
        definitions: [],
        firstSeenYear: null,
        degree: 0,
      }
      concepts.push(concept)
      conceptIndex.set(concept.id, concept)
      byName.set(item.canonical, concept)
    }
    for (const alias of item.aliases) {
      const aliasCanonical = canonicalConceptName(alias)
      if (aliasCanonical && aliasCanonical !== concept.name && !concept.aliases.includes(aliasCanonical)) {
        concept.aliases.push(aliasCanonical)
        byName.set(aliasCanonical, concept)
      }
    }
    if (!concept.paperIds.includes(paper.id)) concept.paperIds.push(paper.id)
    const definition = {
      paperId: paper.id,
      quote: item.quote,
      section: item.section ?? null,
      page: item.page ?? null,
      role: item.role,
    }
    const existing = concept.definitions.find((entry) => entry.paperId === paper.id)
    if (existing) Object.assign(existing, definition)
    else concept.definitions.push(definition)
    if (paper.year != null && (concept.firstSeenYear == null || paper.year < concept.firstSeenYear)) {
      concept.firstSeenYear = paper.year
    }
    const key = `${concept.id}_${paper.id}`
    let record = conceptPapers.find((entry) => `${entry.conceptId}_${entry.paperId}` === key)
    const role = item.role === 'defines' ? 'defines' : item.role
    if (!record) {
      record = {
        conceptId: concept.id,
        paperId: paper.id,
        role,
        weight: role === 'defines' ? 1 : role === 'extends' ? 0.8 : 0.6,
        quote: item.quote,
        section: item.section ?? null,
        page: item.page ?? null,
      }
      conceptPapers.push(record)
    } else {
      record.role = record.role === 'defines' ? 'defines' : role
      record.quote = item.quote
      record.section = item.section ?? record.section
      record.page = item.page ?? record.page
    }
    touched.set(concept.id, concept)
  }

  for (const relation of extraction.relations) {
    const left = resolve(relation.a, [])
    const right = resolve(relation.b, [])
    if (!left || !right || left.id === right.id) continue
    const [a, b] = [left.id, right.id].sort()
    let edge = relations.find((entry) => entry.a === a && entry.b === b && entry.type === relation.type)
    if (!edge) {
      edge = { a, b, type: relation.type, rationale: relation.rationale, evidencePaperIds: [] }
      relations.push(edge)
    } else if (relation.rationale && (!edge.rationale || edge.rationale.length < relation.rationale.length)) {
      edge.rationale = relation.rationale
    }
    if (!edge.evidencePaperIds.includes(paper.id)) edge.evidencePaperIds.push(paper.id)
  }

  for (const concept of touched.values()) {
    concept.degree = (concept.paperIds?.length ?? 0) + relations.filter((edge) => edge.a === concept.id || edge.b === concept.id).length
  }
  return { conceptsTouched: touched.size }
}
