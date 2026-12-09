/**
 * Semantic Scholar adapter — good relevance and `openAccessPdf` links, but the
 * keyless rate limit is tight, so it is registered disabled by default and the
 * user can switch it on (with or without an API key) from the panel.
 */
import { SourceError, SOURCE_ERRORS, normaliseQuery } from './http.js'
import { normalizeDoi } from '../ids.js'

const API = 'https://api.semanticscholar.org/graph/v1/paper/search'
const FIELDS = 'title,authors,year,venue,externalIds,openAccessPdf,abstract,url'

/** Maps one Semantic Scholar paper onto the shared SearchResult shape. */
export function mapPaper(paper) {
  const external = paper?.externalIds ?? {}
  const doi = normalizeDoi(external?.DOI ?? '') || null
  const arxivRaw = typeof external?.ArXiv === 'string' ? external.ArXiv.trim() : ''
  const authors = Array.isArray(paper?.authors)
    ? paper.authors.map((item) => item?.name).filter((name) => typeof name === 'string' && name.trim() !== '').slice(0, 30)
    : []
  return {
    sourceId: 'semanticscholar',
    sourceKey: String(paper?.paperId ?? doi ?? arxivRaw),
    title: String(paper?.title ?? '').trim() || '(untitled)',
    authors,
    year: Number.isFinite(paper?.year) ? paper.year : null,
    venue: paper?.venue ?? null,
    doi,
    arxivId: arxivRaw || null,
    abstract: typeof paper?.abstract === 'string' ? paper.abstract : null,
    pageUrl: String(paper?.url ?? (doi ? `https://doi.org/${doi}` : '')),
    pdfUrl: typeof paper?.openAccessPdf?.url === 'string' ? paper.openAccessPdf.url : null,
  }
}

export const semanticscholar = {
  id: 'semanticscholar',
  name: { zh: 'Semantic Scholar', en: 'Semantic Scholar' },
  description: {
    zh: '语义检索效果好，但免费额度很紧；填 API key 后可稳定使用。',
    en: 'Strong semantic search, but the keyless quota is tight; an API key makes it dependable.',
  },
  homepage: 'https://www.semanticscholar.org',
  providesPdf: false,
  limits: { minIntervalMs: 4000, timeoutMs: 30000 },
  credentialFields: [
    {
      key: 'apiKey',
      label: { zh: 'API Key（可选）', en: 'API key (optional)' },
      hint: {
        zh: '不填也能搜，但会被限流；key 存在 DSH 凭据记录里，界面只显示掩码。',
        en: 'Searching works without a key but is rate limited. The key lives in a DSH credential record and is only shown masked.',
      },
      secret: true,
      placeholder: '留空 = 不修改',
    },
  ],

  async search(query, io) {
    const { text, limit, page } = normaliseQuery(query.text, query.limit, { page: query.page })
    const key = String(io.credentials?.apiKey ?? '').trim()
    const offset = (page - 1) * limit
    const params = new URLSearchParams({ query: text, limit: String(limit), offset: String(offset), fields: FIELDS })
    const json = await io.http.fetchJson({
      sourceId: 'semanticscholar',
      url: `${API}?${params.toString()}`,
      headers: key ? { 'x-api-key': key } : {},
      minIntervalMs: key ? io.limits.minIntervalMs : Math.max(io.limits.minIntervalMs, 4000),
      timeoutMs: io.limits.timeoutMs,
      cacheKey: `semanticscholar:${text}:${limit}:${offset}`,
      cacheTtlMs: io.cacheTtlMs,
      signal: io.signal,
    })
    if (!Array.isArray(json?.data)) {
      throw new SourceError(SOURCE_ERRORS.PARSE, 'Semantic Scholar 返回的数据里没有 data 数组', {
        sourceId: 'semanticscholar',
      })
    }
    return json.data.map(mapPaper).slice(0, limit)
  },
}
