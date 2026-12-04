// 双实例角色回归：host 实例只开存储域并暴露 paperGraph 服务；tools 实例消费该服务
// 并注册 6 个 papergraph_* 工具。不需要 DSH 运行时，也不需要模型。
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'paper-graph-roles-'))
process.env.DSH_HOME = home

const { apply } = await import('../index.js')

const checks = []
const check = (label, ok, detail = '') => {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

/** 最小的 cordis ctx：足够让 index.js 的 apply 跑通，并记录注册的工具。 */
function fakeCtx({ services = {}, provide = [] } = {}) {
  const tools = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effects: [],
    provided: {},
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') this.effects.push(dispose)
      return () => dispose?.()
    },
    on() {},
    get(name) {
      if (name === 'tools') return this.tools
      if (name in this.provided) return this.provided[name]
      return services[name]
    },
    provide(name, value) {
      this.provided[name] = value
      provide.push(name)
    },
    inject(services_, mount) {
      // 只有服务都就绪才挂载，模拟 cordis 的 inject 语义
      const ready = services_.every((name) => this.get(name) !== undefined)
      if (ready) mount(this)
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    toolsMap: tools,
  }
  return ctx
}

const config = { role: 'host', enabled: true, storage: 'file', selfTest: false }

// 1) host 实例：提供 paperGraph，且自己不该注册 papergraph_index（除非 availableInAllPresets）
const hostCtx = fakeCtx()
await apply(hostCtx, { ...config, availableInAllPresets: false })
const api = hostCtx.provided.paperGraph
check('host 实例暴露 paperGraph 服务', Boolean(api) && typeof api.mountTools === 'function')
check('host 实例默认不在自己作用域注册工具', hostCtx.toolsMap.size === 0, `tools=${[...hostCtx.toolsMap.keys()].join(',') || '0'}`)
check('paperGraph 服务带 config 与 runtime', Boolean(api?.config && api?.runtime))

// 2) tools 实例：注入同一个服务后注册 6 个工具
const toolsCtx = fakeCtx({ services: { paperGraph: api } })
await apply(toolsCtx, { ...config, role: 'tools' })
const names = [...toolsCtx.toolsMap.keys()].sort()
const expected = ['papergraph_concept', 'papergraph_export', 'papergraph_index', 'papergraph_paper', 'papergraph_path', 'papergraph_reset']
check('tools 实例注册 6 个工具', names.length === 6, names.join(','))
check('工具名完全匹配', JSON.stringify(names) === JSON.stringify(expected))
check('每个工具都有 parameters 与 output.render', expected.every((name) => {
  const def = toolsCtx.toolsMap.get(name)
  return def?.parameters?.type === 'object' && typeof def?.output?.render === 'function' && typeof def?.execute === 'function'
}))
check('工具都不是并发安全的', expected.every((name) => toolsCtx.toolsMap.get(name).isConcurrencySafe?.() === false))

// 3) 服务缺失时 tools 实例保持静默（预设里 host 行被禁用时不该崩）
const orphanCtx = fakeCtx()
let orphanThrew = false
try {
  await apply(orphanCtx, { ...config, role: 'tools' })
} catch (error) {
  orphanThrew = true
  console.log('  orphan error:', error.message)
}
check('服务缺失时 tools 实例不崩', orphanThrew === false && orphanCtx.toolsMap.size === 0)

// 4) availableInAllPresets=true 时 host 实例自己挂工具（调试路径）
const debugCtx = fakeCtx()
await apply(debugCtx, { ...config, availableInAllPresets: true })
check('调试开关可用（host 作用域直接挂 6 个）', debugCtx.toolsMap.size === 6, `tools=${debugCtx.toolsMap.size}`)

// 5) 关闭 enabled 后什么都不注册
const offCtx = fakeCtx()
await apply(offCtx, { ...config, enabled: false })
check('enabled=false 时不暴露服务也不注册工具', offCtx.toolsMap.size === 0 && !offCtx.provided.paperGraph)

// 清理：关掉 host 存储域
for (const dispose of hostCtx.effects) await dispose?.()
for (const dispose of debugCtx.effects) await dispose?.()
await rm(home, { recursive: true, force: true })

const failed = checks.filter((item) => !item.ok)
console.log(`\n${failed.length === 0 ? 'ALL CHECKS PASSED' : `${failed.length} CHECK(S) FAILED`} (${checks.length} checks)`)
process.exit(failed.length === 0 ? 0 : 1)
