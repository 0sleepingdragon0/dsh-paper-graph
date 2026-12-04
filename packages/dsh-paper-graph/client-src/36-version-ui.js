/**
 * "About & updates" card for the settings rail.
 *
 * It shows the version this profile is actually running, asks the host for the
 * newest published version, and — when dsh-market is installed — hands the
 * install over to its public update API. Without the market it prints the one
 * command that does the same thing, because this plugin must never run a
 * package manager against the profile it lives in.
 */

const VERSION_URL = '/api/paper-graph/version'
const UPDATE_URL = '/api/paper-graph/update'

function versionRowStyle() {
  return { display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.6, alignItems: 'baseline' }
}

function versionLabelStyle() {
  return { flex: '0 0 84px', color: 'var(--dsw-alias-label-caption)' }
}

function versionValueStyle() {
  return { flex: '1 1 auto', color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-all' }
}

function VersionButton({ children, onClick, disabled, primary }) {
  return React.createElement(
    'button',
    {
      type: 'button',
      onClick,
      disabled,
      style: {
        padding: '5px 12px',
        fontSize: 12,
        borderRadius: 6,
        border: `1px solid ${primary ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)'}`,
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: primary ? 600 : 400,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      },
    },
    children,
  )
}

function copyText(text) {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (clipboard?.writeText) return clipboard.writeText(text)
  return new Promise((resolve, reject) => {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      if (ok) resolve()
      else reject(new Error('copy rejected'))
    } catch (error) {
      reject(error)
    }
  })
}

function VersionSettingsSection({ t, onChecked }) {
  const [info, setInfo] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [checking, setChecking] = React.useState(false)
  const [updating, setUpdating] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [notice, setNotice] = React.useState(null)
  const [copied, setCopied] = React.useState(false)

  const apply = React.useCallback(
    (payload) => {
      setInfo(payload)
      if (onChecked) onChecked(payload)
    },
    [onChecked],
  )

  React.useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const response = await fetch(VERSION_URL, { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        if (payload?.error) throw new Error(payload.error)
        if (!cancelled) apply(payload)
      } catch (cause) {
        if (!cancelled) setError(cause?.message ?? String(cause))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [apply])

  const check = async (force) => {
    setChecking(true)
    setError(null)
    try {
      const response = await fetch(`${VERSION_URL}${force ? '?force=1' : ''}`, {
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      if (payload?.error) throw new Error(payload.error)
      apply(payload)
      setNotice(payload?.hasUpdate ? t('about.available', { version: payload.latest ?? '' }) : t('about.upToDate'))
    } catch (cause) {
      setError(cause?.message ?? String(cause))
    } finally {
      setChecking(false)
    }
  }

  const update = async () => {
    setUpdating(true)
    setError(null)
    try {
      const response = await fetch(UPDATE_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      if (payload?.ok) {
        setNotice(t('about.submitted', { id: payload.operationId ?? '—' }))
      } else {
        setNotice(payload?.message ?? t('about.failed', { message: payload?.reason ?? '' }))
      }
    } catch (cause) {
      setError(cause?.message ?? String(cause))
    } finally {
      setUpdating(false)
    }
  }

  const copyCommand = async () => {
    const command = info?.install?.command
    if (!command) return
    try {
      await copyText(command)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(t('about.copyFailed'))
    }
  }

  if (loading) {
    return h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-caption)' } }, t('about.loading'))
  }

  const market = info?.market ?? {}
  const hasUpdate = Boolean(info?.hasUpdate)
  const latestText = info?.latest ? `v${info.latest}` : t('about.unknown')
  const currentText = info?.current ? `v${info.current}` : t('about.unknown')
  const checkedText = info?.checkedAt ? info.checkedAt.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : t('about.never')

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 } },
    h('div', { style: { color: 'var(--dsw-alias-label-caption)', lineHeight: 1.65 } }, t('settings.about.desc')),
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
      h('div', { style: versionRowStyle() }, h('span', { style: versionLabelStyle() }, t('about.current')), h('span', { style: versionValueStyle() }, currentText)),
      h(
        'div',
        { style: versionRowStyle() },
        h('span', { style: versionLabelStyle() }, t('about.latest')),
        h(
          'span',
          { style: { ...versionValueStyle(), color: hasUpdate ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-primary)', fontWeight: hasUpdate ? 600 : 400 } },
          latestText,
        ),
      ),
      h('div', { style: versionRowStyle() }, h('span', { style: versionLabelStyle() }, t('about.channel')), h('span', { style: versionValueStyle() }, info?.channel ? String(info.channel) : t('about.unknown'))),
      h('div', { style: versionRowStyle() }, h('span', { style: versionLabelStyle() }, t('about.checkedAt')), h('span', { style: versionValueStyle() }, checkedText)),
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
      h(VersionButton, { onClick: () => void check(true), disabled: checking }, checking ? t('about.checking') : t('about.check')),
      hasUpdate
        ? h(
            VersionButton,
            { onClick: () => void update(), disabled: updating, primary: true },
            updating ? t('about.updating') : market.available === false ? t('about.copy') : t('about.update'),
          )
        : null,
      hasUpdate && market.available === false
        ? h(VersionButton, { onClick: () => void copyCommand() }, copied ? t('about.copied') : t('about.copy'))
        : null,
    ),
    notice ? h('div', { style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.6 } }, notice) : null,
    error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', lineHeight: 1.6 } }, t('about.error', { message: error })) : null,
    market.available === false
      ? h(
          'div',
          { style: { color: 'var(--dsw-alias-label-caption)', lineHeight: 1.65 } },
          t('about.marketMissing'),
          h(
            'div',
            { style: { marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-all' } },
            info?.install?.command ?? 'dsh plugin --profile <你的 profile> add dsh-paper-graph@latest',
          ),
        )
      : h('div', { style: { color: 'var(--dsw-alias-label-caption)', lineHeight: 1.65 } }, t('about.marketReady')),
    h('div', { style: { color: 'var(--dsw-alias-label-caption)', lineHeight: 1.65 } }, t('about.restart')),
  )
}
