/**
 * Deterministic force-directed layout. It runs once per payload so filtering
 * never reshuffles the galaxy, and it is seeded from the sorted node ids so the
 * same graph always opens in the same shape.
 */
function hashUnit(text) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return (h % 100000) / 100000
}

function computeLayout(nodes, edges, options = {}) {
  const count = nodes.length
  const result = new Map()
  if (count === 0) return result
  const radius = options.radius ?? 1000
  const iterations = options.iterations ?? Math.min(600, 220 + Math.round(2000 / Math.max(1, Math.log2(count + 1))))
  const index = new Map(nodes.map((node, i) => [node.id, i]))
  const xs = new Float64Array(count)
  const ys = new Float64Array(count)
  const degrees = new Float64Array(count)

  for (let i = 0; i < count; i += 1) {
    const node = nodes[i]
    const angle = hashUnit(node.id) * Math.PI * 2
    // Papers start mixed into the concept cloud: the concept-of links then pull
    // each paper toward the concepts it uses, so the two halves interlock
    // instead of sitting in two visibly separate rings.
    const spread = node.kind === 'paper' ? 0.55 : 0.5
    const wobble = 0.55 + hashUnit(`${node.id}/r`) * 0.45
    xs[i] = Math.cos(angle) * radius * spread * wobble
    ys[i] = Math.sin(angle) * radius * spread * wobble
  }

  const links = []
  for (const edge of edges) {
    const a = index.get(edge.source)
    const b = index.get(edge.target)
    if (a === undefined || b === undefined || a === b) continue
    const weight = edge.type === 'citation' ? 0.6 : 1
    links.push([a, b, weight])
    degrees[a] += weight
    degrees[b] += weight
  }

  const maxDegree = Math.max(1, ...degrees)
  const cell = radius / 6
  const grid = new Map()
  const cellKey = (x, y) => `${Math.round(x / cell)}:${Math.round(y / cell)}`

  for (let step = 0; step < iterations; step += 1) {
    const cooling = 1 - step / iterations
    grid.clear()
    for (let i = 0; i < count; i += 1) {
      const key = cellKey(xs[i], ys[i])
      const bucket = grid.get(key)
      if (bucket) bucket.push(i)
      else grid.set(key, [i])
    }

    // Repulsion: only nearby cells, so 3000 nodes stay interactive.
    const push = radius * 0.09 * cooling
    for (let i = 0; i < count; i += 1) {
      const cx = Math.round(xs[i] / cell)
      const cy = Math.round(ys[i] / cell)
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const bucket = grid.get(`${cx + dx}:${cy + dy}`)
          if (!bucket) continue
          for (const j of bucket) {
            if (j <= i) continue
            let ox = xs[i] - xs[j]
            let oy = ys[i] - ys[j]
            let d2 = ox * ox + oy * oy
            if (d2 < 1e-4) {
              ox = (hashUnit(`${i}:${j}`) - 0.5) * 0.5
              oy = (hashUnit(`${j}:${i}`) - 0.5) * 0.5
              d2 = ox * ox + oy * oy + 1e-4
            }
            if (d2 > cell * cell * 9) continue
            const d = Math.sqrt(d2)
            const force = push / d2
            const fx = (ox / d) * force * 12
            const fy = (oy / d) * force * 12
            xs[i] += fx
            ys[i] += fy
            xs[j] -= fx
            ys[j] -= fy
          }
        }
      }
    }

    // Attraction along edges, plus a weak pull to the centre.
    for (const [a, b, weight] of links) {
      const ox = xs[b] - xs[a]
      const oy = ys[b] - ys[a]
      const d = Math.sqrt(ox * ox + oy * oy) || 1
      const ideal = radius * (0.16 + 0.1 * (1 - weight))
      const force = ((d - ideal) / d) * 0.06 * cooling
      const fx = ox * force
      const fy = oy * force
      xs[a] += fx
      ys[a] += fy
      xs[b] -= fx
      ys[b] -= fy
    }

    for (let i = 0; i < count; i += 1) {
      const pull = 0.004 * (0.4 + degrees[i] / maxDegree)
      xs[i] -= xs[i] * pull
      ys[i] -= ys[i] * pull
    }
  }

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < count; i += 1) {
    minX = Math.min(minX, xs[i])
    maxX = Math.max(maxX, xs[i])
    minY = Math.min(minY, ys[i])
    maxY = Math.max(maxY, ys[i])
  }
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const scale = Math.min(spanX, spanY) / (radius * 1.5)

  for (let i = 0; i < count; i += 1) {
    result.set(nodes[i].id, {
      x: (xs[i] - (minX + maxX) / 2) / scale,
      y: (ys[i] - (minY + maxY) / 2) / scale,
    })
  }
  return result
}

function nodeRadius(node) {
  const base = node.kind === 'paper' ? 5.5 : 4
  const degree = typeof node.degree === 'number' ? node.degree : 1
  return base + Math.min(node.kind === 'paper' ? 9 : 12, Math.log2(1 + Math.max(0, degree)) * 2.4)
}

/** Breadth-first search over the drawn edges; returns the hop-by-hop path. */
function findPath(edges, fromId, toId, maxHops = 6) {
  if (!fromId || !toId) return null
  if (fromId === toId) return { ids: [fromId], steps: [] }
  const adjacency = new Map()
  for (const edge of edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, [])
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, [])
    adjacency.get(edge.source).push({ next: edge.target, edge })
    adjacency.get(edge.target).push({ next: edge.source, edge })
  }
  if (!adjacency.has(fromId) || !adjacency.has(toId)) return null

  let frontier = [fromId]
  const visited = new Set([fromId])
  const parents = new Map()
  for (let hop = 0; hop < maxHops; hop += 1) {
    const next = []
    for (const id of frontier) {
      for (const step of adjacency.get(id) ?? []) {
        if (visited.has(step.next)) continue
        visited.add(step.next)
        parents.set(step.next, { from: id, edge: step.edge })
        if (step.next === toId) {
          const ids = [toId]
          const steps = []
          let cursor = toId
          while (cursor !== fromId) {
            const parent = parents.get(cursor)
            steps.push({ edge: parent.edge, from: parent.from, to: cursor })
            cursor = parent.from
            ids.push(cursor)
          }
          ids.reverse()
          steps.reverse()
          return { ids, steps }
        }
        next.push(step.next)
      }
    }
    if (next.length === 0) break
    frontier = next
  }
  return null
}

/**
 * The node plus everything one hop away from it. Selecting a node fades the
 * rest of the galaxy down to a ghost, so a click has to know exactly which
 * nodes stay readable; clicking empty canvas clears the selection and brings
 * the ghosted nodes back.
 */
function selectionNeighbors(edges, selectedId) {
  const ids = new Set()
  if (!selectedId) return ids
  ids.add(selectedId)
  for (const edge of edges) {
    if (edge.source === selectedId) ids.add(edge.target)
    else if (edge.target === selectedId) ids.add(edge.source)
  }
  return ids
}

