import { truncate } from './text.js'

export const CREDENTIAL_KEY = 'dsh-paper-graph/llm'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Tolerant JSON extraction: strips code fences and prose around the first JSON object. */
export function parseJsonLoose(text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('model returned no text')
  let body = text.trim()
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) body = fence[1].trim()
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error(`model returned no JSON object: ${truncate(body, 200)}`)
  const slice = body.slice(start, end + 1)
  try {
    return JSON.parse(slice)
  } catch (error) {
    const repaired = slice.replace(/,\s*([}\]])/g, '$1').replace(/[\u201c\u201d]/g, '"')
    try {
      return JSON.parse(repaired)
    } catch {
      throw new Error(`model returned invalid JSON: ${String(error?.message ?? error)}`)
    }
  }
}

function withTimeout(promise, ms, label) {
  let timer
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** Pick the provider/model pair to use for host-side generation. */
export async function resolveHostRoute(ctx, config) {
  const llm = ctx.get('llm')
  if (!llm) throw new Error('当前 profile 没有 llm 服务，无法调用模型')
  const providers = typeof llm.listProviders === 'function' ? llm.listProviders() : []
  const names = providers.map((item) => (typeof item === 'string' ? item : item?.id ?? item?.name)).filter(Boolean)
  const preferred = String(config.llm.provider ?? '').trim()
    || names.find((name) => /deepseek-account/i.test(name))
    || names.find((name) => /deepseek/i.test(name))
    || names[0]
  if (!preferred) throw new Error('没有可用的模型 provider，请先在设置里登录模型账号')
  let model = String(config.llm.model ?? '').trim()
  if (!model && typeof llm.listModels === 'function') {
    try {
      const listed = await llm.listModels(preferred)
      model = String(listed?.[0]?.id ?? listed?.[0]?.model ?? '').trim()
    } catch {
      model = ''
    }
  }
  if (!model && /deepseek/i.test(preferred)) model = 'deepseek-flash'
  if (!model) throw new Error(`provider '${preferred}' 没有默认模型，请在插件设置里填写 llm.model`)
  return { provider: preferred, model }
}

async function readApiCredentials(ctx) {
  const credentials = ctx.get('credentials')
  if (!credentials) return {}
  try {
    const record = await credentials.readRecord(CREDENTIAL_KEY)
    const payload = record?.payload ?? {}
    return {
      apiKey: typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '',
      baseURL: typeof payload.baseURL === 'string' ? payload.baseURL.trim() : '',
      model: typeof payload.model === 'string' ? payload.model.trim() : '',
    }
  } catch {
    return {}
  }
}

async function streamHost(ctx, config, request) {
  const llm = ctx.get('llm')
  const route = await resolveHostRoute(ctx, config)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.llm.timeoutMs)
  const messages = [{ role: 'user', content: [{ type: 'text', text: request.user }] }]
  let text = ''
  let usage
  let failure
  let finishKind = null
  try {
    for await (const chunk of llm.stream({
      provider: route.provider,
      model: route.model,
      system: request.system,
      messages,
      temperature: config.llm.temperature,
      signal: controller.signal,
    })) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk.type === 'usage') usage = chunk.usage
      else if (chunk.type === 'finish') {
        finishKind = chunk.reason?.kind ?? chunk.kind ?? null
        if (finishKind === 'error' || finishKind === 'aborted') failure = chunk.reason?.failure ?? chunk.failure ?? { code: finishKind }
      }
    }
  } finally {
    clearTimeout(timer)
  }
  if (failure) {
    const code = failure.code ?? 'LLM_ERROR'
    throw new Error(`模型调用失败 (${code}): ${truncate(String(failure.message ?? failure.detail ?? ''), 300)}`)
  }
  if (text.trim() === '') throw new Error(`模型返回了空内容（provider=${route.provider}, model=${route.model}, finish=${String(finishKind)}）`)
  return { text, usage, provider: route.provider, model: route.model }
}

async function streamApi(ctx, config, request) {
  const stored = await readApiCredentials(ctx)
  const apiKey = stored.apiKey || process.env.PAPER_GRAPH_API_KEY || ''
  if (!apiKey) throw new Error(`没有 API key：请在凭据记录 ${CREDENTIAL_KEY} 里写入 payload.apiKey，或改用 llmSource: host`)
  const baseURL = (stored.baseURL || config.llm.baseURL).replace(/\/+$/, '')
  const model = stored.model || config.llm.model
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.llm.timeoutMs)
  try {
    const response = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: config.llm.temperature,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
      signal: controller.signal,
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${truncate(body, 300)}`)
    const parsed = JSON.parse(body)
    const text = parsed?.choices?.[0]?.message?.content
    if (typeof text !== 'string' || text.trim() === '') throw new Error('模型返回了空内容')
    return { text, usage: parsed.usage, provider: baseURL, model }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One completion with bounded retries. Returns `{ text, usage, provider, model }`.
 * Failures are rethrown after the final attempt with the last cause attached.
 */
export async function generate(ctx, config, request) {
  const attempts = 4
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const run = config.llmSource === 'api' ? streamApi(ctx, config, request) : streamHost(ctx, config, request)
      return await withTimeout(run, config.llm.timeoutMs + 5000, '模型调用')
    } catch (error) {
      lastError = error
      const message = String(error?.message ?? error)
      const retryable = !/没有 API key|没有可用|没有默认模型|invalid JSON|返回了空内容/.test(message)
      if (!retryable || attempt === attempts) break
      await sleep(Math.min(8000, 1500 * 2 ** (attempt - 1)))
    }
  }
  throw lastError ?? new Error('模型调用失败')
}

export async function isConfigured(ctx, config) {
  if (config.llmSource === 'api') {
    const stored = await readApiCredentials(ctx)
    return stored.apiKey !== '' || Boolean(process.env.PAPER_GRAPH_API_KEY)
  }
  const llm = ctx.get('llm')
  return Boolean(llm)
}
