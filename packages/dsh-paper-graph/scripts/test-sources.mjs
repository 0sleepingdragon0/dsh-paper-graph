/**
 * Checks for the external-site layer, runnable without DSH or the network:
 * `node scripts/test-sources.mjs`.
 *
 * Everything network-shaped is injected (fetch, sleep, clock), so this suite
 * covers the parts that actually break in production: XML/JSON parsing, polite
 * rate limiting, cache hits, typed errors, and what the importer does with a
 * result that has no PDF.
 */
import assert from 'node:assert/strict'
import { parseArxivFeed } from '../src/sources/arxiv.js'
import { mapWork, rebuildAbstract, pickPdf } from '../src/sources/openalex.js'
import { mapItem } from '../src/sources/crossref.js'
import { mapPaper } from '../src/sources/semanticscholar.js'
import { toResult, cleanText } from '../src/sources/pubscholar.js'
import { makeSignature, makeNonce, findBrowserExecutable, pickPdfUrl } from '../src/browser.js'
import { createSourceHub } from '../src/sources/index.js'
import { SourceError, SOURCE_ERRORS, normaliseQuery } from '../src/sources/http.js'
import { mergeSourceResults, pageHasMore } from '../src/sources/merge.js'
import { createSourceSettings } from '../src/source-settings.js'
import { createImporter } from '../src/import.js'
import { paperIdFor } from '../src/ids.js'

let passed = 0
const failures = []

function check(name, fn) {
  try {
    const value = fn()
    if (value instanceof Promise) throw new Error('use awaitCheck for async checks')
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}: ${error.message}`)
  }
}

async function awaitCheck(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}: ${error.message}`)
  }
}

const ARXIV_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All You Need
  </title>
    <summary>  The dominant sequence transduction models are based on complex recurrent or
convolutional neural networks. We propose the Transformer.
  </summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.5555/3295222.3295349</arxiv:doi>
    <arxiv:journal_ref xmlns:arxiv="http://arxiv.org/schemas/atom">NeurIPS 2017</arxiv:journal_ref>
    <link title="pdf" href="http://arxiv.org/pdf/1706.03762v7" rel="related" type="application/pdf"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/1810.04805v2</id>
    <published>2018-10-11T00:00:00Z</published>
    <title>BERT: Pre-training of Deep Bidirectional Transformers</title>
    <summary>We introduce a new language representation model.</summary>
    <author><name>Jacob Devlin</name></author>
    <link title="pdf" href="http://arxiv.org/pdf/1810.04805v2"/>
  </entry>
</feed>`

console.log('\n== 解析器 ==')
check('arXiv Atom：标题折行合并、作者、年份、DOI、PDF 链接', () => {
  const results = parseArxivFeed(ARXIV_FEED)
  assert.equal(results.length, 2)
  const first = results[0]
  assert.equal(first.title, 'Attention Is All You Need')
  assert.equal(first.authors.length, 2)
  assert.equal(first.authors[1], 'Noam Shazeer')
  assert.equal(first.year, 2017)
  assert.equal(first.arxivId, '1706.03762')
  assert.equal(first.doi, '10.5555/3295222.3295349')
  assert.equal(first.venue, 'NeurIPS 2017')
  assert.equal(first.pdfUrl, 'http://arxiv.org/pdf/1706.03762v7')
  assert.equal(first.pageUrl, 'https://arxiv.org/abs/1706.03762v7')
  assert.ok(first.abstract.startsWith('The dominant sequence'))
})

check('OpenAlex：倒排摘要还原 + OA PDF 优先', () => {
  const abstract = rebuildAbstract({ We: [0], propose: [1], Transformer: [2] })
  assert.equal(abstract, 'We propose Transformer')
  const mapped = mapWork({
    id: 'https://openalex.org/W2963403868',
    display_name: 'Attention is All you Need',
    publication_year: 2017,
    doi: 'https://doi.org/10.5555/3295222.3295349',
    authorships: [{ author: { display_name: 'Ashish Vaswani' } }],
    primary_location: { source: { display_name: 'NeurIPS' }, pdf_url: null },
    best_oa_location: null,
    open_access: { oa_url: 'https://example.org/paper.pdf' },
  })
  assert.equal(mapped.sourceKey, 'W2963403868')
  assert.equal(mapped.doi, '10.5555/3295222.3295349')
  assert.equal(mapped.pdfUrl, 'https://example.org/paper.pdf')
  assert.equal(mapped.venue, 'NeurIPS')
})

// `best_oa_location.pdf_url` is not guaranteed to be a PDF: NeurIPS items point
// at `…-Abstract.html`, and `oa_url` often wraps a doi.org redirect. Downloading
// those burns a request and then fails the `%PDF-` check, so pickPdf filters them.
check('OpenAlex：拒绝落地页与 doi 重定向', () => {
  assert.equal(pickPdf({ best_oa_location: { pdf_url: 'https://proceedings.neurips.cc/x-Abstract.html' } }), null)
  assert.equal(pickPdf({ open_access: { oa_url: 'https://arxiv.org/abs/1706.03762' } }), null)
  assert.equal(pickPdf({ open_access: { oa_url: 'https://doi.org/10.1609/aaai.v34i07.6693' } }), null)
  assert.equal(pickPdf({ best_oa_location: { pdf_url: 'https://arxiv.org/pdf/1706.03762' } }), 'https://arxiv.org/pdf/1706.03762')
  assert.equal(
    pickPdf({ open_access: { oa_url: 'https://doi.org/10.1/x' }, best_oa_location: { pdf_url: 'https://example.org/a.pdf' } }),
    'https://example.org/a.pdf',
  )
})

check('Crossref：DOI/年份/作者拆分', () => {
  const mapped = mapItem({
    DOI: '10.1000/XYZ',
    title: ['A Paper'],
    author: [{ given: 'Ada', family: 'Lovelace' }, { name: 'The Consortium' }],
    issued: { 'date-parts': [[2019, 3]] },
    'container-title': ['Journal of Tests'],
    link: [{ URL: 'https://example.org/a.pdf', 'content-type': 'application/pdf' }],
  })
  assert.equal(mapped.doi, '10.1000/xyz')
  assert.deepEqual(mapped.authors, ['Ada Lovelace', 'The Consortium'])
  assert.equal(mapped.year, 2019)
  assert.equal(mapped.venue, 'Journal of Tests')
  assert.equal(mapped.pdfUrl, 'https://example.org/a.pdf')
})

check('Semantic Scholar：externalIds 与 openAccessPdf', () => {
  const mapped = mapPaper({
    paperId: 'abc123',
    title: 'A Paper',
    year: 2020,
    venue: 'ICML',
    authors: [{ name: 'Ada Lovelace' }],
    externalIds: { DOI: '10.1/ABC', ArXiv: '2001.00001' },
    openAccessPdf: { url: 'https://example.org/s2.pdf' },
  })
  assert.equal(mapped.doi, '10.1/abc')
  assert.equal(mapped.arxivId, '2001.00001')
  assert.equal(mapped.pdfUrl, 'https://example.org/s2.pdf')
})

console.log('\n== 限流、缓存与错误 ==')
function makeClock() {
  let time = 1000
  return { now: () => time, advance: (ms) => (time += ms) }
}

await awaitCheck('arXiv 两次请求之间保持 3 秒间隔', async () => {
  const clock = makeClock()
  const waits = []
  const calls = []
  const fetchImpl = async () => {
    calls.push(clock.now())
    return new Response(ARXIV_FEED, { status: 200 })
  }
  const hub = createSourceHub({
    config: { sources: { enabled: ['arxiv'] } },
    readCredentials: async () => ({}),
    fetchImpl,
    sleep: async (ms) => {
      waits.push(ms)
      clock.advance(ms)
    },
    now: clock.now,
  })
  await hub.search('arxiv', { text: 'transformer', limit: 2 })
  await hub.search('arxiv', { text: 'resnet', limit: 2 })
  assert.equal(calls.length, 2)
  assert.ok(waits.some((ms) => ms >= 3000), `expected a >=3000ms wait, got ${JSON.stringify(waits)}`)
})

await awaitCheck('相同搜索命中缓存，不再请求站点', async () => {
  const clock = makeClock()
  let calls = 0
  const hub = createSourceHub({
    config: { sources: { enabled: ['arxiv'], cacheTtlMs: 60000 } },
    readCredentials: async () => ({}),
    fetchImpl: async () => {
      calls += 1
      return new Response(ARXIV_FEED, { status: 200 })
    },
    sleep: async (ms) => clock.advance(ms),
    now: clock.now,
  })
  const first = await hub.search('arxiv', { text: 'transformer', limit: 2 })
  const second = await hub.search('arxiv', { text: 'transformer', limit: 2 })
  assert.equal(calls, 1)
  assert.equal(first.results.length, second.results.length)
})

await awaitCheck('resolvePdf：条目自带 PDF 直接返回，不联网', async () => {
  let calls = 0
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({}),
    fetchImpl: async () => {
      calls += 1
      return new Response('{}', { status: 200 })
    },
    sleep: async () => {},
  })
  const resolved = await hub.resolvePdf({ pdfUrl: 'https://example.org/paper.pdf', doi: '10.1234/x' })
  assert.deepEqual(resolved, { pdfUrl: 'https://example.org/paper.pdf', via: 'item' })
  assert.equal(calls, 0)
})

await awaitCheck('resolvePdf：按 DOI 找 OpenAlex 开放副本并带上 mailto', async () => {
  let requested = ''
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({ mailto: 'a@b.c' }),
    fetchImpl: async (url) => {
      requested = String(url)
      return new Response(
        JSON.stringify({ best_oa_location: { pdf_url: 'https://repo.example/x.pdf' }, open_access: { oa_url: 'https://landing.example/x' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
    sleep: async () => {},
  })
  const resolved = await hub.resolvePdf({ doi: 'https://doi.org/10.1234/ABC' })
  assert.equal(resolved.pdfUrl, 'https://repo.example/x.pdf')
  assert.equal(resolved.via, 'openalex')
  assert.ok(requested.includes('/works/https://doi.org/10.1234/ABC'), requested)
  assert.ok(requested.includes('mailto=a%40b.c'), requested)
})

await awaitCheck('resolvePdf：没有 DOI 或查不到时安静返回空', async () => {
  let calls = 0
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({}),
    fetchImpl: async () => {
      calls += 1
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    sleep: async () => {},
  })
  assert.deepEqual(await hub.resolvePdf({ title: 'only a title' }), { pdfUrl: null, via: null })
  assert.equal(calls, 0)
  assert.deepEqual(await hub.resolvePdf({ doi: '10.5555/zzz' }), { pdfUrl: null, via: null })
  assert.equal(calls, 1)
})

await awaitCheck('resolvePdf：拒绝落地页，改取 locations 里的 PDF', async () => {
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({}),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          best_oa_location: null,
          open_access: { oa_url: 'https://publisher.example/article/42' },
          locations: [{ pdf_url: 'https://repo.example/42.pdf' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    sleep: async () => {},
  })
  assert.deepEqual(await hub.resolvePdf({ doi: '10.1234/landing' }), { pdfUrl: 'https://repo.example/42.pdf', via: 'openalex' })
})

await awaitCheck('resolvePdf：只有落地页时安静返回空', async () => {
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({}),
    fetchImpl: async () =>
      new Response(JSON.stringify({ open_access: { oa_url: 'https://hal.example/hal-123' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    sleep: async () => {},
  })
  assert.deepEqual(await hub.resolvePdf({ doi: '10.1234/paywalled' }), { pdfUrl: null, via: null })
})

// A burst limit is often just a short window (arXiv sends bare 429s), so one
// polite retry after `Retry-After` is worth it — but a second 429 must give up
// instead of hammering the site.
await awaitCheck('429 重试一次后仍失败就报限流', async () => {
  let calls = 0
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({}),
    fetchImpl: async () => {
      calls += 1
      return new Response('nope', { status: 429 })
    },
    sleep: async () => {},
  })
  await assert.rejects(
    () => hub.search('openalex', { text: 'transformer' }),
    (error) => error instanceof SourceError && error.code === SOURCE_ERRORS.RATE_LIMITED,
  )
  assert.equal(calls, 2)
})

await awaitCheck('429 之后重试成功就照常返回结果', async () => {
  let calls = 0
  const hub = createSourceHub({
    config: { sources: { enabled: ['openalex'] } },
    readCredentials: async () => ({}),
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })
      return new Response(JSON.stringify({ results: [{ title: 'X', publication_year: 2020 }] }), { status: 200 })
    },
    sleep: async () => {},
  })
  const found = await hub.search('openalex', { text: 'transformer' })
  assert.equal(calls, 2)
  assert.equal(found.results.length, 1)
})

await awaitCheck('未启用的站点给出明确错误', async () => {
  const hub = createSourceHub({ config: { sources: { enabled: ['arxiv'] } }, readCredentials: async () => ({}), sleep: async () => {} })
  await assert.rejects(
    () => hub.search('crossref', { text: 'x' }),
    (error) => error instanceof SourceError && error.code === SOURCE_ERRORS.NOT_ENABLED,
  )
})

await awaitCheck('空搜索词被判为 BAD_QUERY', async () => {
  const hub = createSourceHub({ config: { sources: { enabled: ['arxiv'] } }, readCredentials: async () => ({}), sleep: async () => {} })
  await assert.rejects(
    () => hub.search('arxiv', { text: '   ' }),
    (error) => error instanceof SourceError && error.code === SOURCE_ERRORS.BAD_QUERY,
  )
})

console.log('\n== 分页（加载更多）==')

await awaitCheck('normaliseQuery 收敛 page：默认 1、0 变 1、超上限变 20', () => {
  assert.equal(normaliseQuery('transformer').page, 1)
  assert.equal(normaliseQuery('transformer', 10, { page: 0 }).page, 1)
  assert.equal(normaliseQuery('transformer', 10, { page: -3 }).page, 1)
  assert.equal(normaliseQuery('transformer', 10, { page: 2.9 }).page, 2)
  assert.equal(normaliseQuery('transformer', 10, { page: 99 }).page, 20)
})

await awaitCheck('page 映射到各站参数：arXiv start / Crossref offset / S2 offset / OpenAlex page', async () => {
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(String(url))
    if (String(url).includes('arxiv.org')) return new Response(ARXIV_FEED, { status: 200 })
    if (String(url).includes('crossref.org')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
    if (String(url).includes('semanticscholar.org')) return new Response(JSON.stringify({ data: [] }), { status: 200 })
    if (String(url).includes('openalex.org')) return new Response(JSON.stringify({ results: [] }), { status: 200 })
    throw new Error(`unexpected ${url}`)
  }
  const hub = createSourceHub({
    config: { sources: { enabled: ['arxiv', 'crossref', 'semanticscholar', 'openalex'], cacheTtlMs: 0 } },
    readCredentials: async () => ({}),
    fetchImpl,
    sleep: async () => {},
  })
  await hub.search('arxiv', { text: 'transformer', limit: 2, page: 3 })
  await hub.search('crossref', { text: 'transformer', limit: 2, page: 3 })
  await hub.search('semanticscholar', { text: 'transformer', limit: 2, page: 3 })
  await hub.search('openalex', { text: 'transformer', limit: 2, page: 3 })
  const arxivUrl = urls.find((url) => url.includes('arxiv.org'))
  const crossrefUrl = urls.find((url) => url.includes('crossref.org'))
  const s2Url = urls.find((url) => url.includes('semanticscholar.org'))
  const openalexUrl = urls.find((url) => url.includes('openalex.org'))
  assert.ok(arxivUrl.includes('start=4'), `arXiv 第 3 页应为 start=4：${arxivUrl}`)
  assert.ok(crossrefUrl.includes('offset=4'), `Crossref 第 3 页应为 offset=4：${crossrefUrl}`)
  assert.ok(s2Url.includes('offset=4'), `S2 第 3 页应为 offset=4：${s2Url}`)
  assert.ok(openalexUrl.includes('page=3'), `OpenAlex 第 3 页应为 page=3：${openalexUrl}`)
})

await awaitCheck('PubScholar 把 page 放进请求体', async () => {
  let body = null
  const browser = {
    status: () => ({ running: true, ready: true }),
    fingerprint: async () => 'FINGER123',
    requestText: async (options) => {
      body = options.body
      return { status: 200, text: JSON.stringify({ content: [] }) }
    },
  }
  const hub = createSourceHub({
    config: { sources: { enabled: ['pubscholar'] } },
    readCredentials: async () => ({}),
    browser,
    sleep: async () => {},
  })
  await hub.search('pubscholar', { text: '机器学习', limit: 5, page: 4 })
  assert.equal(body?.page, 4)
  assert.equal(body?.size, 5)
  const clamped = await hub.search('pubscholar', { text: '机器学习', limit: 30, page: 1 })
  assert.equal(clamped.query.limit, 20, '站点单页上限 20 应回写到 query.limit')
  assert.equal(body?.size, 20)
})

await awaitCheck('追加分页会去重，满页才算还有下一页', () => {
  const first = [
    { sourceKey: 'a', title: 'A' },
    { sourceKey: 'b', title: 'B' },
  ]
  const second = [
    { sourceKey: 'b', title: 'B again' },
    { sourceKey: 'c', title: 'C' },
  ]
  const merged = mergeSourceResults(first, second)
  assert.deepEqual(merged.map((item) => item.sourceKey), ['a', 'b', 'c'])
  assert.equal(merged.find((item) => item.sourceKey === 'b').title, 'B')
  assert.equal(pageHasMore(new Array(5).fill({ sourceKey: 'x' }), 5), true)
  assert.equal(pageHasMore([{ sourceKey: 'a' }], 5), false)
  assert.equal(pageHasMore([], 5), false)
})

console.log('\n== 站点设置 ==')
function fakeCtx({ record = null, configEdits = [] } = {}) {
  const ctx = {
    _record: record,
    fiber: { entry: {} },
    get(name) {
      if (name === 'credentials') {
        return {
          async readRecord() {
            return ctx._record
          },
          async modifyRecord(key, mutate) {
            const next = await mutate(ctx._record)
            if (next !== undefined) ctx._record = next
            return ctx._record
          },
        }
      }
      if (name === 'configEditor') {
        return {
          async edit(entry, change) {
            configEdits.push(change({}))
          },
        }
      }
      return undefined
    },
  }
  return ctx
}

await awaitCheck('读取站点目录：五个站点、默认开关、密钥掩码', async () => {
  const ctx = fakeCtx({
    record: { kind: 'grant', payload: { mailto: 'dev@example.com', secrets: { 'semanticscholar.apiKey': 'sk-s2-abcdefgh1234' } } },
  })
  const settings = createSourceSettings({ ctx, config: { sources: { enabled: ['arxiv', 'openalex'] } } })
  const read = await settings.read()
  assert.equal(read.sites.length, 5)
  assert.equal(read.sites.find((site) => site.id === 'arxiv').enabled, true)
  assert.equal(read.sites.find((site) => site.id === 'semanticscholar').enabled, false)
  const pub = read.sites.find((site) => site.id === 'pubscholar')
  assert.equal(pub.requiresBrowser, true)
  assert.equal(pub.providesPdf, true)
  assert.equal(pub.credentials.length, 0)
  assert.deepEqual(read.browserSettings, { path: '', headless: true, idleMs: 180000 })
  assert.equal(read.mailto, 'dev@example.com')
  const field = read.sites.find((site) => site.id === 'semanticscholar').credentials[0]
  assert.equal(field.configured, true)
  assert.equal(field.hintValue, 'sk-***1234')
  assert.ok(!JSON.stringify(read).includes('sk-s2-abcdefgh1234'))
})

await awaitCheck('保存站点设置：开关/邮箱/上限/密钥都落到配置与凭据', async () => {
  const edits = []
  const ctx = fakeCtx({ configEdits: edits })
  const settings = createSourceSettings({ ctx, config: { sources: { enabled: ['arxiv'] } } })
  const saved = await settings.write({
    enabled: ['arxiv', 'openalex'],
    mailto: 'me@example.org',
    searchLimit: 5,
    dailyImportLimit: 7,
    credential: { siteId: 'semanticscholar', key: 'apiKey', value: 'sk-new-key-9876' },
  })
  assert.deepEqual(saved.enabled, ['arxiv', 'openalex'])
  assert.equal(saved.searchLimit, 5)
  assert.equal(saved.dailyImportLimit, 7)
  assert.equal(edits.length, 1)
  assert.deepEqual(edits[0].sources.enabled, ['arxiv', 'openalex'])
  assert.equal(edits[0].sources.mailto, 'me@example.org')
  const field = saved.sites.find((site) => site.id === 'semanticscholar').credentials[0]
  assert.equal(field.hintValue, 'sk-***9876')
})

await awaitCheck('非法邮箱/上限被拒绝', async () => {
  const ctx = fakeCtx()
  const settings = createSourceSettings({ ctx, config: { sources: {} } })
  await assert.rejects(() => settings.write({ mailto: 'not-an-email' }), /邮箱格式不对/)
  await assert.rejects(() => settings.write({ searchLimit: 999 }), /1–50/)
  await assert.rejects(() => settings.write({ enabled: ['nope'] }), /未知站点/)
})

console.log('\n== 导入 ==')
function fakeStore(papers = []) {
  const map = new Map(papers.map((paper) => [paper.id, paper]))
  return {
    map,
    async snapshot() {
      return { papers: [...map.values()], concepts: [], citationEdges: [], conceptPapers: [], conceptEdges: [], meta: null }
    },
    async putPaper(record) {
      map.set(record.id, record)
    },
  }
}

function fakeIntake({ duplicate = false } = {}) {
  const added = []
  return {
    added,
    async add(payload) {
      added.push(payload)
      if (duplicate) return { file: 'C:/library/existing.pdf', dir: 'C:/library', duplicate: true, job: null }
      return {
        file: `C:/library/${payload.fileName}`,
        dir: 'C:/library',
        duplicate: false,
        job: { id: 'add-1', state: 'running', file: payload.fileName },
      }
    },
  }
}

await awaitCheck('无全文的结果写成 metadata-only 节点', async () => {
  const store = fakeStore()
  const intake = fakeIntake()
  const importer = createImporter({
    ctx: {},
    config: { sources: { dailyImportLimit: 50 } },
    runtime: { store: async () => store },
    settings: { indexPaths: () => ['C:/library'] },
    intake,
    hub: { http: { fetchBinary: async () => ({ bytes: new Uint8Array(), contentType: '' }) } },
  })
  const result = await importer.importItems({
    sourceId: 'openalex',
    items: [{ sourceKey: 'W1', title: 'A Paper Without PDF', doi: '10.1/abc', year: 2021, pageUrl: 'https://doi.org/10.1/abc' }],
    limits: { dailyImportLimit: 50 },
  })
  assert.equal(result.metadataOnly, 1)
  assert.equal(result.results[0].status, 'metadata-only')
  const stored = [...store.map.values()][0]
  assert.equal(stored.status, 'metadata-only')
  assert.equal(stored.pageUrl, 'https://doi.org/10.1/abc')
  assert.equal(stored.sourceId, 'openalex')
  assert.equal(intake.added.length, 0)
})

await awaitCheck('有 PDF 的结果下载后交给 intake 入队', async () => {
  const store = fakeStore()
  const intake = fakeIntake()
  const downloads = []
  const importer = createImporter({
    ctx: {},
    config: { sources: {} },
    runtime: { store: async () => store },
    settings: { indexPaths: () => ['C:/library'] },
    intake,
    hub: {
      http: {
        async fetchBinary(options) {
          downloads.push(options.url)
          return { bytes: Buffer.from('%PDF-1.7 fake'), contentType: 'application/pdf' }
        },
      },
    },
  })
  const result = await importer.importItems({
    sourceId: 'arxiv',
    items: [{ sourceKey: '1706.03762', title: 'Attention Is All You Need', arxivId: '1706.03762', pdfUrl: 'https://arxiv.org/pdf/1706.03762v7' }],
    limits: { dailyImportLimit: 50 },
  })
  assert.equal(result.queued, 1)
  assert.equal(downloads.length, 1)
  assert.equal(intake.added.length, 1)
  assert.equal(intake.added[0].fileName, 'Attention Is All You Need.pdf')
  assert.equal(result.results[0].status, 'queued')
})

await awaitCheck('已在图里的论文不重复下载', async () => {
  const attentionId = paperIdFor({ arxivId: '1706.03762' })
  const store = fakeStore([{ id: attentionId, status: 'indexed', title: 'Attention Is All You Need' }])
  const intake = fakeIntake()
  const importer = createImporter({
    ctx: {},
    config: { sources: {} },
    runtime: { store: async () => store },
    settings: { indexPaths: () => ['C:/library'] },
    intake,
    hub: { http: { fetchBinary: async () => { throw new Error('should not download') } } },
  })
  const result = await importer.importItems({
    sourceId: 'arxiv',
    items: [{ sourceKey: '1706.03762', title: 'Attention Is All You Need', arxivId: '1706.03762', pdfUrl: 'https://arxiv.org/pdf/1706.03762v7' }],
    limits: { dailyImportLimit: 50 },
  })
  assert.equal(result.duplicates, 1)
  assert.equal(intake.added.length, 0)
})

await awaitCheck('没有论文目录时明确报错', async () => {
  const importer = createImporter({
    ctx: {},
    config: { sources: {} },
    runtime: { store: async () => fakeStore() },
    settings: { indexPaths: () => [] },
    intake: fakeIntake(),
    hub: { http: { fetchBinary: async () => { throw new Error('should not download') } } },
  })
  const result = await importer.importItems({
    sourceId: 'arxiv',
    items: [{ sourceKey: '1', title: 'X', arxivId: '1706.03762', pdfUrl: 'https://arxiv.org/pdf/1706.03762' }],
    limits: { dailyImportLimit: 50 },
  })
  assert.equal(result.failed, 1)
  assert.match(result.results[0].error, /论文目录/)
})

await awaitCheck('每日导入额度生效', async () => {
  const importer = createImporter({
    ctx: {},
    config: { sources: {} },
    runtime: { store: async () => fakeStore() },
    settings: { indexPaths: () => ['C:/library'] },
    intake: fakeIntake(),
    hub: { http: { fetchBinary: async () => ({ bytes: Buffer.from('%PDF-1.7 x'), contentType: 'application/pdf' }) } },
  })
  const items = Array.from({ length: 3 }, (_, index) => ({
    sourceKey: `s${index}`,
    title: `Paper ${index}`,
    arxivId: `1706.0376${index}`,
    pdfUrl: `https://arxiv.org/pdf/1706.0376${index}`,
  }))
  const result = await importer.importItems({ sourceId: 'arxiv', items, limits: { dailyImportLimit: 1 } })
  assert.equal(result.queued, 1)
  assert.equal(result.failed, 2)
  assert.match(result.results[1].error, /额度已用完/)
})

console.log('\n== PubScholar（浏览器桥） ==')
check('签名：sha1(排序后 salt+timestamp+nonce)', () => {
  const signature = makeSignature('1700000000000', 'AB12CD')
  assert.match(signature, /^[0-9a-f]{40}$/)
  assert.equal(signature, makeSignature('1700000000000', 'AB12CD'))
  assert.notEqual(signature, makeSignature('1700000000001', 'AB12CD'))
})

check('nonce 是六位大写十六进制', () => {
  assert.match(makeNonce(), /^[0-9A-F]{6}$/)
})

check('标题与摘要去掉高亮标签与实体', () => {
  assert.equal(cleanText('<span class="highlight">图神经</span>网络&amp;故障'), '图神经网络&故障')
  assert.equal(cleanText(undefined), '')
})

check('只有可下载的链接才算全文', () => {
  assert.equal(pickPdfUrl({ local_links: ['https://file.scholarin.cn/preview2/abc'] }), 'https://file.scholarin.cn/preview2/abc')
  assert.equal(pickPdfUrl({ local_links: [{ url: 'https://example.com/paper.pdf' }] }), 'https://example.com/paper.pdf')
  assert.equal(pickPdfUrl({ local_links: ['https://pubscholar.cn/#/detail?id=x'] }), null)
  assert.equal(pickPdfUrl({}), null)
})

check('结果映射：作者去重、年份收敛、官方链接进 pageUrl', () => {
  const item = {
    id: '6fa598846ccbe98a0812df526c469bc9',
    title: '<span class="highlight">Transformer</span> 故障诊断',
    authors: ['张三', '张三', { name: '李四' }],
    year: '2023',
    source: '中国电机工程学报',
    doi: '10.13334/j.0258-8013.pcsee.2023.01.001',
    abstracts: '<span class="highlight">摘要</span>内容',
    local_links: ['https://file.scholarin.cn/preview2/aa/bb.pdf'],
    links: [{ url: 'https://www.pcsee.org/CN/10.13334/j.0258-8013.pcsee.2023.01.001' }],
  }
  const mapped = toResult(item, 3)
  assert.equal(mapped.sourceKey, '6fa598846ccbe98a0812df526c469bc9')
  assert.equal(mapped.title, 'Transformer 故障诊断')
  assert.deepEqual(mapped.authors, ['张三', '李四'])
  assert.equal(mapped.year, 2023)
  assert.equal(mapped.venue, '中国电机工程学报')
  assert.equal(mapped.doi, '10.13334/j.0258-8013.pcsee.2023.01.001')
  assert.equal(mapped.abstract, '摘要内容')
  assert.equal(mapped.pdfUrl, 'https://file.scholarin.cn/preview2/aa/bb.pdf')
  assert.equal(mapped.pageUrl, 'https://www.pcsee.org/CN/10.13334/j.0258-8013.pcsee.2023.01.001')
  assert.equal(mapped.rank, 3)
})

check('没有标题的记录被丢弃', () => {
  assert.equal(toResult({ id: 'x' }), null)
})

check('浏览器探测：显式路径不存在时返回 null', () => {
  assert.equal(findBrowserExecutable('C:/definitely/not/here.exe'), null)
})

console.log('')
if (failures.length > 0) {
  console.error(`FAILED ${failures.length} / ${passed + failures.length} checks`)
  for (const failure of failures) console.error(failure.error)
  process.exit(1)
}
console.log(`ALL SOURCE CHECKS PASSED (${passed})`)
