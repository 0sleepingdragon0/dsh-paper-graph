/**
 * arXiv adapter — the only site here that reliably hands out a PDF without any
 * account, which makes it the default path for "import with full text".
 *
 * The API is Atom XML, so this file carries a small, dependency-free parser
 * instead of pulling in an XML library (the bundle vendors its dependencies).
 */
import { SourceError, SOURCE_ERRORS, normaliseQuery } from './http.js'
import { normalizeArxiv } from '../ids.js'

const API = 'https://export.arxiv.org/api/query'

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** Decodes the handful of XML entities that show up in Atom feeds. */
export function decodeXml(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return ENTITIES[body] ?? match
  })
}

function tag(xml, name) {
  const match = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))
  return match ? decodeXml(match[1]).trim() : ''
}

function attr(attrs, name) {
  const match = attrs.match(new RegExp(`${name}="([^"]*)"`))
  return match ? decodeXml(match[1]) : ''
}

/** Collapses the newlines arXiv uses to hard-wrap titles and abstracts. */
const oneLine = (text) => text.replace(/\s+/g, ' ').trim()

/**
 * Parses an arXiv Atom feed into the shared SearchResult shape.
 * Exported for tests: the fixtures are raw feed snippets.
 */
export function parseArxivFeed(xml) {
  const entries = String(xml).match(/<entry>[\s\S]*?<\/entry>/g) ?? []
  return entries.map((entry) => {
    const idUrl = tag(entry, 'id')
    const arxivRaw = idUrl.match(/abs\/([^<]+)$/)?.[1] ?? ''
    const arxivId = normalizeArxiv(arxivRaw)
    const links = [...entry.matchAll(/<link\b([^>]*)\/?>/g)].map((match) => match[1])
    const pdfLink = links.find((attrs) => /title="pdf"/.test(attrs))
    const pdfUrl = pdfLink ? attr(pdfLink, 'href') : arxivRaw ? `https://arxiv.org/pdf/${arxivRaw}` : null
    const published = tag(entry, 'published')
    const year = published ? Number.parseInt(published.slice(0, 4), 10) : null
    const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g)].map((match) =>
      oneLine(decodeXml(match[1])),
    )
    const doi = tag(entry, 'arxiv:doi') || null
    const journal = tag(entry, 'arxiv:journal_ref') || null
    return {
      sourceId: 'arxiv',
      sourceKey: arxivId || arxivRaw,
      title: oneLine(tag(entry, 'title')) || '(untitled)',
      authors,
      year: Number.isFinite(year) ? year : null,
      venue: journal,
      doi,
      arxivId: arxivId || null,
      abstract: oneLine(tag(entry, 'summary')) || null,
      pageUrl: arxivRaw ? `https://arxiv.org/abs/${arxivRaw}` : idUrl || '',
      pdfUrl: pdfUrl || null,
    }
  })
}

export const arxiv = {
  id: 'arxiv',
  name: { zh: 'arXiv', en: 'arXiv' },
  description: {
    zh: '预印本首选，直接给 PDF。官方建议每 3 秒最多 1 次请求。',
    en: 'Preprint server with open PDFs. arXiv asks for at most one request every 3 seconds.',
  },
  homepage: 'https://arxiv.org',
  providesPdf: true,
  limits: { minIntervalMs: 3000, timeoutMs: 30000 },
  credentialFields: [],

  /** arXiv accepts `id_list` for a bare identifier and `search_query` otherwise. */
  async search(query, io) {
    const { text, limit, page } = normaliseQuery(query.text, query.limit, { page: query.page })
    const direct = normalizeArxiv(text)
    const start = (page - 1) * limit
    const url = direct
      ? `${API}?id_list=${encodeURIComponent(direct)}&max_results=${limit}`
      : `${API}?search_query=${encodeURIComponent(`all:"${text}"`)}&start=${start}&max_results=${limit}&sortBy=relevance`
    const xml = await io.http.fetchText({
      sourceId: 'arxiv',
      url,
      minIntervalMs: io.limits.minIntervalMs,
      timeoutMs: io.limits.timeoutMs,
      cacheKey: `arxiv:${text}:${limit}:${page}`,
      cacheTtlMs: io.cacheTtlMs,
      signal: io.signal,
    })
    if (!/<feed\b/.test(xml)) {
      throw new SourceError(SOURCE_ERRORS.PARSE, 'arXiv 返回的内容不是 Atom feed', { sourceId: 'arxiv' })
    }
    return parseArxivFeed(xml).slice(0, limit)
  },
}
