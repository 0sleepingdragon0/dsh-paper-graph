/**
 * Settings for the external source sites: which sites are switched on, the
 * polite-pool email, per-source API keys, and the two limits that keep an
 * accidental click from turning into a hundred model calls.
 *
 * API keys live in a credential record (`dsh-paper-graph/sources`), never in the
 * config file, and are only ever returned masked — same rule as the model key.
 */
import { catalogue, DEFAULT_ENABLED } from './sources/index.js'

export const SOURCES_CREDENTIAL_KEY = 'dsh-paper-graph/sources'

const MAX_MAILTO = 200
const MAX_KEY_LENGTH = 400
const MAX_SEARCH_LIMIT = 50
const MAX_DAILY_LIMIT = 500
const MAX_BROWSER_PATH = 500
const MAX_BROWSER_IDLE_MS = 3600000

const text = (value) => (typeof value === 'string' ? value.trim() : '')

function badRequest(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

function maskKey(apiKey) {
  if (!apiKey) return ''
  if (apiKey.length <= 8) return `${apiKey.slice(0, 2)}***`
  return `${apiKey.slice(0, 3)}***${apiKey.slice(-4)}`
}

async function readCredentialRecord(ctx) {
  const credentials = ctx.get('credentials')
  if (!credentials?.readRecord) return { available: false, payload: {} }
  try {
    const record = await credentials.readRecord(SOURCES_CREDENTIAL_KEY)
    return { available: true, payload: record?.payload && typeof record.payload === 'object' ? record.payload : {} }
  } catch {
    return { available: true, payload: {} }
  }
}

/** Secrets are stored under `"<adapterId>.<fieldKey>"` so one record holds them all. */
export const secretSlot = (adapterId, fieldKey) => `${adapterId}.${fieldKey}`

/**
 * @param options.ctx plugin context (credentials, configEditor, fiber)
 * @param options.config resolved plugin config snapshot
 */
export function createSourceSettings({ ctx, config, browser = null }) {
  const initial = config?.sources ?? {}
  const state = {
    enabled: Array.isArray(initial.enabled) ? [...initial.enabled] : [...DEFAULT_ENABLED],
    mailto: text(initial.mailto),
    searchLimit: Number.isFinite(initial.searchLimit) ? initial.searchLimit : 20,
    dailyImportLimit: Number.isFinite(initial.dailyImportLimit) ? initial.dailyImportLimit : 50,
    browserPath: text(initial.browserPath),
    browserHeadless: initial.browserHeadless !== false,
    browserIdleMs: Number.isFinite(initial.browserIdleMs) ? initial.browserIdleMs : 180000,
  }

  /** Credential payload handed to the source hub: `mailto` plus secret values. */
  async function hubCredentials() {
    const { payload } = await readCredentialRecord(ctx)
    const secrets = payload?.secrets && typeof payload.secrets === 'object' ? payload.secrets : {}
    return { mailto: text(payload?.mailto) || state.mailto, secrets }
  }

  async function read() {
    const { available, payload } = await readCredentialRecord(ctx)
    const secrets = payload?.secrets && typeof payload.secrets === 'object' ? payload.secrets : {}
    const enabledSet = new Set(state.enabled)
    return {
      enabled: [...state.enabled],
      mailto: text(payload?.mailto) || state.mailto,
      searchLimit: state.searchLimit,
      dailyImportLimit: state.dailyImportLimit,
      credentialKey: SOURCES_CREDENTIAL_KEY,
      credentialsAvailable: available,
      browserSettings: {
        path: state.browserPath,
        headless: state.browserHeadless,
        idleMs: state.browserIdleMs,
      },
      configEditable: typeof ctx.get('configEditor')?.edit === 'function' && ctx.fiber?.entry !== undefined,
      sites: catalogue().map((site) => ({
        id: site.id,
        name: site.name,
        description: site.description,
        homepage: site.homepage,
        providesPdf: site.providesPdf,
        requiresBrowser: site.requiresBrowser === true,
        limits: site.limits,
        enabled: enabledSet.has(site.id),
        credentials: (site.credentialFields ?? []).map((field) => {
          const value = field.secret ? text(secrets[secretSlot(site.id, field.key)]) : ''
          return {
            key: field.key,
            label: field.label,
            hint: field.hint,
            placeholder: field.placeholder ?? '',
            secret: Boolean(field.secret),
            configured: value !== '',
            hintValue: field.secret ? maskKey(value) : '',
          }
        }),
      })),
    }
  }

  function sanitiseEnabled(value) {
    if (!Array.isArray(value)) throw badRequest('启用的站点需要是一个数组')
    const known = new Set(catalogue().map((site) => site.id))
    const out = []
    for (const item of value) {
      const id = text(item)
      if (id === '') continue
      if (!known.has(id)) throw badRequest(`未知站点：${id}`)
      if (!out.includes(id)) out.push(id)
    }
    return out
  }

  /**
   * Applies a patch:
   * `{ enabled?, mailto?, searchLimit?, dailyImportLimit?, credential?: { siteId, key, value?, clear? } }`
   */
  async function write(patch = {}) {
    const nextEnabled = patch.enabled === undefined ? null : sanitiseEnabled(patch.enabled)
    const nextMailto = patch.mailto === undefined ? state.mailto : text(patch.mailto)
    const nextSearchLimit = patch.searchLimit === undefined ? state.searchLimit : Number(patch.searchLimit)
    const nextDailyLimit = patch.dailyImportLimit === undefined ? state.dailyImportLimit : Number(patch.dailyImportLimit)
    const nextBrowserPath = patch.browserPath === undefined ? state.browserPath : text(patch.browserPath)
    const nextBrowserHeadless = patch.browserHeadless === undefined ? state.browserHeadless : patch.browserHeadless !== false
    const nextBrowserIdleMs = patch.browserIdleMs === undefined ? state.browserIdleMs : Number(patch.browserIdleMs)

    if (nextMailto.length > MAX_MAILTO) throw badRequest('邮箱过长')
    if (nextMailto !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextMailto)) throw badRequest('邮箱格式不对')
    if (!Number.isFinite(nextSearchLimit) || nextSearchLimit < 1 || nextSearchLimit > MAX_SEARCH_LIMIT) {
      throw badRequest(`单次结果上限需要在 1–${MAX_SEARCH_LIMIT} 之间`)
    }
    if (!Number.isFinite(nextDailyLimit) || nextDailyLimit < 1 || nextDailyLimit > MAX_DAILY_LIMIT) {
      throw badRequest(`每日导入上限需要在 1–${MAX_DAILY_LIMIT} 之间`)
    }
    if (nextBrowserPath.length > MAX_BROWSER_PATH) throw badRequest('浏览器路径过长')
    if (!Number.isFinite(nextBrowserIdleMs) || nextBrowserIdleMs < 0 || nextBrowserIdleMs > MAX_BROWSER_IDLE_MS) {
      throw badRequest(`浏览器闲置关闭时间需要在 0–${MAX_BROWSER_IDLE_MS / 60000} 分钟之间`)
    }

    const credentialPatch = patch.credential
    let secretWrite = null
    if (credentialPatch && typeof credentialPatch === 'object') {
      const siteId = text(credentialPatch.siteId)
      const fieldKey = text(credentialPatch.key)
      const site = catalogue().find((item) => item.id === siteId)
      const field = site?.credentialFields?.find((item) => item.key === fieldKey)
      if (!site || !field || !field.secret) throw badRequest('不支持这个凭据字段')
      const value = text(credentialPatch.value)
      if (value.length > MAX_KEY_LENGTH) throw badRequest('凭据过长')
      secretWrite = { slot: secretSlot(siteId, fieldKey), value, clear: credentialPatch.clear === true }
    }

    let credentialsWritten = false
    const credentials = ctx.get('credentials')
    const needsRecordWrite = nextMailto !== state.mailto || secretWrite !== null
    if (credentials?.modifyRecord && needsRecordWrite) {
      await credentials.modifyRecord(SOURCES_CREDENTIAL_KEY, async (current) => {
        const payload = { ...(current?.payload ?? {}) }
        const secrets = { ...(payload.secrets ?? {}) }
        payload.mailto = nextMailto
        if (secretWrite) {
          if (secretWrite.clear || secretWrite.value === '') delete secrets[secretWrite.slot]
          else secrets[secretWrite.slot] = secretWrite.value
        }
        payload.secrets = secrets
        return { kind: current?.kind ?? 'grant', payload }
      })
      credentialsWritten = true
    }

    if (nextEnabled !== null) state.enabled = nextEnabled
    state.mailto = nextMailto
    state.searchLimit = Math.trunc(nextSearchLimit)
    state.dailyImportLimit = Math.trunc(nextDailyLimit)
    state.browserPath = nextBrowserPath
    state.browserHeadless = nextBrowserHeadless
    state.browserIdleMs = Math.trunc(nextBrowserIdleMs)
    // The bridge lives in `index.js`; hand it the new settings so the next
    // search uses them without a plugin reload.
    await browser?.configure?.({
      executablePath: state.browserPath,
      headless: state.browserHeadless,
      idleMs: state.browserIdleMs,
    })

    let persisted = false
    let persistError = null
    const entry = ctx.fiber?.entry
    const editor = ctx.get('configEditor')
    if (entry !== undefined && typeof editor?.edit === 'function') {
      try {
        await editor.edit(entry, (current) => {
          const next = { ...(current ?? {}) }
          next.sources = {
            ...(next.sources ?? {}),
            enabled: [...state.enabled],
            mailto: state.mailto,
            searchLimit: state.searchLimit,
            dailyImportLimit: state.dailyImportLimit,
            browserPath: state.browserPath,
            browserHeadless: state.browserHeadless,
            browserIdleMs: state.browserIdleMs,
          }
          return next
        })
        persisted = true
      } catch (error) {
        persistError = String(error?.message ?? error)
      }
    }

    return { ...(await read()), credentialsWritten, persisted, persistError }
  }

  return { read, write, hubCredentials, enabledIds: () => [...state.enabled], limits: () => ({ searchLimit: state.searchLimit, dailyImportLimit: state.dailyImportLimit }) }
}
