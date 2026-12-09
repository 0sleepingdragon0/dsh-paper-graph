/**
 * External-site UI: the settings cards (mirroring how other DSH plugins present
 * a site: switch, credentials, pace limits) and the search/import dialog.
 *
 * Both talk only to the plugin's own `/api/paper-graph/*` routes; the browser
 * never calls arXiv/OpenAlex directly, so rate limits and keys stay server-side.
 * Every visible string goes through `t` — the dictionary lives in 10-locale.js.
 */

const sourceInputStyle = {
  width: '100%',
  padding: '6px 8px',
  fontSize: 12,
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'var(--dsw-alias-bg-base)',
  color: 'var(--dsw-alias-label-primary)',
  boxSizing: 'border-box',
}

const sourceMutedStyle = { fontSize: 11, color: 'var(--dsw-alias-label-caption)', lineHeight: 1.6 }

/** Hard stop for "load more": five pages of the configured page size (50 by default). */
const MAX_PAGE = 5

function SiteBadge({ children, tone }) {
  const color =
    tone === 'ok'
      ? 'var(--dsw-alias-state-success-primary)'
      : tone === 'warn'
        ? 'var(--dsw-alias-state-warn-primary)'
        : 'var(--dsw-alias-label-tertiary)'
  return h(
    'span',
    {
      style: {
        fontSize: 10,
        padding: '1px 6px',
        borderRadius: 999,
        border: `1px solid ${color}`,
        color,
        whiteSpace: 'nowrap',
      },
    },
    children,
  )
}

/** Live state of the local browser tab that PubScholar searching needs. */
function browserLine(status, t) {
  if (!status) return null
  if (!status.available) return t('sites.browserMissing')
  if (status.running) return t('sites.browserReady', { path: status.executable })
  if (status.lastError) return t('sites.browserError', { message: status.lastError })
  return t('sites.browserStopped')
}

/** The settings rail's "站点接入" section. */
function SitesSettingsSection({ t }) {
  const [server, setServer] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState(null)
  const [enabled, setEnabled] = React.useState([])
  const [mailto, setMailto] = React.useState('')
  const [searchLimit, setSearchLimit] = React.useState('20')
  const [dailyLimit, setDailyLimit] = React.useState('50')
  const [browserPath, setBrowserPath] = React.useState('')
  const [browserHeadless, setBrowserHeadless] = React.useState(true)
  const [browserIdle, setBrowserIdle] = React.useState('3')
  const [drafts, setDrafts] = React.useState({}) // "site.field" -> value
  const [busy, setBusy] = React.useState('')
  const [message, setMessage] = React.useState(null)
  const [error, setError] = React.useState(null)

  const applyServer = (payload) => {
    setServer(payload)
    setEnabled(Array.isArray(payload.enabled) ? payload.enabled : [])
    setMailto(payload.mailto ?? '')
    setSearchLimit(String(payload.searchLimit ?? 20))
    setDailyLimit(String(payload.dailyImportLimit ?? 50))
    const browserSettings = payload.browserSettings ?? {}
    setBrowserPath(browserSettings.path ?? '')
    setBrowserHeadless(browserSettings.headless !== false)
    setBrowserIdle(String(Math.round((Number(browserSettings.idleMs) || 180000) / 60000)))
  }

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch('/api/paper-graph/sources', { headers: { accept: 'application/json' } })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
        if (!cancelled) applyServer(payload)
      } catch (cause) {
        if (!cancelled) setLoadError(cause?.message ?? String(cause))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [])

  const post = async (body, tag) => {
    setBusy(tag)
    setMessage(null)
    setError(null)
    try {
      const response = await fetch('/api/paper-graph/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      applyServer(payload)
      setMessage(t('sites.saved'))
      setDrafts((current) => {
        const next = { ...current }
        for (const key of Object.keys(next)) delete next[key]
        return next
      })
      return payload
    } catch (cause) {
      setError(t('sites.error', { message: cause?.message ?? String(cause) }))
      return null
    } finally {
      setBusy('')
    }
  }

  const toggleSite = (id) => {
    setEnabled((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))
  }

  if (loading) return h('div', { style: sourceMutedStyle }, t('sites.loading'))
  if (loadError) return h('div', { style: { ...sourceMutedStyle, color: 'var(--dsw-alias-state-error-primary)' } }, t('sites.loadError', { message: loadError }))

  const sites = server?.sites ?? []
  const needsBrowser = sites.some((site) => site.requiresBrowser === true && enabled.includes(site.id))
  const card = (site) =>
    h(
      'div',
      {
        key: site.id,
        style: {
          border: '1px solid var(--dsw-alias-border-l2)',
          borderRadius: 8,
          padding: 10,
          background: 'var(--dsw-alias-bg-base)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 } },
          h('input', { type: 'checkbox', checked: enabled.includes(site.id), onChange: () => toggleSite(site.id) }),
          site.name?.zh ?? site.id,
        ),
        site.providesPdf ? h(SiteBadge, { tone: 'ok' }, t('sites.providedPdf')) : h(SiteBadge, null, t('sites.keyOnly')),
        site.requiresBrowser ? h(SiteBadge, { tone: 'warn' }, t('sites.requiresBrowser')) : null,
        h('a', { href: site.homepage, target: '_blank', rel: 'noreferrer', style: { ...sourceMutedStyle, marginLeft: 'auto' } }, '↗'),
      ),
      h('div', { style: sourceMutedStyle }, site.description?.zh ?? ''),
      site.requiresBrowser ? h('div', { style: sourceMutedStyle }, browserLine(server?.browser, t)) : null,
      (site.credentials ?? []).map((field) => {
        const draftKey = `${site.id}.${field.key}`
        return h(
          'div',
          { key: draftKey, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { style: { ...sourceMutedStyle, fontWeight: 600 } }, field.label?.zh ?? field.key),
          h(
            'div',
            { style: { display: 'flex', gap: 6 } },
            h('input', {
              type: 'password',
              value: drafts[draftKey] ?? '',
              placeholder: field.configured ? t('sites.configured', { hint: field.hintValue }) : field.placeholder ?? '',
              onChange: (event) => setDrafts((current) => ({ ...current, [draftKey]: event.target.value })),
              style: sourceInputStyle,
              autoComplete: 'off',
            }),
            h(
              IconButton,
              {
                onClick: () => {
                  const value = drafts[draftKey] ?? ''
                  if (value.trim() === '') return
                  void post({ credential: { siteId: site.id, key: field.key, value } }, draftKey)
                },
                disabled: busy !== '' || (drafts[draftKey] ?? '').trim() === '',
              },
              t('sites.save'),
            ),
            field.configured
              ? h(
                  IconButton,
                  {
                    onClick: () => void post({ credential: { siteId: site.id, key: field.key, clear: true } }, `${draftKey}.clear`),
                    disabled: busy !== '',
                  },
                  t('sites.clear'),
                )
              : null,
          ),
          h('div', { style: sourceMutedStyle }, field.hint?.zh ?? ''),
        )
      }),
    )

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h('div', { style: sourceMutedStyle }, t('sites.desc')),
    sites.map(card),
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
      h(Field, { label: t('sites.mailto'), hint: t('sites.mailtoHint') }, h('input', {
        value: mailto,
        onChange: (event) => setMailto(event.target.value),
        placeholder: 'you@example.com',
        style: sourceInputStyle,
      })),
      h(
        'div',
        { style: { display: 'flex', gap: 8 } },
        h(Field, { label: t('sites.searchLimit') }, h('input', {
          value: searchLimit,
          inputMode: 'numeric',
          onChange: (event) => setSearchLimit(event.target.value),
          style: sourceInputStyle,
        })),
        h(Field, { label: t('sites.dailyLimit') }, h('input', {
          value: dailyLimit,
          inputMode: 'numeric',
          onChange: (event) => setDailyLimit(event.target.value),
          style: sourceInputStyle,
        })),
      ),
      needsBrowser
        ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 } },
            h('div', { style: { ...sourceMutedStyle, fontWeight: 600 } }, t('sites.browserTitle')),
            h(
              'div',
              { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              h(Field, { label: t('sites.browserPath') }, h('input', {
                value: browserPath,
                placeholder: t('sites.browserPathHint'),
                onChange: (event) => setBrowserPath(event.target.value),
                style: sourceInputStyle,
              })),
              h(Field, { label: t('sites.browserIdle') }, h('input', {
                value: browserIdle,
                inputMode: 'numeric',
                onChange: (event) => setBrowserIdle(event.target.value),
                style: sourceInputStyle,
              })),
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, ...sourceMutedStyle } },
              h('input', { type: 'checkbox', checked: browserHeadless, onChange: () => setBrowserHeadless((current) => !current) }),
              t('sites.browserHeadless'),
            ),
            h('div', { style: sourceMutedStyle }, browserLine(server?.browser, t)),
          )
        : null,
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h(
          PrimaryButton,
          {
            onClick: () =>
              void post(
                {
                  enabled,
                  mailto,
                  searchLimit: Number(searchLimit),
                  dailyImportLimit: Number(dailyLimit),
                  browserPath,
                  browserHeadless,
                  browserIdleMs: Math.round((Number(browserIdle) || 0) * 60000),
                },
                'all',
              ),
            disabled: busy !== '' && busy !== 'all',
          },
          busy === 'all' ? t('sites.saving') : t('sites.save'),
        ),
        message
          ? h('span', { style: { ...sourceMutedStyle, color: 'var(--dsw-alias-state-success-primary)' } }, message)
          : null,
      ),
      error ? h('div', { style: { ...sourceMutedStyle, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
    ),
    h('div', { style: sourceMutedStyle }, t('sites.more')),
  )
}

/**
 * Search one site and import the selected results.
 *
 * Import answers per item: `queued` results start an index job (the dialog polls
 * them), `metadata-only` results already landed as nodes, duplicates and
 * failures are listed with their reason.
 */
function SourceSearchDialog({ t, onClose, onImported, onOpenSettings }) {
  const [sites, setSites] = React.useState([])
  const [dirs, setDirs] = React.useState([])
  const [ready, setReady] = React.useState(false)
  const [loadError, setLoadError] = React.useState(null)
  const [siteId, setSiteId] = React.useState('')
  const [dir, setDir] = React.useState('')
  const [text, setText] = React.useState('')
  const [searching, setSearching] = React.useState(false)
  const [loadingMore, setLoadingMore] = React.useState(false)
  const [results, setResults] = React.useState([])
  const [page, setPage] = React.useState(1)
  const [pageSize, setPageSize] = React.useState(0)
  const [hasMore, setHasMore] = React.useState(false)
  const [picked, setPicked] = React.useState({})
  const [error, setError] = React.useState(null)
  const [importing, setImporting] = React.useState(false)
  const [report, setReport] = React.useState(null)
  const [jobs, setJobs] = React.useState([])

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const [sourcesResponse, settingsResponse] = await Promise.all([
          fetch('/api/paper-graph/sources', { headers: { accept: 'application/json' } }),
          fetch('/api/paper-graph/settings', { headers: { accept: 'application/json' } }),
        ])
        const sourcesPayload = await sourcesResponse.json().catch(() => ({}))
        const settingsPayload = await settingsResponse.json().catch(() => ({}))
        if (!sourcesResponse.ok || sourcesPayload?.error) {
          throw new Error(sourcesPayload?.error ?? `HTTP ${sourcesResponse.status}`)
        }
        if (cancelled) return
        const enabledSites = (sourcesPayload.sites ?? []).filter((site) => site.enabled)
        setSites(enabledSites)
        setSiteId(enabledSites[0]?.id ?? '')
        const list = Array.isArray(settingsPayload.indexPaths) ? settingsPayload.indexPaths : []
        setDirs(list)
        setDir(list[0] ?? '')
      } catch (cause) {
        if (!cancelled) setLoadError(cause?.message ?? String(cause))
      } finally {
        if (!cancelled) setReady(true)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [])

  // One cheap status read per unfinished job, every 1.5 s.
  React.useEffect(() => {
    const pending = jobs.filter((job) => job.state !== 'done' && job.state !== 'failed')
    if (pending.length === 0) return undefined
    let cancelled = false
    const tick = async () => {
      const updates = await Promise.all(
        pending.map(async (job) => {
          try {
            const response = await fetch(`/api/paper-graph/index-status?id=${encodeURIComponent(job.id)}`, {
              headers: { accept: 'application/json' },
            })
            const payload = await response.json().catch(() => ({}))
            return payload?.job ?? { ...job, state: 'failed', error: payload?.error }
          } catch {
            return job
          }
        }),
      )
      if (cancelled) return
      setJobs((current) =>
        current.map((job) => updates.find((update) => update.id === job.id) ?? job),
      )
      if (updates.every((update) => update.state === 'done' || update.state === 'failed')) onImported?.()
    }
    const timer = setInterval(() => void tick(), 1500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [jobs, onImported])

  /** Appends one page without losing selections; dedupes by sourceKey. */
  const appendResults = (incoming, size) => {
    setResults((current) => mergeSourceResults(current, incoming))
    setPageSize(size)
    setHasMore(pageHasMore(incoming, size))
  }

  const search = async () => {
    if (text.trim() === '' || siteId === '') return
    setSearching(true)
    setError(null)
    setReport(null)
    setPicked({})
    setPage(1)
    setHasMore(false)
    try {
      const url = `/api/paper-graph/search?source=${encodeURIComponent(siteId)}&q=${encodeURIComponent(text.trim())}&page=1`
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      const list = Array.isArray(payload.results) ? payload.results : []
      const size = Number(payload.query?.limit) || list.length || 10
      setResults(list)
      setPageSize(size)
      setHasMore(pageHasMore(list, size))
    } catch (cause) {
      setResults([])
      setError(t('source.error', { message: cause?.message ?? String(cause) }))
    } finally {
      setSearching(false)
    }
  }

  const loadMore = async () => {
    if (loadingMore || searching || !hasMore || siteId === '') return
    const nextPage = Math.min(MAX_PAGE, page + 1)
    setLoadingMore(true)
    setError(null)
    try {
      const url = `/api/paper-graph/search?source=${encodeURIComponent(siteId)}&q=${encodeURIComponent(text.trim())}&page=${nextPage}&limit=${pageSize}`
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      const list = Array.isArray(payload.results) ? payload.results : []
      setPage(nextPage)
      appendResults(list, pageSize)
    } catch (cause) {
      setError(t('source.error', { message: cause?.message ?? String(cause) }))
    } finally {
      setLoadingMore(false)
    }
  }

  const selectedItems = results.filter((item) => picked[item.sourceKey])

  const runImport = async () => {
    if (selectedItems.length === 0) return
    setImporting(true)
    setError(null)
    try {
      const response = await fetch('/api/paper-graph/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sourceId: siteId, dir, items: selectedItems }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      setReport(payload)
      const started = (payload.results ?? []).filter((item) => item.status === 'queued' && item.job?.id).map((item) => item.job)
      setJobs(started)
      setPicked({})
      if (started.length === 0) onImported?.()
    } catch (cause) {
      setError(t('source.importError', { message: cause?.message ?? String(cause) }))
    } finally {
      setImporting(false)
    }
  }

  const toggle = (key) => setPicked((current) => ({ ...current, [key]: !current[key] }))

  const body = () => {
    if (!ready) return h('div', { style: sourceMutedStyle }, t('source.loading'))
    if (loadError) return h('div', { style: { ...sourceMutedStyle, color: 'var(--dsw-alias-state-error-primary)' } }, t('source.loadError', { message: loadError }))
    if (sites.length === 0) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: sourceMutedStyle }, t('source.noSites')),
        h(PrimaryButton, { onClick: onOpenSettings, primary: true }, t('source.openSettings')),
      )
    }
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 } },
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
        sites.map((site) =>
          h(
            IconButton,
            {
              key: site.id,
              active: site.id === siteId,
              title: site.description?.zh ?? '',
              onClick: () => {
                setSiteId(site.id)
                setResults([])
                setPicked({})
                setPage(1)
                setHasMore(false)
              },
            },
            site.name?.zh ?? site.id,
          ),
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 6 } },
        h('input', {
          value: text,
          placeholder: t('source.placeholder'),
          onChange: (event) => setText(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter') void search()
          },
          style: sourceInputStyle,
        }),
        h(PrimaryButton, { onClick: () => void search(), disabled: searching || text.trim() === '' }, searching ? t('source.searching') : t('source.search')),
      ),
      dirs.length > 1
        ? h('select', {
            value: dir,
            onChange: (event) => setDir(event.target.value),
            style: sourceInputStyle,
          }, dirs.map((item) => h('option', { key: item, value: item }, item)))
        : dirs.length === 1
          ? h('div', { style: sourceMutedStyle }, t('source.dir', { dir: dirs[0] }))
          : h('div', { style: sourceMutedStyle }, t('source.noDirectory')),
      sites.find((site) => site.id === siteId)?.requiresBrowser
        ? h('div', { style: sourceMutedStyle }, t('source.browserHint'))
        : null,
      error ? h('div', { style: { ...sourceMutedStyle, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
      h(
        'div',
        { style: { overflowY: 'auto', maxHeight: 300, display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 4 } },
        results.length === 0 && !searching
          ? h('div', { style: sourceMutedStyle }, t('source.empty'))
          : results.map((item) => {
              const key = item.sourceKey ?? item.title
              return h(
                'label',
                {
                  key,
                  style: {
                    display: 'flex',
                    gap: 8,
                    alignItems: 'flex-start',
                    padding: 8,
                    border: '1px solid var(--dsw-alias-border-l2)',
                    borderRadius: 8,
                    background: 'var(--dsw-alias-bg-base)',
                    cursor: 'pointer',
                  },
                },
                h('input', { type: 'checkbox', checked: Boolean(picked[key]), onChange: () => toggle(key) }),
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
                  h('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, item.title),
                  h(
                    'div',
                    { style: sourceMutedStyle },
                    [item.authors?.slice(0, 3).join(', '), item.year, item.venue].filter(Boolean).join(' · '),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                    item.pdfUrl ? h(SiteBadge, { tone: 'ok' }, t('source.hasPdf')) : h(SiteBadge, { tone: 'warn' }, t('source.noPdf')),
                    item.doi ? h('span', { style: sourceMutedStyle }, `DOI ${item.doi}`) : null,
                  ),
                ),
              )
            }),
        results.length > 0 && (hasMore || page > 1)
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 2 } },
              h(
                'button',
                {
                  type: 'button',
                  disabled: loadingMore || !hasMore || page >= MAX_PAGE,
                  onClick: () => void loadMore(),
                  style: {
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-base)',
                    color: 'var(--dsw-alias-label-primary)',
                    fontSize: 12,
                    cursor: loadingMore || !hasMore || page >= MAX_PAGE ? 'not-allowed' : 'pointer',
                    opacity: loadingMore || !hasMore || page >= MAX_PAGE ? 0.55 : 1,
                  },
                },
                loadingMore
                  ? t('source.loadingMore')
                  : hasMore && page < MAX_PAGE
                    ? t('source.loadMore', { page: page + 1, max: MAX_PAGE })
                    : t('source.lastPage'),
              ),
              h('div', { style: sourceMutedStyle }, t('source.loadMoreHint', { size: pageSize || '—' })),
            )
          : null,
      ),
      report ? h(ImportReport, { t, report, jobs }) : null,
      h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
        h(
          PrimaryButton,
          { onClick: () => void runImport(), disabled: importing || selectedItems.length === 0, primary: true },
          importing ? t('source.importing') : t('source.import', { count: selectedItems.length }),
        ),
        h('span', { style: sourceMutedStyle }, t('source.hint')),
      ),
    )
  }

  return h(
    'div',
    {
      style: {
        position: 'absolute',
        inset: 0,
        zIndex: 30,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      },
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose()
      },
    },
    h(
      'div',
      {
        style: {
          width: 620,
          maxWidth: '100%',
          maxHeight: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          background: 'var(--dsw-alias-bg-layer-1)',
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: 12,
          padding: 16,
          overflow: 'auto',
          color: 'var(--dsw-alias-label-primary)',
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('div', { style: { fontSize: 14, fontWeight: 700 } }, t('source.title')),
        h('div', { style: { marginLeft: 'auto' } }, h(IconButton, { onClick: onClose, title: t('add.close') }, '✕')),
      ),
      body(),
    ),
  )
}

/** Summary of one import call, including live progress for queued jobs. */
function ImportReport({ t, report, jobs }) {
  const byJob = new Map((jobs ?? []).map((job) => [job.id, job]))
  const rows = (report?.results ?? []).map((item) => {
    const job = item.job?.id ? byJob.get(item.job.id) : null
    const state = job ? job.state : item.status
    return { ...item, state, jobError: job?.error ?? item.error ?? null }
  })
  const summary = t('source.summary', {
    queued: report?.queued ?? 0,
    metadata: report?.metadataOnly ?? 0,
    duplicate: report?.duplicates ?? 0,
    failed: report?.failed ?? 0,
  })
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: 8 } },
    h('div', { style: { fontSize: 11, fontWeight: 600 } }, summary),
    rows.map((row) =>
      h(
        'div',
        { key: row.sourceKey, style: sourceMutedStyle },
        `${row.title} — ${t(`source.state.${row.state}`) ?? row.state}${row.jobError ? ` (${row.jobError})` : ''}`,
      ),
    ),
  )
}
