import { readFile } from 'node:fs/promises'

/**
 * Version discovery and update hand-off.
 *
 * Three things happen here, and nothing else:
 *   1. own version  — read from this package's package.json;
 *   2. newest version — asked of the npm registry, the GitHub release feed and
 *      the dsh-market update API (whichever answers), then compared;
 *   3. update — the store is never touched from this module: the actual install
 *      is delegated to dsh-market's public update API when that is discoverable,
 *      otherwise we hand the user the one command that does it.
 *
 * Every probe is read-only, short-timeout and failure-tolerant: a network blip
 * must degrade the panel to "unknown", never make it throw.
 */

const PACKAGE_URL = new URL('../package.json', import.meta.url)
const USER_AGENT = 'dsh-paper-graph-update/0.1 (+https://github.com/0sleepingdragon0/dsh-paper-graph)'
const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const DEFAULT_REPO = '0sleepingdragon0/dsh-paper-graph'
const DEFAULT_MARKET = '/dsh-market/api/v1'
const PROBE_TIMEOUT_MS = 10000
const CACHE_MS = 5 * 60 * 1000

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * Parses a semver-ish string. Returns null for anything that is not a plain
 * release version, which is exactly what we want for a tag like `latest`.
 * @param {unknown} value
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] } | null}
 */
export function parseVersion(value) {
  if (typeof value !== 'string') return null
  const match = SEMVER.exec(value.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

/**
 * Compares two versions. Returns -1, 0 or 1, or null when either side cannot be
 * parsed (callers treat that as "no opinion" rather than as a downgrade).
 * @param {unknown} left
 * @param {unknown} right
 * @returns {-1 | 0 | 1 | null}
 */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return null
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  // A release is newer than any prerelease of the same numbers.
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1
  if (b.prerelease.length === 0 && a.prerelease.length > 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const one = a.prerelease[index]
    const other = b.prerelease[index]
    if (one === undefined) return -1
    if (other === undefined) return 1
    if (one === other) continue
    const oneNumber = /^\d+$/.test(one)
    const otherNumber = /^\d+$/.test(other)
    if (oneNumber && otherNumber) return Number(one) > Number(other) ? 1 : -1
    if (oneNumber) return -1
    if (otherNumber) return 1
    return one > other ? 1 : -1
  }
  return 0
}

/** True when `candidate` is a strictly newer version than `current`. */
export function isNewer(candidate, current) {
  const result = compareVersions(candidate, current)
  return result === 1
}

/** Reads this package's own manifest, cached for the process lifetime. */
let manifestPromise = null
export function readManifest() {
  if (!manifestPromise) {
    manifestPromise = readFile(PACKAGE_URL, 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => ({ name: 'dsh-paper-graph', version: '0.0.0' }))
  }
  return manifestPromise
}

/**
 * @param {object} options
 * @param {any} options.ctx
 * @param {string} [options.registryUrl]
 * @param {string} [options.repo]
 * @param {string} [options.marketOrigin] empty string means "same origin"
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 * @param {any} [options.logger]
 */
export function createVersionService({
  ctx,
  config = {},
  registryUrl = DEFAULT_REGISTRY,
  repo = DEFAULT_REPO,
  marketOrigin = '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  logger,
} = {}) {
  const updateConfig = config?.update ?? {}
  /** @type {{ at: number, value: any } | null} */
  let cache = null
  /** @type {{ at: number, value: any } | null} */
  let marketCache = null
  /** @type {ReturnType<typeof setInterval> | ReturnType<typeof setTimeout> | null} */
  let timer = null
  let stopped = false

  const origin = typeof marketOrigin === 'string' ? marketOrigin.replace(/\/+$/, '') : ''
  // A same-origin prefix must stay empty: '/dsh-market' would produce
  // '/dsh-market/dsh-market/api/...'. Only a real cross-origin host is kept.
  const host = /^https?:\/\//i.test(origin) ? origin : ''
  const apiBase = `${host}${DEFAULT_MARKET}`

  async function fetchJson(url, options = {}) {
    const controller = new AbortController()
    const timerId = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      const response = await fetchImpl(url, {
        method: options.method ?? 'GET',
        headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(options.headers ?? {}) },
        body: options.body,
        signal: controller.signal,
        credentials: 'same-origin',
      })
      const text = await response.text()
      let payload = null
      try {
        payload = text ? JSON.parse(text) : null
      } catch {
        payload = null
      }
      return { status: response.status, ok: response.ok, payload }
    } finally {
      clearTimeout(timerId)
    }
  }

  async function fromRegistry() {
    try {
      const { ok, status, payload } = await fetchJson(`${registryUrl.replace(/\/+$/, '')}/dsh-paper-graph/latest`)
      if (!ok) return { version: null, error: `HTTP ${status}` }
      const version = typeof payload?.version === 'string' ? payload.version : null
      return { version, tarball: payload?.dist?.tarball ?? null, error: version ? null : '响应里没有 version' }
    } catch (error) {
      return { version: null, error: error?.message ?? String(error) }
    }
  }

  async function fromGithub() {
    try {
      const { ok, status, payload } = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`)
      if (!ok) return { version: null, error: `HTTP ${status}` }
      const tag = typeof payload?.tag_name === 'string' ? payload.tag_name : null
      const version = tag ? tag.replace(/^v/i, '') : null
      return { version, url: payload?.html_url ?? null, error: version ? null : '响应里没有 tag_name' }
    } catch (error) {
      return { version: null, error: error?.message ?? String(error) }
    }
  }

  /**
   * Discovers dsh-market's update API. Discovery is mandatory before enabling
   * any mutation control: without it we only offer the manual command.
   */
  async function discoverMarket({ force = false } = {}) {
    if (!force && marketCache && now() - marketCache.at < CACHE_MS) return marketCache.value
    let value
    try {
      const { ok, status, payload } = await fetchJson(`${apiBase}/capabilities`)
      if (!ok || payload?.schema !== 'dsh-market/update-api/v1') {
        value = {
          available: false,
          error: ok ? '返回的 schema 不是 dsh-market/update-api/v1' : `HTTP ${status}`,
        }
      } else {
        value = {
          available: true,
          stability: payload.stability ?? null,
          marketVersion: payload.marketVersion ?? null,
          features: payload.features ?? {},
          endpoints: payload.endpoints ?? {},
          restart: payload.restart ?? {},
        }
      }
    } catch (error) {
      value = { available: false, error: error?.message ?? String(error) }
    }
    marketCache = { at: now(), value }
    return value
  }

  /** Newest version dsh-market can see for this package. */
  async function fromMarket({ force = false } = {}) {
    const market = await discoverMarket({ force })
    if (!market.available) {
      return { available: false, version: null, error: market.error ?? '未检测到 dsh-market' }
    }
    if (market.features?.updatesSummary !== true) {
      return { available: true, version: null, error: '这个市场版本没有提供 updates/summary' }
    }
    try {
      const path = market.endpoints?.updatesSummary ?? `${DEFAULT_MARKET}/updates/summary`
      const { ok, status, payload } = await fetchJson(`${host}${path}`)
      if (!ok) return { available: true, version: null, error: `HTTP ${status}` }
      const entry = Array.isArray(payload?.packages)
        ? payload.packages.find((item) => item?.name === 'dsh-paper-graph')
        : null
      return {
        available: true,
        version: entry?.latestVersion ?? null,
        installedVersion: entry?.installedVersion ?? null,
        updatable: Number(payload?.updatable ?? 0),
        checked: Number(payload?.checked ?? 0),
        error: null,
      }
    } catch (error) {
      return { available: true, version: null, error: error?.message ?? String(error) }
    }
  }

  /** Every channel at once; cached for a few minutes unless `force` is set. */
  async function check({ force = false } = {}) {
    if (!force && cache && now() - cache.at < CACHE_MS) return { ...cache.value, cached: true }
    const manifest = await readManifest()
    const current = manifest?.version ?? '0.0.0'
    const [npm, github, market] = await Promise.all([
      fromRegistry(),
      fromGithub(),
      fromMarket({ force }),
    ])
    /** @type {Array<{ channel: string, version: string }>} */
    const candidates = []
    if (parseVersion(npm.version)) candidates.push({ channel: 'npm', version: npm.version })
    if (parseVersion(github.version)) candidates.push({ channel: 'github', version: github.version })
    if (parseVersion(market.version)) candidates.push({ channel: 'market', version: market.version })
    candidates.sort((a, b) => (compareVersions(a.version, b.version) ?? 0) * -1)
    const newest = candidates[0] ?? null
    const value = {
      current,
      latest: newest?.version ?? null,
      channel: newest?.channel ?? null,
      hasUpdate: newest ? isNewer(newest.version, current) : false,
      checkedAt: new Date(now()).toISOString(),
      cached: false,
      install: {
        packageName: 'dsh-paper-graph',
        version: newest?.version ?? null,
        command: `dsh plugin --profile <你的 profile> add dsh-paper-graph${newest?.version ? `@${newest.version}` : '@latest'}`,
        tarball: npm.tarball ?? null,
      },
      details: { npm, github, market },
    }
    cache = { at: now(), value }
    return value
  }

  function manualResult(reason, message) {
    return {
      ok: false,
      reason,
      message,
      install: {
        packageName: 'dsh-paper-graph',
        command: 'dsh plugin --profile <你的 profile> add dsh-paper-graph@latest',
      },
    }
  }

  /**
   * Hands the install to dsh-market. We never run a package manager ourselves:
   * two installers writing the same profile is how profiles get corrupted.
   */
  async function update({ packageName = 'dsh-paper-graph', force = false } = {}) {
    const market = await discoverMarket({ force: true })
    if (!market.available) {
      return manualResult('market_unverified', market.error ?? '未检测到 dsh-market 的更新接口')
    }
    if (market.features?.update !== true) {
      return manualResult('market_unverified', '这个市场版本没有开启 update 能力')
    }
    const path = market.endpoints?.updates ?? `${DEFAULT_MARKET}/updates`
    try {
      const { ok, status, payload } = await fetchJson(`${host}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packageName, force: force === true }),
      })
      if (!ok) {
        return {
          ok: false,
          reason: 'market_rejected',
          status,
          message: payload?.error ?? payload?.message ?? `市场返回 HTTP ${status}`,
          install: { packageName, command: 'dsh plugin --profile <你的 profile> add dsh-paper-graph@latest' },
        }
      }
      return {
        ok: true,
        operationId: payload?.operationId ?? null,
        restartRequired: payload?.restartRequired === true,
        endpoints: market.endpoints ?? {},
      }
    } catch (error) {
      return manualResult('market_unreachable', error?.message ?? String(error))
    }
  }

  /** Polls one update operation (thin passthrough, no policy of our own). */
  async function operation(operationId) {
    const market = await discoverMarket()
    if (!market.available) return { ok: false, reason: 'market_unverified', message: market.error ?? '' }
    const path = market.endpoints?.operations ?? `${DEFAULT_MARKET}/operations`
    const { ok, status, payload } = await fetchJson(
      `${host}${path}?operationId=${encodeURIComponent(operationId)}`,
    )
    if (!ok) return { ok: false, reason: 'market_rejected', status, message: payload?.error ?? '' }
    return { ok: true, operation: payload }
  }

  /** Background daily check: silent by design, it only warms the cache. */
  function start() {
    if (updateConfig?.check === false) return
    const hours = Number(updateConfig?.intervalHours ?? 24)
    const interval = Math.max(1, Math.min(168, Number.isFinite(hours) ? hours : 24)) * 3600 * 1000
    stopped = false
    const run = () => {
      check({ force: true }).catch((error) => logger?.debug?.(`paper-graph: version check failed: ${error?.message ?? error}`))
    }
    timer = setTimeout(() => {
      if (stopped) return
      run()
      timer = setInterval(() => {
        if (!stopped) run()
      }, interval)
      timer?.unref?.()
    }, 8000)
    timer?.unref?.()
  }

  function stop() {
    stopped = true
    if (timer) clearTimeout(timer)
    if (timer) clearInterval(timer)
    timer = null
  }

  return { check, update, operation, discoverMarket, start, stop, apiBase }
}
