/**
 * 3D "planet" view for the paper graph.
 *
 * Nodes live on the surface of a unit sphere. A deterministic spherical
 * force-directed pass (seeded by a Fibonacci spiral in BFS order) pulls related
 * nodes together and spreads the rest out, so the result reads like a little
 * globe of papers rather than a flat sheet.
 *
 * Rendering uses the vendored three.js bundle exposed through
 * `__DSH_THREE__` (inlined into the Web client by build-client.mjs and into
 * every exported HTML page). No import/export here on purpose: this file is
 * concatenated into the client factory and copied verbatim into the offline
 * renderer.
 */

const SPHERE_DEFAULT_DISTANCE = 3.15
const SPHERE_MIN_DISTANCE = 1.45
const SPHERE_MAX_DISTANCE = 6.4
const SPHERE_SPIN_SPEED = 0.085 // radians per second
const SPHERE_FOV = 40

/** Same size curve as nodeRadius() in 20-layout.js, as a diameter in CSS px. */
function sphereNodeDiameter(node) {
  const degree = typeof node.degree === 'number' && Number.isFinite(node.degree) ? Math.max(0, node.degree) : 1
  const base = node.kind === 'paper' ? 5.5 : 4
  const extra = Math.min(node.kind === 'paper' ? 9 : 12, Math.log2(1 + degree) * 2.4)
  return Math.max(6, (base + extra) * 2)
}

/** One-hop neighbourhood of a node, including the node itself (mirrors 2D). */
function sphereSelectionNeighbors(edges, selectedId) {
  const ids = new Set()
  if (selectedId === undefined || selectedId === null || selectedId === '') return ids
  const id = String(selectedId)
  ids.add(id)
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!edge) continue
    const source = String(edge.source)
    const target = String(edge.target)
    if (source === id) ids.add(target)
    else if (target === id) ids.add(source)
  }
  return ids
}

/**
 * Seed + relax a layout onto the unit sphere.
 * @returns {Map<string, {x:number,y:number,z:number}>}
 */
function computeSphereLayout(nodes, edges, options = {}) {
  const result = new Map()
  const list = []
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || node.id === undefined || node.id === null) continue
    list.push(node)
  }
  const count = list.length
  if (!count) return result
  if (count === 1) {
    result.set(String(list[0].id), { x: 0, y: 0, z: 1 })
    return result
  }

  const indexById = new Map()
  for (let i = 0; i < count; i += 1) indexById.set(String(list[i].id), i)

  const adjacency = []
  for (let i = 0; i < count; i += 1) adjacency.push([])
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!edge) continue
    const a = indexById.get(String(edge.source))
    const b = indexById.get(String(edge.target))
    if (a === undefined || b === undefined || a === b) continue
    const weight = edge.type === 'citation' ? 0.6 : 1
    adjacency[a].push([b, weight])
    adjacency[b].push([a, weight])
  }

  // BFS seed order (highest degree first) so connected nodes start next to
  // each other along the spiral; the relaxation then does the fine work.
  const startOrder = []
  for (let i = 0; i < count; i += 1) startOrder.push(i)
  startOrder.sort((a, b) => adjacency[b].length - adjacency[a].length || a - b)
  const seedOrder = []
  const seen = new Uint8Array(count)
  for (const start of startOrder) {
    if (seen[start]) continue
    seen[start] = 1
    const queue = [start]
    for (let head = 0; head < queue.length; head += 1) {
      const i = queue[head]
      seedOrder.push(i)
      for (const pair of adjacency[i]) {
        const j = pair[0]
        if (seen[j]) continue
        seen[j] = 1
        queue.push(j)
      }
    }
  }

  const px = new Float64Array(count)
  const py = new Float64Array(count)
  const pz = new Float64Array(count)
  const goldenAngle = Math.PI * (3 - Math.sqrt(5))
  for (let k = 0; k < count; k += 1) {
    const i = seedOrder[k]
    const y = 1 - (2 * (k + 0.5)) / count
    const ring = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = goldenAngle * k
    px[i] = Math.cos(theta) * ring
    py[i] = y
    pz[i] = Math.sin(theta) * ring
  }

  const iterations = Math.max(
    24,
    Math.floor(options.iterations || (count <= 240 ? 160 : count <= 900 ? 110 : count <= 2400 ? 70 : 40)),
  )
  const cutoff = count <= 900 ? 0.56 : count <= 2400 ? 0.46 : 0.4
  const cutoff2 = cutoff * cutoff
  const attraction = 0.9
  const repulsion = 0.34
  const fx = new Float64Array(count)
  const fy = new Float64Array(count)
  const fz = new Float64Array(count)
  const grid = new Map()
  const keyOf = (cx, cy, cz) => (cx + 3) * 64 + (cy + 3) * 8 + (cz + 3)

  for (let iter = 0; iter < iterations; iter += 1) {
    fx.fill(0)
    fy.fill(0)
    fz.fill(0)

    // Attraction along edges (springs on the sphere surface).
    for (let i = 0; i < count; i += 1) {
      const pairs = adjacency[i]
      for (let k = 0; k < pairs.length; k += 1) {
        const j = pairs[k][0]
        if (j <= i) continue
        const dx = px[j] - px[i]
        const dy = py[j] - py[i]
        const dz = pz[j] - pz[i]
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9
        const force = (attraction * pairs[k][1]) / distance
        fx[i] += dx * force
        fy[i] += dy * force
        fz[i] += dz * force
        fx[j] -= dx * force
        fy[j] -= dy * force
        fz[j] -= dz * force
      }
    }

    // Short-range repulsion with a uniform grid over the sphere surface.
    grid.clear()
    for (let i = 0; i < count; i += 1) {
      const key = keyOf(Math.floor(px[i] / cutoff), Math.floor(py[i] / cutoff), Math.floor(pz[i] / cutoff))
      const bucket = grid.get(key)
      if (bucket) bucket.push(i)
      else grid.set(key, [i])
    }
    for (let i = 0; i < count; i += 1) {
      const cx = Math.floor(px[i] / cutoff)
      const cy = Math.floor(py[i] / cutoff)
      const cz = Math.floor(pz[i] / cutoff)
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (let oz = -1; oz <= 1; oz += 1) {
            const bucket = grid.get(keyOf(cx + ox, cy + oy, cz + oz))
            if (!bucket) continue
            for (let t = 0; t < bucket.length; t += 1) {
              const j = bucket[t]
              if (j <= i) continue
              const dx = px[j] - px[i]
              const dy = py[j] - py[i]
              const dz = pz[j] - pz[i]
              const d2 = dx * dx + dy * dy + dz * dz
              if (d2 >= cutoff2) continue
              const force = repulsion * (cutoff2 / (d2 + 1e-4) - 1)
              fx[i] -= dx * force
              fy[i] -= dy * force
              fz[i] -= dz * force
              fx[j] += dx * force
              fy[j] += dy * force
              fz[j] += dz * force
            }
          }
        }
      }
    }

    const step = 0.07 * (1 - 0.85 * (iter / iterations))
    for (let i = 0; i < count; i += 1) {
      const x = px[i]
      const y = py[i]
      const z = pz[i]
      // Project the force onto the tangent plane of the unit sphere.
      const radial = fx[i] * x + fy[i] * y + fz[i] * z
      let nx = x + (fx[i] - radial * x) * step
      let ny = y + (fy[i] - radial * y) * step
      let nz = z + (fz[i] - radial * z) * step
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
      px[i] = nx / length
      py[i] = ny / length
      pz[i] = nz / length
    }
  }

  for (let i = 0; i < count; i += 1) {
    result.set(String(list[i].id), { x: px[i], y: py[i], z: pz[i] })
  }
  return result
}

const SPHERE_NODE_VERTEX = [
  'uniform float uPixelRatio;',
  'uniform float uRefDistance;',
  'attribute float aSize;',
  'attribute float aAlpha;',
  'attribute vec3 aColor;',
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);',
  '  vec3 toCamera = normalize(cameraPosition - position);',
  '  float facing = dot(normalize(position), toCamera);',
  '  vColor = aColor;',
  '  vAlpha = aAlpha * mix(0.16, 1.0, smoothstep(-0.35, 0.35, facing));',
  '  gl_PointSize = aSize * uPixelRatio * uRefDistance / max(0.05, -mvPosition.z);',
  '  gl_Position = projectionMatrix * mvPosition;',
  '}',
].join('\n')

const SPHERE_NODE_FRAGMENT = [
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  vec2 delta = gl_PointCoord - vec2(0.5);',
  '  float dist = length(delta);',
  '  if (dist > 0.5) discard;',
  '  float alpha = vAlpha * smoothstep(0.5, 0.4, dist);',
  '  gl_FragColor = vec4(vColor, alpha);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n')

const SPHERE_HALO_FRAGMENT = [
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  float dist = length(gl_PointCoord - vec2(0.5));',
  '  if (dist > 0.5) discard;',
  '  float ring = smoothstep(0.33, 0.42, dist) * (1.0 - smoothstep(0.45, 0.5, dist));',
  '  gl_FragColor = vec4(vColor, vAlpha * ring);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n')

const SPHERE_EDGE_VERTEX = [
  'attribute float aAlpha;',
  'attribute vec3 aColor;',
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);',
  '  vec3 toCamera = normalize(cameraPosition - position);',
  '  float facing = dot(normalize(position), toCamera);',
  '  vColor = aColor;',
  '  vAlpha = aAlpha * mix(0.1, 1.0, smoothstep(-0.3, 0.4, facing));',
  '  gl_Position = projectionMatrix * mvPosition;',
  '}',
].join('\n')

const SPHERE_EDGE_FRAGMENT = [
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  gl_FragColor = vec4(vColor, vAlpha);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n')

/**
 * Mounts the WebGL planet inside `host`.
 * Returns null when WebGL is unavailable, so callers can fall back to 2D.
 */
function createSphereView(host, options = {}) {
  const THREE = typeof __DSH_THREE__ !== 'undefined' ? __DSH_THREE__ : null
  if (!THREE || !host) return null
  const doc = host.ownerDocument || document

  const glCanvas = doc.createElement('canvas')
  glCanvas.className = 'dsh-paper-sphere-gl'
  glCanvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none;user-select:none'
  const labelCanvas = doc.createElement('canvas')
  labelCanvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none'

  let renderer
  try {
    renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true })
  } catch (error) {
    return null
  }
  host.appendChild(glCanvas)
  host.appendChild(labelCanvas)

  const labelCtx = labelCanvas.getContext('2d')
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(SPHERE_FOV, 1, 0.05, 100)
  const orbit = { theta: -0.55, phi: 1.18, distance: SPHERE_DEFAULT_DISTANCE }
  const home = { theta: orbit.theta, phi: orbit.phi, distance: orbit.distance }
  const viewport = { width: 1, height: 1 }
  let pixelRatio = 1

  // ---- colours ---------------------------------------------------------
  // Canvas normalises any CSS colour (hex, rgb(), oklch(), …) to sRGB bytes.
  const swatch = doc.createElement('canvas')
  swatch.width = 1
  swatch.height = 1
  const swatchCtx = swatch.getContext('2d', { willReadFrequently: true })
  const colorCache = new Map()
  function parseColor(value, fallback) {
    const input = value === undefined || value === null ? '' : String(value).trim()
    const key = input || '|' + (fallback || '#808080')
    const cached = colorCache.get(key)
    if (cached) return cached
    let color = null
    if (swatchCtx) {
      swatchCtx.clearRect(0, 0, 1, 1)
      swatchCtx.fillStyle = '#808080'
      swatchCtx.fillStyle = input || fallback || '#808080'
      swatchCtx.fillRect(0, 0, 1, 1)
      const data = swatchCtx.getImageData(0, 0, 1, 1).data
      if (data[3] > 0) color = new THREE.Color().setRGB(data[0] / 255, data[1] / 255, data[2] / 255, THREE.SRGBColorSpace)
    }
    if (!color) color = new THREE.Color(0.6, 0.6, 0.65)
    colorCache.set(key, color)
    return color
  }

  // ---- module state ----------------------------------------------------
  const state = {
    nodes: [],
    edges: [],
    positions: new Map(),
    visibleIds: null,
    selectedId: null,
    pathIds: null,
    neighbors: null,
    hoverId: null,
    palette: null,
    autoRotate: true,
  }

  const active = {
    nodes: [],
    ids: [],
    indexById: new Map(),
    edges: [],
    px: new Float32Array(0),
    py: new Float32Array(0),
    pz: new Float32Array(0),
    size: new Float32Array(0),
    facing: new Float32Array(0),
    degree: new Float32Array(0),
    colors: new Float32Array(0),
    alphas: new Float32Array(0),
    edgeColors: new Float32Array(0),
    edgeAlphas: new Float32Array(0),
  }
  let order = []

  // ---- materials -------------------------------------------------------
  const nodeUniforms = { uPixelRatio: { value: 1 }, uRefDistance: { value: SPHERE_DEFAULT_DISTANCE } }
  const haloUniforms = { uPixelRatio: { value: 1 }, uRefDistance: { value: SPHERE_DEFAULT_DISTANCE } }

  function emptyGeometry() {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3))
    geometry.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(0), 1))
    geometry.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(0), 3))
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(0), 1))
    return geometry
  }

  const nodeGeometry = emptyGeometry()
  const haloGeometry = emptyGeometry()
  const edgeGeometry = new THREE.BufferGeometry()
  edgeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3))
  edgeGeometry.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(0), 3))
  edgeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(0), 1))

  const nodeMaterial = new THREE.ShaderMaterial({
    uniforms: nodeUniforms,
    vertexShader: SPHERE_NODE_VERTEX,
    fragmentShader: SPHERE_NODE_FRAGMENT,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  })
  const haloMaterial = new THREE.ShaderMaterial({
    uniforms: haloUniforms,
    vertexShader: SPHERE_NODE_VERTEX,
    fragmentShader: SPHERE_HALO_FRAGMENT,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  })
  const edgeMaterial = new THREE.ShaderMaterial({
    vertexShader: SPHERE_EDGE_VERTEX,
    fragmentShader: SPHERE_EDGE_FRAGMENT,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  })

  const nodePoints = new THREE.Points(nodeGeometry, nodeMaterial)
  nodePoints.frustumCulled = false
  nodePoints.renderOrder = 2
  const haloPoints = new THREE.Points(haloGeometry, haloMaterial)
  haloPoints.frustumCulled = false
  haloPoints.renderOrder = 3
  const edgeLines = new THREE.LineSegments(edgeGeometry, edgeMaterial)
  edgeLines.frustumCulled = false
  edgeLines.renderOrder = 1
  scene.add(edgeLines)
  scene.add(nodePoints)
  scene.add(haloPoints)

  // ---- data -> buffers -------------------------------------------------
  function colorFor(node) {
    if (typeof options.nodeColor === 'function') {
      const custom = options.nodeColor(node)
      if (custom) return custom
    }
    const palette = state.palette || {}
    return node.kind === 'paper' ? palette.paper || '#5b8def' : palette.concept || '#3fbf7f'
  }

  function edgeColorFor(type) {
    const palette = state.palette || {}
    return (palette.colors && palette.colors[type]) || palette.edge || '#8a8a97'
  }

  function rebuildData() {
    const visible = state.visibleIds
    const positions = state.positions
    const nodes = []
    const indexById = new Map()
    for (const node of state.nodes) {
      if (!node || node.id === undefined || node.id === null) continue
      const id = String(node.id)
      if (visible && !visible.has(id)) continue
      const pos = positions && positions.get(id)
      if (!pos) continue
      indexById.set(id, nodes.length)
      nodes.push({ id, node, pos })
    }
    const edges = []
    for (const edge of state.edges) {
      if (!edge) continue
      const a = indexById.get(String(edge.source))
      const b = indexById.get(String(edge.target))
      if (a === undefined || b === undefined || a === b) continue
      edges.push({ a, b, type: edge.type || 'related' })
    }

    const count = nodes.length
    active.nodes = nodes
    active.ids = nodes.map((entry) => entry.id)
    active.indexById = indexById
    active.edges = edges
    active.px = new Float32Array(count)
    active.py = new Float32Array(count)
    active.pz = new Float32Array(count)
    active.size = new Float32Array(count)
    active.facing = new Float32Array(count)
    active.degree = new Float32Array(count)
    active.colors = new Float32Array(count * 3)
    active.alphas = new Float32Array(count)
    active.edgeColors = new Float32Array(edges.length * 3)
    active.edgeAlphas = new Float32Array(edges.length)
    order = []
    for (let i = 0; i < count; i += 1) {
      const entry = nodes[i]
      active.px[i] = entry.pos.x
      active.py[i] = entry.pos.y
      active.pz[i] = entry.pos.z
      active.size[i] = sphereNodeDiameter(entry.node)
      const degree = entry.node.degree
      active.degree[i] = typeof degree === 'number' && Number.isFinite(degree) ? degree : 0
      order.push(i)
    }

    nodeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
    nodeGeometry.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(count), 1))
    nodeGeometry.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
    nodeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(count), 1))
    nodeGeometry.setDrawRange(0, count)

    edgeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(edges.length * 6), 3))
    edgeGeometry.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(edges.length * 6), 3))
    edgeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(edges.length * 2), 1))
    edgeGeometry.setDrawRange(0, edges.length * 2)
  }

  function refreshStyle() {
    const count = active.nodes.length
    const palette = state.palette || {}
    const pathSet = state.pathIds ? new Set(state.pathIds.map(String)) : null
    const neighborSet = state.neighbors ? new Set(state.neighbors.map(String)) : null
    const selectionFocus = state.selectedId ? sphereSelectionNeighbors(state.edges, state.selectedId) : null
    const selectionSet = !pathSet && selectionFocus ? selectionFocus : null

    for (let i = 0; i < count; i += 1) {
      const entry = active.nodes[i]
      const color = parseColor(colorFor(entry.node), '#5b8def')
      active.colors[i * 3] = color.r
      active.colors[i * 3 + 1] = color.g
      active.colors[i * 3 + 2] = color.b

      const id = active.ids[i]
      const onPath = pathSet ? pathSet.has(id) : false
      const ghosted = selectionSet !== null && !selectionSet.has(id)
      const dim = pathSet ? !onPath : selectionSet ? ghosted : neighborSet ? !neighborSet.has(id) : false
      active.alphas[i] = ghosted ? 0.12 : dim ? 0.22 : 1
    }

    for (let e = 0; e < active.edges.length; e += 1) {
      const edge = active.edges[e]
      const a = active.ids[edge.a]
      const b = active.ids[edge.b]
      const alphaBase = edge.type === 'citation' ? 0.34 : edge.type === 'conceptOf' ? 0.22 : 0.42
      const onEdge = pathSet
        ? pathSet.has(a) && pathSet.has(b)
        : selectionSet
          ? selectionSet.has(a) && selectionSet.has(b)
          : state.selectedId
            ? a === state.selectedId || b === state.selectedId
            : false
      let alpha = alphaBase
      if (onEdge) alpha = 0.95
      else if (selectionSet) alpha = alphaBase * 0.08
      else if (pathSet || state.selectedId) alpha = alphaBase * 0.35
      active.edgeAlphas[e] = alpha

      const color = parseColor(edgeColorFor(edge.type), '#8a8a97')
      active.edgeColors[e * 3] = color.r
      active.edgeColors[e * 3 + 1] = color.g
      active.edgeColors[e * 3 + 2] = color.b
    }

    void palette
  }

  function writeEdgeGeometry() {
    const ecount = active.edges.length
    const posAttr = edgeGeometry.getAttribute('position')
    if (!posAttr || posAttr.count !== ecount * 2) return
    const pos = posAttr.array
    const colorAttr = edgeGeometry.getAttribute('aColor')
    const alphaAttr = edgeGeometry.getAttribute('aAlpha')
    const colors = colorAttr.array
    const alphas = alphaAttr.array
    for (let e = 0; e < ecount; e += 1) {
      const edge = active.edges[e]
      const a = edge.a
      const b = edge.b
      const o = e * 6
      pos[o] = active.px[a]
      pos[o + 1] = active.py[a]
      pos[o + 2] = active.pz[a]
      pos[o + 3] = active.px[b]
      pos[o + 4] = active.py[b]
      pos[o + 5] = active.pz[b]
      const c = e * 3
      colors[c] = active.edgeColors[c]
      colors[c + 1] = active.edgeColors[c + 1]
      colors[c + 2] = active.edgeColors[c + 2]
      colors[c + 3] = active.edgeColors[c]
      colors[c + 4] = active.edgeColors[c + 1]
      colors[c + 5] = active.edgeColors[c + 2]
      alphas[e * 2] = active.edgeAlphas[e]
      alphas[e * 2 + 1] = active.edgeAlphas[e]
    }
    posAttr.needsUpdate = true
    colorAttr.needsUpdate = true
    alphaAttr.needsUpdate = true
  }

  function refreshHalo() {
    const palette = state.palette || {}
    const rings = new Map()
    if (state.pathIds) {
      for (const id of state.pathIds) rings.set(String(id), { color: palette.concept || '#3fbf7f', alpha: 1 })
    }
    if (state.selectedId) rings.set(String(state.selectedId), { color: palette.label || '#e8e8ee', alpha: 1 })
    if (state.hoverId && !rings.has(state.hoverId)) rings.set(state.hoverId, { color: palette.label || '#e8e8ee', alpha: 0.6 })

    const ids = []
    for (const id of rings.keys()) {
      if (active.indexById.has(id)) ids.push(id)
    }
    haloGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ids.length * 3), 3))
    haloGeometry.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(ids.length), 1))
    haloGeometry.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(ids.length * 3), 3))
    haloGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(ids.length), 1))
    haloGeometry.setDrawRange(0, ids.length)
    if (!ids.length) return

    const pos = haloGeometry.getAttribute('position').array
    const sizes = haloGeometry.getAttribute('aSize').array
    const colors = haloGeometry.getAttribute('aColor').array
    const alphas = haloGeometry.getAttribute('aAlpha').array
    for (let k = 0; k < ids.length; k += 1) {
      const id = ids[k]
      const index = active.indexById.get(id)
      pos[k * 3] = active.px[index]
      pos[k * 3 + 1] = active.py[index]
      pos[k * 3 + 2] = active.pz[index]
      sizes[k] = active.size[index] + 7
      const ring = rings.get(id)
      const color = parseColor(ring.color, '#e8e8ee')
      colors[k * 3] = color.r
      colors[k * 3 + 1] = color.g
      colors[k * 3 + 2] = color.b
      alphas[k] = ring.alpha
    }
  }

  // ---- camera + drawing ------------------------------------------------
  function updateCamera() {
    const sinPhi = Math.sin(orbit.phi)
    camera.position.set(
      orbit.distance * sinPhi * Math.sin(orbit.theta),
      orbit.distance * Math.cos(orbit.phi),
      orbit.distance * sinPhi * Math.cos(orbit.theta),
    )
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
  }

  function writeGeometry() {
    const count = active.nodes.length
    const posAttr = nodeGeometry.getAttribute('position')
    if (!posAttr || posAttr.count !== count) return
    const camX = camera.position.x
    const camY = camera.position.y
    const camZ = camera.position.z
    for (let i = 0; i < count; i += 1) {
      const vx = camX - active.px[i]
      const vy = camY - active.py[i]
      const vz = camZ - active.pz[i]
      const length = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1
      active.facing[i] =
        (active.px[i] * vx + active.py[i] * vy + active.pz[i] * vz) / length
    }
    if (order.length !== count) {
      order = []
      for (let i = 0; i < count; i += 1) order.push(i)
    }
    order.sort((a, b) => active.facing[a] - active.facing[b])

    const pos = posAttr.array
    const sizes = nodeGeometry.getAttribute('aSize').array
    const colors = nodeGeometry.getAttribute('aColor').array
    const alphas = nodeGeometry.getAttribute('aAlpha').array
    for (let k = 0; k < count; k += 1) {
      const i = order[k]
      pos[k * 3] = active.px[i]
      pos[k * 3 + 1] = active.py[i]
      pos[k * 3 + 2] = active.pz[i]
      sizes[k] = active.size[i]
      colors[k * 3] = active.colors[i * 3]
      colors[k * 3 + 1] = active.colors[i * 3 + 1]
      colors[k * 3 + 2] = active.colors[i * 3 + 2]
      alphas[k] = active.alphas[i]
    }
    posAttr.needsUpdate = true
    nodeGeometry.getAttribute('aSize').needsUpdate = true
    nodeGeometry.getAttribute('aColor').needsUpdate = true
    nodeGeometry.getAttribute('aAlpha').needsUpdate = true
  }

  const projected = new THREE.Vector3()

  function drawLabels() {
    if (!labelCtx) return
    const rgb = pixelRatio
    labelCtx.setTransform(1, 0, 0, 1, 0, 0)
    labelCtx.clearRect(0, 0, labelCanvas.width, labelCanvas.height)
    const count = active.nodes.length
    if (!count || !state.palette) return
    const palette = state.palette
    const pathSet = state.pathIds ? new Set(state.pathIds.map(String)) : null
    const neighborSet = state.neighbors ? new Set(state.neighbors.map(String)) : null
    const selectionFocus = state.selectedId ? sphereSelectionNeighbors(state.edges, state.selectedId) : null
    const selectionSet = !pathSet && selectionFocus ? selectionFocus : null
    const zoom = SPHERE_DEFAULT_DISTANCE / orbit.distance
    const zoomK = Math.min(2.4, Math.max(0.75, zoom))
    const drawMany = count <= 260 || orbit.distance <= 2.6
    const fontSize = Math.max(10, Math.min(15, 11 * zoomK))

    labelCtx.setTransform(rgb, 0, 0, rgb, 0, 0)
    labelCtx.font = '500 ' + fontSize.toFixed(1) + 'px system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    labelCtx.textAlign = 'left'
    labelCtx.textBaseline = 'middle'
    labelCtx.lineJoin = 'round'

    const items = []
    for (let i = 0; i < count; i += 1) {
      if (active.facing[i] < 0.02) continue
      projected.set(active.px[i], active.py[i], active.pz[i]).project(camera)
      if (projected.z < -1 || projected.z > 1) continue
      const sx = (projected.x * 0.5 + 0.5) * viewport.width
      const sy = (-projected.y * 0.5 + 0.5) * viewport.height
      if (sx < -80 || sx > viewport.width + 80 || sy < -40 || sy > viewport.height + 40) continue

      const id = active.ids[i]
      const node = active.nodes[i].node
      const isSelected = state.selectedId === id
      const isHover = state.hoverId === id
      const onPath = pathSet ? pathSet.has(id) : false
      const ghosted = selectionSet !== null && !selectionSet.has(id)
      const dim = pathSet ? !onPath : ghosted
      const degree = active.degree[i] || 0
      const faint = ghosted && degree >= 8
      const inSelection = selectionSet !== null && selectionSet.has(id)
      const allowed = isSelected || onPath || isHover || inSelection || degree >= 4
      if (!isSelected && !isHover && !onPath) {
        if (!drawMany || !allowed) continue
        if (ghosted && !faint) continue
      }
      void dim

      const text = String(node.label || node.id || id)
      const short = text.length > 42 ? text.slice(0, 41) + '…' : text
      const radius = (active.size[i] / 2) * zoomK + 6
      let alpha1 = isHover || isSelected || onPath ? 1 : faint ? 0.26 : 0.82
      if (ghosted && !faint && !isSelected) alpha1 = Math.min(alpha1, 0.3)
      items.push({
        x: sx + radius,
        y: sy,
        text: short,
        alpha: alpha1,
        priority: isHover ? 3 : isSelected ? 2 : onPath ? 1 : 0,
      })
    }
    items.sort((a, b) => a.priority - b.priority)
    for (const item of items) {
      labelCtx.globalAlpha = Math.min(1, item.alpha)
      labelCtx.lineWidth = 3
      labelCtx.strokeStyle = palette.background || '#101014'
      labelCtx.strokeText(item.text, item.x, item.y)
      labelCtx.fillStyle = palette.label || '#e8e8ee'
      labelCtx.fillText(item.text, item.x, item.y)
    }
    labelCtx.globalAlpha = 1
  }

  function render() {
    updateCamera()
    writeGeometry()
    renderer.render(scene, camera)
    drawLabels()
  }

  function measureAndResize(ratio) {
    const rect = host.getBoundingClientRect()
    viewport.width = Math.max(1, Math.round(rect.width || 1))
    viewport.height = Math.max(1, Math.round(rect.height || 1))
    pixelRatio = ratio || Math.min(2, window.devicePixelRatio || 1)
    renderer.setPixelRatio(pixelRatio)
    renderer.setSize(viewport.width, viewport.height, false)
    camera.aspect = viewport.width / Math.max(1, viewport.height)
    camera.updateProjectionMatrix()
    labelCanvas.width = Math.max(1, Math.round(viewport.width * pixelRatio))
    labelCanvas.height = Math.max(1, Math.round(viewport.height * pixelRatio))
    labelCanvas.style.width = viewport.width + 'px'
    labelCanvas.style.height = viewport.height + 'px'
    nodeUniforms.uPixelRatio.value = pixelRatio
    haloUniforms.uPixelRatio.value = pixelRatio
  }

  // ---- frame loop ------------------------------------------------------
  let raf = 0
  let lastFrame = 0
  let dirty = true
  let dragState = null
  let disposed = false

  function requestFrame() {
    if (disposed || raf) return
    raf = requestAnimationFrame(tick)
  }

  function tick(now) {
    raf = 0
    if (disposed) return
    const delta = lastFrame ? Math.min(64, now - lastFrame) : 16
    lastFrame = now
    const spinning = state.autoRotate && !dragState && !state.hoverId && !state.selectedId && !state.pathIds
    if (spinning) {
      orbit.theta = (orbit.theta + (delta / 1000) * SPHERE_SPIN_SPEED) % (Math.PI * 2)
      dirty = true
    }
    if (dirty) {
      dirty = false
      render()
    }
    if (spinning || dragState || state.autoRotate) requestFrame()
    else lastFrame = 0
  }

  // ---- picking + pointer input -----------------------------------------
  function hitTest(clientX, clientY) {
    const rect = glCanvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const x = clientX - rect.left
    const y = clientY - rect.top
    const zoomK = Math.min(2.4, Math.max(0.75, SPHERE_DEFAULT_DISTANCE / orbit.distance))
    let best = null
    let bestScore = Infinity
    for (let i = 0; i < active.nodes.length; i += 1) {
      if (active.facing[i] < 0.02) continue
      projected.set(active.px[i], active.py[i], active.pz[i]).project(camera)
      const sx = (projected.x * 0.5 + 0.5) * viewport.width
      const sy = (-projected.y * 0.5 + 0.5) * viewport.height
      const distance = Math.sqrt((sx - x) * (sx - x) + (sy - y) * (sy - y))
      const radius = Math.max(9, (active.size[i] / 2) * zoomK + 4)
      if (distance > radius) continue
      const score = distance / radius - active.facing[i] * 0.5
      if (score < bestScore) {
        bestScore = score
        best = { id: active.ids[i], index: i }
      }
    }
    return best
  }

  function setHover(nextId) {
    if (state.hoverId === nextId) return
    state.hoverId = nextId
    glCanvas.style.cursor = nextId ? 'pointer' : 'grab'
    refreshHalo()
    dirty = true
    requestFrame()
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    dragState = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startTheta: orbit.theta,
      startPhi: orbit.phi,
      moved: false,
    }
    try {
      glCanvas.setPointerCapture(event.pointerId)
    } catch (error) {
      /* capture is best-effort */
    }
    glCanvas.style.cursor = 'grabbing'
    event.preventDefault()
  }

  function onPointerMove(event) {
    if (dragState) {
      if (event.pointerId !== dragState.pointerId) return
      const dx = event.clientX - dragState.x
      const dy = event.clientY - dragState.y
      if (!dragState.moved && Math.hypot(dx, dy) > 4) dragState.moved = true
      if (dragState.moved) {
        orbit.theta = dragState.startTheta - dx * 0.006
        orbit.phi = Math.min(Math.PI - 0.22, Math.max(0.22, dragState.startPhi - dy * 0.006))
        dirty = true
        requestFrame()
      }
      return
    }
    const hit = hitTest(event.clientX, event.clientY)
    setHover(hit ? hit.id : null)
  }

  function onPointerUp(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return
    const wasDrag = dragState.moved
    dragState = null
    try {
      glCanvas.releasePointerCapture(event.pointerId)
    } catch (error) {
      /* already released */
    }
    glCanvas.style.cursor = state.hoverId ? 'pointer' : 'grab'
    if (!wasDrag) {
      const hit = hitTest(event.clientX, event.clientY)
      if (typeof options.onSelect === 'function') options.onSelect(hit ? hit.id : null)
    }
    dirty = true
    requestFrame()
  }

  function onPointerCancel(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return
    dragState = null
    glCanvas.style.cursor = 'grab'
  }

  function onPointerLeave() {
    if (!dragState) setHover(null)
  }

  function onWheel(event) {
    event.preventDefault()
    const factor = Math.exp(event.deltaY * 0.0012)
    orbit.distance = Math.min(SPHERE_MAX_DISTANCE, Math.max(SPHERE_MIN_DISTANCE, orbit.distance * factor))
    dirty = true
    requestFrame()
  }

  function onDoubleClick(event) {
    if (typeof options.onOpen !== 'function') return
    const hit = hitTest(event.clientX, event.clientY)
    if (hit) options.onOpen(hit.id)
  }

  glCanvas.addEventListener('pointerdown', onPointerDown)
  glCanvas.addEventListener('pointermove', onPointerMove)
  glCanvas.addEventListener('pointerup', onPointerUp)
  glCanvas.addEventListener('pointercancel', onPointerCancel)
  glCanvas.addEventListener('pointerleave', onPointerLeave)
  glCanvas.addEventListener('wheel', onWheel, { passive: false })
  glCanvas.addEventListener('dblclick', onDoubleClick)

  const onWindowResize = () => {
    measureAndResize()
    dirty = true
    requestFrame()
  }
  window.addEventListener('resize', onWindowResize)
  let resizeObserver = null
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      measureAndResize()
      dirty = true
      requestFrame()
    })
    resizeObserver.observe(host)
  }

  // ---- public controller -----------------------------------------------
  function setGraph(graph = {}) {
    state.nodes = Array.isArray(graph.nodes) ? graph.nodes : []
    state.edges = Array.isArray(graph.edges) ? graph.edges : []
    state.positions = graph.positions instanceof Map ? graph.positions : new Map()
    state.visibleIds = graph.visibleIds
      ? graph.visibleIds instanceof Set
        ? new Set(Array.from(graph.visibleIds, String))
        : new Set(Array.from(graph.visibleIds, String))
      : null
    state.hoverId = null
    glCanvas.style.cursor = 'grab'
    rebuildData()
    refreshStyle()
    writeEdgeGeometry()
    refreshHalo()
    dirty = true
    requestFrame()
  }

  function setHighlight(highlight = {}) {
    state.selectedId = highlight.selectedId === undefined || highlight.selectedId === null ? null : String(highlight.selectedId)
    state.pathIds = Array.isArray(highlight.pathIds) && highlight.pathIds.length ? highlight.pathIds.map(String) : null
    state.neighbors = Array.isArray(highlight.neighbors) ? highlight.neighbors.map(String) : null
    if (state.hoverId && !active.indexById.has(state.hoverId)) state.hoverId = null
    refreshStyle()
    writeEdgeGeometry()
    refreshHalo()
    dirty = true
    requestFrame()
  }

  function setPalette(palette) {
    state.palette = palette || null
    if (palette && palette.background) renderer.setClearColor(parseColor(palette.background, '#101014'), 1)
    refreshStyle()
    writeEdgeGeometry()
    refreshHalo()
    dirty = true
    requestFrame()
  }

  function setAutoRotate(enabled) {
    state.autoRotate = enabled !== false
    lastFrame = 0
    dirty = true
    requestFrame()
  }

  function resetView() {
    orbit.theta = home.theta
    orbit.phi = home.phi
    orbit.distance = home.distance
    dirty = true
    requestFrame()
  }

  function exportPng(filename) {
    if (!active.nodes.length) return false
    const previousRatio = pixelRatio
    try {
      measureAndResize(Math.max(previousRatio, 2))
      render()
      const out = doc.createElement('canvas')
      out.width = glCanvas.width
      out.height = glCanvas.height
      const context = out.getContext('2d')
      if (!context) return false
      context.fillStyle = (state.palette && state.palette.background) || '#101014'
      context.fillRect(0, 0, out.width, out.height)
      context.drawImage(glCanvas, 0, 0)
      context.drawImage(labelCanvas, 0, 0)
      const url = out.toDataURL('image/png')
      const link = doc.createElement('a')
      link.href = url
      link.download = filename || 'paper-graph.png'
      doc.body.appendChild(link)
      link.click()
      link.remove()
      return true
    } catch (error) {
      return false
    } finally {
      measureAndResize(previousRatio)
      dirty = true
      requestFrame()
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    glCanvas.removeEventListener('pointerdown', onPointerDown)
    glCanvas.removeEventListener('pointermove', onPointerMove)
    glCanvas.removeEventListener('pointerup', onPointerUp)
    glCanvas.removeEventListener('pointercancel', onPointerCancel)
    glCanvas.removeEventListener('pointerleave', onPointerLeave)
    glCanvas.removeEventListener('wheel', onWheel)
    glCanvas.removeEventListener('dblclick', onDoubleClick)
    window.removeEventListener('resize', onWindowResize)
    if (resizeObserver) resizeObserver.disconnect()
    nodeGeometry.dispose()
    haloGeometry.dispose()
    edgeGeometry.dispose()
    nodeMaterial.dispose()
    haloMaterial.dispose()
    edgeMaterial.dispose()
    renderer.dispose()
    if (glCanvas.parentNode) glCanvas.parentNode.removeChild(glCanvas)
    if (labelCanvas.parentNode) labelCanvas.parentNode.removeChild(labelCanvas)
  }

  measureAndResize()
  renderer.setClearColor(parseColor('#101014', '#101014'), 1)
  requestFrame()

  return {
    setGraph,
    setHighlight,
    setPalette,
    setAutoRotate,
    resetView,
    exportPng,
    dispose,
  }
}
