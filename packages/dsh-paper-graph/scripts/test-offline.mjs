// 离线/无模型自测：没有可用模型通道时，索引必须优雅失败、能读回状态、导出不崩。
// 用法：node scripts/test-offline.mjs [samplesDir]
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../src/config.js'
import { openStore } from '../src/storage.js'
import { registerTools } from '../src/tools.js'

const samplesDir = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../../samples')
const home = await mkdtemp(join(tmpdir(), 'paper-graph-offline-'))
process.env.DSH_HOME = home

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
const registered = new Map()

// 关键：ctx 里没有 llm 服务，模拟「模型未登录 / 拔网线」。
const fakeCtx = {
  logger,
  tools: {
    register: (definition) => {
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
  },
  get: () => undefined,
  effect: (factory) => {
    const dispose = factory()
    return () => (typeof dispose === 'function' ? dispose() : undefined)
  },
}

const config = resolveConfig({
  storage: 'file',
  indexPaths: [samplesDir],
  llmSource: 'host',
  concepts: { min: 4, max: 8 },
})
const store = await openStore(fakeCtx, config, logger)
// 多图谱库：空库不允许写入，先建一张图（与面板里点「新建图谱」等价）。
await store.createGraph('离线自测图')
const runtime = { store: async () => store, config }
registerTools({ ctx: fakeCtx, config, runtime, logger })

const call = async (name, args) => {
  const definition = registered.get(name)
  if (!definition) throw new Error(`工具 ${name} 没有注册`)
  return definition.execute(args)
}

let failed = 0
const check = (label, ok, detail = '') => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

let indexResult
try {
  indexResult = await call('papergraph_index', { path: samplesDir })
  check('无模型时索引不抛异常', true)
} catch (error) {
  check('无模型时索引不抛异常', false, String(error?.message ?? error))
  indexResult = {}
}

const snapshot = await store.snapshot()
const paperList = snapshot.papers.filter((paper) => paper.status === 'failed' || paper.status === 'parsed')
check('失败被计入 failed', indexResult.failed === 4, `failed=${indexResult.failed}`)
check('没有任何论文被算作成功建图', indexResult.added === 0, `added=${indexResult.added}`)
check('记录写入数仍为 4', (indexResult.written ?? -1) === 4, `written=${indexResult.written}`)
check('论文记录仍然落盘', paperList.length === 4, `papers=${paperList.length}`)
check(
  '论文状态为 failed 且带原因',
  paperList.every((paper) => paper.status === 'failed' && typeof paper.error === 'string' && paper.error.length > 0),
  paperList.map((paper) => paper.status).join(','),
)
const failures = Array.isArray(indexResult.failures) ? indexResult.failures : []
check('返回 failures 明细', failures.length === 4, `failures=${failures.length}`)
const reason = failures[0]?.error ?? ''
check(
  '失败原因可读（提到模型/凭据）',
  /模型|凭据|credential|provider|API/i.test(reason),
  reason.slice(0, 80),
)

// 幂等：没有 textHash 变化时重跑应该跳过而不是重复失败
const second = await call('papergraph_index', { path: samplesDir })
check('重跑仍然优雅', second.failed + second.skipped === 4, `failed=${second.failed} skipped=${second.skipped}`)

const exportPath = join(home, 'offline-export.html')
let exportResult
try {
  exportResult = await call('papergraph_export', { outputPath: exportPath })
  const info = await stat(exportPath)
  check('无模型导出的 HTML 可生成', info.size > 10_000, `size=${info.size}`)
  check('导出结果含论文节点说明', /论文 4/.test(exportResult?.markdown ?? ''), (exportResult?.markdown ?? '').slice(0, 60))
} catch (error) {
  check('无模型导出的 HTML 可生成', false, String(error?.message ?? error))
}

await store.close()
await rm(home, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`)
process.exit(failed === 0 ? 0 : 1)
