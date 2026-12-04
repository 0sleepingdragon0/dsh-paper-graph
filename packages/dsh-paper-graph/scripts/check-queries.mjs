// 直接对已建好的本地图跑一批概念查询，检查「命中/未命中」是否符合预期。
// 用法：node packages/dsh-paper-graph/scripts/check-queries.mjs
import { resolveConfig } from '../src/config.js'
import { openStore } from '../src/storage.js'
import { buildGraph, findConcept, graphStats } from '../src/graph.js'

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
const ctx = { logger, get: () => undefined, effect: () => () => {} }
const config = resolveConfig({ storage: 'file', llmSource: 'host' })
const store = await openStore(ctx, config, logger)
const snapshot = await store.snapshot()
const graph = buildGraph(snapshot)
console.log('stats', JSON.stringify(graphStats(graph)))

const cases = [
  ['transformer', 'hit'],
  ['self-attention', 'hit'],
  ['self attention', 'hit'],
  ['in-context learning', 'hit'],
  ['in context learning', 'hit'],
  ['residual connection', 'hit'],
  ['attention', 'hit-or-candidates'],
  ['transfromer', 'typo'],
  ['diffusion model', 'miss'],
  ['reinforcement learning from human feedback', 'hit-or-candidates'],
  ['quantum entanglement', 'miss'],
  ['zzz nonsense', 'miss'],
]

let bad = 0
for (const [query, expectation] of cases) {
  const result = findConcept(graph, query)
  const hit = Boolean(result?.concept)
  const label = hit ? `HIT ${result.concept.id} (${result.concept.paperIds?.length ?? 0} 篇)` : `MISS candidates=${JSON.stringify(result?.candidates ?? [])}`
  let verdict = 'ok'
  if (expectation === 'hit' && !hit) verdict = 'UNEXPECTED-MISS'
  if (expectation === 'miss' && hit) verdict = 'UNEXPECTED-HIT'
  if (verdict !== 'ok') bad += 1
  console.log(`${verdict.padEnd(16)} ${query.padEnd(42)} ${label}`)
}
await store.close()
console.log(bad === 0 ? '\nQUERY CHECKS OK' : `\n${bad} QUERY CHECK(S) FAILED`)
