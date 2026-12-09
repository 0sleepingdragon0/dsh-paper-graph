// 「站点导入」的目录健壮性测试：
//  1. 配置的论文目录不存在 → 自动创建，PDF 落下、状态 queued；
//  2. 目录根本无法创建（父路径是文件）→ 明确错误文案，而不是裸 ENOENT；
//  3. 没配目录 → 老文案「还没有配置论文目录」；
//  4. 没有全文的条目 → metadata-only + note，不算失败。
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createImporter } from '../src/import.js'

const root = await mkdtemp(path.join(os.tmpdir(), 'pg-import-dirs-'))
let failed = 0
const check = (label, ok, detail = '') => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

const pdfBytes = new Uint8Array(Buffer.from('%PDF-1.4\nfake\n'))
const paperDirectory = path.join(root, 'papers', 'nested')

const store = {
  papers: [],
  async snapshot() {
    return { papers: this.papers }
  },
  async putPaper(record) {
    this.papers.push(record)
  },
}
const runtime = { store: async () => store }
const config = { sources: { dailyImportLimit: 50 } }
const logger = { info() {}, warn() {}, error() {}, debug() {} }

function makeImporter(indexPaths, intake = null) {
  const hub = {
    http: {
      async fetchBinary() {
        return { bytes: pdfBytes, contentType: 'application/pdf' }
      },
    },
  }
  const realIntake =
    intake ??
    {
      async add({ bytes, fileName, dir }) {
        // 这里断言 import.js 已经把目录建出来，否则写文件会 ENOENT。
        const info = await stat(dir)
        if (!info.isDirectory()) throw new Error('not a directory')
        const file = path.join(dir, fileName)
        await writeFile(file, bytes)
        return { file, dir, duplicate: false, job: { id: 'job-1', state: 'running' } }
      },
    }
  return createImporter({
    ctx: {},
    config,
    runtime,
    settings: { indexPaths: () => indexPaths },
    intake: realIntake,
    hub,
    logger,
  })
}

const item = {
  sourceKey: 'k1',
  title: '自动建目录测试',
  authors: ['张三'],
  year: 2026,
  venue: '测试期刊',
  doi: '10.1000/test.1',
  pdfUrl: 'https://example.com/a.pdf',
  pageUrl: 'https://example.com/a',
}

// 1. 目录不存在 → 自动创建并下载
const importer = makeImporter([paperDirectory])
const result = await importer.importItems({ sourceId: 'arxiv', items: [item], dir: paperDirectory, limits: { dailyImportLimit: 50 } })
check('目录不存在时自动创建', (await stat(paperDirectory).then((info) => info.isDirectory()).catch(() => false)) === true, paperDirectory)
check('下载成功并进入索引队列', result.results[0]?.status === 'queued', JSON.stringify(result.results[0]))
check('计数正确', result.downloaded === 1 && result.failed === 0, `downloaded=${result.downloaded} failed=${result.failed}`)

// 2. 目录无法创建（父路径是文件）
const blocker = path.join(root, 'blocker')
await writeFile(blocker, 'x')
const badImporter = makeImporter([path.join(blocker, 'child')])
const bad = await badImporter.importItems({ sourceId: 'arxiv', items: [item], dir: path.join(blocker, 'child'), limits: { dailyImportLimit: 50 } })
const badError = bad.results[0]?.error ?? ''
check('无法创建目录时状态为 failed', bad.results[0]?.status === 'failed')
check('错误文案说明目录不可用', /论文目录不存在且无法创建/.test(badError), badError.slice(0, 120))

// 3. 没配目录
const emptyImporter = makeImporter([])
const empty = await emptyImporter.importItems({ sourceId: 'arxiv', items: [item], dir: '', limits: { dailyImportLimit: 50 } })
check('未配置目录时给出明确提示', /还没有配置论文目录/.test(empty.results[0]?.error ?? ''), empty.results[0]?.error ?? '')

// 4. 无全文 → metadata-only
const metaImporter = makeImporter([paperDirectory])
const meta = await metaImporter.importItems({
  sourceId: 'pubscholar',
  items: [{ ...item, sourceKey: 'k2', pdfUrl: null }],
  dir: paperDirectory,
  limits: { dailyImportLimit: 50 },
})
check('无全文条目只收元数据', meta.results[0]?.status === 'metadata-only', JSON.stringify(meta.results[0]))
check('无全文条目带说明', /没有可下载的全文/.test(meta.results[0]?.note ?? ''), meta.results[0]?.note ?? '')
check('无全文不计入 failed', meta.failed === 0 && meta.metadataOnly === 1, `failed=${meta.failed} metadataOnly=${meta.metadataOnly}`)

await rm(root, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL IMPORT-DIR CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`)
process.exitCode = failed === 0 ? 0 : 1
