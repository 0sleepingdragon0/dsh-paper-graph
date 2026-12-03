/**
 * Panel-driven intake: the browser hands us one PDF, we place it inside a
 * directory the user already configured and run the normal incremental index
 * for that single file.
 *
 * Why a job registry instead of answering inside the upload request: indexing
 * one paper calls the model (20–90 s), and a browser fetch that long is a bad
 * experience. The upload answers immediately with a job, the panel polls the
 * status route, and the graph reloads when the job reports done.
 *
 * Jobs live in memory only. A restart drops them; the file is already on disk,
 * so a normal `papergraph_index` run picks it up again.
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import { readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'

const MAX_BYTES = 50 * 1024 * 1024
const MAX_JOBS = 20
const PDF_MAGIC = '%PDF-'
/** Characters Windows rejects in a file name; also keeps `..` from surviving. */
const ILLEGAL_NAME = /[\u0000-\u001f<>:"/\\|?*]/g

function badRequest(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

const sha1Of = (bytes) => createHash('sha1').update(bytes).digest('hex')

/** Turns any user-supplied name into a bare, safe `*.pdf` file name. */
export function safePdfName(raw) {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(ILLEGAL_NAME, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '..') throw badRequest('文件名无效')
  const named = /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`
  if (named.length > 160) throw badRequest('文件名过长')
  return named
}

/** Resolves a file name inside `dir`, refusing anything that escapes it. */
export function resolveInside(dir, name) {
  const root = path.resolve(dir)
  const full = path.resolve(root, name)
  if (path.dirname(full) !== root) throw badRequest('文件名不能包含路径')
  return full
}

function snapshot(job) {
  return {
    id: job.id,
    state: job.state,
    file: path.basename(job.file),
    dir: job.dir,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    duplicate: job.duplicate,
    result: job.result,
    error: job.error,
  }
}

/**
 * @param options.ctx plugin context (model channel lives here)
 * @param options.config resolved config snapshot (limits, concurrency)
 * @param options.runtime lazy store handle
 * @param options.settings effective settings facade (owns the directory list)
 * @param options.indexCorpus the real indexer, injected so tests can stub it
 */
export function createIntake({ ctx, config, runtime, settings, logger, indexCorpus }) {
  const jobs = new Map()
  let counter = 0

  const directories = () => (Array.isArray(settings.indexPaths()) ? settings.indexPaths() : []).map((dir) => path.resolve(dir))

  /** Finds an already-imported copy of the same bytes in `dir` (same size first). */
  async function findDuplicate(dir, bytes) {
    const digest = sha1Of(bytes)
    let names
    try {
      names = await readdir(dir)
    } catch {
      return null
    }
    for (const name of names) {
      if (!/\.pdf$/i.test(name)) continue
      const full = path.join(dir, name)
      try {
        const info = await stat(full)
        if (!info.isFile() || info.size !== bytes.length) continue
        const existing = await readFileBytes(full)
        if (sha1Of(existing) === digest) return name
      } catch {
        // 单个文件读不了就当它不存在，继续找下一个。
      }
    }
    return null
  }

  async function runJob(job) {
    try {
      const store = await runtime.store()
      const result = await indexCorpus(ctx, config, store, logger, { paths: [job.file], maxPapers: 1 }, {})
      job.result = result
      job.state = result.added > 0 ? 'done' : result.skipped > 0 ? 'done' : 'failed'
      if (job.state === 'failed') job.error = result.failures?.[0]?.error ?? '索引没有产生任何论文'
    } catch (error) {
      job.state = 'failed'
      job.error = String(error?.message ?? error)
    } finally {
      job.finishedAt = new Date().toISOString()
    }
  }

  /**
   * Stores one uploaded PDF into a configured directory and starts indexing it.
   * @param payload.bytes raw file bytes
   * @param payload.fileName browser-supplied name (already decoded)
   * @param payload.dir optional target directory, must be one of the configured ones
   */
  async function add({ bytes, fileName, dir }) {
    const dirs = directories()
    if (dirs.length === 0) {
      throw badRequest('还没有配置论文目录：先到「设置 → 论文目录」填一个目录，再回来添加。')
    }
    const target = dir ? path.resolve(dir) : dirs[0]
    if (dirs.length > 0 && !dirs.includes(target)) throw badRequest('目标目录不在插件配置的论文目录里')

    if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw badRequest('没有收到文件内容')
    if (bytes.length > MAX_BYTES) throw badRequest(`文件太大（上限 ${Math.round(MAX_BYTES / 1024 / 1024)} MB）`)
    const head = Buffer.from(bytes.subarray(0, PDF_MAGIC.length)).toString('latin1')
    if (head !== PDF_MAGIC) throw badRequest('只支持 PDF（文件头不是 %PDF-）')

    const name = safePdfName(fileName)
    const full = resolveInside(target, name)

    const duplicate = await findDuplicate(target, bytes)
    if (duplicate !== null) {
      // Same bytes already sit in the directory: keep the existing name so the
      // user's own file naming wins, and skip the model calls entirely.
      return { file: path.join(target, duplicate), dir: target, duplicate: true, job: null }
    }

    const temporary = `${full}.part`
    await writeFile(temporary, bytes)
    await rename(temporary, full).catch(async (error) => {
      await unlink(temporary).catch(() => {})
      throw error
    })

    counter += 1
    const job = {
      id: `add-${Date.now().toString(36)}-${counter}`,
      file: full,
      dir: target,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      duplicate: false,
      result: null,
      error: null,
    }
    jobs.set(job.id, job)
    while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value)
    void runJob(job)
    return { file: full, dir: target, duplicate: false, job: snapshot(job) }
  }

  /** Returns one job by id (or null when it never existed / was pruned). */
  function status(id) {
    const job = jobs.get(String(id ?? ''))
    return job ? snapshot(job) : null
  }

  return { add, status, directories }
}

/** Small helper so tests can inject a fake reader without touching the fs. */
async function readFileBytes(full) {
  const { readFile } = await import('node:fs/promises')
  return readFile(full)
}
