/**
 * Shared HTTP layer for the external paper sites.
 *
 * Three rules drive this file:
 *  1. Be polite. arXiv asks for at most one request every three seconds, and the
 *     other APIs have their own expectations. Every request goes through a
 *     per-site queue that spaces calls out, so a user clicking "search" twice
 *     cannot accidentally hammer a site.
 *  2. Never hang the panel. Every request has a timeout and a bounded retry
 *     count; a failing site turns into a typed error, not a stuck fetch.
 *  3. Stay cheap on the network. Identical searches within a few minutes are
 *     served from memory.
 *
 * `fetchImpl`, `sleep` and `now` are injectable so the tests can drive a fake
 * clock and fixture responses without touching the network.
 */

export const USER_AGENT = 'dsh-paper-graph/0.1 (+https://github.com/0sleepingdragon0/dsh-paper-graph)'

/** Error codes shared by every adapter; routes translate them to HTTP statuses. */
export const SOURCE_ERRORS = Object.freeze({
  BAD_QUERY: 'BAD_QUERY',
  NOT_ENABLED: 'NOT_ENABLED',
  RATE_LIMITED: 'RATE_LIMITED',
  UPSTREAM: 'UPSTREAM',
  PARSE: 'PARSE',
  NO_PDF: 'NO_PDF',
})

export class SourceError extends Error {
  constructor(code, message, { sourceId = null, status = null, cause = null } = {}) {
    super(message)
    this.name = 'SourceError'
    this.code = code
    this.sourceId = sourceId
    this.status = status
    this.cause = cause
  }
}

const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Honours `Retry-After` when a site sends one, otherwise waits a short beat. */
function retryAfterMs(response) {
  const header = response.headers?.get?.('retry-after')
  if (!header) return 3000
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(15000, seconds * 1000)
  const date = Date.parse(header)
  if (Number.isFinite(date)) return Math.min(15000, Math.max(0, date - Date.now()))
  return 3000
}

export function createHttp({
  fetchImpl = (...args) => globalThis.fetch(...args),
  userAgent = USER_AGENT,
  sleep = sleepReal,
  now = () => Date.now(),
  logger = null,
} = {}) {
  /** @type {Map<string, { at: number, value: unknown }>} */
  const cache = new Map()
  /** @type {Map<string, { chain: Promise<void>, nextAllowedAt: number }>} */
  const queues = new Map()

  function queueFor(sourceId) {
    let queue = queues.get(sourceId)
    if (!queue) {
      queue = { chain: Promise.resolve(), nextAllowedAt: 0 }
      queues.set(sourceId, queue)
    }
    return queue
  }

  /** Serialises calls per site and keeps `minIntervalMs` between them. */
  function schedule(sourceId, minIntervalMs) {
    const queue = queueFor(sourceId)
    const run = async () => {
      const wait = Math.max(0, queue.nextAllowedAt - now())
      if (wait > 0) await sleep(wait)
      queue.nextAllowedAt = now() + Math.max(0, minIntervalMs)
    }
    const result = queue.chain.then(run)
    // Keep the chain alive even when a request rejects.
    queue.chain = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  function readCache(key, ttlMs) {
    if (!key || ttlMs <= 0) return undefined
    const hit = cache.get(key)
    if (!hit) return undefined
    if (now() - hit.at > ttlMs) {
      cache.delete(key)
      return undefined
    }
    return hit.value
  }

  function writeCache(key, value) {
    if (!key) return
    cache.set(key, { at: now(), value })
    // Bound the cache; these are search result pages, not documents.
    if (cache.size > 100) cache.delete(cache.keys().next().value)
  }

  async function requestOnce({ sourceId, url, headers, timeoutMs, signal }) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
    const relay = () => controller.abort(signal?.reason)
    if (signal) {
      if (signal.aborted) relay()
      else signal.addEventListener('abort', relay, { once: true })
    }
    try {
      const response = await fetchImpl(url, {
        headers: { 'user-agent': userAgent, accept: '*/*', ...headers },
        signal: controller.signal,
      })
      if (response.status === 429) {
        // Sites rate-limit by IP over a short window; a single polite retry after
        // their advertised delay usually clears it, and hammering is what makes
        // it worse. The caller decides whether to try again.
        throw new SourceError(SOURCE_ERRORS.RATE_LIMITED, '站点限流（HTTP 429），稍后再试', {
          sourceId,
          status: 429,
          retryAfterMs: retryAfterMs(response),
        })
      }
      if (!response.ok) {
        throw new SourceError(SOURCE_ERRORS.UPSTREAM, `站点返回 HTTP ${response.status}`, {
          sourceId,
          status: response.status,
        })
      }
      return response
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener?.('abort', relay)
    }
  }

  /**
   * Fetches one URL through the site queue, retrying transient failures.
   * @returns {Promise<Response>}
   */
  async function fetchText({ sourceId, url, headers, minIntervalMs = 1000, timeoutMs = 30000, retries = 2, signal, cacheKey = null, cacheTtlMs = 300000 }) {
    const cached = readCache(cacheKey, cacheTtlMs)
    if (cached !== undefined) return cached

    let attempt = 0
    let lastError = null
    let rateLimited = 0
    while (attempt <= retries) {
      attempt += 1
      await schedule(sourceId, minIntervalMs)
      try {
        const response = await requestOnce({ sourceId, url, headers, timeoutMs, signal })
        const text = await response.text()
        writeCache(cacheKey, text)
        return text
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) {
          throw new SourceError(SOURCE_ERRORS.UPSTREAM, '请求被取消', { sourceId, cause: error })
        }
        if (error instanceof SourceError && error.code === SOURCE_ERRORS.RATE_LIMITED) {
          // Exactly one polite retry after the site's own delay; a second 429
          // means the window is longer than we are willing to block the panel.
          lastError = error
          rateLimited += 1
          if (rateLimited > 1 || attempt > retries) break
          await sleep(error.retryAfterMs ?? 3000)
          continue
        }
        lastError = error
        if (attempt > retries) break
        // Exponential-ish backoff: 1.5 s, then 4 s. A 4xx other than 429 means
        // the request itself is wrong, so retrying cannot help.
        if (error instanceof SourceError && typeof error.status === 'number' && error.status < 500) break
        await sleep(attempt === 1 ? 1500 : 4000)
      }
    }
    if (lastError instanceof SourceError) throw lastError
    logger?.warn?.(`paper-graph: ${sourceId} request failed: ${String(lastError?.message ?? lastError)}`)
    throw new SourceError(SOURCE_ERRORS.UPSTREAM, `无法连接 ${sourceId}：${String(lastError?.message ?? lastError)}`, {
      sourceId,
      cause: lastError,
    })
  }

  /** Fetches one URL and parses the body as JSON. */
  async function fetchJson(options) {
    const text = await fetchText(options)
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new SourceError(SOURCE_ERRORS.PARSE, `${options.sourceId} 返回的内容不是 JSON`, {
        sourceId: options.sourceId,
        cause: error,
      })
    }
  }

  /** Downloads raw bytes (PDF) with the same queueing rules, without a body cache. */
  async function fetchBinary({ sourceId, url, headers, minIntervalMs = 1000, timeoutMs = 60000, retries = 1, signal }) {
    await schedule(sourceId, minIntervalMs)
    let attempt = 0
    let lastError = null
    while (attempt <= retries) {
      attempt += 1
      try {
        const response = await requestOnce({ sourceId, url, headers, timeoutMs, signal })
        const buffer = new Uint8Array(await response.arrayBuffer())
        return { bytes: buffer, contentType: response.headers.get('content-type') ?? '' }
      } catch (error) {
        lastError = error
        if (error instanceof SourceError && (error.code === SOURCE_ERRORS.RATE_LIMITED || error.status < 500)) break
        if (attempt > retries) break
        await sleep(1500)
      }
    }
    if (lastError instanceof SourceError) throw lastError
    throw new SourceError(SOURCE_ERRORS.UPSTREAM, `下载失败：${String(lastError?.message ?? lastError)}`, {
      sourceId,
      cause: lastError,
    })
  }

  return { fetchText, fetchJson, fetchBinary, _cache: cache }
}

/** Normalises a raw query string: trims, rejects empties and absurd lengths. */
export function normaliseQuery(text, limit, { maxLimit = 50, defaultLimit = 20, page = 1, maxPage = 20 } = {}) {
  const value = String(text ?? '').trim()
  if (value === '') {
    throw new SourceError(SOURCE_ERRORS.BAD_QUERY, '请先输入要搜索的关键词、DOI 或 arXiv ID')
  }
  if (value.length > 200) {
    throw new SourceError(SOURCE_ERRORS.BAD_QUERY, '搜索词太长（上限 200 字符）')
  }
  const requested = Number(limit)
  const size = Number.isFinite(requested) && requested > 0 ? Math.min(maxLimit, Math.trunc(requested)) : defaultLimit
  const requestedPage = Number(page)
  const index = Number.isFinite(requestedPage) && requestedPage > 0 ? Math.min(maxPage, Math.trunc(requestedPage)) : 1
  return { text: value, limit: size, page: index }
}
