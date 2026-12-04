/** Text helpers shared by concept normalisation, evidence matching, and similarity. */

const PUNCT = /[\u0000-\u001f\u007f"'`~!@#$%^&*()\-_=+[\]{};:\\|,.<>/?·—–“”‘’«»…、，。；：？！（）【】《》￥]/g

/** Unicode NFKC + lowercase, with every kind of punctuation and symbol folded to a space. */
export function normalizeName(input) {
  if (typeof input !== 'string') return ''
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(PUNCT, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Collapse whitespace and de-hyphenate line-broken words for evidence matching. */
export function collapseWhitespace(input) {
  if (typeof input !== 'string') return ''
  return input
    .replace(/[‐‑‒–—]\s*\n\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Lowercase and strip everything except letters/digits, used for loose quote lookup. */
export function looseKey(input) {
  return typeof input === 'string' ? input.toLowerCase().replace(/[^a-z0-9]+/g, '') : ''
}

const IRREGULAR = new Map([
  ['analyses', 'analysis'],
  ['architectures', 'architecture'],
  ['attention', 'attention'],
  ['biases', 'bias'],
  ['data', 'data'],
  ['embeddings', 'embedding'],
  ['hypotheses', 'hypothesis'],
  ['indices', 'index'],
  ['matrices', 'matrix'],
  ['media', 'media'],
  ['networks', 'network'],
  ['parameters', 'parameter'],
  ['series', 'series'],
  ['weights', 'weight'],
])

/** Very light English singularisation: enough to merge plurals without mangling words. */
export function singularize(word) {
  const word0 = word.toLowerCase()
  if (IRREGULAR.has(word0)) return IRREGULAR.get(word0)
  if (word0.length <= 3) return word0
  if (word0.endsWith('sses')) return word0.slice(0, -2)
  if (word0.endsWith('ies') && word0.length > 4) return `${word0.slice(0, -3)}y`
  if (/(?:ses|xes|zes|ches|shes)$/.test(word0)) return word0.slice(0, -2)
  if (word0.endsWith('s') && !/(?:ss|us|is)$/.test(word0)) return word0.slice(0, -1)
  return word0
}

/** Character trigram multiset for fuzzy concept matching. */
export function trigrams(input) {
  const padded = `  ${normalizeName(input).replace(/ /g, ' ')}  `
  const out = new Map()
  for (let i = 0; i < padded.length - 2; i += 1) {
    const gram = padded.slice(i, i + 3)
    out.set(gram, (out.get(gram) ?? 0) + 1)
  }
  return out
}

/** Dice coefficient over trigram multisets, in [0, 1]. */
export function similarity(a, b) {
  const left = trigrams(a)
  const right = trigrams(b)
  if (left.size === 0 || right.size === 0) return 0
  let overlap = 0
  let total = 0
  for (const [gram, count] of left) {
    total += count
    const other = right.get(gram)
    if (other !== undefined) overlap += Math.min(count, other)
  }
  for (const count of right.values()) total += count
  return total === 0 ? 0 : (2 * overlap) / total
}

/** Bound a string for table cells and tool output. */
export function truncate(input, max = 120) {
  const text = typeof input === 'string' ? input : ''
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

/** Escape a Markdown table cell. */
export function mdCell(input, max = 120) {
  return truncate(input ?? '', max).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}
