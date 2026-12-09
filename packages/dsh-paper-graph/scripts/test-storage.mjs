// 多图谱库回测：注册表、每图独立存储、旧单图迁移、空库写入报错，
// 以及 DSD 后端把旧的无前缀记录当作「默认图谱」读取。不需要 DSH 运行时。
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const checks = []
const check = (label, ok, detail = '') => {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

const tempHome = async (prefix) => {
  const home = await mkdtemp(join(tmpdir(), prefix))
  process.env.DSH_HOME = home
  return home
}

const { openStore, DOMAIN_NAME } = await import('../src/storage.js')

const paper = (id, title = id) => ({ id, title })

// --- 1. 空库 ---------------------------------------------------------------
{
  const home = await tempHome('paper-graph-lib-empty-')
  const store = await openStore({}, { storage: 'file' }, quiet)
  const lib = await store.library()
  check('空库：没有任何图谱', lib.activeId === null && lib.graphs.length === 0)
  const snapshot = await store.snapshot()
  check('空库：快照是空图', snapshot.papers.length === 0 && snapshot.concepts.length === 0 && snapshot.meta === null)
  let message = ''
  try {
    await store.putPaper(paper('p1'))
  } catch (error) {
    message = String(error?.message ?? error)
  }
  check('空库：写入给出明确提示', message.includes('还没有图谱'), message)
  await store.close()
  await rm(home, { recursive: true, force: true })
}

// --- 2. 两张图互不污染 ------------------------------------------------------
{
  const home = await tempHome('paper-graph-lib-isolation-')
  const store = await openStore({}, { storage: 'file' }, quiet)
  const first = await store.createGraph('甲图')
  check('新建第一张图即设为当前', (await store.library()).activeId === first.id)
  await store.putPaper(paper('p1', '甲里的论文'))
  await store.putConcept({ id: 'c1', name: '甲里的概念' })

  const second = await store.createGraph('乙图')
  let snapshot = await store.snapshot()
  check('新图是空的', snapshot.papers.length === 0 && snapshot.concepts.length === 0)
  await store.putPaper(paper('p2', '乙里的论文'))

  await store.selectGraph(first.id)
  snapshot = await store.snapshot()
  check('切回甲图只剩甲的数据', snapshot.papers.length === 1 && snapshot.papers[0].id === 'p1')
  check('甲图概念也在', snapshot.concepts.length === 1 && snapshot.concepts[0].id === 'c1')

  await store.selectGraph(second.id)
  snapshot = await store.snapshot()
  check('乙图只有乙的数据', snapshot.papers.length === 1 && snapshot.papers[0].id === 'p2')

  const lib = await store.library()
  const counts = Object.fromEntries(lib.graphs.map((graph) => [graph.name, graph.paperCount]))
  check('列表里两图各 1 篇', counts['甲图'] === 1 && counts['乙图'] === 1, JSON.stringify(counts))
  check('列表标记当前图', lib.graphs.filter((graph) => graph.active).length === 1 && lib.active.name === '乙图')
  check('注册表文件落在 storages 下', await stat(join(home, 'storages', DOMAIN_NAME, 'graphs.json')).then(() => true).catch(() => false))

  // --- 3. 重命名与删除 ------------------------------------------------------
  await store.renameGraph(second.id, '  乙图改名  ')
  let named = (await store.library()).graphs.find((graph) => graph.id === second.id)
  check('重命名会去掉多余空白', named?.name === '乙图改名', named?.name)
  await store.deleteGraph(second.id)
  const afterDelete = await store.library()
  check('删除后只剩一张', afterDelete.graphs.length === 1 && afterDelete.graphs[0].id === first.id)
  check('当前图回落到剩下那张', afterDelete.activeId === first.id)
  snapshot = await store.snapshot()
  check('删除乙图不影响甲图数据', snapshot.papers.length === 1 && snapshot.papers[0].id === 'p1')
  check('乙图的文件被删掉', !(await stat(join(home, 'storages', DOMAIN_NAME, 'graphs', `${second.id}.json`)).then(() => true).catch(() => false)))

  await store.deleteGraph(first.id)
  const empty = await store.library()
  check('允许一张都不剩', empty.activeId === null && empty.graphs.length === 0)
  check('空库快照仍是空图', (await store.snapshot()).papers.length === 0)
  await store.close()
  await rm(home, { recursive: true, force: true })
}

// --- 4. 旧单图迁移成「默认图谱」 -------------------------------------------
{
  const home = await tempHome('paper-graph-lib-legacy-')
  const dir = join(home, 'storages', DOMAIN_NAME)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'graph.json'),
    JSON.stringify({ papers: [paper('old1', '旧图里的论文')], concepts: [], citationEdges: [], conceptPapers: [], conceptEdges: [], meta: null }),
    'utf8',
  )
  const store = await openStore({}, { storage: 'file' }, quiet)
  const lib = await store.library()
  check('旧图自动成为默认图谱', lib.graphs.length === 1 && lib.graphs[0].name === '默认图谱')
  check('默认图谱就是当前图', lib.activeId === lib.graphs[0].id)
  const snapshot = await store.snapshot()
  check('旧数据完整迁移', snapshot.papers.length === 1 && snapshot.papers[0].id === 'old1')
  check('旧文件留了备份', await stat(join(dir, 'graph.json.migrated')).then(() => true).catch(() => false))
  await store.close()
  // 重新打开：注册表已存在，不再重复迁移
  const reopened = await openStore({}, { storage: 'file' }, quiet)
  const again = await reopened.library()
  check('再次启动不会重复迁移', again.graphs.length === 1 && again.graphs[0].name === '默认图谱')
  await reopened.close()
  await rm(home, { recursive: true, force: true })
}

// --- 5. DSD 后端：键前缀隔离 + 旧无前缀记录属于默认图谱 ---------------------
{
  const home = await tempHome('paper-graph-lib-dsd-')
  const tables = new Map()
  const bucket = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)
  }
  const domain = {
    table(name) {
      const rows = bucket(name)
      return {
        entries: () => [...rows.entries()],
        keys: () => [...rows.keys()],
        put: async (key, value) => rows.set(key, value),
        delete: async (key) => rows.delete(key),
        deleteMany: async (keys) => {
          for (const key of keys) rows.delete(key)
        },
      }
    },
    close: async () => {},
  }
  const ctx = { get: (name) => (name === 'storageDomain' ? { open: async () => domain } : undefined) }
  // 模拟升级前写下的记录：键没有图谱前缀
  bucket('papers').set('old1', paper('old1', '升级前的论文'))
  bucket('meta').set('schema', { schemaVersion: 1, llmUsage: { calls: 0, inputTokens: 0, outputTokens: 0 } })

  const store = await openStore(ctx, { storage: 'dsd' }, quiet)
  check('DSD 后端被采用', store.backend === 'dsd')
  const lib = await store.library()
  check('旧记录让默认图谱出现', lib.graphs.length === 1 && lib.graphs[0].name === '默认图谱')
  let snapshot = await store.snapshot()
  check('默认图谱读到旧记录与旧 meta', snapshot.papers.length === 1 && snapshot.meta?.schemaVersion === 1)

  const other = await store.createGraph('隔离子图')
  await store.putPaper(paper('new1', '新图里的论文'))
  snapshot = await store.snapshot()
  check('新图看不到旧记录', snapshot.papers.length === 1 && snapshot.papers[0].id === 'new1')
  check('新图键带前缀写入', [...bucket('papers').keys()].some((key) => key.startsWith(`${other.id}\u0001`)))

  const defaultId = lib.graphs[0].id
  await store.selectGraph(defaultId)
  await store.deleteGraph(other.id)
  snapshot = await store.snapshot()
  check('删掉新图后旧记录仍在', snapshot.papers.length === 1 && snapshot.papers[0].id === 'old1')
  check('新图的键已清空', ![...bucket('papers').keys()].some((key) => key.startsWith(`${other.id}\u0001`)))
  await store.close()
  await rm(home, { recursive: true, force: true })
}

const failed = checks.filter((entry) => !entry.ok)
console.log(failed.length === 0 ? `\nALL STORAGE CHECKS PASSED (${checks.length})` : `\n${failed.length} STORAGE CHECKS FAILED`)
process.exitCode = failed.length === 0 ? 0 : 1
