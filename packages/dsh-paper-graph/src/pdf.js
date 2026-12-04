// PDF 解析：文本层 / 文件指纹 / 目录扫描 / 元数据 / 参考文献。
// 仅依赖插件内已 vendored 的 unpdf（内部封装 pdf.js），不引入其它第三方包。

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { extractText, getDocumentProxy } from 'unpdf'

const MIN_TEXT_LAYER_CHARS = 200
const DEFAULT_MAX_PAPERS = 500
const MAX_AUTHORS = 30
const MAX_REFERENCES = 300
const MAX_ABSTRACT_CHARS = 4000
const MAX_REFERENCE_AUTHORS = 6

// arXiv 侧边竖排标识被 pdf.js 抽出后，编号与版本号之间可能没有分隔，统一按“首次出现”处理。
const ARXIV_ID_RE = /(?:arXiv:\s*)?(\d{4}\.\d{4,5})(v\d+)?/i
const ARXIV_PREFIXED_RE = /arXiv[:\s]*(\d{4}\.\d{4,5})(v\d+)?/i
const DOI_RE = /10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/
const MARKER_CHARS_RE = /[∗†‡*]/g
const INSTITUTION_RE = /(?:universit(?:y|é|à|at)|institute|instituto|college|school|department|dept\.?|laborator(?:y|ies)|\bresearch\b|\bgoogle\b|\bmicrosoft\b|\bopenai\b|\bdeepmind\b|\bfacebook\b|\bmeta ai\b|\bibm\b|\bnvidia\b|\bamazon\b|\bapple\b|\binc\.?|\bcorp\.?|\bltd\.?|\bgmbh\b|\bcenter\b|\bcentre\b|\bacademy\b|\buniversity\b)/i
const NAME_PARTICLES = new Set(['van', 'von', 'de', 'der', 'del', 'della', 'da', 'di', 'du', 'dos', 'das', 'le', 'la', 'ter', 'ten'])
const REFERENCE_HEADING_RE = /^\s*(?:(?:\d{1,2}|[IVX]{1,4})[.)]\s*)?(?:references(?:\s+and\s+notes)?|bibliography)\s*$/i
const APPENDIX_LINE_RE = /^\s*(?:appendix|appendices)\b/i
const PAGE_APPENDIX_HEADING_RE = /^\s*[A-Z]\.\s+[A-Z][a-z]+(?:\s+[A-Za-z][\p{L}\p{N}-]*)*$/u
const NUMBERED_REFERENCE_RE = /^\s*(?:\[\d{1,3}\]|\d{1,3}\.\s+[\p{Lu}])/u
const KEYED_REFERENCE_RE = /^\s*\[[A-Za-z][A-Za-z0-9+.\-]{1,15}\]/
const REFERENCE_ENTRY_START_RE = new RegExp(`${NUMBERED_REFERENCE_RE.source}|${KEYED_REFERENCE_RE.source}`, 'u')
// 作者起始行：姓氏可长可短，允许 "Wilson L Taylor" 这种单字母中间名。
const AUTHOR_YEAR_START_RE = /^[\p{Lu}][\p{L}'’.-]+(?:\s*,\s*|\s+)\p{Lu}[\p{L}'’.-]*/u
const NON_AUTHOR_LINE_RE = /^(?:In|Proceedings|arXiv|CoRR|Advances|Journal|Conference|Technical|IEEE|ACM|Springer|Cambridge|MIT|Oxford|URL|Retrieved|Available|Fig(?:ure)?|Table|Appendix|Abstract|Keywords|We|The|This|These)\b/i

// ---------------------------------------------------------------------------
// 文本归一化
// ---------------------------------------------------------------------------

// 折叠空白、去连字符换行，段落之间保留空行。
export function normalizeWhitespace(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  let value = text.replace(/\r\n?/g, '\n')
  // 只处理“小写字母-换行-小写字母”的排版断词，避免误伤跨行的复合词。
  value = value.replace(/(\p{Ll})-\n\s*(\p{Ll})/gu, '$1$2')
  const paragraphs = value.split(/\n{2,}/)
  return paragraphs
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph.length > 0)
    .join('\n\n')
}

// ---------------------------------------------------------------------------
// 文件级工具
// ---------------------------------------------------------------------------

// 流式计算文件 SHA-1，返回 40 位小写十六进制。
export async function fileSha1(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha1')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', (error) => {
      reject(new Error(`读取文件失败 ${filePath}: ${messageOf(error)}`, { cause: error }))
    })
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

// 提取 PDF 文本层，逐页返回；扫描件（无文字层）由 hasTextLayer 标记。
export async function extractPdf(filePath) {
  let buffer
  try {
    buffer = await readFile(filePath)
  } catch (error) {
    throw new Error(`读取 PDF 失败 ${filePath}: ${messageOf(error)}`, { cause: error })
  }
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer))
    const result = await extractText(pdf, { mergePages: false })
    const rawPages = Array.isArray(result.text) ? result.text : [result.text]
    const pages = rawPages.map((text, index) => ({
      index,
      text: typeof text === 'string' ? text : ''
    }))
    const text = pages.map((page) => page.text).join('\n\n')
    const printableChars = (text.match(/[^\s]/g) ?? []).length
    return {
      pages,
      text,
      pageCount: pages.length,
      hasTextLayer: pages.length >= 1 && printableChars >= MIN_TEXT_LAYER_CHARS
    }
  } catch (error) {
    throw new Error(`解析 PDF 失败 ${filePath}: ${messageOf(error)}`, { cause: error })
  }
}

// 递归扫描 PDF：只收 .pdf（大小写不敏感），按路径排序，达到 maxPapers 即停止遍历。
export async function scanPdfs(rootDir, options = {}) {
  const requested = Number(options && options.maxPapers)
  const maxPapers = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : DEFAULT_MAX_PAPERS
  const pdfPaths = []
  await collectPdfPaths(rootDir, pdfPaths, maxPapers)
  pdfPaths.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  const results = []
  for (const pdfPath of pdfPaths.slice(0, maxPapers)) {
    try {
      const info = await stat(pdfPath)
      results.push({ pdfPath, sha1: await fileSha1(pdfPath), bytes: info.size })
    } catch {
      // 单个文件无法读取时跳过，不影响整体扫描。
    }
  }
  return results
}

async function collectPdfPaths(directory, out, limit) {
  if (out.length >= limit) return
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  for (const entry of entries) {
    if (out.length >= limit) return
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      await collectPdfPaths(fullPath, out, limit)
    } else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
      out.push(fullPath)
    }
  }
}

// ---------------------------------------------------------------------------
// 元数据
// ---------------------------------------------------------------------------

export function parseMetadata({ text = '', pages = [], fileName = '' } = {}) {
  const fallback = {
    title: fallbackTitle(fileName),
    authors: [],
    year: null,
    venue: null,
    doi: null,
    arxivId: null,
    abstract: null
  }
  try {
    const pageList = Array.isArray(pages) && pages.length > 0
      ? pages
      : [{ index: 0, text: typeof text === 'string' ? text : '' }]
    const firstPageText = pageText(pageList[0])
    const fullText = typeof text === 'string' && text.length > 0
      ? text
      : pageList.map((page) => pageText(page)).join('\n\n')

    const arxivId = findArxivId(firstPageText) ?? findArxivId(fullText)
    const doi = findDoi(firstPageText) ?? findDoi(fullText)
    const titleInfo = findTitle(firstPageText)
    const title = titleInfo.title || fallback.title
    const authors = findAuthors(firstPageText, titleInfo)
    const abstract = findAbstract(pageList)
    const year = findYear({ firstPageText, fullText, arxivId })
    const venue = findVenue(firstPageText)

    return { title: title || 'Untitled', authors, year, venue, doi, arxivId, abstract }
  } catch {
    return fallback
  }
}

function findArxivId(text) {
  if (!text) return null
  const prefixed = text.match(ARXIV_PREFIXED_RE)
  if (prefixed) return prefixed[1]
  const plain = text.match(ARXIV_ID_RE)
  return plain ? plain[1] : null
}

function findDoi(text) {
  if (!text) return null
  const match = text.match(DOI_RE)
  return match ? match[0].replace(/[.,;:]+$/, '') : null
}

function findTitle(firstPageText) {
  const lines = toLines(firstPageText).filter((line) => line.length > 0)
  const abstractIndex = lines.findIndex((line) => /^abstract\b/i.test(line))
  const limit = abstractIndex > 0 ? Math.min(abstractIndex, 80) : Math.min(lines.length, 60)
  for (let i = 0; i < limit; i += 1) {
    if (!looksLikeTitleLine(lines[i])) continue
    const block = [lines[i]]
    let cursor = i
    while (block.length < 3 && cursor + 1 < limit) {
      const next = lines[cursor + 1]
      if (!looksLikeTitleLine(next)) break
      if (isStrongAuthorLine(next)) break
      if (isWeakAuthorLine(next)) {
        const after = lines[cursor + 2]
        if (!after || looksLikeAffiliationLine(after) || /^abstract\b/i.test(after)) break
      }
      block.push(next)
      cursor += 1
    }
    const follower = lines[cursor + 1]
    if (!follower) continue
    const followedByAuthor = looksLikeAuthorLine(follower)
    const followedByAbstract = /^abstract\b/i.test(follower)
    if (!followedByAuthor && !followedByAbstract) continue
    const title = cleanTitle(block.join(' '))
    if (title.length < 10) continue
    return { title, startIndex: i, endIndex: cursor }
  }
  return { title: null, startIndex: -1, endIndex: -1 }
}

function looksLikeTitleLine(line) {
  if (typeof line !== 'string') return false
  const value = line.trim()
  if (value.length < 10 || value.length > 200) return false
  if (/@/.test(value)) return false
  if (/https?:\/\/|www\./i.test(value)) return false
  if (/[∗†‡]/.test(value)) return false
  if (/^(?:abstract|introduction|references|bibliography|keywords|appendix|appendices|figure|table|contents|proceedings of|published as|preprint|under review|copyright|provided|permission|license|arxiv|doi|journal|conference|workshop|supplementary)\b/i.test(value)) {
    return false
  }
  if (/[.!?]$/.test(value)) return false
  if (!/\p{L}/u.test(value)) return false
  if (value === value.toUpperCase()) return false
  if (looksLikeAffiliationLine(value)) return false
  if (value.split(/\s+/).filter(Boolean).length < 2) return false
  return /^[\p{Lu}\p{N}]/u.test(value)
}

function cleanTitle(value) {
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s+-\s*$/g, '')
    .replace(/^[\s,;:.]+|[\s,;:.]+$/g, '')
    .trim()
}

function fallbackTitle(fileName) {
  const base = typeof fileName === 'string' && fileName.length > 0 ? path.basename(fileName) : ''
  const stem = base.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return stem.length > 0 ? stem : 'Untitled'
}

function findAuthors(firstPageText, titleInfo) {
  if (!titleInfo || titleInfo.endIndex < 0) return []
  const lines = toLines(firstPageText)
  let abstractIndex = lines.findIndex((line, index) => index > titleInfo.endIndex && /^abstract\b/i.test(line))
  if (abstractIndex < 0) abstractIndex = Math.min(lines.length, titleInfo.endIndex + 41)
  const region = lines.slice(titleInfo.endIndex + 1, abstractIndex)
  const authors = []
  for (const line of region) {
    if (!line) continue
    if (looksLikeAffiliationLine(line)) continue
    if (/^(?:abstract|[∗†‡])/i.test(line)) continue
    if (/equal contribution|work performed|author contributions|corresponding author|now at|currently at|listing order|author order/i.test(line)) {
      continue
    }
    for (const candidate of splitAuthorLine(line)) {
      const name = cleanAuthorName(candidate)
      if (!name) continue
      if (authors.some((existing) => existing.toLowerCase() === name.toLowerCase())) continue
      authors.push(name)
      if (authors.length >= MAX_AUTHORS) return authors
    }
  }
  return authors
}

function splitAuthorLine(line) {
  const normalized = line.replace(MARKER_CHARS_RE, '|')
  const segments = normalized
    .split('|')
    .flatMap((segment) => segment.split(/,|\band\b/))
  const result = []
  for (const segment of segments) {
    let value = segment.replace(/\s+/g, ' ').trim()
    if (!value) continue
    value = value.replace(/\bet al\.?/gi, '').replace(/^[\s,;:.]+|[\s,;:.]+$/g, '').trim()
    if (!value) continue
    if (looksLikeAffiliationLine(value)) continue
    const words = value.split(/\s+/)
    if (words.length >= 4 && words.every(isNameToken)) {
      const pairs = splitNameRun(words)
      if (pairs.length > 1) {
        result.push(...pairs)
        continue
      }
    }
    result.push(value)
  }
  return result
}

// 把 "Jacob Devlin Ming-Wei Chang Kenton Lee Kristina Toutanova" 这类无分隔姓名行拆成姓名。
// 仅在整行都是“姓名 token”且数量为偶数（或可借助中间名缩写配对）时启用，避免误拆标题。
function splitNameRun(words) {
  const units = []
  for (let i = 0; i < words.length; i += 1) {
    const token = words[i]
    const next = words[i + 1]
    const isInitial = /^\p{Lu}\.$/u.test(token) || /^\p{Lu}\p{Ll}{1,3}\.$/u.test(token)
    if (isInitial && next) {
      units.push(`${token} ${next}`)
      i += 1
      continue
    }
    units.push(token)
  }
  if (units.length < 4 || units.length % 2 !== 0) return [words.join(' ')]
  const pairs = []
  for (let i = 0; i < units.length; i += 2) pairs.push(`${units[i]} ${units[i + 1]}`)
  return pairs
}

function cleanAuthorName(value) {
  let name = value.replace(MARKER_CHARS_RE, ' ').replace(/\s+/g, ' ').trim()
  name = name.replace(/^[\s,;:.]+|[\s,;:.]+$/g, '')
  if (!name || name.length < 2 || name.length > 80) return null
  if (!/\p{L}/u.test(name)) return null
  if (/@|https?:|www\./i.test(name)) return null
  if (/[\[\]{}<>]/.test(name)) return null
  if (/\d{4}/.test(name)) return null
  if (/^(?:and|et al\.?)$/i.test(name)) return null
  if (/equal contribution|work performed|author contributions/i.test(name)) return null
  if (looksLikeAffiliationLine(name)) return null
  return name
}

function isNameToken(token) {
  if (!token) return false
  if (/^[\p{Lu}][\p{L}\p{N}'’.-]*$/u.test(token)) return true
  return NAME_PARTICLES.has(token.toLowerCase())
}

function looksLikeAuthorLine(line) {
  if (typeof line !== 'string') return false
  const value = line.trim()
  if (value.length < 2 || value.length > 200) return false
  if (/@|https?:\/\/|www\./i.test(value)) return false
  if (looksLikeAffiliationLine(value)) return false
  const cleaned = value.replace(MARKER_CHARS_RE, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return false
  if (/[.!?]$/.test(cleaned)) return false
  if (/\d{4}/.test(cleaned)) return false
  const tokens = cleaned.split(/\s+/)
  if (tokens.length < 2 || tokens.length > 20) return false
  if (!tokens.every(isNameToken)) return false
  return tokens.filter((token) => /^\p{Lu}[\p{L}'’.-]*$/u.test(token)).length >= 2
}

function isStrongAuthorLine(line) {
  const cleaned = (line ?? '').replace(MARKER_CHARS_RE, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return false
  if (/\d{4}/.test(cleaned)) return false
  if (looksLikeAffiliationLine(cleaned)) return false
  if (/,/.test(cleaned)) {
    const tokens = cleaned.split(/\s+/)
    return tokens.filter((token) => isNameToken(token.replace(/,$/, ''))).length >= 4
  }
  const tokens = cleaned.split(/\s+/)
  return tokens.length >= 4 && tokens.every(isNameToken)
}

function isWeakAuthorLine(line) {
  return looksLikeAuthorLine(line) && !isStrongAuthorLine(line)
}

function looksLikeAffiliationLine(value) {
  if (typeof value !== 'string') return false
  const line = value.trim()
  if (!line) return false
  if (/@/.test(line)) return true
  if (/^(?:https?:\/\/|www\.)/i.test(line)) return true
  if (/^(?:abstract|keywords?|ccs concepts|introduction|references)\b/i.test(line)) return true
  if (INSTITUTION_RE.test(line) && line.split(/\s+/).length <= 12) return true
  return false
}

function findAbstract(pageList) {
  const joined = pageList.slice(0, 3).map((page) => pageText(page)).join('\n')
  const lines = toLines(joined)
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (/^abstract\b/i.test(lines[i])) {
      start = i
      break
    }
  }
  if (start < 0) return null
  const collected = []
  const inline = lines[start].replace(/^abstract\b[\s:—–-]*/i, '').trim()
  if (inline) collected.push(inline)
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i].replace(/\s+/g, ' ').trim()
    if (!line) continue
    if (/^(?:\d{1,2}\.?|[IVX]{1,4}\.?)\s*introduction\b/i.test(line) || /^introduction\b/i.test(line)) break
    if (/^[∗†‡]/.test(line)) break
    if (/^(?:keywords?|ccs concepts|index terms|arxiv:|©|copyright\b|all rights reserved)/i.test(line)) break
    if (/^(?:published as|proceedings of|author contributions|equal contribution)/i.test(line)) break
    collected.push(line)
    if (collected.join(' ').length > MAX_ABSTRACT_CHARS * 2) break
  }
  const abstract = normalizeWhitespace(collected.join('\n'))
  if (!abstract) return null
  return abstract.length > MAX_ABSTRACT_CHARS ? abstract.slice(0, MAX_ABSTRACT_CHARS).trim() : abstract
}

function findYear({ firstPageText, fullText, arxivId }) {
  const fromArxiv = arxivId ? yearFromArxivId(arxivId) : null
  if (fromArxiv !== null) return fromArxiv

  const copyright = findCopyrightYear(firstPageText)
  if (copyright !== null) return copyright

  const published = (fullText ?? '').match(/Published as a conference paper at[^\n]*?((?:19|20)\d{2})/i)
  if (published) return Number(published[1])

  const arxivDate = (fullText ?? '').match(/arXiv:\s*\d{4}\.\d{4,5}v?\d*\s+\[[^\]]+\]\s+(\d{1,2}\s+\w{3}\s+\d{4})/i)
  if (arxivDate) {
    const year = arxivDate[1].match(/\d{4}/)
    if (year) return Number(year[0])
  }
  return null
}

function yearFromArxivId(arxivId) {
  const yy = Number(arxivId.slice(0, 2))
  const mm = Number(arxivId.slice(2, 4))
  if (!Number.isFinite(yy) || !Number.isFinite(mm)) return null
  if (mm < 1 || mm > 12) return null
  let year = 2000 + yy
  if (year > 2026) year = 1900 + yy
  return year >= 1990 && year <= 2026 ? year : null
}

function findCopyrightYear(firstPageText) {
  if (!firstPageText) return null
  for (const line of toLines(firstPageText)) {
    if (!/©|copyright|all rights reserved/i.test(line)) continue
    const year = line.match(/(?:19|20)\d{2}/)
    if (year) return Number(year[0])
  }
  return null
}

function findVenue(firstPageText) {
  if (!firstPageText) return null
  let match = firstPageText.match(/Published as a conference paper at\s+([^\n.]+)/i)
  if (match) return cleanVenue(match[1])
  match = firstPageText.match(/Proceedings of the ([^\n]{0,80})/i)
  if (match) return cleanVenue(`Proceedings of the ${match[1]}`)
  match = firstPageText.match(/\b(NeurIPS|NIPS|ICLR|ICML|ACL|EMNLP|NAACL|CVPR|ICCV|ECCV|AAAI|IJCAI)\s*['’]?\s*((?:19|20)\d{2})\b/i)
  if (match) return `${normalizeVenueName(match[1])} ${match[2]}`
  match = firstPageText.match(/Conference on Neural Information Processing Systems[^\n]*?\(?(?:NIPS|NeurIPS)\s*((?:19|20)\d{2})/i)
  if (match) return `NeurIPS ${match[1]}`
  return null
}

function normalizeVenueName(name) {
  const lower = name.toLowerCase()
  if (lower === 'nips' || lower === 'neurips') return 'NeurIPS'
  if (lower === 'iclr') return 'ICLR'
  if (lower === 'icml') return 'ICML'
  return name.toUpperCase()
}

function cleanVenue(value) {
  const venue = value.replace(/\s+/g, ' ').replace(/[\s,;.]+$/, '').trim()
  return venue.length > 80 ? `${venue.slice(0, 80).trim()}…` : venue
}

// ---------------------------------------------------------------------------
// 参考文献
// ---------------------------------------------------------------------------

export function parseReferences({ text = '', pages = [] } = {}) {
  try {
    const pageList = Array.isArray(pages) && pages.length > 0
      ? pages
      : [{ index: 0, text: typeof text === 'string' ? text : '' }]
    const heading = findReferenceHeading(pageList)
    if (!heading) return []
    const collected = collectReferenceLines(pageList, heading)
    if (collected.length === 0) return []
    const mode = collected.filter((line) => REFERENCE_ENTRY_START_RE.test(line)).length >= 3 ? 'marker' : 'author-year'
    const rawEntries = aggregateReferenceLines(collected, mode)
    const references = []
    for (const rawLines of rawEntries) {
      const reference = buildReference(rawLines)
      if (reference) references.push(reference)
      if (references.length >= MAX_REFERENCES) break
    }
    return references
  } catch {
    return []
  }
}

function findReferenceHeading(pageList) {
  for (let p = pageList.length - 1; p >= 0; p -= 1) {
    const lines = toLines(pageText(pageList[p]))
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (REFERENCE_HEADING_RE.test(lines[i])) return { page: p, line: i }
    }
  }
  return null
}

function collectReferenceLines(pageList, heading) {
  const collected = []
  for (let p = heading.page; p < pageList.length; p += 1) {
    const lines = toLines(pageText(pageList[p]))
    const start = p === heading.page ? heading.line + 1 : 0
    const nonEmpty = lines.slice(start).map((line) => line.trim()).filter(Boolean)
    if (p > heading.page) {
      const firstLine = nonEmpty[0] ?? ''
      // 附录页常以 “A. 标题式短语” 开头；即使该页正文含 [41] 这类引用编号，
      // 也必须在进入正文前截断，否则附录内容会被并进最后一条参考文献。
      if (PAGE_APPENDIX_HEADING_RE.test(firstLine)) break
      const pageHasEntryStart = nonEmpty.some((line) => REFERENCE_ENTRY_START_RE.test(line))
      const yearCount = nonEmpty.filter((line) => /(?:19|20)\d{2}/.test(line)).length
      // 参考文献之后的图表/附录页通常既没有条目编号，也很少出现年份。
      if (!pageHasEntryStart && yearCount < 3) break
    }
    let truncated = false
    for (let i = start; i < lines.length; i += 1) {
      const line = lines[i].trim()
      if (!line) continue
      if (APPENDIX_LINE_RE.test(line)) {
        truncated = true
        break
      }
      if (/^\d{1,4}$/.test(line)) continue // 页眉/页脚页码
      collected.push(line)
    }
    if (truncated) break
  }
  return collected
}

function aggregateReferenceLines(lines, mode) {
  const entries = []
  let current = null
  let previousLine = ''
  for (const line of lines) {
    const startsEntry = mode === 'marker'
      ? REFERENCE_ENTRY_START_RE.test(line)
      : (current === null || /[.!?]$/.test(previousLine)) && AUTHOR_YEAR_START_RE.test(line) && !NON_AUTHOR_LINE_RE.test(line)
    if (startsEntry) {
      if (current) entries.push(current)
      current = [line]
    } else if (current) {
      current.push(line)
    }
    previousLine = line
  }
  if (current) entries.push(current)
  return entries
}

function buildReference(rawLines) {
  const raw = rawLines.join(' ').replace(/\s+/g, ' ').trim()
  if (raw.length < 20) return null
  const body = raw.replace(/^\s*(?:\[[^\]]{1,20}\]|\d{1,3}\.)\s*/, '')
  return {
    raw,
    title: extractReferenceTitle(body),
    year: extractReferenceYear(raw),
    doi: findDoi(raw),
    arxivId: extractReferenceArxivId(raw),
    authors: extractReferenceAuthors(body)
  }
}

function extractReferenceTitle(body) {
  const boundary = findAuthorTitleBoundary(body)
  if (boundary < 0) return null
  let rest = body.slice(boundary).replace(/^[.\s]+/, '').trim()
  if (!rest) return null
  rest = rest.replace(/[.\s]+$/, '')
  const title = rest.split(/\.\s/)[0].replace(/\s+/g, ' ').trim()
  if (!title || title.length < 2) return null
  if (/^(?:In|Proceedings|arXiv|CoRR|Advances|Journal|Technical|IEEE|ACM)\b/i.test(title)) return null
  return title.length > 300 ? `${title.slice(0, 300).trim()}…` : title
}

function extractReferenceYear(raw) {
  const cleaned = raw
    .replace(/10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/g, ' ')
    .replace(/arXiv[:\s]*\d{4}\.\d{4,5}(?:v\d+)?/gi, ' ')
    .replace(/\b(?:19|20)\d{2}\.\d{4,5}\b/g, ' ')
  const years = cleaned.match(/(?:19|20)\d{2}/g)
  if (!years || years.length === 0) return null
  return Number(years[years.length - 1])
}

function extractReferenceArxivId(raw) {
  const prefixed = raw.match(/arXiv[:\s]*(\d{4}\.\d{4,5})(v\d+)?/i)
  if (prefixed) return prefixed[1]
  const abs = raw.match(/\babs\/(\d{4}\.\d{4,5})(v\d+)?/i)
  return abs ? abs[1] : null
}

function extractReferenceAuthors(body) {
  const boundary = findAuthorTitleBoundary(body)
  const authorPart = (boundary >= 0 ? body.slice(0, boundary) : body).trim()
  if (!authorPart) return []
  return authorPart
    .replace(/\bet al\.?/gi, '')
    .replace(/^[\s,;:.]+|[\s,;:.]+$/g, '')
    .split(/,|\band\b/)
    .map((name) => name.replace(/\s+/g, ' ').replace(/^[\s,;:.]+|[\s,;:.]+$/g, '').trim())
    .filter((name) => name.length >= 2 && name.length <= 80 && /\p{L}/u.test(name))
    .slice(0, MAX_REFERENCE_AUTHORS)
}

// 作者与标题的分界：句点后接大写字母/数字，且该句点不是姓名缩写（如 "Y. Bengio"）。
function findAuthorTitleBoundary(text) {
  const regex = /\.\s+(?=[\p{Lu}\p{N}])/gu
  let match = regex.exec(text)
  while (match !== null) {
    const prefix = text.slice(0, match.index)
    const token = prefix.match(/(?:^|\s)([\p{L}.]+)$/u)
    if (token && (/^\p{Lu}\.$/u.test(token[1]) || /^\p{Lu}\p{Ll}{1,3}\.$/u.test(token[1]))) {
      match = regex.exec(text)
      continue
    }
    return match.index
  }
  return -1
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function pageText(page) {
  if (!page) return ''
  return typeof page.text === 'string' ? page.text : ''
}

function toLines(text) {
  return String(text ?? '').split(/\r?\n/).map((line) => line.trim())
}

function messageOf(error) {
  if (error && typeof error.message === 'string') return error.message
  return String(error)
}
