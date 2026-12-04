// 自测脚本：对 4 篇样例 PDF 跑通文本提取、元数据与参考文献解析。
// 运行：& 'D:\NodeJS\node.exe' scripts/test-pdf.mjs

import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  extractPdf,
  fileSha1,
  parseMetadata,
  parseReferences
} from '../src/pdf.js'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const samplesDir = process.env.PAPER_GRAPH_SAMPLES ?? path.resolve(scriptDir, '../../../samples')
const samples = ['attention.pdf', 'bert.pdf', 'gpt3.pdf', 'resnet.pdf']

const failures = []

function check(condition, message) {
  if (!condition) failures.push(message)
}

function clip(text, length) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > length ? `${value.slice(0, length)}…` : value
}

for (const file of samples) {
  const pdfPath = path.join(samplesDir, file)
  console.log(`\n===== ${file} =====`)
  try {
    const extracted = await extractPdf(pdfPath)
    const sha1 = await fileSha1(pdfPath)
    const metadata = parseMetadata({
      text: extracted.text,
      pages: extracted.pages,
      fileName: file
    })
    const references = parseReferences({ text: extracted.text, pages: extracted.pages })

    console.log(`pageCount      : ${extracted.pageCount}`)
    console.log(`hasTextLayer   : ${extracted.hasTextLayer}`)
    console.log(`sha1           : ${sha1}`)
    console.log(`title          : ${metadata.title}`)
    console.log(`authors        : ${metadata.authors.length} (${metadata.authors.slice(0, 3).join(' | ') || '-'})`)
    console.log(`year           : ${metadata.year ?? 'null'}`)
    console.log(`venue          : ${metadata.venue ?? 'null'}`)
    console.log(`doi            : ${metadata.doi ?? 'null'}`)
    console.log(`arxivId        : ${metadata.arxivId ?? 'null'}`)
    console.log(`abstractLength : ${metadata.abstract ? metadata.abstract.length : 0}`)
    console.log(`references     : ${references.length}`)
    console.log(`ref[0]         : ${references[0] ? clip(references[0].raw, 80) : '(none)'}`)
    console.log(`ref[last]      : ${references.length > 0 ? clip(references[references.length - 1].raw, 80) : '(none)'}`)

    const title = (metadata.title ?? '').trim()
    check(title.length > 0, `${file}: title 为空`)
    check(!/^abstract\b/i.test(title), `${file}: title 不应是 Abstract`)
    check(extracted.pageCount > 5, `${file}: pageCount 应大于 5，实际 ${extracted.pageCount}`)
    check(references.length >= 8, `${file}: references 应至少 8 条，实际 ${references.length}`)
    check(sha1.length === 40 && /^[0-9a-f]{40}$/.test(sha1), `${file}: sha1 不是 40 位小写 hex`)
  } catch (error) {
    failures.push(`${file}: 解析抛异常 ${error && error.message ? error.message : error}`)
    console.error(`ERROR ${file}:`, error)
  }
}

if (failures.length > 0) {
  console.error('\nFAILED:')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exitCode = 1
} else {
  console.log('\nALL SAMPLES OK')
}
