/**
 * The galaxy itself: one canvas, drawn from the layout with pan, zoom, drag,
 * hover and click. Colours come from theme tokens read off the live element so
 * light/dark switching needs no reload.
 */
const EDGE_COLORS = {
  citation: '--dsw-alias-label-tertiary',
  conceptOf: '--dsw-alias-brand-primary',
  related: '--dsw-alias-state-warn-primary',
  prerequisite: '--dsw-alias-state-success-primary',
  extends: '--dsw-alias-brand-primary',
  contrasts: '--dsw-alias-state-error-primary',
}

function readPalette(element) {
  const style = element ? window.getComputedStyle(element) : null
  const read = (name, fallback) => (style ? style.getPropertyValue(name).trim() || fallback : fallback)
  return {
    background: read('--dsw-alias-bg-base', '#101014'),
    paper: read('--dsw-alias-brand-primary', '#5b8def'),
    concept: read('--dsw-alias-state-success-primary', '#3fbf7f'),
    label: read('--dsw-alias-label-primary', '#e8e8ee'),
    muted: read('--dsw-alias-label-tertiary', '#8a8a97'),
    surface: read('--dsw-alias-bg-layer-1', '#18181f'),
    border: read('--dsw-alias-border-l1', 'rgba(255,255,255,0.12)'),
    edge: read('--dsw-alias-label-tertiary', '#6f6f7d'),
    colors: Object.fromEntries(
      Object.entries(EDGE_COLORS).map(([type, token]) => [type, read(token, '#6f6f7d')]),
    ),
  }
}

function withAlpha(color, alpha) {
  if (!color) return `rgba(255,255,255,${alpha})`
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
    const value = Number.parseInt(full.slice(0, 6), 16)
    if (Number.isFinite(value)) {
      const r = (value >> 16) & 255
      const g = (value >> 8) & 255
      const b = value & 255
      return `rgba(${r}, ${g}, ${b}, ${alpha})`
    }
    return `rgba(255,255,255,${alpha})`
  }
  return color
}

function GraphCanvas(props) {
  const {
    nodes,
    edges,
    positions,
    selectedId,
    pathIds,
    neighbors,
    visibleIds,
    edgeTypeOf,
    onSelect,
    onOpen,
    t,
    exportSignal,
  } = props
  const containerRef = React.useRef(null)
  const canvasRef = React.useRef(null)
  const viewRef = React.useRef({ x: 0, y: 0, k: 1 })
  const dragRef = React.useRef(null)
  const hoverRef = React.useRef(null)
  const frameRef = React.useRef(0)
  const sizeRef = React.useRef({ width: 0, height: 0 })
  const paletteRef = React.useRef(readPalette(null))
  const [themeTick, setThemeTick] = React.useState(0)
  const [cursor, setCursor] = React.useState('default')

  const indexRef = React.useRef(new Map())
  indexRef.current = new Map(nodes.map((node) => [node.id, node]))

  // Selecting a node keeps it and its one-hop neighbours readable and ghosts
  // everything else; clicking the empty canvas clears the selection and
  // restores the full picture.
  const selectionFocus = React.useMemo(() => selectionNeighbors(edges, selectedId), [edges, selectedId])

  const draw = React.useCallback(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return
    const { width, height } = sizeRef.current
    if (width === 0 || height === 0) return
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = paletteRef.current.background
    ctx.fillRect(0, 0, width, height)

    const view = viewRef.current
    const palette = paletteRef.current
    const toScreen = (p) => ({ x: width / 2 + (p.x + view.x) * view.k, y: height / 2 + (p.y + view.y) * view.k })
    const pathSet = pathIds ? new Set(pathIds) : null
    const focusSet = neighbors ? new Set(neighbors) : null
    // A click on a node ghosts the rest of the galaxy instead of deleting it:
    // the structure stays visible, but only the selection and its neighbours
    // are readable. The path highlight wins while a path is on screen.
    const selectionSet = !pathSet && selectionFocus.size > 0 ? selectionFocus : null

    // Edges first, dimmed unless they belong to the selection or the path.
    for (const edge of edges) {
      const a = positions.get(edge.source)
      const b = positions.get(edge.target)
      if (!a || !b) continue
      if (visibleIds && (!visibleIds.has(edge.source) || !visibleIds.has(edge.target))) continue
      const touchesSelection = selectionSet !== null && selectionSet.has(edge.source) && selectionSet.has(edge.target)
      const active = pathSet
        ? pathSet.has(edge.source) && pathSet.has(edge.target)
        : selectionSet
          ? touchesSelection
          : selectedId
            ? edge.source === selectedId || edge.target === selectedId
            : false
      const alphaBase = edge.type === 'citation' ? 0.34 : edge.type === 'conceptOf' ? 0.22 : 0.42
      const alpha = active
        ? 0.95
        : selectionSet
          ? alphaBase * 0.08
          : pathSet || selectedId
            ? alphaBase * 0.35
            : alphaBase
      const sa = toScreen(a)
      const sb = toScreen(b)
      ctx.strokeStyle = withAlpha(palette.colors[edge.type] ?? palette.edge, alpha)
      ctx.lineWidth = edge.type === 'citation' ? 1 : edge.type === 'conceptOf' ? 0.7 : Math.max(0.8, view.k * 0.9)
      ctx.beginPath()
      ctx.moveTo(sa.x, sa.y)
      ctx.lineTo(sb.x, sb.y)
      ctx.stroke()
      if (edge.type === 'citation' && view.k > 0.7) {
        const t0 = 0.62
        const tip = { x: sa.x + (sb.x - sa.x) * t0, y: sa.y + (sb.y - sa.y) * t0 }
        const angle = Math.atan2(sb.y - sa.y, sb.x - sa.x)
        const size = 5
        ctx.fillStyle = withAlpha(palette.colors[edge.type] ?? palette.edge, Math.min(1, alpha + 0.2))
        ctx.beginPath()
        ctx.moveTo(tip.x, tip.y)
        ctx.lineTo(tip.x - Math.cos(angle - 0.4) * size, tip.y - Math.sin(angle - 0.4) * size)
        ctx.lineTo(tip.x - Math.cos(angle + 0.4) * size, tip.y - Math.sin(angle + 0.4) * size)
        ctx.closePath()
        ctx.fill()
      }
    }

    const drawLabels = view.k > 0.55 || nodes.length <= 220
    const labelNodes = []
    for (const node of nodes) {
      const p = positions.get(node.id)
      if (!p) continue
      if (visibleIds && !visibleIds.has(node.id)) continue
      const screen = toScreen(p)
      if (screen.x < -80 || screen.y < -80 || screen.x > width + 80 || screen.y > height + 80) continue
      const radius = nodeRadius(node) * Math.max(0.75, Math.min(2.4, view.k))
      const onPath = pathSet ? pathSet.has(node.id) : false
      const near = focusSet ? focusSet.has(node.id) : true
      const isSelected = node.id === selectedId
      const ghosted = selectionSet !== null && !selectionSet.has(node.id)
      const dim = pathSet ? !onPath : selectionSet ? ghosted : focusSet ? !near : false
      const fill = node.kind === 'paper' ? palette.paper : palette.concept
      ctx.beginPath()
      ctx.globalAlpha = ghosted ? 0.12 : dim ? 0.22 : 1
      ctx.fillStyle = fill
      ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2)
      ctx.fill()
      if (node.kind === 'paper') {
        ctx.strokeStyle = withAlpha(palette.label, 0.45)
        ctx.lineWidth = 1
        ctx.stroke()
      }
      if (isSelected || (onPath && pathSet)) {
        ctx.beginPath()
        ctx.strokeStyle = isSelected ? palette.label : palette.concept
        ctx.lineWidth = 2
        ctx.arc(screen.x, screen.y, radius + 3.5, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
      if (hoverRef.current === node.id) {
        labelNodes.push({ node, screen, radius, force: true })
      } else {
        // Hub concepts keep a very faint label while ghosted so a paper
        // selection still reads as "these concepts are around, just dimmed".
        const faintLabel = ghosted && (node.degree ?? 0) >= 8
        if (drawLabels && (!ghosted || faintLabel) && (isSelected || onPath || (selectionSet !== null && selectionSet.has(node.id)) || (node.degree ?? 0) >= 4)) {
          labelNodes.push({ node, screen, radius, force: false, faint: faintLabel })
        }
      }
    }

    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.font = `500 ${Math.max(10, Math.min(15, 11 * view.k))}px system-ui, -apple-system, "Segoe UI", sans-serif`
    for (const item of labelNodes) {
      const text = item.node.label.length > 42 ? `${item.node.label.slice(0, 41)}…` : item.node.label
      const x = item.screen.x + item.radius + 6
      const y = item.screen.y
      ctx.lineWidth = 3
      ctx.strokeStyle = withAlpha(palette.background, item.faint ? 0.45 : 0.85)
      ctx.strokeText(text, x, y)
      ctx.fillStyle = item.force
        ? palette.label
        : item.faint
          ? withAlpha(palette.label, 0.26)
          : withAlpha(palette.label, 0.82)
      ctx.fillText(text, x, y)
    }
  }, [edges, nodes, pathIds, positions, selectedId, neighbors, visibleIds, selectionFocus])

  const scheduleDraw = React.useCallback(() => {
    if (frameRef.current) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = 0
      draw()
    })
  }, [draw])

  React.useEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    const measure = () => {
      const rect = container.getBoundingClientRect()
      sizeRef.current = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) }
      scheduleDraw()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => {
      observer.disconnect()
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
  }, [scheduleDraw])

  React.useEffect(() => {
    paletteRef.current = readPalette(containerRef.current)
    scheduleDraw()
  }, [scheduleDraw, themeTick])

  React.useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => setThemeTick((value) => value + 1))
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    scheduleDraw()
  }, [scheduleDraw, themeTick])

  // A path or neighbour emphasis should also bring the nodes into view.
  React.useEffect(() => {
    if (!pathIds || pathIds.length === 0) return
    const { width, height } = sizeRef.current
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const id of pathIds) {
      const p = positions.get(id)
      if (!p) continue
      minX = Math.min(minX, p.x)
      maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y)
      maxY = Math.max(maxY, p.y)
    }
    if (!Number.isFinite(minX)) return
    const spanX = Math.max(60, maxX - minX)
    const spanY = Math.max(60, maxY - minY)
    const k = Math.max(0.5, Math.min(2.4, Math.min(width / (spanX + 260), height / (spanY + 260))))
    viewRef.current = { x: -((minX + maxX) / 2), y: -((minY + maxY) / 2), k }
    scheduleDraw()
  }, [pathIds, positions, scheduleDraw])

  React.useEffect(() => {
    if (!exportSignal) return
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      const url = canvas.toDataURL('image/png')
      const link = document.createElement('a')
      link.href = url
      link.download = `paper-graph-${new Date().toISOString().slice(0, 10)}.png`
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (error) {
      void error
    }
  }, [exportSignal])

  const hitTest = React.useCallback(
    (clientX, clientY) => {
      const container = containerRef.current
      if (!container) return null
      const rect = container.getBoundingClientRect()
      const { width, height } = sizeRef.current
      const view = viewRef.current
      const localX = clientX - rect.left
      const localY = clientY - rect.top
      let best = null
      let bestDistance = Infinity
      for (const node of nodes) {
        const p = positions.get(node.id)
        if (!p) continue
        if (visibleIds && !visibleIds.has(node.id)) continue
        const x = width / 2 + (p.x + view.x) * view.k
        const y = height / 2 + (p.y + view.y) * view.k
        const distance = Math.hypot(x - localX, y - localY)
        const radius = Math.max(9, nodeRadius(node) * view.k + 6)
        if (distance <= radius && distance < bestDistance) {
          best = node
          bestDistance = distance
        }
      }
      return best
    },
    [nodes, positions, visibleIds],
  )

  const onPointerDown = (event) => {
    const node = hitTest(event.clientX, event.clientY)
    // Capture on the element that owns the handlers: capturing on the wrapper
    // retargets pointerup there, so the canvas never hears it and the drag
    // never ends.
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      viewX: viewRef.current.x,
      viewY: viewRef.current.y,
      moved: false,
      nodeId: node?.id ?? null,
    }
    setCursor('grabbing')
  }

  const onPointerMove = (event) => {
    const drag = dragRef.current
    if (!drag) {
      const node = hitTest(event.clientX, event.clientY)
      const next = node?.id ?? null
      if (hoverRef.current !== next) {
        hoverRef.current = next
        setCursor(node ? 'pointer' : 'grab')
        scheduleDraw()
      }
      return
    }
    // No button held means the pointerup was lost (window switch, capture
    // dropped): end the drag instead of panning forever under the cursor.
    if (event.buttons === 0) {
      dragRef.current = null
      setCursor('grab')
      return
    }
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true
    if (!drag.moved) return
    const view = viewRef.current
    view.x = drag.viewX + dx / view.k
    view.y = drag.viewY + dy / view.k
    setCursor('grabbing')
    scheduleDraw()
  }

  const endDrag = (event) => {
    const drag = dragRef.current
    dragRef.current = null
    if (event?.currentTarget?.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setCursor('grab')
    if (!drag || drag.moved) return
    const node = hitTest(event.clientX, event.clientY)
    onSelect?.(node ? node.id : null)
  }

  // Safety net: a pointerup that lands outside the canvas (or a lost capture)
  // must still end the drag, otherwise the graph sticks to the cursor.
  React.useEffect(() => {
    const clear = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setCursor('grab')
    }
    window.addEventListener('pointerup', clear)
    window.addEventListener('pointercancel', clear)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('pointerup', clear)
      window.removeEventListener('pointercancel', clear)
      window.removeEventListener('blur', clear)
    }
  }, [])

  const onWheel = (event) => {
    event.preventDefault()
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const view = viewRef.current
    const { width, height } = sizeRef.current
    const factor = Math.exp(-event.deltaY * 0.0016)
    const nextK = Math.max(0.18, Math.min(6, view.k * factor))
    const localX = event.clientX - rect.left
    const localY = event.clientY - rect.top
    const worldX = (localX - width / 2) / view.k - view.x
    const worldY = (localY - height / 2) / view.k - view.y
    view.k = nextK
    view.x = (localX - width / 2) / nextK - worldX
    view.y = (localY - height / 2) / nextK - worldY
    scheduleDraw()
  }

  const onDoubleClick = (event) => {
    const node = hitTest(event.clientX, event.clientY)
    if (node) onOpen?.(node.id)
  }

  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const wheel = (event) => onWheel(event)
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => canvas.removeEventListener('wheel', wheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return h(
    'div',
    {
      ref: containerRef,
      style: {
        position: 'relative',
        flex: '1 1 auto',
        minWidth: '0',
        minHeight: '0',
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-base)',
      },
    },
    h('canvas', {
      ref: canvasRef,
      style: {
        display: 'block',
        width: '100%',
        height: '100%',
        cursor,
        // A drag must not turn into a text selection or a touch scroll, or the
        // browser swallows the pointerup we rely on to end it.
        userSelect: 'none',
        touchAction: 'none',
      },
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onPointerLeave: () => {
        if (hoverRef.current) {
          hoverRef.current = null
          scheduleDraw()
        }
      },
      onDoubleClick,
    }),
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
      t('zoom.hint'),
    ),
  )
}
