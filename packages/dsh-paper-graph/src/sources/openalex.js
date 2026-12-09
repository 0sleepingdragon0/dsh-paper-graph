/**
 * OpenAlex adapter — the widest net for "does this paper exist at all", and the
 * one that most often points at a legally downloadable PDF via `open_access`.
 *
 * OpenAlex is free and keyless; supplying `mailto` puts requests in their polite
 * pool, which is why that address is a config field rather than a secret.
 */
import { SourceError, SOURCE_ERRORS, normaliseQuery } from './http.js'
import { normalizeDoi } from '../ids.js'

const API = 'https://api.openalex.org/works'
const OPENALEX_ID = /openalex\.org\/(W\d+)/i

/** Rebuilds an abstract from OpenAlex's inverted index (word → positions). */
export function rebuildAbstract(inverted) {
  if (!inverted || typeof inverted !== 'object') return null
  /** @type {Array<[number, string]>} */
  const slots = []
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue
    for (const position of positions) {
      if (Number.isFinite(position)) slots.push([position, word])
    }
  }
  if (slots.length === 0) return null
  slots.sort((a, b) => a[0] - b[0])
  return slots
    .map(([, word]) => word)
    .join(' ')
    .slice(0, 6000)
}

/**
 * Picks a URL that is actually a PDF.
 *
 * `best_oa_location.pdf_url` is not guaranteed to be a PDF: for NeurIPS items it
 * is the abstract landing page (`…-Abstract.html`), and `oa_url` sometimes wraps
 * a `doi.org` redirect. Downloading those wastes a request and then fails the
 * `%PDF-` check, so the obvious non-PDF shapes are filtered out here and the
 * result is marked "no full text" instead.
 */
const NOT_PDF = /(\.html?$|\/abs\/|\/abstract\/|^https?:\/\/(dx\.)?doi\.org\/|\/doi\/)/i
const LOOKS_LIKE_PDF = /(\.pdf($|[?#])|\/pdf\/|\/pdfdownload\/|pdf-?url=)/i

export function pickPdf(work) {
  const candidates = [
    work?.best_oa_location?.pdf_url,
    work?.primary_location?.pdf_url,
    work?.open_access?.oa_url,
    ...(Array.isArray(work?.locations) ? work.locations.map((entry) => entry?.pdf_url) : []),
  ]
  const clean = candidates.filter((candidate) => typeof candidate === 'string' && /^https?:\/\//i.test(candidate))
  // Prefer explicit PDF links; only fall back to an unlabelled URL when nothing
  // in the record looks like a landing page.
  const explicit = clean.find((url) => LOOKS_LIKE_PDF.test(url) && !NOT_PDF.test(url))
  if (explicit) return explicit
  const fallback = clean.find((url) => !NOT_PDF.test(url))
  return fallback ?? null
}

/** Maps one OpenAlex work onto the shared SearchResult shape. */
export function mapWork(work) {
  const idMatch = String(work?.id ?? '').match(OPENALEX_ID)
  const doi = normalizeDoi(work?.doi ?? '') || null
  const authors = Array.isArray(work?.authorships)
    ? work.authorships
        .map((item) => item?.author?.display_name)
        .filter((name) => typeof name === 'string' && name.trim() !== '')
        .slice(0, 30)
    : []
  return {
    sourceId: 'openalex',
    sourceKey: idMatch ? idMatch[1] : doi ?? '',
    title: String(work?.display_name ?? work?.title ?? '').trim() || '(untitled)',
    authors,
    year: Number.isFinite(work?.publication_year) ? work.publication_year : null,
    venue: work?.primary_location?.source?.display_name ?? null,
    doi,
    arxivId: null,
    abstract: rebuildAbstract(work?.abstract_inverted_index),
    pageUrl: work?.doi ? `https://doi.org/${normalizeDoi(work.doi)}` : String(work?.id ?? ''),
    pdfUrl: pickPdf(work),
  }
}

export const openalex = {
  id: 'openalex',
  name: { zh: 'OpenAlex', en: 'OpenAlex' },
  description: {
    zh: '覆盖最广的免费学术索引（含开放获取链接），填一个邮箱可进入礼貌池。',
    en: 'Broadest free scholarly index with open-access links. Add an email to join their polite pool.',
  },
  homepage: 'https://openalex.org',
  providesPdf: false,
  limits: { minIntervalMs: 1000, timeoutMs: 30000 },
  credentialFields: [
    {
      key: 'mailto',
      label: { zh: '联系邮箱（可选）', en: 'Contact email (optional)' },
      hint: {
        zh: 'OpenAlex 的礼貌池要求带一个邮箱，留空也能用但限速更严。',
        en: 'OpenAlex’s polite pool expects an email; leaving it empty works but is rate limited harder.',
      },
      secret: false,
      placeholder: 'you@example.com',
    },
  ],

  async search(query, io) {
    const { text, limit, page } = normaliseQuery(query.text, query.limit, { page: query.page })
    const params = new URLSearchParams({ search: text, 'per-page': String(limit), page: String(page) })
    const mailto = String(io.credentials?.mailto ?? '').trim()
    if (mailto) params.set('mailto', mailto)
    const json = await io.http.fetchJson({
      sourceId: 'openalex',
      url: `${API}?${params.toString()}`,
      minIntervalMs: io.limits.minIntervalMs,
      timeoutMs: io.limits.timeoutMs,
      cacheKey: `openalex:${text}:${limit}:${page}:${mailto}`,
      cacheTtlMs: io.cacheTtlMs,
      signal: io.signal,
    })
    if (!Array.isArray(json?.results)) {
      throw new SourceError(SOURCE_ERRORS.PARSE, 'OpenAlex 返回的数据里没有 results 数组', { sourceId: 'openalex' })
    }
    return json.results.map(mapWork).slice(0, limit)
  },
}
