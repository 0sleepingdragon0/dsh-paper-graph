/**
 * Source registry: the single place that knows which sites exist, which are
 * switched on, and how to ask one of them a question.
 *
 * Adapters are plain objects (see `types` in the plan doc) rather than classes,
 * so adding a site is one file plus one line in `ADAPTERS`.
 */
import { createHttp, normaliseQuery, SourceError, SOURCE_ERRORS } from './http.js'
import { arxiv } from './arxiv.js'
import { openalex } from './openalex.js'
import { crossref } from './crossref.js'
import { semanticscholar } from './semanticscholar.js'
import { pubscholar } from './pubscholar.js'

export const ADAPTERS = [arxiv, openalex, crossref, semanticscholar, pubscholar]
export const DEFAULT_ENABLED = ['arxiv', 'openalex', 'crossref', 'pubscholar']

export const adapterById = (id) => ADAPTERS.find((adapter) => adapter.id === id) ?? null

/** Human-facing catalogue used by the panel's settings rail. */
export function catalogue() {
  return ADAPTERS.map((adapter) => ({
    id: adapter.id,
    name: adapter.name,
    description: adapter.description,
    homepage: adapter.homepage,
    providesPdf: adapter.providesPdf,
    requiresBrowser: adapter.requiresBrowser === true,
    limits: adapter.limits,
    credentialFields: adapter.credentialFields ?? [],
  }))
}

/**
 * Builds the source hub bound to one plugin instance.
 *
 * @param options.config resolved plugin config (carries `sources`)
 * @param options.readCredentials async () => record payload for `dsh-paper-graph/sources`
 * @param options.logger plugin logger
 * @param options.fetchImpl test hook
 */
export function createSourceHub({
  config,
  readCredentials,
  sourceSettings = null,
  browser = null,
  logger = null,
  fetchImpl = undefined,
  sleep = undefined,
  now = undefined,
}) {
  const http = createHttp({
    fetchImpl: fetchImpl ?? ((...args) => globalThis.fetch(...args)),
    logger,
    ...(sleep ? { sleep } : {}),
    ...(now ? { now } : {}),
  })

  const sources = config?.sources ?? {}
  const cacheTtlMs = Number.isFinite(sources.cacheTtlMs) ? sources.cacheTtlMs : 300000

  // Read the enabled set (and the default result size) from the live settings
  // facade when there is one: toggling a site in the panel must work without a
  // plugin reload.
  const enabledSet = () =>
    new Set(Array.isArray(sourceSettings?.enabledIds?.()) ? sourceSettings.enabledIds() : Array.isArray(sources.enabled) ? sources.enabled : DEFAULT_ENABLED)

  function defaultLimit() {
    const live = Number(sourceSettings?.limits?.()?.searchLimit)
    if (Number.isFinite(live) && live > 0) return live
    return Number.isFinite(sources.searchLimit) ? sources.searchLimit : 20
  }

  async function credentialPayload() {
    const raw = (await readCredentials?.()) ?? {}
    return raw && typeof raw === 'object' ? raw : {}
  }

  /**
   * Flattens the credential record into what one adapter asked for: the shared
   * `mailto`, plus every secret field declared by that adapter
   * (stored as `"<adapterId>.<fieldKey>"` so a single record holds them all).
   */
  function credentialsFor(adapter, raw) {
    const credentials = { mailto: typeof raw.mailto === 'string' ? raw.mailto : '' }
    const secrets = raw.secrets && typeof raw.secrets === 'object' ? raw.secrets : {}
    for (const field of adapter.credentialFields ?? []) {
      if (field.secret) credentials[field.key] = typeof secrets[`${adapter.id}.${field.key}`] === 'string' ? secrets[`${adapter.id}.${field.key}`] : ''
    }
    return credentials
  }

  function assertEnabled(id) {
    const adapter = adapterById(id)
    if (!adapter) throw new SourceError(SOURCE_ERRORS.BAD_QUERY, `未知站点：${id}`)
    if (!enabledSet().has(id)) throw new SourceError(SOURCE_ERRORS.NOT_ENABLED, `站点「${adapter.name.zh}」没有启用`, { sourceId: id })
    return adapter
  }

  /**
   * Searches one site.
   * @param {string} id adapter id
   * @param {{ text: string, limit?: number }} query
   */
  async function search(id, query) {
    const adapter = assertEnabled(id)
    const normalised = normaliseQuery(query?.text, query?.limit, {
      maxLimit: Number.isFinite(sources.searchLimitMax) ? sources.searchLimitMax : 50,
      defaultLimit: defaultLimit(),
      page: query?.page,
    })
    // A site may cap one page below the user's setting (PubScholar: 20); clamp
    // here so `query.limit` — which the panel uses as the page size and the
    // adapters use as the offset stride — always matches what a page returns.
    if (Number.isFinite(adapter.maxPageSize) && adapter.maxPageSize > 0) {
      normalised.limit = Math.min(normalised.limit, adapter.maxPageSize)
    }
    const credentials = await credentialPayload()
    const results = await adapter.search(normalised, {
      http,
      browser,
      limits: adapter.limits,
      cacheTtlMs,
      credentials: credentialsFor(adapter, credentials),
      signal: query?.signal,
    })
    return { sourceId: id, query: normalised, results }
  }

  /** Cheapest possible liveness check: a one-result search. */
  async function probe(id) {
    const started = Date.now()
    const result = await search(id, { text: 'transformer', limit: 1 })
    return {
      sourceId: id,
      ok: true,
      ms: Date.now() - started,
      sample: result.results[0]?.title ?? null,
      total: result.results.length,
    }
  }

  const OPENALEX_WORKS = 'https://api.openalex.org/works/'

  /**
   * Answers "can this result be downloaded?" for the detail card.
   *
   * A result that already carries a PDF link is done. Otherwise the DOI is
   * looked up in OpenAlex, which aggregates the open-access locations the
   * publishers themselves publish — that is how a Crossref hit (metadata only)
   * turns into a downloadable paper. A miss is not an error: the card has to
   * keep working for paywalled items.
   */
  async function resolvePdf(item) {
    const direct = typeof item?.pdfUrl === 'string' ? item.pdfUrl.trim() : ''
    if (/^https?:\/\//i.test(direct)) return { pdfUrl: direct, via: 'item' }

    const doi = String(item?.doi ?? '')
      .trim()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    if (doi === '' || !/^10\.\d{4,9}\//.test(doi)) return { pdfUrl: null, via: null }

    const raw = await credentialPayload()
    const mailto = typeof raw.mailto === 'string' ? raw.mailto.trim() : ''
    const url = `${OPENALEX_WORKS}https://doi.org/${doi}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ''}`
    try {
      const json = await http.fetchJson({
        sourceId: 'openalex',
        url,
        minIntervalMs: 1000,
        timeoutMs: 20000,
        cacheKey: `openalex:doi:${doi}:${mailto}`,
        cacheTtlMs: Math.max(300000, cacheTtlMs),
      })
      const locations = Array.isArray(json?.locations) ? json.locations : []
      // `pdf_url` is the publisher's own "this is a PDF" field, so it is trusted;
      // `oa_url` often points at a landing page, so it only counts when it looks
      // like a PDF.
      const candidates = [
        json?.best_oa_location?.pdf_url,
        ...locations.map((location) => location?.pdf_url),
        json?.open_access?.oa_url,
      ]
      for (const candidate of candidates) {
        if (typeof candidate !== 'string' || !/^https?:\/\//i.test(candidate)) continue
        if (candidate === json?.open_access?.oa_url && !/\.pdf($|[?#])/i.test(candidate)) continue
        return { pdfUrl: candidate, via: 'openalex' }
      }
      return { pdfUrl: null, via: null }
    } catch {
      return { pdfUrl: null, via: null }
    }
  }

  return {
    http,
    browser,
    catalogue: () => catalogue(),
    enabledIds: () => [...enabledSet()],
    isEnabled: (id) => enabledSet().has(id),
    browserStatus: () => (browser?.status ? browser.status() : null),
    search,
    probe,
    resolvePdf,
  }
}
