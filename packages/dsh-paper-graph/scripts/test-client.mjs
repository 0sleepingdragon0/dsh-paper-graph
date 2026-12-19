/**
 * Smoke test for the Web GUI half. It stubs the module loader and React so the
 * factory can be executed in Node, checks what `apply` registers, and exercises
 * the pure layout/path/locale code straight from client-src.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import vm from 'node:vm'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const failures = []
const check = (name, condition, detail) => {
  if (condition) {
    console.log(`ok   ${name}`)
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// --- pure parts, evaluated from source so the test sees the shipped code ---
const evalPart = async (file, names, extra = {}) => {
  const source = await readFile(join(root, 'client-src', file), 'utf8')
  const sandbox = { ...extra }
  vm.createContext(sandbox)
  vm.runInContext(`${source}\n;({${names.join(',')}})`, sandbox, { filename: file })
  return vm.runInContext(`({${names.join(',')}})`, sandbox)
}

/** A localStorage stand-in; the panel keeps its language override there. */
function makeStorage() {
  const map = new Map()
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  }
}

const storage = makeStorage()
const { makeTranslate, DICT, LOCALE_NS, activeLocaleId, readLangOverride, writeLangOverride, subscribeLangOverride } = await evalPart(
  '10-locale.js',
  ['makeTranslate', 'DICT', 'LOCALE_NS', 'activeLocaleId', 'readLangOverride', 'writeLangOverride', 'subscribeLangOverride'],
  { localStorage: storage },
)
const { computeLayout, findPath, nodeRadius, selectionNeighbors } = await evalPart('20-layout.js', [
  'computeLayout',
  'findPath',
  'nodeRadius',
  'selectionNeighbors',
])

check('locale namespace is stable', LOCALE_NS === 'paper-graph-panel', LOCALE_NS)
check('dictionaries cover the same keys', JSON.stringify(Object.keys(DICT.zh).sort()) === JSON.stringify(Object.keys(DICT.en).sort()))
const tZh = makeTranslate(() => ({ id: 'zh' }))
const tEn = makeTranslate(() => ({ id: 'en' }))
check('translate picks Chinese', tZh('panel.title') === '论文图', tZh('panel.title'))
check('translate falls back to English for unknown locale', makeTranslate(() => ({ id: 'fr' }))('panel.title') === 'Paper graph')
check('translate interpolates parameters', tEn('path.found', { from: 'a', to: 'b', count: 3 }) === 'Found a 3-hop path from “a” to “b”')

// Every t('…') literal in the shipped panel source has to exist in both
// dictionaries — a missing key silently renders the raw key to the user.
const usedKeys = new Set()
for (const file of ['30-view.js', '35-sources-ui.js', '40-panel.js', '50-entry.js']) {
  const source = await readFile(join(root, 'client-src', file), 'utf8')
  for (const match of source.matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+)'/g)) usedKeys.add(match[1])
}
const missingZh = [...usedKeys].filter((key) => !(key in DICT.zh))
const missingEn = [...usedKeys].filter((key) => !(key in DICT.en))
check(`every translate key exists in both dictionaries (${usedKeys.size} keys)`, missingZh.length === 0 && missingEn.length === 0, [...missingZh, ...missingEn].join(','))

// The Client locale service returns a snapshot ({active, locales, revision}); reading
// `.id` off it used to force English on a Chinese DSH, so pin the real shape.
const snapshot = { active: 'zh', locales: [{ id: 'zh' }, { id: 'en' }], revision: 0 }
check('reads the snapshot language id', activeLocaleId(() => snapshot) === 'zh', activeLocaleId(() => snapshot))
check('translates from the snapshot shape', makeTranslate(() => snapshot)('panel.title') === '论文图')
check('no override by default', readLangOverride() === null)
check('settings strings are localised', tZh('settings.api.title') === 'API 导入' && tEn('settings.api.title') === 'API import')
let notified = 0
const offLang = subscribeLangOverride(() => {
  notified += 1
})
writeLangOverride('en')
check('override wins over the DSH locale', activeLocaleId(() => snapshot) === 'en')
check('override changes the rendered language', makeTranslate(() => snapshot)('panel.title') === 'Paper graph')
check('override subscribers are notified', notified === 1, String(notified))
writeLangOverride(null)
check('clearing the override follows DSH again', activeLocaleId(() => snapshot) === 'zh' && storage.map.size === 0)
const beforeUnsubscribe = notified
offLang()
writeLangOverride('zh')
check('unsubscribed listeners stop firing', notified === beforeUnsubscribe, `${notified} vs ${beforeUnsubscribe}`)
writeLangOverride(null)

const nodes = [
  { id: 'p1', kind: 'paper', label: 'Paper one', degree: 3, year: 2020 },
  { id: 'p2', kind: 'paper', label: 'Paper two', degree: 2, year: 2021 },
  { id: 'c1', kind: 'concept', label: 'transformer', degree: 5 },
  { id: 'c2', kind: 'concept', label: 'attention', degree: 4 },
]
const edges = [
  { id: 'e1', source: 'p1', target: 'c1', type: 'related' },
  { id: 'e2', source: 'p1', target: 'c2', type: 'related' },
  { id: 'e3', source: 'p1', target: 'p2', type: 'citation' },
  { id: 'e4', source: 'p2', target: 'c1', type: 'related' },
]
const positions = computeLayout(nodes, edges)
check('layout positions every node', positions.size === 4)
check(
  'layout is deterministic',
  JSON.stringify([...positions.entries()]) === JSON.stringify([...computeLayout(nodes, edges).entries()]),
)
check(
  'layout coordinates are finite numbers',
  [...positions.values()].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
)
const spread = Math.max(...[...positions.values()].map((p) => Math.hypot(p.x, p.y)))
check('layout is not degenerate', spread > 10, `spread=${spread}`)
check('node radius grows with degree', nodeRadius({ kind: 'concept', degree: 20 }) > nodeRadius({ kind: 'concept', degree: 1 }))

// Clicking a node ghosts everything outside its one-hop neighbourhood; clicking
// the empty canvas clears the selection, which must bring the ghosts back.
const focus = selectionNeighbors(edges, 'p1')
check('selection keeps the node and its neighbours', [...focus].sort().join(',') === 'c1,c2,p1,p2', [...focus].sort().join(','))
check('selection of a leaf is just both ends', [...selectionNeighbors(edges, 'c2')].sort().join(',') === 'c2,p1')
check('no selection means no ghosting set', selectionNeighbors(edges, null).size === 0)

const path = findPath(edges, 'p2', 'c2', 6)
check('finds a multi-hop path', path?.ids?.join('>') === 'p2>p1>c2', JSON.stringify(path?.ids))
check('path carries the edge evidence', path?.steps?.length === 2 && path.steps[0].edge.type === 'citation')
check('path respects the hop ceiling', findPath(edges, 'p2', 'c2', 1) === null)
check('path to an unknown node is null', findPath(edges, 'p2', 'ghost', 6) === null)
check('path to itself is zero hops', findPath(edges, 'p1', 'p1', 6)?.ids?.join('>') === 'p1')

// --- the 3D sphere layout (shared by the Web GUI and the offline export) ---
const { computeSphereLayout, sphereSelectionNeighbors, sphereNodeDiameter, createSphereView } = await evalPart(
  '31-sphere-engine.js',
  ['computeSphereLayout', 'sphereSelectionNeighbors', 'sphereNodeDiameter', 'createSphereView'],
)
const sphere = computeSphereLayout(nodes, edges)
check('sphere layout positions every node', sphere.size === 4)
check(
  'sphere layout is deterministic',
  JSON.stringify([...sphere.entries()]) === JSON.stringify([...computeSphereLayout(nodes, edges).entries()]),
)
check(
  'sphere layout points are finite unit vectors',
  [...sphere.values()].every(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Math.abs(Math.hypot(p.x, p.y, p.z) - 1) < 1e-6,
  ),
)
check(
  'sphere layout is not degenerate',
  new Set([...sphere.values()].map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`)).size === 4,
)
check(
  'sphere selection keeps the node and its neighbours',
  [...sphereSelectionNeighbors(edges, 'p1')].sort().join(',') === 'c1,c2,p1,p2',
)
check('sphere selection of a leaf is just both ends', [...sphereSelectionNeighbors(edges, 'c2')].sort().join(',') === 'c2,p1')
check('sphere node diameter grows with degree', sphereNodeDiameter({ kind: 'concept', degree: 20 }) > sphereNodeDiameter({ kind: 'concept', degree: 1 }))
check('createSphereView degrades gracefully without three or a host', createSphereView(null) === null)

// DSH marks the resolved dark palette on <body>; the 3D backdrop stays black in
// light themes only, without recolouring the shared engine palette.
let sphereThemeDark = false
const sphereThemeSandbox = {
  document: { body: { hasAttribute: (name) => name === 'data-ds-dark-theme' && sphereThemeDark } },
  window: { getComputedStyle: () => null },
}
vm.createContext(sphereThemeSandbox)
const sphereThemeSource = (await readFile(join(root, 'client-src', '30-view.js'), 'utf8')) + '\n' + (await readFile(join(root, 'client-src', '32-sphere-canvas.js'), 'utf8'))
const { isSphereLightTheme, readSpherePalette } = vm.runInContext(
  sphereThemeSource + '\n;({ isSphereLightTheme, readSpherePalette })',
  sphereThemeSandbox,
  { filename: 'sphere-theme.js' },
)
check('light DSH theme is detected for the sphere backdrop', isSphereLightTheme() === true)
const lightSpherePalette = readSpherePalette(null)
check('light-theme sphere backdrop is pure black', lightSpherePalette.background === '#000000', lightSpherePalette.background)
check('light-theme override leaves the other sphere colours alone', lightSpherePalette.label === '#e8e8ee' && lightSpherePalette.paper === '#5b8def')
sphereThemeDark = true
check('dark DSH theme keeps the palette background', isSphereLightTheme() === false && readSpherePalette(null).background === '#101014')
const sphereCanvasSource = await readFile(join(root, 'client-src', '32-sphere-canvas.js'), 'utf8')
check('SphereCanvas applies sphere palette on mount and theme changes', (sphereCanvasSource.match(/view\.setPalette\(readSpherePalette\(host\)\)/g) || []).length === 2)
check('SphereCanvas observes the body dark-theme attribute', sphereCanvasSource.includes("attributeFilter: ['data-ds-dark-theme']"))

// --- the factory itself ---
const registered = []
let handler = null
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      handler = spec.factory((name) => {
        if (name === 'react') return { createElement: (...args) => ({ args }) }
        throw new Error(`unexpected require: ${name}`)
      })
    },
    id: '',
  },
}
const clientSource = await readFile(join(root, 'client.js'), 'utf8')
const clientStorage = makeStorage()
const sandbox = { window: globalThis.window, console, document: undefined, setTimeout, clearTimeout, localStorage: clientStorage }
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(clientSource, sandbox, { filename: 'client.js' })
check('client.js registers the module loader', handler !== null)

const localeState = { id: 'zh' }
const ctx = {
  locale: {
    getLocale: () => localeState,
    register() {
      throw new Error('the panel must not register a locale namespace of its own')
    },
  },
  effect(factory) {
    return factory()
  },
  slots: {
    inject(slot, factory) {
      const value = factory()
      if (value && typeof value.next === 'function') {
        const entry = value.next()
        registered.push({ slot, ...entry.value })
        return () => value.return?.()
      }
      return value
    },
    register(options, component) {
      registered.push({ options, component })
      return () => {}
    },
  },
  get: () => undefined,
}

handler.apply(ctx)

const sidebar = registered.find((entry) => entry.options?.name === 'sidebar.panellist')
const main = registered.find((entry) => entry.options?.name === 'main')
check('registers the sidebar entry', Boolean(sidebar) && sidebar.options.id === 'paper-graph')
check('sidebar label resolves through the live locale', sidebar?.options.label() === '论文图')
localeState.id = 'en'
check('sidebar label follows a locale switch', sidebar?.options.label() === 'Paper graph')
localeState.id = 'zh'
check('sidebar entry is an icon component', typeof sidebar?.component === 'function')
check('registers the main panel', Boolean(main) && main.options.key === 'paper-graph')
const injected = main?.options.inject?.()
check('main panel injects the translator', typeof injected?.t === 'function' && injected.t('panel.title') === '论文图')
check('main panel injects the language bridge', typeof injected?.locale?.setOverride === 'function' && injected.locale.active() === 'zh')
injected?.locale?.setOverride('en')
check('language bridge switches the page', injected?.t('panel.title') === 'Paper graph' && clientStorage.map.get('paper-graph:lang') === 'en')
injected?.locale?.setOverride(null)
check('language bridge can follow DSH again', injected?.t('panel.title') === '论文图')
check('main panel component is a component', typeof main?.component === 'function')
check('client declares its injections', (() => {
  const decl = handler.inject
  return Array.isArray(decl) && decl.includes('slots') && decl.includes('locale')
})())

if (failures.length > 0) {
  console.log(`\n${failures.length} CHECK(S) FAILED`)
  process.exitCode = 1
} else {
  console.log('\nALL CLIENT CHECKS PASSED')
}
