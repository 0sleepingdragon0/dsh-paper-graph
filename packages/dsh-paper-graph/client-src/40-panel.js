/** Small presentational helpers shared by the panel panes. */
const RAILS_KEY = 'paper-graph:rails'

/** Both side rails start open; a closed one stays closed per browser. */
function readRails() {
  const fallback = { list: true, detail: true }
  const store = safeStorage()
  if (!store) return fallback
  try {
    const parsed = JSON.parse(store.getItem(RAILS_KEY) || 'null')
    if (!parsed || typeof parsed !== 'object') return fallback
    return { list: parsed.list !== false, detail: parsed.detail !== false }
  } catch {
    return fallback
  }
}

function writeRails(state) {
  const store = safeStorage()
  try {
    store?.setItem(RAILS_KEY, JSON.stringify(state))
  } catch {
    // a blocked storage keeps the choice for this session only
  }
}

/**
 * Old payloads (a snapshot bundled before 0.3.0, an imported JSON, or a Host
 * process that has not reloaded yet) carry no paper↔concept edge. The paper
 * details already list the concepts, so synthesise the bipartite links here
 * instead of rendering two disconnected halves. A payload that already has
 * `conceptOf` edges is passed through untouched.
 */
function ensureConceptLinks(data) {
  const base = data?.edges ?? []
  if (base.some((edge) => edge.type === 'conceptOf')) return base
  const known = new Set((data?.nodes ?? []).map((node) => node.id))
  const links = []
  for (const [paperId, detail] of Object.entries(data?.details ?? {})) {
    if (detail?.kind !== 'paper' || !known.has(paperId)) continue
    for (const concept of detail.concepts ?? []) {
      if (!concept?.id || !known.has(concept.id)) continue
      links.push({
        id: `cp_${paperId}_${concept.id}`,
        source: paperId,
        target: concept.id,
        type: 'conceptOf',
        role: concept.role ?? 'uses',
      })
    }
  }
  return links.length ? [...base, ...links] : base
}

/** Compact collapse button; the matching handle brings the rail back. */
const railToggleStyle = {
  flex: '0 0 auto',
  width: 24,
  height: 26,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-l1)',
  background: 'transparent',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
}

/**
 * The handle pinned to the canvas edge while its rail is collapsed. It keeps
 * the collapse reversible from the rail's own side instead of forcing the user
 * back up to the title bar.
 */
function RailHandle(props) {
  const side = props.side === 'right' ? 'right' : 'left'
  return h(
    'button',
    {
      type: 'button',
      onClick: props.onClick,
      title: props.label,
      'aria-label': props.label,
      style: {
        position: 'absolute',
        top: '50%',
        transform: 'translateY(-50%)',
        [side]: 0,
        width: 22,
        height: 64,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
        borderRadius: side === 'left' ? '0 10px 10px 0' : '10px 0 0 10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 14,
        lineHeight: 1,
        cursor: 'pointer',
        zIndex: 3,
      },
    },
    props.glyph,
  )
}

function Chip(props) {
  return h(
    'span',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'baseline',
        gap: 6,
        padding: '3px 9px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        fontSize: 12,
        color: 'var(--dsw-alias-label-secondary)',
        whiteSpace: 'nowrap',
      },
    },
    h('strong', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 } }, props.value),
    props.label,
  )
}

function IconButton(props) {
  return h(
    'button',
    {
      type: 'button',
      onClick: props.onClick,
      disabled: props.disabled,
      title: props.title,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 12px',
        borderRadius: 8,
        // Only tokens that always contrast with each other: never fill with
        // brand-primary and write in bg-base (they collapse to the same colour
        // in themes where both are near-white, producing a blank block). A
        // transparent fill keeps the label legible in light and dark themes;
        // emphasis comes from the border colour and weight instead.
        border: `1px solid ${
          props.primary || props.active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)'
        }`,
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: props.primary || props.active ? 600 : 400,
        fontSize: 12,
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        opacity: props.disabled ? 0.5 : 1,
      },
    },
    props.children,
  )
}

function SectionTitle(props) {
  return h(
    'div',
    {
      style: {
        fontSize: 11,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
        color: 'var(--dsw-alias-label-caption)',
        margin: '14px 0 6px',
      },
    },
    props.children,
  )
}

function RoleBadge({ role, t }) {
  const color =
    role === 'defines'
      ? 'var(--dsw-alias-brand-primary)'
      : role === 'extends'
        ? 'var(--dsw-alias-state-success-primary)'
        : role === 'criticizes'
          ? 'var(--dsw-alias-state-error-primary)'
          : 'var(--dsw-alias-label-tertiary)'
  return h(
    'span',
    { style: { color, fontSize: 11, border: `1px solid ${color}`, borderRadius: 999, padding: '0 7px' } },
    t(`detail.role.${role}`),
  )
}

function QuoteBlock({ quote, section, page, missing, t }) {
  if (!quote) {
    return h(
      'div',
      { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, fontStyle: 'italic' } },
      t('detail.quoteMissing'),
    )
  }
  return h(
    'div',
    {
      style: {
        borderLeft: '2px solid var(--dsw-alias-border-l2)',
        paddingLeft: 8,
        margin: '4px 0 0',
        fontSize: 12,
        lineHeight: 1.55,
        color: 'var(--dsw-alias-label-secondary)',
      },
    },
    h('span', { style: { color: 'var(--dsw-alias-label-caption)' } }, `${section || '—'}${page ? ` · p.${page}` : ''}: `),
    `“${quote}”`,
  )
}

/** The left rail: search, filters and both browsable lists. */
function ListPane(props) {
  const { t, tab, setTab, query, setQuery, data, visibleNodes, selectedId, onSelect, filters, setFilters, edgeTypes, onCollapse } =
    props
  const list = visibleNodes.filter((node) => node.kind === (tab === 'papers' ? 'paper' : 'concept'))
  return h(
    'div',
    {
      style: {
        width: 264,
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        borderRight: '1px solid var(--dsw-alias-border-l1)',
        minHeight: 0,
        background: 'var(--dsw-alias-bg-layer-1)',
      },
    },
    h(
      'div',
      { style: { padding: '10px 12px 0' } },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6 } },
        h('input', {
          value: query,
          onChange: (event) => setQuery(event.target.value),
          placeholder: t('search.placeholder'),
          style: {
            flex: '1 1 0',
            minWidth: 0,
            boxSizing: 'border-box',
            padding: '6px 9px',
            borderRadius: 8,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: 12,
            outline: 'none',
          },
        }),
        h(
          'button',
          {
            type: 'button',
            onClick: onCollapse,
            title: t('action.collapseList'),
            'aria-label': t('action.collapseList'),
            style: railToggleStyle,
          },
          '‹',
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 6, marginTop: 10 } },
        ['papers', 'concepts'].map((value) =>
          h(
            'button',
            {
              key: value,
              type: 'button',
              onClick: () => setTab(value),
              style: {
                flex: 1,
                padding: '4px 0',
                borderRadius: 6,
                border: '1px solid var(--dsw-alias-border-l1)',
                background: tab === value ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                color: tab === value ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
                fontSize: 12,
                cursor: 'pointer',
              },
            },
            value === 'papers' ? t('list.papers') : t('list.concepts'),
          ),
        ),
      ),
    ),
    h(
      'div',
      { style: { padding: '0 12px 8px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 } },
      h(SectionTitle, null, t('filter.title')),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
        h('span', { style: { flex: '0 0 auto' } }, t('filter.years')),
        h('input', {
          type: 'range',
          min: filters.minBound,
          max: filters.maxBound,
          value: filters.minYear,
          onChange: (event) => setFilters({ ...filters, minYear: Number(event.target.value) }),
          style: { flex: '1 1 0', minWidth: 0 },
        }),
        h('span', { style: { width: 34, textAlign: 'right' } }, String(filters.minYear)),
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 4 } },
        h('span', { style: { flex: '0 0 auto', visibility: 'hidden' } }, t('filter.years')),
        h('input', {
          type: 'range',
          min: filters.minBound,
          max: filters.maxBound,
          value: filters.maxYear,
          onChange: (event) => setFilters({ ...filters, maxYear: Number(event.target.value) }),
          style: { flex: '1 1 0', minWidth: 0 },
        }),
        h('span', { style: { width: 34, textAlign: 'right' } }, String(filters.maxYear)),
      ),
      h(SectionTitle, null, t('filter.edgeTypes')),
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
        edgeTypes.map((type) =>
          h(
            'label',
            {
              key: type,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11,
                padding: '2px 7px',
                borderRadius: 999,
                border: `1px solid ${filters.edgeTypes[type] ? 'var(--dsw-alias-border-l2)' : 'var(--dsw-alias-border-l1)'}`,
                color: filters.edgeTypes[type] ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
                cursor: 'pointer',
                userSelect: 'none',
              },
            },
            h('input', {
              type: 'checkbox',
              checked: filters.edgeTypes[type],
              onChange: (event) =>
                setFilters({ ...filters, edgeTypes: { ...filters.edgeTypes, [type]: event.target.checked } }),
              style: { margin: 0, accentColor: 'var(--dsw-alias-brand-primary)' },
            }),
            t(`edge.${type}`),
          ),
        ),
      ),
      h(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            marginTop: 10,
            fontSize: 12,
            color: 'var(--dsw-alias-label-secondary)',
            cursor: 'pointer',
            userSelect: 'none',
          },
        },
        h('input', {
          type: 'checkbox',
          checked: filters.neighborsOnly,
          onChange: (event) => setFilters({ ...filters, neighborsOnly: event.target.checked }),
          style: { margin: 0, accentColor: 'var(--dsw-alias-brand-primary)' },
        }),
        t('filter.neighbors'),
      ),
      h(
        'div',
        { style: { marginTop: 4, fontSize: 11, color: 'var(--dsw-alias-label-caption)' } },
        query ? (list.length > 0 ? t('search.hit', { count: list.length }) : t('search.none')) : '',
      ),
      h(SectionTitle, null, tab === 'papers' ? t('list.papers') : t('list.concepts')),
      list.length === 0
        ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', padding: '6px 0' } }, t('list.empty'))
        : list.map((node) =>
            h(
              'button',
              {
                key: node.id,
                type: 'button',
                onClick: () => onSelect(node.id),
                style: {
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '5px 7px',
                  marginBottom: 2,
                  borderRadius: 6,
                  border: 'none',
                  background: selectedId === node.id ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  fontSize: 12,
                  cursor: 'pointer',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                },
                title: node.label,
              },
              node.year ? `${node.label} · ${node.year}` : node.label,
            ),
          ),
    ),
  )
}

/** Shared input styling for the settings pane; tokens only, no Client imports. */
const fieldStyle = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '6px 8px',
  fontSize: 12,
  color: 'var(--dsw-alias-label-primary)',
  background: 'var(--dsw-alias-bg-base)',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: 6,
  outline: 'none',
}

function Field({ label, hint, children }) {
  return h(
    'label',
    { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
    h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, label),
    children,
    hint ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', lineHeight: 1.6 } }, hint) : null,
  )
}

function RadioRow({ value, options, onChange, disabled }) {
  return h(
    'div',
    { style: { display: 'flex', flexWrap: 'wrap', gap: 14 } },
    options.map((option) =>
      h(
        'label',
        {
          key: option.value,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: disabled ? 'var(--dsw-alias-label-caption)' : 'var(--dsw-alias-label-primary)',
            cursor: disabled ? 'default' : 'pointer',
          },
        },
        h('input', {
          type: 'radio',
          checked: value === option.value,
          disabled,
          onChange: () => onChange(option.value),
          style: { margin: 0, accentColor: 'var(--dsw-alias-brand-primary)' },
        }),
        option.label,
      ),
    ),
  )
}

function PrimaryButton({ children, onClick, disabled, primary }) {
  return h(
    'button',
    {
      type: 'button',
      onClick,
      disabled,
      style: {
        padding: '5px 12px',
        fontSize: 12,
        borderRadius: 6,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: primary ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: primary ? 600 : 400,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      },
    },
    children,
  )
}

function SettingsSection({ title, subtitle, children, open, onToggle }) {
  return h(
    'div',
    {
      style: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 10,
        background: 'var(--dsw-alias-bg-layer-2)',
        overflow: 'hidden',
      },
    },
    h(
      'button',
      {
        type: 'button',
        onClick: onToggle,
        style: {
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '9px 12px',
          background: 'transparent',
          border: 'none',
          color: 'var(--dsw-alias-label-primary)',
          fontSize: 12,
          fontWeight: 600,
          cursor: 'pointer',
          textAlign: 'left',
        },
      },
      h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 10 } }, open ? '▾' : '▸'),
      h('span', { style: { flex: '1 1 auto' } }, title),
      subtitle ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', fontWeight: 400 } }, subtitle) : null,
    ),
    open ? h('div', { style: { padding: '4px 12px 14px', display: 'flex', flexDirection: 'column', gap: 12 } }, children) : null,
  )
}

/**
 * The API import form. It reads the effective settings from the host (which
 * merges the stored credential record with the plugin config), writes them back
 * through one route, and never echoes the stored key — only its masked hint.
 */
function ApiSettingsSection({ t, routes }) {
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState(null)
  const [saving, setSaving] = React.useState(false)
  const [notice, setNotice] = React.useState(null)
  const [formError, setFormError] = React.useState(null)
  const [server, setServer] = React.useState(null)
  const [showKey, setShowKey] = React.useState(false)
  const [form, setForm] = React.useState({ llmSource: 'host', baseURL: '', model: '', apiKey: '' })

  const applyServer = (payload) => {
    setServer(payload)
    setForm({
      llmSource: payload.llmSource === 'api' ? 'api' : 'host',
      baseURL: payload.baseURL ?? '',
      model: payload.model ?? '',
      apiKey: '',
    })
  }

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch('/api/paper-graph/settings', { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        if (payload?.error) throw new Error(payload.error)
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

  const save = async (patch, successKey) => {
    setSaving(true)
    setFormError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/paper-graph/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(patch),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      applyServer(payload)
      setNotice({
        key: successKey,
        detail: payload.persisted
          ? t('settings.api.persisted')
          : payload.persistError
            ? `${t('settings.api.runtimeOnly')}（${payload.persistError}）`
            : t('settings.api.runtimeOnly'),
        warn: Boolean(payload.persistError),
      })
    } catch (cause) {
      setFormError(cause?.message ?? String(cause))
    } finally {
      setSaving(false)
    }
  }

  const onSave = () => {
    const baseURL = form.baseURL.trim()
    if (baseURL && !/^https?:\/\//i.test(baseURL)) {
      setFormError(t('settings.api.badURL'))
      return
    }
    void save(
      {
        llmSource: form.llmSource,
        baseURL,
        model: form.model.trim(),
        apiKey: form.apiKey.trim(),
      },
      'settings.api.saved',
    )
  }

  const onClearKey = () => {
    void save({ clearApiKey: true }, 'settings.api.keyCleared')
  }

  if (loading) {
    return h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } }, t('settings.api.loading'))
  }
  if (loadError) {
    // A bare "HTTP 404" hides the real cause; the graph route reports whether
    // the settings route failed to register and why.
    const failure = routes?.errors?.find((entry) => entry.route === 'settings')
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' } }, t('settings.api.loadError', { message: loadError })),
      failure
        ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' } }, t('settings.api.routeFailed', { message: failure.message }))
        : null,
    )
  }

  const keyState = server?.hasApiKey
    ? t('settings.api.keySaved', { hint: server.apiKeyHint || '••••' })
    : t('settings.api.keyMissing')

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
    h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } }, t('settings.api.desc')),
    h(Field, {
      label: t('settings.api.source'),
      children: h(RadioRow, {
        value: form.llmSource,
        onChange: (value) => setForm((current) => ({ ...current, llmSource: value })),
        options: [
          { value: 'host', label: t('settings.api.sourceHost') },
          { value: 'api', label: t('settings.api.sourceApi') },
        ],
      }),
    }),
    h(Field, {
      label: t('settings.api.baseURL'),
      children: h('input', {
        type: 'url',
        value: form.baseURL,
        placeholder: 'https://api.openai.com/v1',
        spellCheck: false,
        onChange: (event) => setForm((current) => ({ ...current, baseURL: event.target.value })),
        style: fieldStyle,
      }),
    }),
    h(Field, {
      label: t('settings.api.model'),
      children: h('input', {
        type: 'text',
        value: form.model,
        placeholder: 'gpt-4o-mini',
        spellCheck: false,
        onChange: (event) => setForm((current) => ({ ...current, model: event.target.value })),
        style: fieldStyle,
      }),
    }),
    h(Field, {
      label: t('settings.api.key'),
      hint: form.llmSource === 'host' ? t('settings.api.hintHost') : t('settings.api.hintApi'),
      children: h(
        'div',
        { style: { display: 'flex', gap: 6 } },
        h('input', {
          type: showKey ? 'text' : 'password',
          value: form.apiKey,
          placeholder: server?.hasApiKey ? t('settings.api.keySaved', { hint: server.apiKeyHint }) : t('settings.api.keyPlaceholder'),
          spellCheck: false,
          autoComplete: 'off',
          onChange: (event) => setForm((current) => ({ ...current, apiKey: event.target.value })),
          style: { ...fieldStyle, flex: '1 1 auto' },
        }),
        h(
          'button',
          {
            type: 'button',
            onClick: () => setShowKey(!showKey),
            style: {
              padding: '0 8px',
              fontSize: 11,
              borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-l1)',
              background: 'transparent',
              color: 'var(--dsw-alias-label-secondary)',
              cursor: 'pointer',
            },
          },
          showKey ? '🙈' : '👁',
        ),
      ),
    }),
    h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, keyState),
    h(
      'div',
      { style: { display: 'flex', gap: 8, alignItems: 'center' } },
      h(PrimaryButton, { onClick: onSave, disabled: saving, primary: true }, saving ? t('settings.api.saving') : t('settings.api.save')),
      server?.hasApiKey ? h(PrimaryButton, { onClick: onClearKey, disabled: saving }, t('settings.api.keyClear')) : null,
      notice
        ? h(
            'span',
            {
              style: {
                fontSize: 11,
                color: notice.warn ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)',
              },
            },
            `${t(notice.key)} · ${notice.detail}`,
          )
        : null,
      formError ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, t('settings.api.error', { message: formError })) : null,
    ),
  )
}

/** Host settings pane: a list of sections, with API import as the first one. */
/**
 * Paper directories. They are both the default scan roots and the place the
 * "add paper" upload writes into, so an empty list blocks that whole flow —
 * the section says so instead of letting the add dialog fail later.
 */
function DirectoriesSettingsSection({ t }) {
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState(null)
  const [saving, setSaving] = React.useState(false)
  const [notice, setNotice] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [value, setValue] = React.useState('')

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch('/api/paper-graph/settings', { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        if (payload?.error) throw new Error(payload.error)
        if (!cancelled) setValue((payload.indexPaths ?? []).join('\n'))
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

  const save = async () => {
    setSaving(true)
    setError(null)
    setNotice(false)
    const paths = value
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    try {
      const response = await fetch('/api/paper-graph/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ indexPaths: paths }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      setValue((payload.indexPaths ?? []).join('\n'))
      setNotice(true)
    } catch (cause) {
      setError(cause?.message ?? String(cause))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('settings.api.loading'))
  if (loadError) {
    return h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, t('settings.api.loadError', { message: loadError }))
  }

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
    h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', lineHeight: 1.7 } }, t('dir.body')),
    h(Field, {
      label: t('dir.title'),
      hint: value.trim() === '' ? t('dir.empty') : null,
      children: h('textarea', {
        value,
        rows: 3,
        spellCheck: false,
        placeholder: 'D:\\papers',
        onChange: (event) => setValue(event.target.value),
        style: { ...fieldStyle, fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', resize: 'vertical' },
      }),
    }),
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 10 } },
      h(PrimaryButton, { onClick: () => void save(), disabled: saving }, saving ? t('settings.api.saving') : t('dir.save')),
      notice ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-success-primary)' } }, t('dir.saved')) : null,
      error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
    ),
  )
}

function SettingsPane({ t, routes, onVersion }) {
  const [open, setOpen] = React.useState('api')
  const toggle = (id) => setOpen((current) => (current === id ? null : id))
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h(SectionTitle, null, t('settings.sections')),
    h(
      SettingsSection,
      {
        title: t('settings.api.title'),
        open: open === 'api',
        onToggle: () => toggle('api'),
      },
      h(ApiSettingsSection, { t, routes }),
    ),
    h(
      SettingsSection,
      {
        title: t('dir.title'),
        open: open === 'dirs',
        onToggle: () => toggle('dirs'),
      },
      h(DirectoriesSettingsSection, { t }),
    ),
    h(
      SettingsSection,
      {
        title: t('sites.title'),
        open: open === 'sites',
        onToggle: () => toggle('sites'),
      },
      h(SitesSettingsSection, { t }),
    ),
    h(
      SettingsSection,
      {
        title: t('settings.about.title'),
        subtitle: t('about.subtitle'),
        open: open === 'about',
        onToggle: () => toggle('about'),
      },
      h(VersionSettingsSection, { t, onChecked: onVersion }),
    ),
    h(
      SettingsSection,
      {
        title: t('settings.coming.title'),
        open: open === 'coming',
        onToggle: () => toggle('coming'),
      },
      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', lineHeight: 1.7 } }, t('settings.coming.body')),
    ),
  )
}

/** The right rail: the selected node, the path explanation, or the settings. */
function DetailPane(props) {
  const { t, data, selectedId, tab, setTab, path, pathInfo, onSelect, onClearPath, pane, setPane, onCollapse } = props
  const detail = selectedId ? data?.details?.[selectedId] : null
  const effectivePane = path && pane !== 'settings' ? 'path' : pane

  return h(
    'div',
    {
      style: {
        width: 340,
        flex: '0 0 auto',
        borderLeft: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '10px 12px 8px',
          borderBottom: '1px solid var(--dsw-alias-border-l1)',
        },
      },
      h(
        'div',
        { style: { display: 'flex', gap: 6, flex: '1 1 auto', minWidth: 0 } },
        ['detail', 'path', 'settings'].map((value) =>
          h(
            'button',
            {
              key: value,
              type: 'button',
              onClick: () => {
                setPane(value)
                if (value === 'detail') onClearPath?.()
              },
              style: {
                padding: '3px 10px',
                borderRadius: 6,
                fontSize: 12,
                border: '1px solid var(--dsw-alias-border-l1)',
                background: effectivePane === value ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                color: effectivePane === value ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
                cursor: 'pointer',
              },
            },
            value === 'detail' ? t('detail.title') : value === 'path' ? t('path.title') : t('settings.title'),
          ),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          onClick: onCollapse,
          title: t('action.collapseDetail'),
          'aria-label': t('action.collapseDetail'),
          style: railToggleStyle,
        },
        '›',
      ),
    ),
    h(
      'div',
      { style: { padding: '10px 12px 18px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 } },
      effectivePane === 'settings'
        ? h(SettingsPane, { t, routes: data?.meta?.routes })
        : effectivePane === 'path'
          ? h(PathDetail, { t, data, path, pathInfo, onSelect })
          : detail
            ? detail.kind === 'paper'
              ? h(PaperDetail, { t, detail, data, onSelect })
              : h(ConceptDetail, { t, detail, data, onSelect, tab, setTab })
            : h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } }, t('detail.none')),
    ),
  )
}

function PaperDetail({ t, detail, data, onSelect }) {
  const titleOf = (id) => data?.details?.[id]?.title ?? data?.details?.[id]?.name ?? id
  return h(
    'div',
    null,
    h('div', { style: { fontSize: 15, fontWeight: 600, lineHeight: 1.4, color: 'var(--dsw-alias-label-primary)' } }, detail.title),
    h(
      'div',
      { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 8 } },
      detail.year ? h('span', null, `${t('detail.year')} ${detail.year}`) : null,
      detail.venue ? h('span', null, detail.venue) : null,
      detail.arxivId ? h('span', null, `arXiv:${detail.arxivId}`) : null,
      detail.doi ? h('span', null, `DOI ${detail.doi}`) : null,
    ),
    detail.authors?.length
      ? h(
          'div',
          { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', marginTop: 4, lineHeight: 1.5 } },
          detail.authors.slice(0, 8).join(', ') + (detail.authors.length > 8 ? ' et al.' : ''),
        )
      : null,
    detail.abstract
      ? h(
          'div',
          { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 10, lineHeight: 1.6 } },
          detail.abstract.length > 520 ? `${detail.abstract.slice(0, 520)}…` : detail.abstract,
        )
      : null,
    h(SectionTitle, null, `${t('detail.concepts')} · ${t('detail.number', { count: detail.concepts?.length ?? 0 })}`),
    (detail.concepts ?? []).map((concept) =>
      h(
        'div',
        { key: concept.id, style: { marginBottom: 8 } },
        h(
          'button',
          {
            type: 'button',
            onClick: () => onSelect?.(concept.id),
            style: {
              padding: 0,
              border: 'none',
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary)',
              fontSize: 13,
              cursor: 'pointer',
              textDecoration: 'underline',
              textDecorationColor: 'var(--dsw-alias-border-l2)',
            },
          },
          concept.name,
        ),
        ' ',
        h(RoleBadge, { role: concept.role, t }),
        h(QuoteBlock, { quote: concept.quote, section: concept.section, page: concept.page, t }),
      ),
    ),
    (detail.refs ?? []).length
      ? h(
          'div',
          null,
          h(SectionTitle, null, `${t('detail.refs')} · ${detail.refs.length}`),
          detail.refs.map((id) => h(LinkRow, { key: id, label: titleOf(id), onClick: () => onSelect?.(id) })),
        )
      : null,
    (detail.cites ?? []).length
      ? h(
          'div',
          null,
          h(SectionTitle, null, `${t('detail.cites')} · ${detail.cites.length}`),
          detail.cites.map((id) => h(LinkRow, { key: id, label: titleOf(id), onClick: () => onSelect?.(id) })),
        )
      : null,
    h(
      'div',
      { style: { marginTop: 12, fontSize: 11, color: 'var(--dsw-alias-label-caption)', lineHeight: 1.6 } },
      `${t('detail.status')}: ${detail.status || '—'}${detail.pdfPath ? ` · ${detail.pdfPath}` : ''}`,
    ),
    detail.pageUrl
      ? h(
          'div',
          { style: { marginTop: 4, fontSize: 11, color: 'var(--dsw-alias-label-caption)' } },
          t('detail.source', { site: detail.sourceId ?? '—' }),
          ' · ',
          h('a', { href: detail.pageUrl, target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-brand-primary)' } }, detail.pageUrl),
        )
      : null,
    detail.status === 'metadata-only'
      ? h(
          'div',
          { style: { marginTop: 6, fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)', lineHeight: 1.6 } },
          t('detail.metadataOnly'),
        )
      : null,
  )
}

function ConceptDetail({ t, detail, data, onSelect }) {
  return h(
    'div',
    null,
    h('div', { style: { fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, detail.name),
    h(
      'div',
      { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 6, display: 'flex', gap: 10, flexWrap: 'wrap' } },
      detail.firstSeenYear ? h('span', null, t('detail.firstSeen', { year: detail.firstSeenYear })) : null,
      h('span', null, t('detail.degree', { degree: detail.degree ?? 0 })),
    ),
    detail.aliases?.length
      ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', marginTop: 4 } }, detail.aliases.slice(0, 6).join(' · '))
      : null,
    h(SectionTitle, null, `${t('detail.definitions')} · ${t('detail.number', { count: detail.papers?.length ?? 0 })}`),
    (detail.papers ?? []).map((paper) =>
      h(
        'div',
        { key: paper.paperId, style: { marginBottom: 10 } },
        h(
          'div',
          { style: { display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' } },
          h(
            'button',
            {
              type: 'button',
              onClick: () => onSelect?.(paper.paperId),
              style: {
                padding: 0,
                border: 'none',
                background: 'transparent',
                color: 'var(--dsw-alias-label-primary)',
                fontSize: 12,
                textAlign: 'left',
                cursor: 'pointer',
                textDecoration: 'underline',
                textDecorationColor: 'var(--dsw-alias-border-l2)',
              },
            },
            `《${paper.title}》${paper.year ? ` (${paper.year})` : ''}`,
          ),
          h(RoleBadge, { role: paper.role, t }),
        ),
        h(QuoteBlock, { quote: paper.quote, section: paper.section, page: paper.page, t }),
      ),
    ),
    (detail.related ?? []).length
      ? h(
          'div',
          null,
          h(SectionTitle, null, t('detail.related')),
          detail.related.map((item) =>
            h(
              'div',
              { key: `${item.conceptId}_${item.type}`, style: { marginBottom: 6 } },
              h(LinkRow, { label: item.name, suffix: t(`edge.${item.type}`), onClick: () => onSelect?.(item.conceptId) }),
              item.rationale
                ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', paddingLeft: 2 } }, item.rationale)
                : null,
            ),
          ),
        )
      : null,
  )
}

function LinkRow({ label, suffix, onClick }) {
  return h(
    'button',
    {
      type: 'button',
      onClick,
      style: {
        display: 'flex',
        width: '100%',
        justifyContent: 'space-between',
        gap: 8,
        padding: '3px 0',
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 12,
        cursor: 'pointer',
        textAlign: 'left',
      },
    },
    h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
    suffix ? h('span', { style: { color: 'var(--dsw-alias-label-caption)', flex: '0 0 auto' } }, suffix) : null,
  )
}

function PathDetail({ t, data, path, pathInfo, onSelect }) {
  if (!path) {
    return h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', lineHeight: 1.7 } }, t('path.empty'))
  }
  return h(
    'div',
    null,
    h(
      'div',
      { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.6 } },
      pathInfo?.found
        ? t('path.found', { from: pathInfo.fromLabel, to: pathInfo.toLabel, count: path.steps.length })
        : t('path.notFound', { max: pathInfo?.maxHops ?? 6 }),
    ),
    path.steps.map((step, index) => {
      const from = data?.details?.[step.from]
      const to = data?.details?.[step.to]
      const label = (node) => (node?.kind === 'paper' ? `《${node.title}》` : node?.name ?? '')
      return h(
        'div',
        { key: `${step.from}_${step.to}_${index}`, style: { marginTop: 10 } },
        h(
          'div',
          { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
          `${index + 1}. ${label(from)} → ${label(to)} · ${t(`edge.${step.edge.type}`)}`,
        ),
        step.edge.evidence
          ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', paddingLeft: 10 } }, step.edge.evidence)
          : null,
        h(
          'div',
          { style: { display: 'flex', gap: 8, paddingLeft: 10, marginTop: 2 } },
          h(LinkRow, { label: t('detail.title'), onClick: () => onSelect?.(step.to) }),
        ),
      )
    }),
  )
}

/**
 * Import dialog: opens the bundled demo graph or a JSON file the user picked.
 * Both arrive as the same payload shape the live route returns, so browsing,
 * searching and path highlighting work identically once loaded.
 */
/**
 * Adds one PDF to the corpus from inside the panel: upload it, then poll the
 * indexing job until the graph changes. The dialog stays open afterwards so a
 * second paper can be added without hunting for the button again.
 */
function AddPaperDialog({ t, onClose, onAdded, onOpenSettings }) {
  const [paths, setPaths] = React.useState([])
  const [dir, setDir] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState(null)
  const [file, setFile] = React.useState(null)
  const [phase, setPhase] = React.useState('idle') // idle | uploading | indexing | done | failed
  const [error, setError] = React.useState(null)
  const [job, setJob] = React.useState(null)
  const [outcome, setOutcome] = React.useState(null)
  const fileRef = React.useRef(null)

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch('/api/paper-graph/settings', { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        if (payload?.error) throw new Error(payload.error)
        if (cancelled) return
        const list = Array.isArray(payload.indexPaths) ? payload.indexPaths : []
        setPaths(list)
        setDir(list[0] ?? '')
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

  // Poll the host job while indexing; each tick is one cheap status read.
  React.useEffect(() => {
    if (phase !== 'indexing' || !job?.id) return undefined
    let cancelled = false
    const tick = async () => {
      try {
        const response = await fetch(`/api/paper-graph/index-status?id=${encodeURIComponent(job.id)}`, {
          headers: { accept: 'application/json' },
        })
        const payload = await response.json().catch(() => ({}))
        if (cancelled) return
        if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
        const next = payload.job
        if (next?.state === 'done') {
          setOutcome(next)
          setPhase('done')
          onAdded?.()
        } else if (next?.state === 'failed') {
          setError(next.error ?? t('add.failedUnknown'))
          setPhase('failed')
        }
      } catch (cause) {
        if (!cancelled) {
          setError(cause?.message ?? String(cause))
          setPhase('failed')
        }
      }
    }
    const timer = setInterval(() => void tick(), 1500)
    void tick()
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [phase, job?.id, onAdded, t])

  const reset = () => {
    setFile(null)
    setJob(null)
    setOutcome(null)
    setError(null)
    setPhase('idle')
    if (fileRef.current) fileRef.current.value = ''
  }

  const upload = async () => {
    if (!file || !dir) return
    setPhase('uploading')
    setError(null)
    setOutcome(null)
    try {
      const bytes = await file.arrayBuffer()
      const response = await fetch('/api/paper-graph/add-paper', {
        method: 'POST',
        headers: {
          'x-paper-name': encodeURIComponent(file.name),
          'x-paper-dir': encodeURIComponent(dir),
          accept: 'application/json',
        },
        body: bytes,
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      if (payload.duplicate === true) {
        setOutcome({ file: payload.file, duplicate: true })
        setPhase('done')
        onAdded?.()
        return
      }
      if (!payload.job?.id) throw new Error(t('add.failedUnknown'))
      setJob(payload.job)
      setPhase('indexing')
    } catch (cause) {
      setError(cause?.message ?? String(cause))
      setPhase('failed')
    }
  }

  const body = () => {
    if (loading) return h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('settings.api.loading'))
    if (loadError) {
      return h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, t('settings.api.loadError', { message: loadError }))
    }
    if (paths.length === 0) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } }, t('add.noDirs')),
        h(PrimaryButton, { onClick: onOpenSettings, primary: true }, t('add.openSettings')),
      )
    }
    if (phase === 'indexing') {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('add.indexing', { file: outcome?.file ?? file?.name ?? '' })),
        h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('add.indexingHint')),
      )
    }
    if (phase === 'done') {
      const added = outcome?.result
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h(
          'div',
          { style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary)', lineHeight: 1.7 } },
          outcome?.duplicate ? t('add.duplicate', { file: outcome.file }) : t('add.done', { title: added?.title ?? file?.name ?? '' }),
        ),
        outcome?.duplicate ? null : h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('add.doneStats', { concepts: added?.concepts ?? 0, edges: (added?.citationEdges ?? 0) + (added?.conceptEdges ?? 0) })),
        h('div', { style: { display: 'flex', gap: 8 } }, h(PrimaryButton, { onClick: reset, primary: true }, t('add.again'))),
      )
    }
    if (phase === 'failed') {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', lineHeight: 1.7 } }, t('add.failed', { message: error ?? '' })),
        h('div', { style: { display: 'flex', gap: 8 } }, h(PrimaryButton, { onClick: reset }, t('add.retry'))),
      )
    }
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } }, t('add.body')),
      paths.length > 1
        ? h(Field, {
            label: t('add.dirLabel'),
            children: h(
              'select',
              { value: dir, onChange: (event) => setDir(event.target.value), style: fieldStyle },
              paths.map((item) => h('option', { key: item, value: item }, item)),
            ),
          })
        : h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('add.targetDir', { dir: paths[0] ?? '' })),
      h(Field, {
        label: t('add.fileLabel'),
        hint: file ? t('add.picked', { name: file.name, size: `${Math.max(1, Math.round(file.size / 1024))} KB` }) : t('add.noFile'),
        children: h('input', {
          ref: fileRef,
          type: 'file',
          accept: 'application/pdf,.pdf',
          onChange: (event) => setFile(event.target.files?.[0] ?? null),
          style: { ...fieldStyle, padding: '4px 6px' },
        }),
      }),
      error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 10 } },
        h(PrimaryButton, { onClick: () => void upload(), disabled: !file || phase === 'uploading', primary: true }, phase === 'uploading' ? t('add.uploading') : t('add.upload')),
        h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('add.hint')),
      ),
    )
  }

  return h(
    'div',
    {
      onClick: onClose,
      style: {
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        background: 'rgba(0, 0, 0, 0.35)',
        zIndex: 20,
      },
    },
    h(
      'div',
      {
        onClick: (event) => event.stopPropagation(),
        style: {
          width: '100%',
          maxWidth: 520,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: '16px 18px',
          borderRadius: 12,
          background: 'var(--dsw-alias-bg-overlay)',
          border: '1px solid var(--dsw-alias-border-l2)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.28)',
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
        h('div', { style: { fontSize: 15, fontWeight: 600 } }, t('add.title')),
        h(IconButton, { onClick: onClose, title: t('add.close') }, t('add.close')),
      ),
      body(),
    ),
  )
}

function ImportDialog({ t, onClose, onImport }) {
  const [demo, setDemo] = React.useState(null)
  const [demoState, setDemoState] = React.useState('loading')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  const fileRef = React.useRef(null)

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch('/api/paper-graph/demo?probe=1', { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        if (!cancelled) {
          setDemo(payload)
          setDemoState(payload.available ? 'ready' : 'missing')
        }
      } catch (cause) {
        if (!cancelled) {
          setDemo({ error: cause?.message ?? String(cause) })
          setDemoState('missing')
        }
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [])

  const openDemo = async () => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/paper-graph/demo', { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      onImport(payload, t('import.demo.name'))
    } catch (cause) {
      setError(cause?.message ?? String(cause))
    } finally {
      setBusy(false)
    }
  }

  const readFile = async (file) => {
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      const text = await file.text()
      let payload
      try {
        payload = JSON.parse(text)
      } catch (cause) {
        throw new Error(t('import.invalid', { message: cause?.message ?? 'JSON' }))
      }
      if (!payload || !Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) {
        throw new Error(t('import.invalid', { message: 'nodes / edges' }))
      }
      onImport(payload, file.name)
    } catch (cause) {
      setError(cause?.message ?? String(cause))
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const demoBody =
    demoState === 'ready'
      ? t('import.demo.body', {
          papers: demo?.stats?.papers ?? 0,
          concepts: demo?.stats?.concepts ?? 0,
          edges: (demo?.stats?.citationEdges ?? 0) + (demo?.stats?.conceptEdges ?? 0),
        })
      : demoState === 'loading'
        ? t('import.demo.loading')
        : t('import.demo.missing')

  const card = (title, body, action) =>
    h(
      'div',
      {
        style: {
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: 10,
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          background: 'var(--dsw-alias-bg-layer-1)',
        },
      },
      h('div', { style: { fontSize: 13, fontWeight: 600 } }, title),
      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } }, body),
      action,
    )

  return h(
    'div',
    {
      onClick: onClose,
      style: {
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        background: 'rgba(0, 0, 0, 0.35)',
        zIndex: 20,
      },
    },
    h(
      'div',
      {
        onClick: (event) => event.stopPropagation(),
        style: {
          width: '100%',
          maxWidth: 520,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: '16px 18px',
          borderRadius: 12,
          background: 'var(--dsw-alias-bg-overlay)',
          border: '1px solid var(--dsw-alias-border-l2)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.28)',
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
        h('div', { style: { fontSize: 15, fontWeight: 600 } }, t('import.title')),
        h(IconButton, { onClick: onClose, title: t('import.close') }, t('import.close')),
      ),
      card(
        t('import.demo.title'),
        demoBody,
        h(
          PrimaryButton,
          { onClick: () => void openDemo(), disabled: busy || demoState !== 'ready', primary: true },
          t('import.demo.open'),
        ),
      ),
      card(
        t('import.file.title'),
        t('import.file.body'),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('input', {
            ref: fileRef,
            type: 'file',
            accept: 'application/json,.json',
            onChange: (event) => void readFile(event.target.files?.[0]),
            style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', maxWidth: '100%' },
          }),
        ),
      ),
      error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('import.hint')),
    ),
  )
}

/**
 * The graph library: every entry is an independent set of papers, concepts and
 * relations. A new graph starts empty, switching reloads the canvas, and deleting
 * a graph only drops its records — the PDFs in the paper directory stay.
 */
function GraphLibraryDialog({ t, lib, onClose, onChanged }) {
  const [name, setName] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [renamingId, setRenamingId] = React.useState(null)
  const [renameValue, setRenameValue] = React.useState('')
  const [confirmId, setConfirmId] = React.useState(null)

  const post = async (body) => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/paper-graph/graphs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.error) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      onChanged(payload)
      return true
    } catch (cause) {
      setError(cause?.message ?? String(cause))
      return false
    } finally {
      setBusy(false)
    }
  }

  const create = async () => {
    if (busy) return
    if (await post({ action: 'create', name })) setName('')
  }
  const switchTo = async (id) => {
    if (busy || id === lib?.activeId) return
    await post({ action: 'select', id })
  }
  const renameStart = (graph) => {
    setRenamingId(graph.id)
    setRenameValue(graph.name)
    setConfirmId(null)
  }
  const renameCommit = async () => {
    const value = renameValue.trim()
    if (!value) return
    if (await post({ action: 'rename', id: renamingId, name: value })) setRenamingId(null)
  }
  const remove = async (id) => {
    // Two steps: the first click arms the row, the second one deletes it.
    if (confirmId !== id) {
      setConfirmId(id)
      setRenamingId(null)
      return
    }
    if (await post({ action: 'delete', id })) setConfirmId(null)
  }

  const graphs = lib?.graphs ?? []
  const row = (graph) => {
    const active = graph.id === lib?.activeId
    const renaming = renamingId === graph.id
    const inputStyle = {
      fontSize: 12,
      padding: '3px 6px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
    }
    return h(
      'div',
      {
        key: graph.id,
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          borderRadius: 8,
          border: `1px solid ${active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'}`,
          background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
        },
      },
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: '1 1 auto' } },
        renaming
          ? h('input', {
              value: renameValue,
              onChange: (event) => setRenameValue(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') void renameCommit()
                if (event.key === 'Escape') setRenamingId(null)
              },
              autoFocus: true,
              style: inputStyle,
            })
          : h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
              h(
                'span',
                {
                  style: {
                    fontSize: 13,
                    fontWeight: active ? 600 : 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                graph.name,
              ),
              active
                ? h(
                    'span',
                    {
                      style: {
                        fontSize: 10,
                        padding: '1px 6px',
                        borderRadius: 999,
                        border: '1px solid var(--dsw-alias-brand-primary)',
                        color: 'var(--dsw-alias-brand-primary)',
                        whiteSpace: 'nowrap',
                      },
                    },
                    t('graphs.active'),
                  )
                : null,
            ),
        h(
          'span',
          { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } },
          [
            t('graphs.papers', { count: String(graph.paperCount ?? 0) }),
            graph.createdAt ? t('graphs.created', { date: String(graph.createdAt).slice(0, 10) }) : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      ),
      renaming
        ? h(
            'div',
            { style: { display: 'flex', gap: 6, flex: '0 0 auto' } },
            h(PrimaryButton, { onClick: () => void renameCommit(), disabled: busy, primary: true }, t('graphs.rename.save')),
            h(PrimaryButton, { onClick: () => setRenamingId(null) }, t('graphs.rename.cancel')),
          )
        : h(
            'div',
            { style: { display: 'flex', gap: 6, flex: '0 0 auto' } },
            active ? null : h(PrimaryButton, { onClick: () => void switchTo(graph.id), disabled: busy }, t('graphs.switch')),
            h(PrimaryButton, { onClick: () => renameStart(graph), disabled: busy }, t('graphs.rename')),
            h(
              PrimaryButton,
              { onClick: () => void remove(graph.id), disabled: busy },
              confirmId === graph.id ? t('graphs.delete.confirm') : t('graphs.delete'),
            ),
          ),
    )
  }

  return h(
    'div',
    {
      onClick: onClose,
      style: {
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        background: 'rgba(0, 0, 0, 0.35)',
        zIndex: 20,
      },
    },
    h(
      'div',
      {
        onClick: (event) => event.stopPropagation(),
        style: {
          width: '100%',
          maxWidth: 560,
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: '16px 18px',
          borderRadius: 12,
          background: 'var(--dsw-alias-bg-overlay)',
          border: '1px solid var(--dsw-alias-border-l2)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.28)',
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
        h('div', { style: { fontSize: 15, fontWeight: 600 } }, t('graphs.title')),
        h(IconButton, { onClick: onClose, title: t('graphs.close') }, t('graphs.close')),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '12px 14px',
            borderRadius: 10,
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
        h('div', { style: { fontSize: 13, fontWeight: 600 } }, t('graphs.create.title')),
        h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } }, t('graphs.create.body')),
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('input', {
            value: name,
            placeholder: t('graphs.name.placeholder'),
            onChange: (event) => setName(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') void create()
            },
            style: {
              flex: '1 1 auto',
              fontSize: 12,
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-base)',
              color: 'var(--dsw-alias-label-primary)',
            },
          }),
          h(PrimaryButton, { onClick: () => void create(), disabled: busy, primary: true }, t('graphs.create.action')),
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto', minHeight: 0 } },
        graphs.length ? graphs.map(row) : h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-caption)' } }, t('graphs.empty')),
      ),
      error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', lineHeight: 1.7 } }, t('graphs.hint')),
    ),
  )
}

/** The slot component: header, filters, canvas and the two rails. */
function PaperGraphPanel(props) {
  const t = props.t ?? ((key) => key)
  const locale = props.locale
  // Bumped by a language change so every string is re-resolved on the next render.
  const [langTick, setLangTick] = React.useState(0)
  void langTick
  const [pane, setPane] = React.useState('detail')
  const [data, setData] = React.useState(null)
  const [error, setError] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [query, setQuery] = React.useState('')
  const [tab, setTab] = React.useState('concepts')
  const [selectedId, setSelectedId] = React.useState(null)
  const [pathFrom, setPathFrom] = React.useState(null)
  const [pathTo, setPathTo] = React.useState(null)
  const [path, setPath] = React.useState(null)
  const [exportSignal, setExportSignal] = React.useState(0)
  /** Sphere (WebGL planet) is the default; the planar canvas stays one click away. */
  const [viewMode, setViewMode] = React.useState('sphere')
  const [autoRotate, setAutoRotate] = React.useState(true)
  const [viewNotice, setViewNotice] = React.useState(null)
  /** An imported graph replaces the live payload for display only; it never writes to the store. */
  const [imported, setImported] = React.useState(null)
  const [importOpen, setImportOpen] = React.useState(false)
  /** { activeId, active, graphs } from /api/paper-graph/graphs; null until the first read. */
  const [lib, setLib] = React.useState(null)
  const [graphsOpen, setGraphsOpen] = React.useState(false)
  const [addOpen, setAddOpen] = React.useState(false)
  const [sourceOpen, setSourceOpen] = React.useState(false)
  /** { current, latest, hasUpdate } from /api/paper-graph/version, for the header chip. */
  const [versionInfo, setVersionInfo] = React.useState(null)
  const [filters, setFilters] = React.useState({
    minBound: 0,
    maxBound: 0,
    minYear: 0,
    maxYear: 0,
    edgeTypes: { citation: true, conceptOf: true, related: true, prerequisite: true, extends: true, contrasts: true },
    neighborsOnly: false,
  })
  const abortRef = React.useRef(null)
  /** Both rails can be collapsed so the canvas gets the whole width; the choice is sticky. */
  const [rails, setRails] = React.useState(readRails)
  const setRail = (side, open) =>
    setRails((current) => {
      const next = { ...current, [side]: open }
      writeRails(next)
      return next
    })

  // One quiet version probe on open: it must never block or break the panel, so
  // every failure path just leaves the chip hidden.
  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch('/api/paper-graph/version', { headers: { accept: 'application/json' } })
        if (!response.ok) return
        const payload = await response.json()
        if (!cancelled && payload && !payload.error) setVersionInfo(payload)
      } catch {
        // offline or not installed: no chip, no noise
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [])

  const applyPayload = React.useCallback((payload) => {
    setData(payload)
    const years = (payload.nodes ?? []).map((node) => node.year).filter((year) => typeof year === 'number' && year > 0)
    const minBound = years.length ? Math.min(...years) : 0
    const maxBound = years.length ? Math.max(...years) : 0
    setFilters((current) => ({
      ...current,
      minBound,
      maxBound,
      minYear: current.maxBound === 0 ? minBound : Math.min(current.minYear, minBound),
      maxYear: current.maxBound === 0 ? maxBound : Math.max(current.maxYear, maxBound),
    }))
    setPath(null)
    setPathFrom(null)
    setPathTo(null)
    setSelectedId(null)
  }, [])

  const load = React.useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError(null)
    setImported(null)
    try {
      const response = await fetch('/api/paper-graph/graph', { signal: controller.signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      if (payload?.error) throw new Error(payload.error)
      applyPayload(payload)
    } catch (cause) {
      if (cause?.name === 'AbortError') return
      setError(cause?.message ?? String(cause))
    } finally {
      setLoading(false)
    }
  }, [applyPayload])

  React.useEffect(() => {
    void load()
    return () => abortRef.current?.abort()
  }, [load])

  /** Quiet probe: a missing library just hides the chip and the dialog's list. */
  const refreshLibrary = React.useCallback(async () => {
    try {
      const response = await fetch('/api/paper-graph/graphs', { headers: { accept: 'application/json' } })
      if (!response.ok) return
      const payload = await response.json()
      if (payload && !payload.error) setLib(payload)
    } catch {
      // informational only
    }
  }, [])

  React.useEffect(() => {
    void refreshLibrary()
  }, [refreshLibrary])

  // Create / switch / rename / delete all answer with the fresh library; the canvas
  // then reloads from the new active graph so the two views never disagree.
  const onLibraryChange = React.useCallback(
    (payload) => {
      setLib(payload)
      setImported(null)
      void load()
    },
    [load],
  )

  // Re-render on a language change: the panel's own override, or the DSH locale
  // (the sidebar entry and every string are resolved during render, so bumping a
  // counter is enough to re-translate the whole page without a reload).
  React.useEffect(() => {
    if (!locale?.subscribe) return undefined
    const unsubscribe = locale.subscribe(() => setLangTick((value) => value + 1))
    return () => {
      try {
        unsubscribe?.()
      } catch {
        // already disposed
      }
    }
  }, [locale])

  const nodes = data?.nodes ?? []
  // A snapshot built before the bipartite edge existed still lists a paper's
  // concepts in its details; synthesise the links so the two halves connect.
  const allEdges = React.useMemo(() => ensureConceptLinks(data), [data])

  const positions = React.useMemo(() => (nodes.length ? computeLayout(nodes, allEdges) : new Map()), [nodes, allEdges])

  // Sphere positions are seeded deterministically from the whole graph (not the
  // filtered subset), so toggling filters never reshuffles the globe. Layout is
  // skipped while the planar view is showing.
  const spherePositions = React.useMemo(
    () => (viewMode === 'sphere' && nodes.length ? computeSphereLayout(nodes, allEdges) : new Map()),
    [viewMode, nodes, allEdges],
  )

  const edges = React.useMemo(
    () => allEdges.filter((edge) => filters.edgeTypes[edge.type] !== false),
    [allEdges, filters.edgeTypes],
  )

  const yearFiltered = React.useMemo(() => {
    return nodes.filter((node) => {
      if (typeof node.year !== 'number' || node.year <= 0) return true
      if (filters.minBound === filters.maxBound) return true
      return node.year >= filters.minYear && node.year <= filters.maxYear
    })
  }, [nodes, filters.minBound, filters.maxBound, filters.minYear, filters.maxYear])

  const neighborIds = React.useMemo(() => {
    if (!filters.neighborsOnly || !selectedId) return null
    const ids = new Set([selectedId])
    for (const edge of edges) {
      if (edge.source === selectedId) ids.add(edge.target)
      if (edge.target === selectedId) ids.add(edge.source)
    }
    return ids
  }, [edges, filters.neighborsOnly, selectedId])

  const visibleNodes = React.useMemo(() => {
    if (!neighborIds) return yearFiltered
    return yearFiltered.filter((node) => neighborIds.has(node.id))
  }, [neighborIds, yearFiltered])

  const visibleIdSet = React.useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes])

  const visibleMatches = React.useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return visibleNodes
    return visibleNodes.filter((node) => node.label.toLowerCase().includes(needle))
  }, [query, visibleNodes])

  React.useEffect(() => {
    if (!pathFrom || !pathTo) {
      setPath(null)
      return
    }
    const found = findPath(edges, pathFrom, pathTo, 6)
    setPath(found)
  }, [pathFrom, pathTo, edges])

  const findNode = (id) => nodes.find((node) => node.id === id) ?? null
  const labelOf = (id) => {
    const detail = data?.details?.[id]
    if (!detail) return id
    return detail.kind === 'paper' ? detail.title : detail.name
  }

  const stats = data?.stats ?? {}
  const lastIndexAt = data?.meta?.lastIndexAt

  /**
   * Shows an imported payload instead of the live graph. Nothing is written to
   * the store: the store stays the source of truth and `重新加载` returns to it.
   */
  const openImported = (payload, source) => {
    applyPayload(payload)
    setImported({ source })
    setImportOpen(false)
    setError(null)
    setLoading(false)
    setPane('detail')
    setRail('detail', true)
  }

  const onSelect = (id) => {
    setSelectedId(id)
    if (!id) return
    const node = findNode(id)
    if (node) setTab(node.kind === 'paper' ? 'papers' : 'concepts')
  }

  const switchView = (mode) => {
    setViewMode(mode === 'planar' ? 'planar' : 'sphere')
    setExportSignal(0)
    setViewNotice(null)
  }

  const fallbackToPlanar = () => {
    setViewMode('planar')
    setExportSignal(0)
    setViewNotice(t('view.webglFallback'))
  }

  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        position: 'relative',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 14px',
          borderBottom: '1px solid var(--dsw-alias-border-l1)',
          flex: '0 0 auto',
        },
      },
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column' } },
        h('div', { style: { fontSize: 14, fontWeight: 600 } }, t('panel.title')),
        h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('panel.subtitle')),
      ),
      lib?.active
        ? h(
            'button',
            {
              type: 'button',
              onClick: () => setGraphsOpen(true),
              title: t('graphs.open'),
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 9px',
                fontSize: 11,
                borderRadius: 999,
                border: '1px solid var(--dsw-alias-border-l1)',
                background: 'transparent',
                color: 'var(--dsw-alias-label-secondary)',
                cursor: 'pointer',
                maxWidth: 220,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                flex: '0 0 auto',
              },
            },
            t('graphs.current', { name: lib.active.name }),
          )
        : null,
      h(Chip, { value: stats.papers ?? 0, label: t('stats.papers') }),
      h(Chip, { value: stats.concepts ?? 0, label: t('stats.concepts') }),
      h(Chip, { value: stats.citationEdges ?? 0, label: t('stats.citation') }),
      h(Chip, { value: stats.conceptEdges ?? 0, label: t('stats.conceptEdges') }),
      data?.trimmed
        ? h(
            'span',
            { style: { fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)' } },
            t('stats.trimmed', { count: String(data.maxNodes ?? 0) }),
          )
        : null,
      h('div', { style: { flex: '1 1 auto' } }),
      pathFrom
        ? h(
            'span',
            { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } },
            `${pathFrom ? t('path.start', { label: labelOf(pathFrom) }) : ''}${pathFrom && pathTo ? ' ' : ''}${pathTo ? t('path.end', { label: labelOf(pathTo) }) : ''}`,
          )
        : null,
      h(
        IconButton,
        {
          onClick: () => {
            setPathFrom(selectedId)
            setPathTo(null)
          },
          disabled: !selectedId,
          title: t('action.markFrom'),
        },
        t('action.markFrom'),
      ),
      h(
        IconButton,
        { onClick: () => setPathTo(selectedId), disabled: !selectedId, title: t('action.markTo') },
        t('action.markTo'),
      ),
      pathFrom || pathTo
        ? h(
            IconButton,
            {
              onClick: () => {
                setPathFrom(null)
                setPathTo(null)
              },
              title: t('action.clearPath'),
            },
            t('action.clearPath'),
          )
        : null,
      h(IconButton, { onClick: () => setExportSignal((value) => value + 1), title: t('action.exportPng') }, t('action.exportPng')),
      h(
        IconButton,
        { onClick: () => setImportOpen(true), title: t('action.importGraph'), active: Boolean(imported) },
        t('action.importGraph'),
      ),
      h(IconButton, { onClick: () => setGraphsOpen(true), title: t('action.newGraph'), active: graphsOpen }, t('action.newGraph')),
      h(IconButton, { onClick: () => setAddOpen(true), title: t('action.addPaper') }, t('action.addPaper')),
      h(IconButton, { onClick: () => setSourceOpen(true), title: t('action.searchSource') }, t('action.searchSource')),
      locale?.setOverride
        ? h(
            'label',
            {
              title: t('lang.label'),
              style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },
            },
            h(
              'select',
              {
                value: locale.override?.() ?? '',
                onChange: (event) => {
                  locale.setOverride(event.target.value || null)
                  setLangTick((value) => value + 1)
                },
                style: {
                  padding: '3px 6px',
                  fontSize: 11,
                  borderRadius: 6,
                  border: '1px solid var(--dsw-alias-border-l1)',
                  background: 'var(--dsw-alias-bg-layer-1)',
                  color: 'var(--dsw-alias-label-secondary)',
                  cursor: 'pointer',
                },
              },
              h('option', { value: '' }, t('lang.follow')),
              h('option', { value: 'zh' }, '中文'),
              h('option', { value: 'en' }, 'English'),
            ),
          )
        : null,
      h(
        'span',
        {
          title: versionInfo?.hasUpdate ? t('about.badge') : t('about.current'),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 8px',
            fontSize: 11,
            borderRadius: 999,
            border: '1px solid var(--dsw-alias-border-l1)',
            color: versionInfo?.hasUpdate ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-caption)',
            fontWeight: versionInfo?.hasUpdate ? 600 : 400,
            whiteSpace: 'nowrap',
          },
        },
        versionInfo?.current ? `v${versionInfo.current}` : 'v—',
        versionInfo?.hasUpdate ? t('about.badge') : null,
      ),
      h(
        IconButton,
        {
          onClick: () => {
            setPane('settings')
            setRail('detail', true)
          },
          title: t('settings.open'),
          active: pane === 'settings',
        },
        t('settings.open'),
      ),
      h(IconButton, { onClick: () => void load(), title: t('panel.refresh') }, t('panel.refresh')),
    ),
    imported
      ? h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '6px 14px',
              borderBottom: '1px solid var(--dsw-alias-border-l1)',
              background: 'var(--dsw-alias-bg-layer-1)',
              fontSize: 11,
              color: 'var(--dsw-alias-label-secondary)',
              flex: '0 0 auto',
            },
          },
          h('span', { style: { fontWeight: 600, color: 'var(--dsw-alias-brand-primary)' } }, t('import.active', { source: imported.source })),
          h('span', { style: { color: 'var(--dsw-alias-label-caption)' } }, t('import.readonly')),
          h(IconButton, { onClick: () => void load(), title: t('import.exit') }, t('import.exit')),
        )
      : null,
    pane === 'settings' && (loading || error || !data || nodes.length === 0)
      ? h(
          'div',
          { style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '16px 18px', display: 'flex', justifyContent: 'center' } },
          h('div', { style: { width: '100%', maxWidth: 560 } }, h(SettingsPane, { t, routes: data?.meta?.routes, onVersion: setVersionInfo })),
        )
      : loading && !data
      ? h(
          'div',
          { style: { flex: '1 1 auto', display: 'grid', placeItems: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: 13 } },
          t('panel.loading'),
        )
      : error
        ? h(
            'div',
            { style: { flex: '1 1 auto', display: 'grid', placeItems: 'center', color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 } },
            t('panel.error', { message: error }),
          )
        : !data || nodes.length === 0
          ? h(
              'div',
              {
                style: {
                  flex: '1 1 auto',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  padding: 24,
                  textAlign: 'center',
                },
              },
              h('div', { style: { fontSize: 15, fontWeight: 600 } }, t('panel.empty.title')),
              h(
                'div',
                { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', maxWidth: 420, lineHeight: 1.7 } },
                t('panel.empty.body'),
              ),
              h(IconButton, { onClick: () => void load(), primary: true }, t('panel.empty.reload')),
            )
          : h(
              'div',
              { style: { display: 'flex', flex: '1 1 auto', minHeight: 0 } },
              rails.list
                ? h(ListPane, {
                    t,
                    tab,
                    setTab,
                    query,
                    setQuery,
                    data,
                    visibleNodes: visibleMatches,
                    selectedId,
                    onSelect,
                    filters,
                    setFilters,
                    edgeTypes: ['citation', 'conceptOf', 'related', 'prerequisite', 'extends', 'contrasts'],
                    onCollapse: () => setRail('list', false),
                  })
                : null,
              h(
                'div',
                { style: { position: 'relative', display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0 } },
                viewMode === 'sphere'
                  ? h(SphereCanvas, {
                      nodes: visibleNodes,
                      edges,
                      positions: spherePositions,
                      selectedId,
                      pathIds: path?.ids ?? null,
                      neighbors: neighborIds ? [...neighborIds] : null,
                      visibleIds: visibleIdSet,
                      onSelect,
                      onOpen: onSelect,
                      t,
                      exportSignal,
                      autoRotate,
                      onUnsupported: fallbackToPlanar,
                    })
                  : h(GraphCanvas, {
                      nodes: visibleNodes,
                      edges: edges.filter((edge) => visibleIdSet.has(edge.source) && visibleIdSet.has(edge.target)),
                      positions,
                      selectedId,
                      pathIds: path?.ids ?? null,
                      neighbors: neighborIds ? [...neighborIds] : null,
                      visibleIds: visibleIdSet,
                      onSelect,
                      onOpen: onSelect,
                      t,
                      exportSignal,
                    }),
                h(
                  'div',
                  {
                    style: {
                      position: 'absolute',
                      top: 10,
                      left: 12,
                      zIndex: 5,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    },
                  },
                  h(
                    'div',
                    {
                      role: 'group',
                      'aria-label': t('view.switch'),
                      style: {
                        display: 'inline-flex',
                        borderRadius: 8,
                        border: '1px solid var(--dsw-alias-border-l2)',
                        overflow: 'hidden',
                        background: 'var(--dsw-alias-bg-layer-1)',
                      },
                    },
                    ['sphere', 'planar'].map((mode) => {
                      const active = viewMode === mode
                      const isSphere = mode === 'sphere'
                      return h(
                        'button',
                        {
                          key: mode,
                          type: 'button',
                          'aria-pressed': active,
                          title: t(isSphere ? 'view.sphereTitle' : 'view.planarTitle'),
                          onClick: () => switchView(mode),
                          style: {
                            padding: '4px 10px',
                            fontSize: 11,
                            lineHeight: 1.25,
                            border: 0,
                            cursor: 'pointer',
                            background: 'transparent',
                            color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
                            fontWeight: active ? 600 : 400,
                            boxShadow: active ? 'inset 0 0 0 1px var(--dsw-alias-brand-primary)' : 'none',
                            borderRadius: 7,
                          },
                        },
                        t(isSphere ? 'view.sphere' : 'view.planar'),
                      )
                    }),
                  ),
                  viewMode === 'sphere'
                    ? h(
                        IconButton,
                        {
                          onClick: () => setAutoRotate((value) => !value),
                          active: autoRotate,
                          title: autoRotate ? t('view.pauseSpin') : t('view.resumeSpin'),
                        },
                        autoRotate ? t('view.pauseSpin') : t('view.resumeSpin'),
                      )
                    : null,
                  viewNotice
                    ? h(
                        'span',
                        { style: { fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)' } },
                        viewNotice,
                      )
                    : null,
                ),
                rails.list
                  ? null
                  : h(RailHandle, {
                      side: 'left',
                      glyph: '›',
                      label: t('action.expandList'),
                      onClick: () => setRail('list', true),
                    }),
                rails.detail
                  ? null
                  : h(RailHandle, {
                      side: 'right',
                      glyph: '‹',
                      label: t('action.expandDetail'),
                      onClick: () => setRail('detail', true),
                    }),
              ),
              rails.detail
                ? h(DetailPane, {
                    t,
                    data,
                    selectedId,
                    tab,
                    setTab,
                    pane,
                    setPane,
                    path,
                    pathInfo: {
                      found: Boolean(path),
                      fromLabel: pathFrom ? labelOf(pathFrom) : '',
                      toLabel: pathTo ? labelOf(pathTo) : '',
                      maxHops: 6,
                    },
                    onSelect,
                    onClearPath: () => {
                      setPathFrom(null)
                      setPathTo(null)
                    },
                    onCollapse: () => setRail('detail', false),
                  })
                : null,
            ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          gap: 14,
          padding: '6px 14px',
          borderTop: '1px solid var(--dsw-alias-border-l1)',
          fontSize: 11,
          color: 'var(--dsw-alias-label-caption)',
          flex: '0 0 auto',
        },
      },
      lastIndexAt ? h('span', null, t('stats.updated', { time: new Date(lastIndexAt).toLocaleString() })) : null,
      data?.meta?.model ? h('span', null, data.meta.model) : null,
      data?.meta?.calls ? h('span', null, `${data.meta.calls} calls`) : null,
    ),
    importOpen ? h(ImportDialog, { t, onClose: () => setImportOpen(false), onImport: openImported }) : null,
    graphsOpen ? h(GraphLibraryDialog, { t, lib, onClose: () => setGraphsOpen(false), onChanged: onLibraryChange }) : null,
    addOpen
      ? h(AddPaperDialog, {
          t,
          onClose: () => setAddOpen(false),
          onAdded: () => void load(),
          onOpenSettings: () => {
            setAddOpen(false)
            setPane('settings')
            setRail('detail', true)
          },
        })
      : null,
    sourceOpen
      ? h(SourceSearchDialog, {
          t,
          onClose: () => setSourceOpen(false),
          onImported: () => void load(),
          onOpenSettings: () => {
            setSourceOpen(false)
            setPane('settings')
            setRail('detail', true)
          },
        })
      : null,
  )
}
