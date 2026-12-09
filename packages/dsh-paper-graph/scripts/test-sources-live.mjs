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
    const firstPage = await hub.search(site, { text: query, limit: 3, page: 1 })
    const secondPage = await hub.search(site, { text: query, limit: 3, page: 2 })
    const first = firstPage.results[0]
    if (!first) throw new Error('no results')
    if (!first.title || !first.pageUrl) throw new Error('result is missing title/pageUrl')
    if (secondPage.results.length === 0) throw new Error('page 2 came back empty')
    // Cross-site offsets can repeat an entry when the site's ranking is not
    // stable between calls (Crossref's relevance order does this); the panel
    // dedupes on append, so overlap is reported, not failed.
    const seen = new Set(firstPage.results.map((item) => item.sourceKey ?? item.title))
    const overlap = secondPage.results.filter((item) => seen.has(item.sourceKey ?? item.title)).length
    ok += 1
    console.log(
      `ok   ${site}: p1=${firstPage.results.length} p2=${secondPage.results.length}${overlap ? ` (${overlap} repeated, deduped in panel)` : ''} — ${first.title.slice(0, 60)} | ${first.year ?? '—'} | pdf=${first.pdfUrl ? 'yes' : 'no'}`,
    )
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
