/**
 * Bundles the local graph as the panel's built-in demo.
 *
 * Reads the DSD store straight off disk (per-record JSON files), rebuilds the
 * exact panel payload, and writes `assets/demo-graph.json`. The demo is a
 * frozen snapshot: re-run this after indexing something worth showing.
 *
 * Usage: node scripts/build-demo.mjs [storageDir] [outFile]
 */
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { buildPanelPayload } from '../src/panel-data.js'

const DEFAULTS = {
  storage: join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'storages', 'paper_graph'),
  out: resolve(import.meta.dirname, '..', 'assets', 'demo-graph.json'),
}

const TABLES = {
  papers: 'papers',
  concepts: 'concepts',
  citationEdges: 'citation_edges',
  conceptPapers: 'concept_papers',
  conceptEdges: 'concept_edges',
}

async function readTable(dir, table) {
  let entries
  try {
    entries = await readdir(join(dir, table))
  } catch {
    return []
  }
  const records = []
  for (const name of entries.sort()) {
    if (!name.endsWith('.json')) continue
    try {
      const raw = JSON.parse(await readFile(join(dir, table, name), 'utf8'))
      const record = raw?.record ?? raw
      if (record && typeof record === 'object') records.push(record)
    } catch {
      // A single unreadable record must not abort the demo build.
    }
  }
  return records
}

async function readMeta(dir) {
  const records = await readTable(dir, 'meta')
  const meta = records.find((record) => record && typeof record === 'object') ?? {}
  return {
    schemaVersion: meta.schemaVersion ?? 1,
    createdAt: meta.createdAt,
    lastIndexAt: meta.lastIndexAt,
    llmUsage: meta.llmUsage ?? {},
  }
}

const storage = process.argv[2] ? resolve(process.argv[2]) : DEFAULTS.storage
const out = process.argv[3] ? resolve(process.argv[3]) : DEFAULTS.out

const snapshot = { meta: await readMeta(storage) }
for (const [field, table] of Object.entries(TABLES)) {
  snapshot[field] = await readTable(storage, table)
}

const papers = snapshot.papers.length
if (papers === 0) {
  console.error(`没有在 ${storage} 找到任何论文记录，先跑一次 papergraph_index 再生成演示图。`)
  process.exit(1)
}

const payload = buildPanelPayload(snapshot, { maxNodes: 3000 })
// The demo ships with the plugin, so it must not carry this machine's layout:
// no absolute pdf paths, no storage directory, no user name.
for (const detail of Object.values(payload.details ?? {})) {
  if (detail?.kind === 'paper' && detail.pdfPath) detail.pdfPath = basename(String(detail.pdfPath))
}
payload.meta = {
  ...payload.meta,
  demo: { title: '演示图谱', storage: `~/.dsh/storages/${basename(storage)}` },
}

await mkdir(dirname(out), { recursive: true })
await writeFile(out, `${JSON.stringify(payload)}\n`, 'utf8')

const size = Buffer.byteLength(JSON.stringify(payload))
console.log(
  `演示图谱已写入 ${out}\n` +
    `  论文 ${payload.stats.papers} · 概念 ${payload.stats.concepts} · ` +
    `引文边 ${payload.stats.citationEdges} · 概念边 ${payload.stats.conceptEdges}\n` +
    `  ${size} 字节（约 ${(size / 1024).toFixed(0)} KB）`,
)
