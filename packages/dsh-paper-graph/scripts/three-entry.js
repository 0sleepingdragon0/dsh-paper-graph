// Build-time entry for the inlined three.js bundle (see scripts/build-client.mjs).
// Only the symbols the planet view uses are exported, so esbuild can tree-shake the rest.
export {
  WebGLRenderer, Scene, PerspectiveCamera, Color, Vector3, BufferGeometry, BufferAttribute,
  Points, LineSegments, ShaderMaterial, NormalBlending, SRGBColorSpace,
} from 'three'
