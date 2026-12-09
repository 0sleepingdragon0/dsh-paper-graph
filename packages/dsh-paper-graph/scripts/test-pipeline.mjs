// 端到端自测：不依赖 DSH 运行时，用桩模型跑通「索引 → 查询 → 路径 → 导出」。
// 用法：node scripts/test-pipeline.mjs [samplesDir]
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../src/config.js'
import { openStore } from '../src/storage.js'
import { registerTools } from '../src/tools.js'

const samplesDir = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../../samples')
const home = await mkdtemp(join(tmpdir(), 'paper-graph-test-'))
process.env.DSH_HOME = home

const logger = {
  info: (msg) => console.log(`[info] ${msg}`),
  warn: (msg) => console.log(`[warn] ${msg}`),
  error: (msg) => console.log(`[error] ${msg}`),
  debug: () => {},
}

/** Build a model answer whose quotes are literal slices of the prompt text. */
function stubAnswer(prompt) {
  const body = prompt.slice(prompt.indexOf('Paper text (verbatim'))
  const clean = body.replace(/\s+/g, ' ')
  const sentences = clean
    .split(/(?<=[.!?])\s+(?=[A-Z(])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 90 && sentence.length <= 240)
  const chosen = sentences.slice(0, 6)
  const concepts = chosen.map((sentence, index) => {
    const words = sentence.split(' ').filter((word) => /^[A-Za-z][A-Za-z-]{3,}$/.test(word))
    const first = words[index % Math.max(1, words.length)] ?? 'model'
    const second = words[(index * 3 + 5) % Math.max(1, words.length)] ?? 'attention'
    return {
      name: `${first} ${second}`.toLowerCase(),
      aliases: [],
      role: ['defines', 'uses', 'extends'][index % 3],
      quote: sentence.slice(0, 170),
      section: '1 Introduction',
      page: 1,
    }
  })
  const relations = concepts.slice(1).map((concept, index) => ({
    a: concepts[index].name,
    b: concept.name,
    type: 'related',
    rationale: 'stub relation',
  }))
  return JSON.stringify({ concepts, relations })
}

const stubLlm = {
  listProviders: () => ['stub'],
  async *stream(request) {
    const user = request.messages?.at(-1)?.content?.[0]?.text ?? ''
    const answer = stubAnswer(user)
    for (let index = 0; index < answer.length; index += 900) {
      yield { type: 'text-delta', text: answer.slice(index, index + 900) }
    }
    yield { type: 'usage', usage: { inputTokens: Math.ceil(user.length / 4), outputTokens: Math.ceil(answer.length / 4) } }
    yield { type: 'finish', kind: 'done' }
  },
}

const fakeCtx = {
  logger,
  tools: { register: (definition) => { registered.set(definition.name, definition); return () => registered.delete(definition.name) } },
  get(name) {
    if (name === 'llm') return stubLlm
    return undefined
  },
  effect: (factory) => {
    const dispose = factory()
    return () => (typeof dispose === 'function' ? dispose() : undefined)
  },
}
const registered = new Map()

const config = resolveConfig({
  storage: 'file',
  indexPaths: [samplesDir],
  llmSource: 'host',
  concepts: { min: 4, max: 8 },
  llm: { provider: 'stub', model: 'stub', concurrency: 2, maxInputTokensPerPaper: 20000 },
})
const store = await openStore(fakeCtx, config, logger)
// 多图谱库：空库不允许写入，先建一张图（与面板里点「新建图谱」等价）。
await store.createGraph('流水线自测图')
const runtime = { store: async () => store, config }
registerTools({ ctx: fakeCtx, config, runtime, logger })

const call = async (name, args) => {
  const definition = registered.get(name)
  if (!definition) throw new Error(`工具 ${name} 没有注册`)
  const value = await definition.execute(args)
  return value
}

const failures = []
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

try {
  const indexed = await call('papergraph_index', { path: samplesDir, force: true })
  console.log(`\n== index ==\n${indexed.markdown}\n`)
  if (indexed.failures?.length) console.log('failures:', JSON.stringify(indexed.failures.slice(0, 4), null, 2))
  check('索引到 4 篇论文', indexed.papers === 4, `papers=${indexed.papers} added=${indexed.added} failed=${indexed.failed}`)
  check('概念已建立', indexed.concepts > 0, `concepts=${indexed.concepts}`)
  check('引文边已建立', indexed.citationEdges > 0, `citationEdges=${indexed.citationEdges}`)

  const again = await call('papergraph_index', { path: samplesDir })
  check('重复索引幂等跳过', again.added === 0 && again.skipped === 4, `added=${again.added} skipped=${again.skipped}`)

  const conceptName = (await store.snapshot()).concepts[0]?.name
  const concept = await call('papergraph_concept', { name: conceptName, includeDefinitions: true, limit: 5 })
  console.log(`\n== concept ==\n${concept.markdown}\n`)
  check('概念查询返回定义句', concept.markdown.includes('定义与出处') && /^ {2}> .+/m.test(concept.markdown), concept.markdown.split('\n')[0])

  const paper = await call('papergraph_paper', { query: 'Attention Is All You Need', section: 'concepts' })
  check('论文查询命中', /Attention/i.test(paper.markdown), paper.markdown.split('\n')[0])

  const missing = await call('papergraph_concept', { name: 'zzz nonexistent concept' })
  check('未知概念给出候选', /没有|候选/.test(missing.markdown), missing.markdown.split('\n')[0])

  const path = await call('papergraph_path', { from: 'attention', to: 'residual connections', maxHops: 4 })
  check('路径查询有结果或明确说明', typeof path.markdown === 'string' && path.markdown.length > 0, path.markdown.split('\n')[0])

  const outputPath = join(home, 'galaxy.html')
  const exported = await call('papergraph_export', { outputPath })
  const html = await readFile(outputPath, 'utf8')
  check('导出 HTML 存在', html.length > 100000, `${Math.round(html.length / 1024)} KB`)
  // 只认可真正会发起网络请求的引用；vendored 库注释里的 MIT 许可证 URL 不算资源引用。
  const resourceRefs = [
    /<script[^>]+\bsrc=/i,
    /<link[^>]+\bhref=/i,
    /<img[^>]+\bsrc=/i,
    /@import\s/i,
    /\burl\(\s*['"]?https?:/i,
    /\bfetch\(\s*['"`]https?:/i,
  ].filter((pattern) => pattern.test(html))
  check('导出无外链资源引用', resourceRefs.length === 0, resourceRefs.map(String).join(' '))
  check('导出含数据内联', /id="graph-data"/.test(html) && /cytoscape/i.test(html) && /<\/html>/i.test(html))

  const reset = await call('papergraph_reset', { confirm: true })
  check('重置清空图谱', reset.cleared === true, reset.markdown)
} catch (error) {
  console.error('PIPELINE ERROR:', error)
  failures.push(String(error?.message ?? error))
} finally {
  await store.close()
  await rm(home, { recursive: true, force: true })
}

console.log(failures.length === 0 ? '\nALL CHECKS PASSED' : `\n${failures.length} CHECK(S) FAILED: ${failures.join(' | ')}`)
process.exitCode = failures.length === 0 ? 0 : 1
