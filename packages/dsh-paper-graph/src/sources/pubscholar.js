/**
 * PubScholar (中国科技资源 PubScholar · pubscholar.cn) — search + full text.
 *
 * The site has no public API and its search endpoint is guarded by a browser
 * check that a plain HTTP client cannot pass (see `src/browser.js`). So search
 * runs through the shared headless tab, while the PDFs themselves are served
 * from a separate CDN that accepts ordinary HTTP requests — that is why
 * `providesPdf` is true even though searching needs a browser.
 *
 * Result items keep the site's own id in `sourceKey`, its hosted PDF (if any)
 * in `pdfUrl`, and its journal/publisher page in `pageUrl`.
 */
import { SourceError, SOURCE_ERRORS } from './http.js'
import { pickPdfUrl } from '../browser.js'

const ENDPOINT = '/hky/open/resources/api/v1/articles'
const DETAIL_BASE = 'https://pubscholar.cn/'

const ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
}

/**
 * The site highlights query words by wrapping them in `<span class="Highlight">`
 * inside `title`/`abstracts`, so every human-facing string goes through here.
 */
export function cleanText(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/&[a-z#0-9]+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? entity)
    .replace(/\s+/g, ' ')
    .trim()
}

function authorNames(item) {
  // The site fills `author` with plain names and `authors` with per-author
  // affiliation objects that carry no name at all.
  const raw = Array.isArray(item?.author) && item.author.length > 0 ? item.author : Array.isArray(item?.authors) ? item.authors : []
  const names = []
  for (const entry of raw) {
    const name = typeof entry === 'string' ? entry : typeof entry?.name === 'string' ? entry.name : typeof entry?.full_name === 'string' ? entry.full_name : ''
    const cleaned = cleanText(name)
    if (cleaned !== '' && !names.includes(cleaned)) names.push(cleaned)
  }
  return names.slice(0, 30)
}

/** First external page worth linking: the journal/publisher landing page. */
function pageUrlOf(item) {
  for (const link of Array.isArray(item?.links) ? item.links : []) {
    const url = typeof link === 'string' ? link : link?.url
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url
  }
  return typeof item?.id === 'string' && item.id !== '' ? `${DETAIL_BASE}#/detail?id=${encodeURIComponent(item.id)}` : ''
}

/** One raw PubScholar record → the shape every adapter in this hub returns. */
export function toResult(item, rank = 0) {
  const title = cleanText(item?.title)
  if (title === '') return null
  const year = Number(item?.year)
  return {
    id: typeof item?.id === 'string' ? item.id : String(item?.id ?? ''),
    sourceKey: typeof item?.id === 'string' && item.id !== '' ? item.id : title,
    title,
    authors: authorNames(item),
    year: Number.isFinite(year) && year >= 1400 && year <= 2200 ? Math.trunc(year) : null,
    venue: cleanText(item?.source ?? item?.journal ?? '') || null,
    doi: cleanText(item?.doi ?? '') || null,
    arxivId: null,
    abstract: cleanText(item?.abstracts ?? '') || null,
    pageUrl: pageUrlOf(item),
    pdfUrl: pickPdfUrl(item),
    rank,
  }
}

/** Turns the site's `{"error":true,...}` envelopes into the hub's error codes. */
function throwForBody(status, text) {
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }
  const cause = typeof payload?.error_message === 'string' ? payload.error_message : typeof payload?.cause === 'string' ? payload.cause : ''
  if (status === 200 && payload && payload.error !== true) return null
  if (/频率|frequen|too many/i.test(cause)) {
    throw new SourceError(SOURCE_ERRORS.RATE_LIMITED, 'PubScholar 提示访问太频繁，请稍后再搜（已自动降速）', {
      sourceId: 'pubscholar',
      status,
    })
  }
  if (/第三方应用|权限|permission|forbid/i.test(cause) || status === 403) {
    throw new SourceError(
      SOURCE_ERRORS.UPSTREAM,
      'PubScholar 拒绝了这次请求：请先在本机浏览器里正常打开一次 pubscholar.cn，确认能搜到结果再重试',
      { sourceId: 'pubscholar', status },
    )
  }
  throw new SourceError(SOURCE_ERRORS.UPSTREAM, `PubScholar 返回异常${cause ? `：${cause}` : `（HTTP ${status}）`}`, {
    sourceId: 'pubscholar',
    status,
  })
}

/**
 * The site does not take a plain query string: it sends a Solr-ish `strategy`
 * (already URL-encoded) and `extendParams.strategyType`. Splitting the user's
 * words into `TS=<word>` terms joined by AND is what its own search box does,
 * and a request without this shape is answered with `A0500`.
 */
export function buildStrategy(text) {
  const terms = String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .map((term) => `TS=${term}`)
  if (terms.length === 0) return ''
  return encodeURIComponent(terms.join(' AND '))
}

export const pubscholar = {
  id: 'pubscholar',
  name: { zh: '中国科技资源 PubScholar', en: 'PubScholar' },
  description: {
    zh: '中科院 PubScholar 公益学术平台：中文期刊论文与部分学位论文，很多可以直接下载全文',
    en: 'CAS PubScholar: Chinese journal articles, many with a directly downloadable PDF',
  },
  homepage: 'https://pubscholar.cn/',
  providesPdf: true,
  /** Search runs through a local headless browser tab (anti-bot gate). */
  requiresBrowser: true,
  /** The site's own search endpoint caps one page at 20 records. */
  maxPageSize: 20,
  limits: { minIntervalMs: 5000, timeoutMs: 60000 },
  credentialFields: [],

  async search(query, io) {
    const browser = io?.browser
    if (!browser) {
      throw new SourceError(SOURCE_ERRORS.UPSTREAM, '这个站点需要本机浏览器桥，但插件没有拿到浏览器服务', {
        sourceId: 'pubscholar',
      })
    }
    const limit = Math.min(20, Math.max(1, Number(query?.limit) || 10))
    const page = Math.min(20, Math.max(1, Math.trunc(Number(query?.page) || 1)))
    const text = String(query?.text ?? '').trim()
    const strategy = buildStrategy(text)
    if (strategy === '') {
      throw new SourceError(SOURCE_ERRORS.BAD_QUERY, '请先输入要搜索的关键词', { sourceId: 'pubscholar' })
    }
    const finger = typeof browser.fingerprint === 'function' ? await browser.fingerprint() : ''
    const body = {
      page,
      size: limit,
      order_field: 'default',
      order_direction: 'desc',
      user_id: finger,
      lang: 'zh',
      strategy,
      extendParams: { strategyType: 'professional' },
    }
    const response = await browser.requestText({ path: ENDPOINT, method: 'POST', body })
    if (response.status === 0) throw new SourceError(SOURCE_ERRORS.UPSTREAM, 'PubScholar 没有响应', { sourceId: 'pubscholar' })
    throwForBody(response.status, response.text)
    let payload = null
    try {
      payload = JSON.parse(response.text)
    } catch {
      throw new SourceError(SOURCE_ERRORS.PARSE, 'PubScholar 返回的内容不是 JSON', { sourceId: 'pubscholar', status: response.status })
    }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.content)) {
      throw new SourceError(SOURCE_ERRORS.PARSE, 'PubScholar 返回的结果结构变了', { sourceId: 'pubscholar', status: response.status })
    }
    const results = []
    for (const [index, item] of payload.content.entries()) {
      const mapped = toResult(item, index)
      if (mapped) results.push(mapped)
      if (results.length >= limit) break
    }
    return results
  },
}
