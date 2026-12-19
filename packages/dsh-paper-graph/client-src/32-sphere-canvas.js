/**
 * React wrapper around createSphereView(). The WebGL renderer, shaders, orbit
 * controls, hover/selection emphasis and PNG export all live in
 * 31-sphere-engine.js — the same file is inlined into the offline HTML export.
 */

// DSH's ThemePresenter marks the resolved dark palette on <body>. The light
// palette has a pale --dsw-alias-bg-base, which washes out the 3D planet; the
// planet keeps a black backdrop instead. Only the background is overridden.
function isSphereLightTheme() {
  if (typeof document === 'undefined' || !document.body) return false
  return !document.body.hasAttribute('data-ds-dark-theme')
}

function readSpherePalette(element) {
  const palette = readPalette(element)
  return isSphereLightTheme() ? { ...palette, background: '#000000' } : palette
}

function SphereCanvas(props) {
  const { nodes, edges, positions, selectedId, pathIds, neighbors, visibleIds, onSelect, onOpen, t, exportSignal, autoRotate } = props
  const lightTheme = isSphereLightTheme()
  const hostRef = React.useRef(null)
  const viewRef = React.useRef(null)
  const callbackRef = React.useRef({ onSelect, onOpen })
  callbackRef.current = { onSelect, onOpen }
  const [themeTick, setThemeTick] = React.useState(0)
  void themeTick

  // Create once per mount. Callbacks go through a ref so the controller never
  // holds a stale closure to the panel's latest handlers.
  React.useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const view = typeof createSphereView === 'function'
      ? createSphereView(host, {
          onSelect: (id) => callbackRef.current.onSelect?.(id),
          onOpen: (id) => callbackRef.current.onOpen?.(id),
        })
      : null
    if (!view) {
      props.onUnsupported?.()
      return undefined
    }
    viewRef.current = view
    view.setPalette(readSpherePalette(host))
    view.setGraph({ nodes, edges, positions, visibleIds })
    view.setHighlight({ selectedId, pathIds, neighbors })
    view.setAutoRotate(autoRotate !== false)
    return () => {
      viewRef.current = null
      view.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  React.useEffect(() => {
    const view = viewRef.current
    if (view) view.setGraph({ nodes, edges, positions, visibleIds })
  }, [nodes, edges, positions, visibleIds])

  React.useEffect(() => {
    const view = viewRef.current
    if (view) view.setHighlight({ selectedId, pathIds, neighbors })
  }, [selectedId, pathIds, neighbors])

  React.useEffect(() => {
    const view = viewRef.current
    if (view) view.setAutoRotate(autoRotate !== false)
  }, [autoRotate])

  // Colours follow the live DSH theme tokens, same as the 2D canvas: re-read
  // the CSS variables whenever the document's theme attributes change.
  React.useEffect(() => {
    const host = hostRef.current
    const view = viewRef.current
    if (host && view) view.setPalette(readSpherePalette(host))
  }, [themeTick])

  React.useEffect(() => {
    const view = viewRef.current
    if (!view || !exportSignal) return
    view.exportPng(`paper-graph-${new Date().toISOString().slice(0, 10)}.png`)
  }, [exportSignal])

  React.useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined
    const observer = new MutationObserver(() => setThemeTick((value) => value + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    // ThemePresenter toggles data-ds-dark-theme on <body>; the root style also
    // changes, but observing the attribute keeps the switch immediate.
    if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    return () => observer.disconnect()
  }, [])

  return h(
    'div',
    {
      ref: hostRef,
      style: {
        position: 'relative',
        flex: '1 1 auto',
        minWidth: '0',
        minHeight: '0',
        overflow: 'hidden',
        background: lightTheme ? '#000000' : 'var(--dsw-alias-bg-base)',
      },
    },
    h(
      'div',
      {
        style: {
          position: 'absolute',
          left: 12,
          bottom: 10,
          fontSize: 11,
          color: 'var(--dsw-alias-label-caption)',
          pointerEvents: 'none',
          userSelect: 'none',
        },
      },
      t('sphere.hint'),
    ),
  )
}
