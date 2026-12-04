/**
 * Settings behind the panel's settings rail. The API key lives in a DSH
 * credential record (never in the config file); the endpoint URL and model are
 * mirrored into the plugin config so a restart keeps the same wiring.
 *
 * Reads intentionally never return the stored key — only a masked hint — so the
 * panel can show "已保存 sk-***abcd" without the secret crossing the wire.
 */
import { CREDENTIAL_KEY } from './llm.js'

const MAX_KEY_LENGTH = 400
const MAX_URL_LENGTH = 500
const MAX_MODEL_LENGTH = 200
const MAX_PATHS = 20
const MAX_PATH_LENGTH = 500

/** @returns {string} a display hint such as `sk-***9f2c`, or '' when there is no key. */
function maskKey(apiKey) {
  if (!apiKey) return ''
  if (apiKey.length <= 8) return `${apiKey.slice(0, 2)}***`
  return `${apiKey.slice(0, 3)}***${apiKey.slice(-4)}`
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function badRequest(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

async function readCredential(ctx) {
  const credentials = ctx.get('credentials')
  if (!credentials?.readRecord) return { available: false, payload: {} }
  try {
    const record = await credentials.readRecord(CREDENTIAL_KEY)
    const payload = record?.payload ?? {}
    return {
      available: true,
      payload: { apiKey: text(payload.apiKey), baseURL: text(payload.baseURL), model: text(payload.model) },
    }
  } catch {
    return { available: true, payload: {} }
  }
}

/**
 * Creates the settings facade bound to one host instance.
 * @param ctx - the plugin context (credentials, configEditor, fiber).
 * @param config - the resolved plugin config snapshot.
 */
export function createSettings({ ctx, config }) {
  // Effective values tracked here so a save is visible immediately, before the
  // plugin entry reloads with the new config.
  const state = {
    llmSource: config.llmSource === 'api' ? 'api' : 'host',
    baseURL: config.llm.baseURL,
    model: config.llm.model,
    indexPaths: Array.isArray(config.indexPaths) ? config.indexPaths.filter((item) => typeof item === 'string') : [],
  }

  /** Current paper directories; the intake route writes uploads into one of these. */
  function indexPaths() {
    return [...state.indexPaths]
  }

  async function read() {
    const { available, payload } = await readCredential(ctx)
    const apiKey = payload.apiKey
    return {
      llmSource: state.llmSource,
      baseURL: payload.baseURL || state.baseURL,
      model: payload.model || state.model,
      indexPaths: indexPaths(),
      credentialKey: CREDENTIAL_KEY,
      hasApiKey: apiKey !== '',
      apiKeyHint: maskKey(apiKey),
      credentialsAvailable: available,
      configEditable: typeof ctx.get('configEditor')?.edit === 'function' && ctx.fiber?.entry !== undefined,
    }
  }

  /** Normalises the directory list from a settings patch. */
  function sanitisePaths(value) {
    if (!Array.isArray(value)) throw badRequest('论文目录需要是一个数组')
    if (value.length > MAX_PATHS) throw badRequest(`论文目录最多 ${MAX_PATHS} 个`)
    const out = []
    for (const item of value) {
      const dir = text(item)
      if (dir === '') continue
      if (dir.length > MAX_PATH_LENGTH) throw badRequest('目录路径过长')
      if (!out.includes(dir)) out.push(dir)
    }
    return out
  }

  /**
   * Applies a settings patch: `{ llmSource?, baseURL?, model?, apiKey?, clearApiKey? }`.
   * A non-empty `apiKey` replaces the stored key; `clearApiKey: true` removes it.
   */
  async function write(patch = {}) {
    const source = patch.llmSource === 'api' ? 'api' : patch.llmSource === 'host' ? 'host' : state.llmSource
    const baseURL = patch.baseURL === undefined ? state.baseURL : text(patch.baseURL)
    const model = patch.model === undefined ? state.model : text(patch.model)
    const apiKeyInput = text(patch.apiKey)
    const clearKey = patch.clearApiKey === true
    const nextPaths = patch.indexPaths === undefined ? null : sanitisePaths(patch.indexPaths)

    if (baseURL.length > MAX_URL_LENGTH || model.length > MAX_MODEL_LENGTH) throw badRequest('接口地址或模型名过长')
    if (baseURL !== '' && !/^https?:\/\//i.test(baseURL)) throw badRequest('接口地址需要以 http:// 或 https:// 开头')
    if (apiKeyInput.length > MAX_KEY_LENGTH) throw badRequest('API key 过长')

    let credentialsWritten = false
    const credentials = ctx.get('credentials')
    if (credentials?.modifyRecord) {
      if (clearKey || apiKeyInput !== '' || patch.baseURL !== undefined || patch.model !== undefined) {
        await credentials.modifyRecord(CREDENTIAL_KEY, async (current) => {
          const payload = { ...(current?.payload ?? {}) }
          if (clearKey) delete payload.apiKey
          else if (apiKeyInput !== '') payload.apiKey = apiKeyInput
          payload.baseURL = baseURL
          payload.model = model
          return { kind: current?.kind ?? 'grant', payload }
        })
        credentialsWritten = true
      }
    }

    state.llmSource = source
    state.baseURL = baseURL
    state.model = model
    if (nextPaths !== null) state.indexPaths = nextPaths

    let persisted = false
    let persistError = null
    const entry = ctx.fiber?.entry
    const editor = ctx.get('configEditor')
    if (entry !== undefined && typeof editor?.edit === 'function') {
      try {
        await editor.edit(entry, (current) => {
          const next = { ...(current ?? {}) }
          next.llmSource = source
          const llm = { ...(next.llm ?? {}) }
          llm.baseURL = baseURL
          llm.model = model
          next.llm = llm
          if (nextPaths !== null) next.indexPaths = nextPaths
          return next
        })
        persisted = true
      } catch (error) {
        // The credential record already holds the endpoint and key, so the setting
        // still works for this run; report the write failure instead of losing it.
        persistError = String(error?.message ?? error)
      }
    }

    return {
      ...(await read()),
      apiKeySaved: apiKeyInput !== '',
      apiKeyCleared: clearKey,
      credentialsWritten,
      persisted,
      persistError,
    }
  }

  return { read, write, indexPaths }
}

/** Shared JSON error response; keeps the two routes' failure shapes identical. */
export function jsonError(error) {
  const status = Number(error?.statusCode)
  return Response.json(
    { error: String(error?.message ?? error) },
    { status: Number.isInteger(status) && status >= 400 && status < 600 ? status : 500, headers: { 'cache-control': 'no-store' } },
  )
}
