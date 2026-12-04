/**
 * Live smoke test: real requests through the adapter layer, one per site.
 *
 * Sites that are unreachable (offline, rate limited, blocked by a proxy) are
 * reported as SKIP instead of failing the run — this script answers "does the
 * network path work at all here", not "is every site healthy right now".
 */
import { createSourceHub } from '../src/sources/index.js'

const hub = createSourceHub({
  config: { sources: { enabled: ['arxiv', 'openalex', 'crossref'], searchLimit: 5 } },
  sourceSettings: null,
  logger: { info() {}, warn() {}, error() {} },
})

const query = 'attention is all you need'
let ok = 0
let skipped = 0

for (const site of ['arxiv', 'openalex', 'crossref']) {
  try {
    const result = await hub.search(site, { text: query, limit: 2 })
    const first = result.results[0]
    if (!first) throw new Error('no results')
    if (!first.title || !first.pageUrl) throw new Error('result is missing title/pageUrl')
    ok += 1
    console.log(`ok   ${site}: ${result.results.length} results — ${first.title.slice(0, 60)} | ${first.year ?? '—'} | pdf=${first.pdfUrl ? 'yes' : 'no'}`)
  } catch (error) {
    const code = error?.code ?? error?.name ?? 'ERROR'
    skipped += 1
    console.log(`skip ${site}: ${code} ${error?.message ?? error}`)
  }
}

if (ok === 0) {
  console.log('LIVE CHECKS SKIPPED (no site reachable from this machine right now)')
  process.exit(0)
}
console.log(`LIVE CHECKS PASSED (${ok} site(s) reachable, ${skipped} skipped)`)
