export const DEFAULTS = {
  enabled: true,
  indexPaths: [],
  presetId: 'paper-reading',
  availableInAllPresets: false,
  llmSource: 'host',
  matchThreshold: 0.86,
  maxPapers: 500,
  storage: 'dsd',
  concepts: { min: 15, max: 30 },
  llm: {
    baseURL: 'https://api.openai.com/v1',
    model: '',
    temperature: 0.1,
    concurrency: 2,
    maxInputTokensPerPaper: 60000,
    timeoutMs: 120000,
  },
  export: {
    maxNodes: 3000,
    defaultPath: '',
  },
  sources: {
    enabled: ['arxiv', 'openalex', 'crossref', 'pubscholar'],
    mailto: '',
    searchLimit: 20,
    searchLimitMax: 50,
    dailyImportLimit: 50,
    cacheTtlMs: 300000,
    // PubScholar's search needs a local browser tab (anti-bot gate); these three
    // knobs are the whole tuning surface for it.
    browserPath: '',
    browserHeadless: true,
    browserIdleMs: 180000,
  },
}

/** Resolve a user-supplied config object into a fully populated one. */
export function resolveConfig(config) {
  const raw = config ?? {}
  const llm = { ...DEFAULTS.llm, ...(raw.llm ?? {}) }
  const exp = { ...DEFAULTS.export, ...(raw.export ?? {}) }
  const concepts = { ...DEFAULTS.concepts, ...(raw.concepts ?? {}) }
  const sources = { ...DEFAULTS.sources, ...(raw.sources ?? {}) }
  return {
    ...DEFAULTS,
    ...raw,
    llm,
    export: exp,
    concepts,
    sources,
    indexPaths: Array.isArray(raw.indexPaths) ? raw.indexPaths.filter((p) => typeof p === 'string' && p.trim() !== '') : [],
  }
}

/** Config shorthand: everything the LLM layer needs, already resolved. */
export function llmOptions(config) {
  return {
    source: config.llmSource === 'api' ? 'api' : 'host',
    baseURL: config.llm.baseURL,
    model: config.llm.model,
    temperature: config.llm.temperature,
    concurrency: Math.min(8, Math.max(1, config.llm.concurrency)),
    maxInputTokensPerPaper: Math.max(8000, config.llm.maxInputTokensPerPaper),
    timeoutMs: Math.max(15000, config.llm.timeoutMs),
  }
}
