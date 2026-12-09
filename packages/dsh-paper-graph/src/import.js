/**
 * Turning a search result into a node in the graph.
 *
 * Two outcomes, deliberately very different:
 *  - A PDF is available → download it into a configured paper directory and let
 *    the normal intake job index it (concepts, provenance, citation edges).
 *  - No PDF → write a `metadata-only` paper record. It shows up as a node so the
 *    user can see the paper exists in their map, but it carries no concepts,
 *    because every concept in this graph must quote the full text verbatim.
 *
 * Nothing here talks to the browser: the route hands over the selected items and
 * gets back one status per item, plus job ids for whatever is now indexing.
 */
import { mkdir } from 'node:fs/promises'

import { sha1Hex, paperIdFor, normalizeDoi, normalizeArxiv } from './ids.js'
import { safePdfName } from './intake.js'
import { SourceError, SOURCE_ERRORS } from './sources/http.js'

const PDF_MAGIC = '%PDF-'
const MAX_BYTES = 50 * 1024 * 1024
const MAX_ITEMS = 20

function badRequest(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

/** Deterministic id for a result that has neither a DOI nor an arXiv id. */
function fallbackPaperId(sourceId, sourceKey) {
  return sha1Hex(`src:${sourceId}:${String(sourceKey ?? '')}`).slice(0, 16)
}

/**
 * Normalises one item from the browser. The browser echoes back what the search
 * route returned, so this is mostly defensive: drop anything that is not a
 * plain string and recompute the identity from the identifiers, never trusting
 * a client-supplied paperId.
 */
export function normaliseItem(sourceId, raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('导入条目格式不对')
  const text = (value, max = 1000) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
  const title = text(raw.title, 400)
  if (title === '') throw badRequest('导入条目缺少标题')
  const arxivId = normalizeArxiv(text(raw.arxivId, 40)) || null
  const doi = normalizeDoi(text(raw.doi, 200)) || null
  const sourceKey = text(raw.sourceKey, 300)
  let id
  try {
    id = paperIdFor({ doi, arxivId })
  } catch {
    id = fallbackPaperId(sourceId, sourceKey || title)
  }
  const year = Number(raw.year)
  return {
    id,
    sourceId,
    sourceKey,
    title,
    authors: Array.isArray(raw.authors) ? raw.authors.filter((name) => typeof name === 'string' && name.trim() !== '').slice(0, 30) : [],
    year: Number.isFinite(year) && year >= 1400 && year <= 2200 ? Math.trunc(year) : null,
    venue: text(raw.venue, 200) || null,
    doi,
    arxivId,
    abstract: text(raw.abstract, 6000) || null,
    pageUrl: text(raw.pageUrl) || null,
    pdfUrl: /^https?:\/\//i.test(text(raw.pdfUrl)) ? text(raw.pdfUrl) : null,
  }
}

/**
 * @param options.ctx plugin context
 * @param options.config resolved plugin config
 * @param options.runtime lazy store handle
 * @param options.settings paper-directory settings facade (from createSettings)
 * @param options.intake the panel upload service (owns job registry + safe writes)
 * @param options.hub source hub (owns the HTTP layer)
 */
export function createImporter({ ctx, config, runtime, settings, intake, hub, logger }) {
  const daily = { day: null, count: 0 }

  function todayKey() {
    return new Date().toISOString().slice(0, 10)
  }

  function takeQuota(limit) {
    const day = todayKey()
    if (daily.day !== day) {
      daily.day = day
      daily.count = 0
    }
    if (daily.count >= limit) return false
    daily.count += 1
    return true
  }

  function quotaState(limit) {
    const day = todayKey()
    if (daily.day !== day) return { used: 0, limit, remaining: limit }
    return { used: daily.count, limit, remaining: Math.max(0, limit - daily.count) }
  }

  /** Writes or refreshes a metadata-only record for a result with no PDF. */
  async function writeMetadataOnly(store, item, existing) {
    const record = {
      id: item.id,
      title: item.title || existing?.title || '(untitled)',
      authors: item.authors.length > 0 ? item.authors : existing?.authors ?? [],
      year: item.year ?? existing?.year ?? null,
      venue: item.venue ?? existing?.venue ?? null,
      doi: item.doi ?? existing?.doi ?? null,
      arxivId: item.arxivId ?? existing?.arxivId ?? null,
      pdfPath: null,
      pdfSha1: null,
      textHash: null,
      abstract: item.abstract ?? existing?.abstract ?? null,
      concepts: existing?.concepts ?? [],
      refs: existing?.refs ?? [],
      cites: existing?.cites ?? [],
      status: 'metadata-only',
      error: null,
      indexedAt: existing?.indexedAt ?? null,
      sourceId: item.sourceId,
      pageUrl: item.pageUrl,
    }
    await store.putPaper(record)
    return record
  }

  /**
   * Imports the selected results.
   * @param payload.sourceId adapter id the items came from
   * @param payload.items results echoed back from the search route
   * @param payload.dir optional target directory (must be configured)
   */
  async function importItems({ sourceId, items, dir, limits }) {
    if (!Array.isArray(items) || items.length === 0) throw badRequest('没有选中任何条目')
    if (items.length > MAX_ITEMS) throw badRequest(`一次最多导入 ${MAX_ITEMS} 篇`)
    const dailyLimit = Number.isFinite(limits?.dailyImportLimit) ? limits.dailyImportLimit : 50

    const store = await runtime.store()
    const snapshot = await store.snapshot()
    const existingById = new Map((snapshot.papers ?? []).map((paper) => [paper.id, paper]))
    const configured = settings.indexPaths()
    const directories = []
    const directoryErrors = []
    for (const entry of configured) {
      try {
        // A configured directory may not exist yet (first run, a fresh drive,
        // a path the user typed ahead of time): create it here so a real
        // download does not die later with a bare ENOENT from writeFile.
        await mkdir(entry, { recursive: true })
        directories.push(entry)
      } catch (error) {
        directoryErrors.push(`论文目录不存在且无法创建：${entry}（${String(error?.message ?? error)}）`)
      }
    }

    const results = []
    let queued = 0
    let metadataOnly = 0
    let duplicates = 0
    let failed = 0
    let downloaded = 0

    for (const raw of items) {
      let item
      try {
        item = normaliseItem(sourceId, raw)
      } catch (error) {
        failed += 1
        results.push({ sourceKey: String(raw?.sourceKey ?? ''), title: String(raw?.title ?? ''), status: 'failed', error: String(error?.message ?? error) })
        continue
      }

      const existing = existingById.get(item.id)
      const alreadyFull = existing && ['indexed', 'parsed', 'extracted'].includes(existing.status)
      if (alreadyFull) {
        duplicates += 1
        results.push({ sourceKey: item.sourceKey, title: item.title, status: 'duplicate', paperId: item.id, note: '已在图里，未重复下载' })
        continue
      }

      if (!item.pdfUrl) {
        const record = await writeMetadataOnly(store, item, existing)
        existingById.set(record.id, record)
        metadataOnly += 1
        results.push({ sourceKey: item.sourceKey, title: item.title, status: 'metadata-only', paperId: record.id, note: '没有可下载的全文，只收录元数据' })
        continue
      }

      if (directories.length === 0) {
        failed += 1
        results.push({
          sourceKey: item.sourceKey,
          title: item.title,
          status: 'failed',
          error:
            configured.length === 0
              ? '还没有配置论文目录：先到「设置 → 论文目录」填一个目录'
              : (directoryErrors[0] ?? '论文目录不可用：检查「设置 → 论文目录」'),
        })
        continue
      }

      if (!takeQuota(dailyLimit)) {
        failed += 1
        results.push({
          sourceKey: item.sourceKey,
          title: item.title,
          status: 'failed',
          error: `今天的导入额度已用完（上限 ${dailyLimit} 篇），可在站点接入里调整或明天再试`,
        })
        continue
      }

      try {
        const { bytes, contentType } = await hub.http.fetchBinary({
          sourceId,
          url: item.pdfUrl,
          headers: { accept: 'application/pdf' },
          minIntervalMs: 1000,
        })
        if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('下载到的内容为空')
        if (bytes.length > MAX_BYTES) throw new Error(`文件太大（上限 ${Math.round(MAX_BYTES / 1024 / 1024)} MB）`)
        const head = Buffer.from(bytes.subarray(0, PDF_MAGIC.length)).toString('latin1')
        if (head !== PDF_MAGIC) {
          throw new Error(`不是 PDF（站点返回 ${contentType || '未知类型'}），可能被重定向到登录页`)
        }
        downloaded += 1
        const added = await intake.add({ bytes, fileName: safePdfName(`${item.title}.pdf`), dir })
        if (added.duplicate) {
          duplicates += 1
          results.push({
            sourceKey: item.sourceKey,
            title: item.title,
            status: 'duplicate',
            paperId: item.id,
            file: added.file,
            note: '同一份 PDF 已经在目录里',
          })
        } else {
          queued += 1
          results.push({ sourceKey: item.sourceKey, title: item.title, status: 'queued', paperId: item.id, job: added.job, file: added.file })
        }
      } catch (error) {
        failed += 1
        const code = error instanceof SourceError ? error.code : null
        results.push({
          sourceKey: item.sourceKey,
          title: item.title,
          status: 'failed',
          error: String(error?.message ?? error),
          ...(code ? { code } : {}),
        })
      }
    }

    return {
      sourceId,
      dir: directories[0] ?? null,
      results,
      queued,
      metadataOnly,
      duplicates,
      failed,
      downloaded,
      quota: quotaState(dailyLimit),
    }
  }

  return { importItems, quotaState: () => quotaState(limitsOf(config)) }
}

function limitsOf(config) {
  return { dailyImportLimit: Number.isFinite(config?.sources?.dailyImportLimit) ? config.sources.dailyImportLimit : 50 }
}
