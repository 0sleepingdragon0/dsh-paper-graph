import { createHash } from 'node:crypto'
import { normalizeName, singularize } from './text.js'

/** Storage units and per-record keys accept only this alphabet (keys become file names). */
const SAFE_KEY = /^[a-zA-Z0-9_-]+$/

export function sha1Hex(input) {
  return createHash('sha1').update(input).digest('hex')
}

export function isSafeKey(key) {
  return typeof key === 'string' && SAFE_KEY.test(key) && key.length <= 180
}

function assertSafe(key, what) {
  if (!isSafeKey(key)) throw new Error(`${what} '${key}' is not a valid storage key (allowed: a-z A-Z 0-9 _ -)`)
  return key
}

/** Normalise a DOI for identity purposes (lowercase, strip resolver prefixes). */
export function normalizeDoi(doi) {
  if (typeof doi !== 'string') return ''
  return doi
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '')
    .replace(/[.,;)\]]+$/, '')
}

/** Normalise an arXiv identifier to bare `NNNN.NNNNN` (no version, no prefix). */
export function normalizeArxiv(id) {
  if (typeof id !== 'string') return ''
  const match = id.toLowerCase().match(/(\d{4}\.\d{4,5})(?:v\d+)?/)
  return match ? match[1] : ''
}

/**
 * Stable paper identity: prefers an arXiv id, then a DOI, then the PDF bytes.
 * The result is 16 hex characters, safe as a storage key.
 */
export function paperIdFor({ doi, arxivId, pdfSha1 }) {
  const arxiv = normalizeArxiv(arxivId)
  if (arxiv) return sha1Hex(`arxiv:${arxiv}`).slice(0, 16)
  const normalDoi = normalizeDoi(doi)
  if (normalDoi) return sha1Hex(`doi:${normalDoi}`).slice(0, 16)
  if (pdfSha1) return sha1Hex(`pdf:${pdfSha1}`).slice(0, 16)
  throw new Error('paperIdFor needs a DOI, an arXiv id, or a PDF hash')
}

const SYNONYMS = new Map([
  ['llm', 'large language model'],
  ['llms', 'large language model'],
  ['large language models', 'large language model'],
  ['lm', 'language model'],
  ['lms', 'language model'],
  ['language models', 'language model'],
  ['nlp', 'natural language processing'],
  ['cv', 'computer vision'],
  ['rl', 'reinforcement learning'],
  ['rlhf', 'reinforcement learning from human feedback'],
  ['cnn', 'convolutional neural network'],
  ['cnns', 'convolutional neural network'],
  ['conventional neural network', 'convolutional neural network'],
  ['rnn', 'recurrent neural network'],
  ['rnns', 'recurrent neural network'],
  ['gnn', 'graph neural network'],
  ['gnns', 'graph neural network'],
  ['vae', 'variational autoencoder'],
  ['gan', 'generative adversarial network'],
  ['gans', 'generative adversarial network'],
  ['sgd', 'stochastic gradient descent'],
  ['bn', 'batch normalization'],
  ['mha', 'multi-head attention'],
  ['self attention', 'self-attention'],
  ['selfattention', 'self-attention'],
  ['multi head attention', 'multi-head attention'],
  ['residual connection', 'residual connection'],
  ['skip connection', 'residual connection'],
  ['skip connections', 'residual connection'],
  ['layer normalisation', 'layer normalization'],
  ['layer norm', 'layer normalization'],
])

/** Canonical surface form for a concept name (lowercase, punctuation-free, de-pluralised). */
export function canonicalConceptName(name) {
  const normal = normalizeName(name)
  if (!normal) return ''
  if (SYNONYMS.has(normal)) return SYNONYMS.get(normal)
  const words = normal.split(' ')
  const last = words.pop()
  return [...words, singularize(last)].join(' ')
}

/** Concept id: a slug of the canonical name, always valid as a storage key. */
export function conceptIdFor(name) {
  const canonical = canonicalConceptName(name)
  const slug = canonical
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72)
  if (slug.length >= 2) return assertSafe(slug, 'concept id')
  return `c-${sha1Hex(canonical || name || 'concept').slice(0, 10)}`
}

export function citationEdgeKey(from, to) {
  return assertSafe(`${from}_${to}`, 'citation edge key')
}

export function conceptPaperKey(conceptId, paperId) {
  return assertSafe(`${conceptId}_${paperId}`, 'concept-paper key')
}

export function conceptEdgeKey(a, b, type) {
  const [left, right] = a <= b ? [a, b] : [b, a]
  return assertSafe(`${left}_${right}_${type}`, 'concept edge key')
}

/** Split a concept-edge key back into its three parts (type is a known suffix). */
export function parseConceptEdgeKey(key) {
  for (const type of ['prerequisite', 'contrasts', 'related', 'extends']) {
    const suffix = `_${type}`
    if (key.endsWith(suffix)) {
      const body = key.slice(0, -suffix.length)
      const splitAt = body.indexOf('_')
      if (splitAt > 0) return { a: body.slice(0, splitAt), b: body.slice(splitAt + 1), type }
    }
  }
  return null
}
