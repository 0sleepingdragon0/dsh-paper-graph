/**
 * Pagination helpers shared by the panel and the tests.
 *
 * "Load more" appends a new page to the list already on screen, and sites
 * sometimes repeat an entry across pages (arXiv order shifts, Crossref offsets
 * use updated dates). The key the panel already checks selections with is
 * `sourceKey` (falling back to the title), so dedupe on exactly that.
 */
export function mergeSourceResults(current, incoming) {
  const seen = new Set(current.map((item) => item.sourceKey ?? item.title))
  const merged = current.slice()
  for (const item of incoming) {
    const key = item?.sourceKey ?? item?.title
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }
  return merged
}

/** True when the page came back full, i.e. there may be another page. */
export function pageHasMore(incoming, size) {
  const pageSize = Number(size)
  if (!Number.isFinite(pageSize) || pageSize <= 0) return false
  return Array.isArray(incoming) && incoming.length > 0 && incoming.length >= pageSize
}
