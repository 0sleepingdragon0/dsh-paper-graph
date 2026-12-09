/**
 * Crossref adapter — DOI authority. It rarely offers a PDF, so its job here is
 * metadata quality: exact title, venue, year, and the canonical DOI that makes
 * the resulting paper node match whatever the PDF parser later produces.
 */
import { SourceError, SOURCE_ERRORS, normaliseQuery } from './http.js'
import { normalizeDoi } from '../ids.js'

const API = 'https://api.crossref.org/works'

function authorName(item) {
  if (typeof item?.family === 'string' && item.family.trim() !== '') {
    return item.given ? `${item.given} ${item.family}` : item.family
  }
  if (typeof item?.name === 'string') return item.name
  return null
}

/** Maps one Crossref work onto the shared SearchResult shape. */
export function mapItem(item) {
  const titles = Array.isArray(item?.title) ? item.title : []
  const containers = Array.isArray(item?.['container-title']) ? item['container-title'] : []
  const parts = item?.issued?.['date-parts']?.[0] ?? item?.published?.['date-parts']?.[0] ?? []
  const year = Array.isArray(parts) && Number.isFinite(Number(parts[0])) ? Number(parts[0]) : null
  const doi = normalizeDoi(item?.DOI ?? '') || null
  const authors = Array.isArray(item?.author) ? item.author.map(authorName).filter(Boolean).slice(0, 30) : []
  const link = Array.isArray(item?.link) ? item.link.find((entry) => /pdf/i.test(entry?.['content-type'] ?? '')) : null
  const pdfUrl = link?.URL && /^https?:\/\//i.test(link.URL) ? link.URL : null
  return {
    sourceId: 'crossref',
    sourceKey: doi ?? String(item?.URL ?? ''),
    title: String(titles[0] ?? '').trim() || '(untitled)',
    authors,
    year,
    venue: containers[0] ?? null,
    doi,
    arxivId: null,
    abstract: typeof item?.abstract === 'string' ? item.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null,
    pageUrl: doi ? `https://doi.org/${doi}` : String(item?.URL ?? ''),
    pdfUrl,
  }
}

export const crossref = {
  id: 'crossref',
  name: { zh: 'Crossref', en: 'Crossref' },
  description: {
    zh: 'DOI 权威来源，主要用来补全标题/期刊/年份，通常不给 PDF。',
    en: 'The DOI authority: great for exact titles and venues, almost never offers a PDF.',
  },
  homepage: 'https://www.crossref.org',
  providesPdf: false,
  limits: { minIntervalMs: 1000, timeoutMs: 30000 },
  credentialFields: [
    {
      key: 'mailto',
      label: { zh: '联系邮箱（可选）', en: 'Contact email (optional)' },
      hint: { zh: '填了会进入 Crossref 的礼貌池，限速更宽松。', en: 'Included in the request to join their polite pool.' },
      secret: false,
      placeholder: 'you@example.com',
    },
  ],

  async search(query, io) {
    const { text, limit, page } = normaliseQuery(query.text, query.limit, { page: query.page })
    const offset = (page - 1) * limit
    const params = new URLSearchParams({ 'query.bibliographic': text, rows: String(limit), offset: String(offset) })
    const mailto = String(io.credentials?.mailto ?? '').trim()
    if (mailto) params.set('mailto', mailto)
    const json = await io.http.fetchJson({
      sourceId: 'crossref',
      url: `${API}?${params.toString()}`,
      minIntervalMs: io.limits.minIntervalMs,
      timeoutMs: io.limits.timeoutMs,
      cacheKey: `crossref:${text}:${limit}:${offset}:${mailto}`,
      cacheTtlMs: io.cacheTtlMs,
      signal: io.signal,
    })
    const items = json?.message?.items
    if (!Array.isArray(items)) {
      throw new SourceError(SOURCE_ERRORS.PARSE, 'Crossref 返回的数据里没有 message.items', { sourceId: 'crossref' })
    }
    return items.map(mapItem).slice(0, limit)
  },
}
