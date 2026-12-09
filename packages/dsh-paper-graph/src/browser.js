/**
 * A one-tab headless browser, used as a signing proxy.
 *
 * Why this exists: PubScholar's search endpoint is guarded by an anti-bot gate
 * that rejects every request made by a non-browser HTTP client, even with a
 * valid session cookie and a correctly signed `signature` header. A plain
 * `fetch` issued from a page on the site itself is accepted, so the cheapest
 * honest bridge is a real browser tab we keep open and evaluate small scripts
 * in: the tab performs the request, we only compute the signature headers and
 * parse the JSON.
 *
 * The tab survives between searches (cold start costs a few seconds), shuts
 * itself down after `idleMs` of silence, and is killed with the plugin.
 */
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleepReal } from 'node:timers/promises'

/**
 * The site signs every `/hky/*` call with `sha1(sort([salt, timestamp, nonce]).join(''))`.
 * Both salts are public constants inside the front-end bundle; the one used for
 * `/app/`-prefixed URLs differs from the default.
 */
export const SIGN_SALT = '6m6pingbinwaktg227gngifoocrfbo95'
export const SIGN_SALT_APP = 'foocrg227gng6m6fbo95inwakpingbti'

const DEFAULT_ORIGIN = 'https://pubscholar.cn'

/** `nonce` is six upper-case alphanumerics in the site's own requests. */
export function makeNonce() {
  return randomBytes(4).toString('hex').toUpperCase().slice(0, 6)
}

/** `sha1(sorted([salt, timestamp, nonce]).join(''))`, 40 hex chars. */
export function makeSignature(timestamp, nonce, salt = SIGN_SALT) {
  return createHash('sha1').update([salt, String(timestamp), String(nonce)].sort().join('')).digest('hex')
}

/** Chromium builds we are willing to drive, newest-looking first. */
function candidateExecutables() {
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'] ?? 'C:\\Program Files', process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', process.env['LOCALAPPDATA'] ?? '']
    const relatives = [
      'Microsoft\\Edge\\Application\\msedge.exe',
      'Google\\Chrome\\Application\\chrome.exe',
      'Chromium\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ]
    const out = []
    for (const root of roots) {
      if (!root) continue
      for (const relative of relatives) out.push(join(root, relative))
    }
    return out
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
}

/** First browser that actually exists on disk, or `null`. */
export function findBrowserExecutable(explicit = '') {
  const trimmed = typeof explicit === 'string' ? explicit.trim() : ''
  if (trimmed !== '') return existsSync(trimmed) ? trimmed : null
  for (const path of candidateExecutables()) {
    if (path && existsSync(path)) return path
  }
  return null
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/**
 * Minimal CDP client: request/response over one page target's WebSocket.
 * Deliberately small — we only need Runtime.evaluate and Page.navigate.
 */
function connectWebSocket(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let socket
    try {
      socket = new WebSocket(url)
    } catch (error) {
      reject(error)
      return
    }
    const timer = setTimeout(() => {
      try {
        socket.close()
      } catch {
        // already closed
      }
      reject(new Error('浏览器调试端口连接超时'))
    }, timeoutMs)
    socket.addEventListener('open', () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error('浏览器调试端口连接失败'))
    })
  })
}

/** Thin promise wrapper around the page's CDP socket. */
function createSession(socket) {
  let sequence = 0
  const pending = new Map()
  let closed = false

  socket.addEventListener('message', (event) => {
    let message
    try {
      message = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (message.id === undefined || !pending.has(message.id)) return
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(`CDP ${message.error.message ?? 'unknown error'}`))
    else resolve(message.result)
  })
  socket.addEventListener('close', () => {
    closed = true
    for (const { reject } of pending.values()) reject(new Error('浏览器页面已关闭'))
    pending.clear()
  })

  function send(method, params = {}) {
    if (closed) return Promise.reject(new Error('浏览器页面已关闭'))
    const id = ++sequence
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      try {
        socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 30000 })
    if (result?.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? '页面脚本执行失败'
      throw new Error(detail)
    }
    return result?.result?.value
  }

  return {
    send,
    evaluate,
    get closed() {
      return closed
    },
    close() {
      try {
        socket.close()
      } catch {
        // already closed
      }
    },
  }
}

/**
 * @param options.executablePath explicit browser binary (config `sources.browserPath`)
 * @param options.headless default true; turn off to watch what the tab does
 * @param options.idleMs stop the browser after this much silence
 * @param options.minIntervalMs spare the site's rate limiter between requests
 * @param options.logger plugin logger
 */
export function createBrowserBridge({
  executablePath = '',
  headless = true,
  idleMs = 120000,
  minIntervalMs = 4000,
  timeoutMs = 45000,
  startupTimeoutMs = 30000,
  origin = DEFAULT_ORIGIN,
  userDataDir = '',
  logger = null,
  spawnImpl = spawn,
  sleep = sleepReal,
  now = () => Date.now(),
} = {}) {
  let child = null
  let session = null
  let port = 0
  let starting = null
  let idleTimer = null
  let lastUsedAt = 0
  let lastError = null
  let lastExecutable = ''
  let queue = Promise.resolve()
  let nextAllowedAt = 0
  const options = { executablePath, headless, idleMs }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  function scheduleIdleStop() {
    clearIdleTimer()
    if (options.idleMs <= 0) return
    idleTimer = setTimeout(() => {
      void stop('idle')
    }, options.idleMs)
    idleTimer.unref?.()
  }

  async function waitForDevtools(deadline) {
    let lastFailure = null
    while (now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })
        if (response.ok) return await response.json()
      } catch (error) {
        lastFailure = error
      }
      await sleep(250)
    }
    throw new Error(`浏览器调试端口没有就绪${lastFailure ? `：${String(lastFailure.message ?? lastFailure)}` : ''}`)
  }

  /** Opens a fresh page target; `/json/new` wants PUT on current Chromium. */
  async function openPageTarget() {
    const url = `http://127.0.0.1:${port}/json/new?${encodeURIComponent('about:blank')}`
    for (const method of ['PUT', 'POST']) {
      try {
        const response = await fetch(url, { method, signal: AbortSignal.timeout(5000) })
        if (!response.ok) continue
        const target = await response.json()
        if (target?.webSocketDebuggerUrl) return target
      } catch {
        // try the next method / fall back to the existing page
      }
    }
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })
    const targets = response.ok ? await response.json() : []
    const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
    if (!page) throw new Error('浏览器没有可用的页面标签')
    return page
  }

  /**
   * Loads the site once so the tab has its session cookie and anti-bot
   * fingerprint in place. Subsequent searches reuse the same tab.
   */
  async function preparePage(target) {
    const socket = await connectWebSocket(target.webSocketDebuggerUrl, startupTimeoutMs)
    const page = createSession(socket)
    await page.send('Page.enable')
    await page.send('Runtime.enable')
    await page.send('Page.navigate', { url: `${origin}/` })

    const deadline = now() + startupTimeoutMs
    while (now() < deadline) {
      const state = await page
        .evaluate(`(() => ({ ready: document.readyState, host: location.host, xsrf: /XSRF-TOKEN=/.test(document.cookie) }))()`)
        .catch(() => null)
      if (state && state.ready === 'complete' && state.host && state.xsrf) return page
      await sleep(400)
    }
    page.close()
    throw new Error('打开 PubScholar 首页超时（网络不通或被防火墙拦截）')
  }

  async function launch() {
    const executable = findBrowserExecutable(options.executablePath)
    if (!executable) {
      throw new Error(
        '找不到可用的浏览器：请安装 Microsoft Edge 或 Google Chrome，或在站点设置里填写浏览器可执行文件路径',
      )
    }
    lastExecutable = executable
    port = await freePort()
    const profileDir = userDataDir || join(tmpdir(), 'dsh-paper-graph-browser')
    const args = [
      options.headless ? '--headless=new' : null,
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--mute-audio',
      '--window-size=1280,900',
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      'about:blank',
    ].filter(Boolean)

    child = spawnImpl(executable, args, { stdio: 'ignore', detached: false, windowsHide: true })
    child.on('exit', () => {
      child = null
      if (session) {
        session.close()
        session = null
      }
    })
    child.on('error', (error) => {
      lastError = String(error?.message ?? error)
    })

    await waitForDevtools(now() + startupTimeoutMs)
    const target = await openPageTarget()
    session = await preparePage(target)
    logger?.info?.(`paper-graph: PubScholar 浏览器已就绪（${executable}）`)
    return session
  }

  function ensureSession() {
    if (session && !session.closed) return Promise.resolve(session)
    if (starting) return starting
    starting = (async () => {
      try {
        return await launch()
      } catch (error) {
        lastError = String(error?.message ?? error)
        await stop('failed')
        throw error
      } finally {
        starting = null
      }
    })()
    return starting
  }

  /** Serialises calls: one tab, one request at a time, spaced by `minIntervalMs`. */
  function serialise(task) {
    const run = async () => {
      const wait = Math.max(0, nextAllowedAt - now())
      if (wait > 0) await sleep(wait)
      nextAllowedAt = now() + Math.max(0, minIntervalMs)
      return task()
    }
    const result = queue.then(run)
    queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  /**
   * The site's anonymous identity: a 32-hex id it generates with Fingerprint2
   * and keeps in `localStorage.client_finger`. Every `/hky/*` call carries it as
   * the `x-finger` header and as `user_id` in the body; without it the server
   * refuses the search as an unauthenticated flood (`A0500`).
   */
  async function fingerprint() {
    const page = await ensureSession()
    const value = await page.evaluate(`(() => {
      try {
        const raw = localStorage.getItem('client_finger')
        if (!raw) return ''
        const parsed = JSON.parse(raw)
        return typeof parsed.value === 'string' && /^[0-9a-zA-Z]{16,64}$/.test(parsed.value) ? parsed.value : ''
      } catch { return '' }
    })()`)
    if (typeof value === 'string' && value !== '') return value
    // The site has not generated one yet (it runs Fingerprint2 after mount).
    const generated = randomBytes(16).toString('hex')
    await page
      .evaluate(
        `(() => {
          try {
            localStorage.setItem('client_finger', JSON.stringify({ value: ${JSON.stringify(generated)}, expire: 2592000000, timestamp: Date.now() }))
          } catch {}
          return true
        })()`,
      )
      .catch(() => undefined)
    return generated
  }

  /**
   * Performs a same-origin request from inside the page and returns the raw
   * body. `headers` are merged over the signed defaults, `body` is JSON.
   */
  async function requestText({ path, method = 'POST', body = null, headers = {}, timeoutMs: callTimeoutMs = timeoutMs }) {
    return serialise(async () => {
      const page = await ensureSession()
      const timestamp = String(now())
      const nonce = makeNonce()
      const finger = await fingerprint()
      const signed = {
        accept: 'application/json, text/plain, */*',
        'content-type': 'application/json;charset=UTF-8',
        'x-xsrf-token': '',
        'x-finger': finger,
        nonce,
        timestamp,
        signature: makeSignature(timestamp, nonce, String(path).startsWith('/app/') ? SIGN_SALT_APP : SIGN_SALT),
        ...headers,
      }
      const payload = {
        url: `${origin}${path}`,
        method,
        headers: signed,
        body: body === null ? null : JSON.stringify(body),
        timeoutMs: callTimeoutMs,
      }
      const literal = JSON.stringify(payload).replace(/</g, '\\u003c')
      const expression = `(async () => {
        const request = ${literal};
        const xsrf = (document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '';
        const headers = Object.assign({}, request.headers);
        if (xsrf) headers['x-xsrf-token'] = xsrf;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), request.timeoutMs || 45000);
        try {
          const response = await fetch(request.url, {
            method: request.method || 'POST',
            credentials: 'include',
            headers,
            body: request.body === null ? undefined : request.body,
            signal: controller.signal,
          });
          const text = await response.text();
          return { status: response.status, text };
        } finally {
          clearTimeout(timer);
        }
      })()`
      let result
      try {
        result = await page.evaluate(expression)
      } catch (error) {
        // A dead tab (crash, navigation, killed browser) is worth one retry.
        await stop('error')
        throw new Error(`浏览器内请求失败：${String(error?.message ?? error)}`)
      }
      lastUsedAt = now()
      scheduleIdleStop()
      if (!result || typeof result.text !== 'string') throw new Error('浏览器没有返回响应内容')
      return { status: Number(result.status) || 0, text: result.text }
    })
  }

  async function stop(reason = 'dispose') {
    clearIdleTimer()
    const active = session
    session = null
    if (active) active.close()
    const running = child
    child = null
    if (running) {
      try {
        running.kill()
      } catch {
        // already gone
      }
    }
    if (reason !== 'idle' && reason !== 'dispose' && reason !== 'failed') return
    if (reason === 'idle') logger?.info?.('paper-graph: PubScholar 浏览器闲置，已关闭')
  }

  function status() {
    const executable = lastExecutable || findBrowserExecutable(options.executablePath)
    return {
      available: executable !== null,
      running: session !== null && !session.closed,
      executable,
      idleMs: options.idleMs,
      lastUsedAt: lastUsedAt || null,
      lastError,
    }
  }

  /**
   * Applies new browser settings from the panel. A changed path or mode drops the
   * current tab, so the next search starts with the new binary.
   */
  async function configure(patch = {}) {
    const nextPath = typeof patch.executablePath === 'string' ? patch.executablePath.trim() : options.executablePath
    const nextHeadless = typeof patch.headless === 'boolean' ? patch.headless : options.headless
    const nextIdle = Number.isFinite(Number(patch.idleMs)) && Number(patch.idleMs) >= 0 ? Math.trunc(Number(patch.idleMs)) : options.idleMs
    const changed = nextPath !== options.executablePath || nextHeadless !== options.headless
    options.executablePath = nextPath
    options.headless = nextHeadless
    options.idleMs = nextIdle
    if (changed) await stop('configure')
    else scheduleIdleStop()
    return status()
  }

  return { requestText, fingerprint, stop, status, configure, origin }
}

/** Pulls the first PDF-looking URL out of a PubScholar item's link fields. */
export function pickPdfUrl(item) {
  const candidates = [...(Array.isArray(item?.local_links) ? item.local_links : []), ...(Array.isArray(item?.attachments) ? item.attachments : [])]
  for (const raw of candidates) {
    const url = typeof raw === 'string' ? raw : raw?.url ?? raw?.link ?? ''
    if (typeof url !== 'string' || url === '') continue
    if (/^https?:\/\/[^\s]*\.pdf(\?|$)/i.test(url)) return url
    if (/^https?:\/\/(file|download)\.scholarin\.cn\//i.test(url)) return url
    if (/^https?:\/\/pubscholar\.cn\/(files|hky\/api\/v2\/files)\?/i.test(url)) return url
  }
  return null
}
