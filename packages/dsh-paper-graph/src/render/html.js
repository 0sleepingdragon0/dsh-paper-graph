/**
 * 论文—概念星系图：单文件离线 HTML 渲染器。
 *
 * 约束：
 * - 纯字符串拼接，渲染过程不触碰 DOM、不读网络；
 * - cytoscape 由调用方通过 loadCytoscapeSource() 读入并内联，页面运行时零外链；
 * - 生成的 HTML 可双击 file:// 打开，断网可用。
 */

import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'

/** vendored cytoscape 发行版（MIT）在插件内的绝对路径。 */
export const CYTOSCAPE_ASSET_PATH = new URL('../../assets/cytoscape.min.js', import.meta.url)

let cytoscapeSourceCache = null

/**
 * 读取并缓存 cytoscape.min.js 源码字符串；同进程内多次渲染只读一次磁盘。
 * @returns {Promise<string>}
 */
export async function loadCytoscapeSource() {
  if (cytoscapeSourceCache === null) {
    cytoscapeSourceCache = await readFile(CYTOSCAPE_ASSET_PATH, 'utf8')
  }
  return cytoscapeSourceCache
}

/** vendored three.js bundle（MIT）与 3D 球面视图引擎的源码，同样内联进离线 HTML。 */
export const THREE_ASSET_PATH = new URL('../../assets/three.bundle.min.js', import.meta.url)
export const SPHERE_ENGINE_PATH = new URL('./sphere-engine.source.txt', import.meta.url)

let threeSourceCache = null
let sphereEngineSourceCache = null

/**
 * renderHtml 保持同步，所以 3D 资源按需用 sync fs 读取并缓存；调用方也可以显式
 * 传入 threeSource / sphereEngineSource 覆盖（例如测试里替换成小段桩代码）。
 * @returns {string}
 */
export function loadThreeSource() {
  if (threeSourceCache === null) threeSourceCache = readFileSync(THREE_ASSET_PATH, 'utf8')
  return threeSourceCache
}

/** @returns {string} */
export function loadSphereEngineSource() {
  if (sphereEngineSourceCache === null) sphereEngineSourceCache = readFileSync(SPHERE_ENGINE_PATH, 'utf8')
  return sphereEngineSourceCache
}

/**
 * 已知边类型的视觉语义：图例、复选框与 cytoscape 样式表共用这一份定义。
 * width 是线宽，dashed 决定虚线，arrow 决定是否画箭头。
 */
const EDGE_TYPES = [
  { type: 'citation', label: '引文', color: '#8d97ab', width: 1, dashed: false, arrow: true, desc: '施引论文指向被引论文' },
  { type: 'related', label: '相关', color: '#4f8bff', width: 1.4, dashed: false, arrow: false, desc: '一般性关联' },
  { type: 'prerequisite', label: '前置', color: '#3fbf7f', width: 1.4, dashed: false, arrow: false, desc: '学习顺序上的前置概念' },
  { type: 'extends', label: '扩展', color: '#ff9f43', width: 1.6, dashed: false, arrow: false, desc: '在已有工作之上的延伸' },
  { type: 'contrasts', label: '对立', color: '#f2545b', width: 1.4, dashed: true, arrow: false, desc: '互为对照或结论冲突' }
]

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Hiragino Sans GB", sans-serif'

const THEME_STORAGE_KEY = 'dsh.paperGraph.theme'

/* ------------------------------------------------------------------ *
 * 字符串工具
 * ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 内联 JSON。两处最小转义：
 * 1. `</script` → `<\/script`，防止数据提前闭合 <script>；
 * 2. `://` → `:\/\/`（JSON 合法转义，parse 后原样还原），保证内联数据里不会出现
 *    字面量的 http/https 资源地址，整份 HTML 的离线约束对任意语料都成立。
 */
function jsonForScript(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<script/gi, '\\u003cscript')
    .replace(/:\/\//g, ':\\/\\/')
}

/** 内联 JS 源码：只防提前闭合，不破坏语义。 */
function inlineScriptSource(source) {
  return String(source).replace(/<\/script/gi, '<\\/script')
}

function countOf(list) {
  return Array.isArray(list) ? list.length : 0
}

/* ------------------------------------------------------------------ *
 * 样式表（CSS 变量控制亮/暗主题）
 * ------------------------------------------------------------------ */

const PAGE_CSS = `
  *, *::before, *::after { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; overflow: hidden; font-size: 13px;
    font-family: ${FONT_STACK};
    background: var(--bg); color: var(--text);
    -webkit-font-smoothing: antialiased;
  }
  button, input, select, textarea { font-family: inherit; }
  [hidden] { display: none !important; }

  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #080b11; --panel: #0b1119; --panel-2: #0a0f17; --panel-3: #141c2a;
    --border: #1d2739; --text: #e8eef8; --dim: #8d99ad;
    --accent: #5b9dff; --warm: #ffb74d; --cool: #4f8bff; --warn: #e0a64b;
    --track: #1b2433; --chip: #151f2e; --focus-ring: rgba(91, 157, 255, .25);
    --glass: rgba(9, 14, 21, .86); --shadow: rgba(0, 0, 0, .5);
  }
  :root[data-theme="light"] {
    color-scheme: light;
    --bg: #f2f5fb; --panel: #ffffff; --panel-2: #eef2f9; --panel-3: #e6ecf7;
    --border: #d7dfee; --text: #16203a; --dim: #5b6885;
    --accent: #2f6fe0; --warm: #d97706; --cool: #2f6fe0; --warn: #9a5b00;
    --track: #dde4f1; --chip: #eef2f9; --focus-ring: rgba(47, 111, 224, .2);
    --glass: rgba(255, 255, 255, .9); --shadow: rgba(24, 38, 66, .18);
  }

  #app { display: flex; flex-direction: column; height: 100vh; }

  /* 顶部栏 */
  .topbar {
    display: flex; align-items: center; gap: 16px; flex-wrap: wrap;
    padding: 9px 14px; background: var(--panel); border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
  }
  .brand { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .brand strong { font-size: 14px; font-weight: 650; letter-spacing: .02em; white-space: nowrap; }
  .brand span { font-size: 11px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 360px; }
  .statbar { display: flex; align-items: center; gap: 13px; flex-wrap: wrap; font-size: 12px; color: var(--dim); }
  .statbar b { color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; }
  .actions { display: flex; align-items: center; gap: 8px; margin-left: auto; flex-wrap: wrap; }

  .btn {
    appearance: none; border: 1px solid var(--border); background: var(--panel-2);
    color: var(--text); padding: 5px 10px; border-radius: 7px; font-size: 12px;
    line-height: 1.25; cursor: pointer; transition: background .15s, border-color .15s, color .15s;
  }
  .btn:hover { background: var(--panel-3); border-color: var(--accent); }
  .btn:active { transform: translateY(1px); }
  .btn:disabled { opacity: .45; cursor: not-allowed; }
  .btn-small { padding: 3px 8px; font-size: 11px; margin-top: 6px; }
  .btn-icon { padding: 3px 8px; font-size: 13px; line-height: 1.1; }

  select.btn { padding-right: 6px; }

  .search-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
  #search {
    width: 210px; padding: 6px 10px; border-radius: 7px; border: 1px solid var(--border);
    background: var(--panel-2); color: var(--text); font-size: 12px; outline: none;
    transition: border-color .15s, box-shadow .15s;
  }
  #search::placeholder { color: var(--dim); }
  #search:focus { border-color: var(--accent); box-shadow: 0 0 0 2px var(--focus-ring); }
  .hint { font-size: 11px; color: var(--dim); max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .layout-hint { font-size: 11px; color: var(--warn); max-width: 210px; line-height: 1.35; }

  /* 过滤工具条 */
  .toolbar {
    display: flex; align-items: center; gap: 18px; flex-wrap: wrap;
    padding: 7px 14px; background: var(--panel-2); border-bottom: 1px solid var(--border);
    font-size: 12px; color: var(--text); flex: 0 0 auto;
  }
  .group { display: flex; align-items: center; gap: 8px; }
  .group-label { color: var(--dim); font-size: 11px; letter-spacing: .05em; white-space: nowrap; }
  .chk { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; color: var(--text); white-space: nowrap; }
  .chk input { accent-color: var(--accent); width: 13px; height: 13px; margin: 0; cursor: pointer; }
  .chk.off { color: var(--dim); }

  .segmented {
    display: inline-flex; border: 1px solid var(--border); border-radius: 7px;
    overflow: hidden; background: var(--panel);
  }
  .segmented button {
    appearance: none; border: 0; background: transparent; color: var(--dim);
    font-size: 12px; padding: 5px 10px; cursor: pointer; line-height: 1.2;
  }
  .segmented button + button { border-left: 1px solid var(--border); }
  .segmented button.active { background: var(--accent); color: #fff; }

  #minDegree {
    width: 58px; padding: 4px 6px; border-radius: 6px; border: 1px solid var(--border);
    background: var(--panel); color: var(--text); font-size: 12px; outline: none;
    font-variant-numeric: tabular-nums;
  }
  #minDegree:focus { border-color: var(--accent); box-shadow: 0 0 0 2px var(--focus-ring); }

  /* 双端年份滑杆 */
  .dual { position: relative; width: 148px; height: 20px; flex: 0 0 auto; }
  .dual-track { position: absolute; left: 0; right: 0; top: 8px; height: 4px; border-radius: 2px; background: var(--track); }
  .dual-fill {
    position: absolute; top: 8px; height: 4px; border-radius: 2px; left: 0; right: 0;
    background: linear-gradient(90deg, var(--cool), var(--warm));
  }
  .dual input[type="range"] {
    position: absolute; left: 0; top: 0; width: 100%; height: 20px; margin: 0; padding: 0;
    background: none; border: 0; -webkit-appearance: none; appearance: none;
    pointer-events: none; outline: none;
  }
  .dual input[type="range"]::-webkit-slider-runnable-track { height: 20px; background: transparent; border: 0; }
  .dual input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none; appearance: none; pointer-events: auto;
    width: 12px; height: 12px; margin-top: 4px; border-radius: 50%;
    border: 2px solid var(--panel); background: var(--accent); cursor: grab;
    box-shadow: 0 0 0 1px var(--border);
  }
  .dual input[type="range"]::-moz-range-track { height: 20px; background: transparent; border: 0; }
  .dual input[type="range"]::-moz-range-thumb {
    pointer-events: auto; width: 12px; height: 12px; border-radius: 50%;
    border: 2px solid var(--panel); background: var(--accent); cursor: grab;
  }
  .dual input[type="range"]:disabled::-webkit-slider-thumb { background: var(--dim); cursor: not-allowed; }
  .year-label { font-size: 11px; color: var(--text); min-width: 78px; text-align: center; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, "Cascadia Mono", "Consolas", monospace; }
  .visible-note { margin-left: auto; color: var(--dim); font-size: 11px; font-variant-numeric: tabular-nums; }

  /* 画布区 */
  #stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; }
  #cy { position: absolute; inset: 0; }
  #sphere { position: absolute; inset: 0; }
  #sphereHint {
    position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 4;
    font-size: 11px; color: var(--dim); background: var(--glass); border: 1px solid var(--border);
    border-radius: 999px; padding: 4px 12px; pointer-events: none; white-space: nowrap;
    max-width: calc(100vw - 24px); overflow: hidden; text-overflow: ellipsis;
  }

  #legend {
    position: absolute; left: 12px; bottom: 12px; z-index: 4;
    background: var(--glass); border: 1px solid var(--border); border-radius: 10px;
    padding: 9px 11px; font-size: 11px; color: var(--dim);
    display: flex; flex-direction: column; gap: 4px; max-width: 232px;
    box-shadow: 0 6px 20px var(--shadow); backdrop-filter: blur(2px);
  }
  #legend .legend-title { color: var(--text); font-size: 11px; letter-spacing: .1em; margin-bottom: 2px; }
  .legend-row { display: flex; align-items: center; gap: 7px; line-height: 1.45; transition: opacity .15s; }
  .legend-row.off { opacity: .3; }
  .legend-line { width: 22px; height: 0; border-top: 2px solid currentColor; flex: 0 0 auto; }
  .legend-node { width: 10px; height: 10px; background: var(--text); flex: 0 0 auto; border-radius: 50%; }
  .legend-node.concept { transform: rotate(45deg); border-radius: 1px; background: var(--accent); }
  .legend-sep { height: 1px; background: var(--border); margin: 3px 0; }

  #focusBadge {
    position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 5;
    background: var(--glass); border: 1px solid var(--warm); color: var(--text);
    font-size: 11.5px; padding: 5px 12px; border-radius: 999px; white-space: nowrap;
    box-shadow: 0 6px 18px var(--shadow); max-width: 80vw; overflow: hidden; text-overflow: ellipsis;
  }

  /* 空态 */
  .empty-state {
    position: absolute; inset: 0; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 10px; text-align: center;
    padding: 32px; color: var(--dim); z-index: 3;
  }
  .empty-state .empty-icon { font-size: 30px; color: var(--accent); opacity: .8; }
  .empty-state h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .empty-state p { margin: 0; font-size: 12px; line-height: 1.7; max-width: 420px; }
  .noscript-note { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--dim); font-size: 13px; }

  /* 详情栏 */
  #panel {
    position: absolute; top: 0; right: 0; bottom: 0; width: min(404px, 46vw); z-index: 6;
    background: var(--panel); border-left: 1px solid var(--border);
    box-shadow: -14px 0 34px var(--shadow);
    display: flex; flex-direction: column;
    transform: translateX(102%); transition: transform .22s ease;
  }
  #panel.open { transform: translateX(0); }
  .panel-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 9px 14px; border-bottom: 1px solid var(--border); flex: 0 0 auto;
  }
  .panel-title { font-size: 11px; letter-spacing: .1em; color: var(--dim); }
  #panelBody { overflow: auto; padding: 14px 16px 30px; flex: 1 1 auto; }
  #panelBody::-webkit-scrollbar { width: 10px; }
  #panelBody::-webkit-scrollbar-thumb { background: var(--border); border-radius: 6px; }

  .detail { display: block; }
  .kicker { font-size: 10px; letter-spacing: .16em; color: var(--accent); text-transform: uppercase; }
  .detail-title { margin: 5px 0 8px; font-size: 16px; line-height: 1.42; font-weight: 650; overflow-wrap: anywhere; }
  .detail-sub { font-size: 12px; color: var(--dim); margin-bottom: 4px; line-height: 1.55; overflow-wrap: anywhere; }
  .dim { color: var(--dim); }
  .tag-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 2px; }
  .tag {
    font-size: 11px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border);
    background: var(--chip); color: var(--text); max-width: 100%; overflow-wrap: anywhere;
  }
  .section-title {
    font-size: 11px; letter-spacing: .06em; color: var(--dim);
    margin: 16px 0 7px; padding-bottom: 5px; border-bottom: 1px dashed var(--border);
  }
  .abstract { margin: 0; font-size: 12.5px; line-height: 1.68; white-space: pre-wrap; overflow-wrap: anywhere; }
  .link-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
  .link-list li { display: flex; align-items: baseline; gap: 6px; font-size: 12px; line-height: 1.5; }
  .jump {
    appearance: none; background: none; border: 0; padding: 0; font: inherit; font-size: 12px;
    color: var(--accent); cursor: pointer; text-align: left;
    border-bottom: 1px dotted transparent; overflow-wrap: anywhere; line-height: 1.5;
  }
  .jump:hover { border-bottom-color: var(--accent); }
  .plain { font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
  .role {
    font-size: 10px; color: var(--dim); border: 1px solid var(--border);
    border-radius: 999px; padding: 1px 6px; white-space: nowrap; flex: 0 0 auto;
  }
  .muted { margin: 0; font-size: 12px; color: var(--dim); font-style: normal; }
  .path {
    font-family: ui-monospace, "Cascadia Mono", "Consolas", monospace;
    font-size: 11px; color: var(--dim); background: var(--panel-2);
    border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; overflow-wrap: anywhere;
  }
  .quote-item {
    display: block; width: 100%; text-align: left; font: inherit; font-size: 12px;
    background: var(--panel-2); border: 1px solid var(--border); border-left: 3px solid var(--accent);
    border-radius: 6px; padding: 8px 10px; margin-bottom: 7px; cursor: pointer;
    color: var(--text); line-height: 1.6; transition: border-color .15s, background .15s;
  }
  .quote-item:hover { border-color: var(--accent); background: var(--panel-3); }
  .quote-cite { display: block; color: var(--dim); font-size: 11px; margin-bottom: 3px; overflow-wrap: anywhere; }
  .quote-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .quote-page { display: block; margin-top: 4px; font-size: 10.5px; color: var(--dim); }
  .related-item { border: 1px solid var(--border); border-radius: 7px; padding: 8px 10px; margin-bottom: 7px; background: var(--panel-2); }
  .related-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .related-why { margin: 5px 0 0; font-size: 12px; line-height: 1.6; color: var(--text); overflow-wrap: anywhere; }
  .related-evidence { margin-top: 4px; font-size: 10.5px; color: var(--dim); overflow-wrap: anywhere; }
  .detail-foot { margin-top: 18px; padding-top: 8px; border-top: 1px solid var(--border); font-size: 10.5px; color: var(--dim); overflow-wrap: anywhere; }

  @media (max-width: 860px) {
    #panel { width: 100%; }
    .brand span { max-width: 200px; }
    #search { width: 150px; }
    #legend { display: none; }
  }
`

/* ------------------------------------------------------------------ *
 * 客户端脚本（内联进页面）
 *
 * 注意：这段源码会被原样放进 <script>，因此全文不用反引号、不用 ${}、
 * 不出现 </script 字面量，也不含反斜杠转义；DOM 一律用 API 构建。
 * ------------------------------------------------------------------ */

const CLIENT_APP = `
(function () {
  'use strict';

  var doc = document;
  var byId = function (id) { return doc.getElementById(id); };
  var setText = function (id, value) { var node = byId(id); if (node) node.textContent = String(value); };
  var toNum = function (value, fallback) { var n = Number(value); return isFinite(n) ? n : fallback; };

  var dataEl = byId('graph-data');
  var parsed = { nodes: [], edges: [], details: {}, meta: {} };
  if (dataEl) {
    try {
      parsed = JSON.parse(dataEl.textContent) || parsed;
    } catch (err) {
      parsed = { nodes: [], edges: [], details: {}, meta: {} };
    }
  }
  var NODES = Array.isArray(parsed.nodes) ? parsed.nodes : [];
  var EDGES = Array.isArray(parsed.edges) ? parsed.edges : [];
  var DETAILS = parsed.details && typeof parsed.details === 'object' ? parsed.details : {};
  var META = parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {};

  var nodeIds = {};
  var paperNodes = [];
  var conceptNodes = [];
  NODES.forEach(function (node) {
    if (!node || !node.id) return;
    nodeIds[node.id] = true;
    if (node.kind === 'paper') paperNodes.push(node); else conceptNodes.push(node);
  });

  var usableEdges = [];
  var citationTotal = 0;
  EDGES.forEach(function (edge) {
    if (!edge || !edge.source || !edge.target) return;
    if (!nodeIds[edge.source] || !nodeIds[edge.target]) return;
    usableEdges.push(edge);
    if (edge.type === 'citation') citationTotal++;
  });
  var conceptEdgeTotal = usableEdges.length - citationTotal;

  var degreeFromEdges = {};
  usableEdges.forEach(function (edge) {
    degreeFromEdges[edge.source] = (degreeFromEdges[edge.source] || 0) + 1;
    degreeFromEdges[edge.target] = (degreeFromEdges[edge.target] || 0) + 1;
  });
  function degreeOf(node) { return Math.max(toNum(node.degree, 0), degreeFromEdges[node.id] || 0); }
  function paperYearOf(node) { return typeof node.year === 'number' && isFinite(node.year) ? node.year : null; }

  var paperYears = [];
  paperNodes.forEach(function (node) { var year = paperYearOf(node); if (year !== null) paperYears.push(year); });
  var hasYears = paperYears.length > 0;
  var yearLo = hasYears ? Math.min.apply(null, paperYears) : 0;
  var yearHi = hasYears ? Math.max.apply(null, paperYears) : 0;

  var PALETTES = {
    dark: {
      bg: '#080b11', bgSoft: '#0b1119', text: '#e8eef8', dim: '#8d99ad', border: '#1d2739',
      accent: '#5b9dff', label: '#cfd9e8', concept: '#7f8bff', nodeBorder: '#0a0f18', track: '#1b2433'
    },
    light: {
      bg: '#f2f5fb', bgSoft: '#ffffff', text: '#16203a', dim: '#5b6885', border: '#d7dfee',
      accent: '#2f6fe0', label: '#33415c', concept: '#5561d8', nodeBorder: '#ffffff', track: '#dde4f1'
    }
  };

  var theme = 'dark';
  try {
    var savedTheme = localStorage.getItem(STORAGE_KEY);
    if (savedTheme === 'light' || savedTheme === 'dark') theme = savedTheme;
  } catch (err) { theme = 'dark'; }
  function palette() { return PALETTES[theme] || PALETTES.dark; }
  doc.documentElement.setAttribute('data-theme', theme);

  function hslToHex(h, s, l) {
    var hue = ((h % 360) + 360) % 360;
    var sat = s / 100;
    var lig = l / 100;
    var c = (1 - Math.abs(2 * lig - 1)) * sat;
    var x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    var m = lig - c / 2;
    var r = 0;
    var g = 0;
    var b = 0;
    if (hue < 60) { r = c; g = x; }
    else if (hue < 120) { r = x; g = c; }
    else if (hue < 180) { g = c; b = x; }
    else if (hue < 240) { g = x; b = c; }
    else if (hue < 300) { r = x; b = c; }
    else { r = c; b = x; }
    var toHex = function (value) {
      var n = Math.round((value + m) * 255);
      if (n < 0) n = 0;
      if (n > 255) n = 255;
      var s2 = n.toString(16);
      return s2.length === 1 ? '0' + s2 : s2;
    };
    return '#' + toHex(r) + toHex(g) + toHex(b);
  }

  function yearColor(year) {
    if (year === null || year === undefined) return '#7b8aa5';
    var span = Math.max(1, yearHi - yearLo);
    var t = (year - yearLo) / span;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    return hslToHex(205 - 175 * t, 68 + 18 * t, 62 - 6 * t);
  }
  function paperSize(deg) {
    var value = 11 + 7 * (Math.log(deg + 1) / Math.LN2);
    if (value < 11) value = 11;
    if (value > 38) value = 38;
    return value;
  }
  function conceptSize(deg) {
    var value = 9 + 4.2 * (Math.log(deg + 1) / Math.LN2);
    if (value < 9) value = 9;
    if (value > 24) value = 24;
    return value;
  }

  var elementsTotal = NODES.length + usableEdges.length;
  var heavy = elementsTotal > 400;
  var labelsOn = elementsTotal <= 500;

  var filters = { types: {}, kind: 'all', minDegree: 0, yearMin: yearLo, yearMax: yearHi, yearActive: hasYears };
  var cy = null;
  var focusId = null;
  var panelOpen = false;
  // 3D 球面星球视图（默认）与平面视图的状态。
  var viewMode = 'sphere';
  var sphereView = null;
  var sphereSpin = true;
  var spherePositions = null;
  var sphereNodes = [];
  var sphereEdges = [];

  /* ---------------- cytoscape 数据与样式 ---------------- */

  function buildElements() {
    var list = [];
    NODES.forEach(function (node) {
      if (!node || !node.id) return;
      var isPaper = node.kind === 'paper';
      var deg = degreeOf(node);
      var year = isPaper ? paperYearOf(node) : null;
      list.push({
        group: 'nodes',
        data: {
          id: String(node.id),
          label: String(node.label || node.id),
          kind: isPaper ? 'paper' : 'concept',
          year: year,
          degree: deg,
          venue: node.venue || null,
          size: isPaper ? paperSize(deg) : conceptSize(deg),
          color: isPaper ? yearColor(year) : null
        }
      });
    });
    usableEdges.forEach(function (edge, index) {
      list.push({
        group: 'edges',
        data: {
          id: String(edge.id || ('e' + index + '-' + edge.source + '-' + edge.target)),
          source: String(edge.source),
          target: String(edge.target),
          type: String(edge.type || 'related'),
          weight: toNum(edge.weight, 1),
          year: typeof edge.year === 'number' ? edge.year : null
        }
      });
    });
    return list;
  }

  function buildStyle() {
    var p = palette();
    var sheet = [];
    sheet.push({
      selector: 'core',
      style: {
        'background-color': p.bg,
        'selection-box-color': p.accent,
        'selection-box-opacity': 0.16,
        'selection-box-border-color': p.accent,
        'selection-box-border-width': 1,
        'active-bg-color': p.accent,
        'active-bg-opacity': 0.1
      }
    });
    var nodeStyle = {
      'width': 'data(size)',
      'height': 'data(size)',
      'border-width': 1,
      'border-color': p.nodeBorder,
      'text-valign': 'bottom',
      'text-halign': 'center',
      'text-margin-y': 5,
      'font-size': 10,
      'font-family': FONT_STACK,
      'color': p.label,
      'text-outline-width': 2,
      'text-outline-color': p.bg,
      'text-max-width': '120px',
      'text-wrap': 'wrap',
      'min-zoomed-font-size': 7,
      'overlay-opacity': 0
    };
    if (labelsOn) nodeStyle.label = 'data(label)';
    sheet.push({ selector: 'node', style: nodeStyle });
    sheet.push({ selector: 'node[kind = "paper"]', style: { 'background-color': 'data(color)' } });
    sheet.push({
      selector: 'node[kind = "concept"]',
      style: {
        'shape': 'diamond',
        'background-color': p.concept,
        'border-width': 1.5,
        'border-color': p.bg
      }
    });
    // 边的基础样式：未登记类型也有一致的兜底外观（同时出现在图例里）。
    sheet.push({
      selector: 'edge',
      style: {
        'width': 1,
        'line-color': '#7b8aa5',
        'target-arrow-shape': 'none',
        'curve-style': 'bezier',
        'opacity': 0.7
      }
    });
    EDGE_TYPES.forEach(function (type) {
      var edgeStyle = {
        'width': type.width,
        'line-color': type.color,
        'target-arrow-color': type.color,
        'target-arrow-shape': type.arrow ? 'triangle' : 'none',
        'arrow-scale': 0.75,
        'curve-style': 'bezier',
        'line-style': type.dashed ? 'dashed' : 'solid',
        'opacity': 0.72
      };
      if (type.dashed) edgeStyle['line-dash-pattern'] = [7, 5];
      sheet.push({ selector: 'edge[type = "' + type.type + '"]', style: edgeStyle });
    });
    sheet.push({
      selector: 'node:selected',
      style: {
        'border-width': 3,
        'border-color': p.accent,
        'underlay-color': p.accent,
        'underlay-opacity': 0.22,
        'underlay-padding': 6
      }
    });
    sheet.push({
      selector: 'edge:selected',
      style: { 'line-color': p.accent, 'target-arrow-color': p.accent, 'width': 2.4, 'opacity': 1 }
    });
    sheet.push({ selector: '.dim', style: { 'opacity': 0.1 } });
    sheet.push({ selector: 'edge.dim', style: { 'opacity': 0.05 } });
    sheet.push({
      selector: '.hit',
      style: {
        'border-width': 3,
        'border-color': '#ffd166',
        'underlay-color': '#ffd166',
        'underlay-opacity': 0.32,
        'underlay-padding': 8
      }
    });
    sheet.push({ selector: '.focus-root', style: { 'border-width': 3, 'border-color': '#ffd166' } });
    return sheet;
  }

  /* ---------------- 布局 ---------------- */

  function layoutOptions(name, animate) {
    var base = { animate: !!animate, animationDuration: 480, fit: true, padding: 44 };
    if (name === 'concentric') {
      base.name = 'concentric';
      base.concentric = function (node) { return 1 + toNum(node.data('degree'), 0); };
      base.levelWidth = function (nodesAtLevel) { return Math.max(1, Math.round(nodesAtLevel.length / 4)); };
      base.minNodeSpacing = 26;
      base.equidistant = false;
      base.startAngle = (3 / 2) * Math.PI;
      return base;
    }
    if (name === 'breadthfirst') {
      base.name = 'breadthfirst';
      base.directed = true;
      base.spacingFactor = 1.35;
      base.circle = false;
      base.avoidOverlap = true;
      return base;
    }
    if (name === 'grid') {
      base.name = 'grid';
      base.condense = true;
      base.avoidOverlap = true;
      return base;
    }
    base.name = 'cose';
    base.randomize = true;
    base.componentSpacing = 70;
    base.nodeRepulsion = function (node) { return 160000 + 26000 * toNum(node.data('degree'), 0); };
    base.idealEdgeLength = function (edge) { return edge.data('type') === 'citation' ? 110 : 72; };
    base.nodeOverlap = 16;
    base.gravity = 60;
    base.numIter = elementsTotal > 1400 ? 200 : elementsTotal > 700 ? 400 : 1200;
    base.initialTemp = 220;
    base.coolingFactor = 0.95;
    base.edgeElasticity = 110;
    return base;
  }

  function runLayout(name, animate) {
    if (!cy) return;
    var layout = cy.layout(layoutOptions(name, animate));
    layout.one('layoutstop', function () { cy.fit(undefined, 44); });
    layout.run();
    updateLayoutHint(name);
  }

  /**
   * 大图的布局开销提示：cytoscape 内置 cose 是 O(n^2) 的迭代算法，元素数超过
   * COSE_MAX_ELEMENTS 后单次排布可能耗时数秒到数十秒，因此大图首屏默认改用
   * 计算量可忽略的同心圆布局，并在按钮旁说明，用户仍可手动切到 cose。
   */
  function updateLayoutHint(name) {
    var box = byId('layoutHint');
    if (!box) return;
    if (elementsTotal <= COSE_MAX_ELEMENTS) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.textContent =
      name === 'cose'
        ? '大图使用 cose 会明显变慢，可改用同心圆/层次/网格'
        : '大图默认按度同心圆，可即时切换其他布局';
  }

  /* ---------------- 过滤 ---------------- */

  function nodeVisible(data) {
    if (filters.kind === 'paper' && data.kind !== 'paper') return false;
    if (filters.kind === 'concept' && data.kind === 'paper') return false;
    if (filters.yearActive && data.kind === 'paper' && typeof data.year === 'number') {
      if (data.year < filters.yearMin || data.year > filters.yearMax) return false;
    }
    if (toNum(data.degree, 0) < filters.minDegree) return false;
    return true;
  }

  function applyFilters() {
    if (!cy) return;
    var allNodes = cy.nodes();
    var allEdges = cy.edges();
    var visibleNodes = allNodes.filter(function (node) { return nodeVisible(node.data()); });
    var hiddenNodes = allNodes.not(visibleNodes);
    var shown = {};
    visibleNodes.forEach(function (node) { shown[node.id()] = true; });
    var visibleEdges = allEdges.filter(function (edge) {
      var data = edge.data();
      return filters.types[data.type] !== false && shown[data.source] === true && shown[data.target] === true;
    });
    var hiddenEdges = allEdges.not(visibleEdges);
    cy.batch(function () {
      hiddenNodes.style('display', 'none');
      hiddenEdges.style('display', 'none');
      visibleNodes.removeStyle('display');
      visibleEdges.removeStyle('display');
    });
    setText('visibleNote', '可见 ' + visibleNodes.length + ' / ' + NODES.length + ' 节点 · ' + visibleEdges.length + ' / ' + usableEdges.length + ' 边');
    sphereSyncGraph(visibleNodes);
  }

  function paintStats() {
    setText('statPapers', META.papers !== undefined && META.papers !== null ? META.papers : paperNodes.length);
    setText('statConcepts', META.concepts !== undefined && META.concepts !== null ? META.concepts : conceptNodes.length);
    setText('statCitations', META.citationEdges !== undefined && META.citationEdges !== null ? META.citationEdges : citationTotal);
    setText('statConceptEdges', META.conceptEdges !== undefined && META.conceptEdges !== null ? META.conceptEdges : conceptEdgeTotal);
    if (META.generatedAt) setText('statTime', META.generatedAt);
  }

  /* ---------------- 详情栏 ---------------- */

  function el(tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function sectionTitle(text) { return el('div', 'section-title', text); }

  function cleanId(value) {
    var text = String(value === null || value === undefined ? '' : value);
    var cut = text.indexOf('//');
    if (cut < 0) return text;
    var rest = text.slice(cut + 2);
    var slash = rest.indexOf('/');
    if (slash >= 0) rest = rest.slice(slash + 1);
    if (rest.indexOf('abs/') === 0) rest = rest.slice(4);
    return rest || text;
  }

  function nodeLabel(id) {
    if (!cy) return String(id);
    var ele = cy.getElementById(String(id));
    if (!ele || ele.empty()) return String(id);
    return String(ele.data('label'));
  }

  function jumpButton(label, id) {
    var exists = false;
    if (cy && id) {
      var ele = cy.getElementById(String(id));
      exists = !!ele && !ele.empty();
    }
    if (!exists) return el('span', 'plain', String(label));
    var button = el('button', 'jump', String(label));
    button.type = 'button';
    button.setAttribute('data-jump', String(id));
    button.title = '在图中定位「' + label + '」';
    return button;
  }

  function refList(ids) {
    var list = Array.isArray(ids) ? ids : [];
    if (!list.length) return el('p', 'muted', '暂无记录。');
    var ul = el('ul', 'link-list');
    list.forEach(function (id) {
      var li = el('li');
      var det = DETAILS[id];
      var label = det && det.title ? det.title : nodeLabel(id);
      var year = det && det.year ? ' (' + det.year + ')' : '';
      li.appendChild(jumpButton(label + year, id));
      ul.appendChild(li);
    });
    return ul;
  }

  function renderPaper(nd, det) {
    var d = det && typeof det === 'object' ? det : {};
    var root = el('div', 'detail');
    root.appendChild(el('div', 'kicker', '论文 · PAPER'));
    root.appendChild(el('h2', 'detail-title', d.title || nd.label || nd.id));
    var authors = Array.isArray(d.authors) ? d.authors : [];
    if (authors.length) root.appendChild(el('div', 'detail-sub', authors.join('、')));
    var metaBits = [];
    if (d.year || nd.year) metaBits.push(String(d.year || nd.year));
    if (d.venue || nd.venue) metaBits.push(String(d.venue || nd.venue));
    if (metaBits.length) root.appendChild(el('div', 'detail-sub', metaBits.join(' · ')));

    var tags = el('div', 'tag-row');
    if (d.doi) tags.appendChild(el('span', 'tag mono', 'DOI ' + cleanId(d.doi)));
    if (d.arxivId) tags.appendChild(el('span', 'tag mono', 'arXiv ' + cleanId(d.arxivId)));
    if (d.status) tags.appendChild(el('span', 'tag', d.status));
    if (tags.childNodes.length) root.appendChild(tags);

    if (d.abstract) {
      var full = String(d.abstract);
      root.appendChild(sectionTitle('摘要'));
      var para = el('p', 'abstract', full.length > 600 ? full.slice(0, 600) + '…' : full);
      root.appendChild(para);
      if (full.length > 600) {
        var more = el('button', 'btn btn-small', '展开全文');
        more.type = 'button';
        more.title = '显示完整摘要';
        more.addEventListener('click', function () {
          para.textContent = full;
          if (more.parentNode) more.parentNode.removeChild(more);
        });
        root.appendChild(more);
      }
    }

    var concepts = Array.isArray(d.concepts) ? d.concepts : [];
    root.appendChild(sectionTitle('涉及概念 · ' + concepts.length));
    if (concepts.length) {
      var ul = el('ul', 'link-list');
      concepts.forEach(function (item) {
        if (!item) return;
        var li = el('li');
        li.appendChild(jumpButton(item.name || item.id || '未命名概念', item.id));
        if (item.role) li.appendChild(el('span', 'role', item.role));
        ul.appendChild(li);
      });
      root.appendChild(ul);
    } else {
      root.appendChild(el('p', 'muted', '没有记录概念关联。'));
    }

    var refs = Array.isArray(d.refs) ? d.refs : [];
    root.appendChild(sectionTitle('参考文献 · ' + refs.length));
    root.appendChild(refList(refs));

    var cites = Array.isArray(d.cites) ? d.cites : [];
    root.appendChild(sectionTitle('被引 · ' + cites.length));
    root.appendChild(refList(cites));

    if (d.pdfPath) {
      root.appendChild(sectionTitle('本地文件'));
      root.appendChild(el('div', 'path', String(d.pdfPath)));
    }
    root.appendChild(el('div', 'detail-foot', '节点 ID：' + (nd.id || '') + ' · 度 ' + toNum(nd.degree, 0)));
    return root;
  }

  function renderConcept(nd, det) {
    var d = det && typeof det === 'object' ? det : {};
    var root = el('div', 'detail');
    root.appendChild(el('div', 'kicker', '概念 · CONCEPT'));
    root.appendChild(el('h2', 'detail-title', d.name || nd.label || nd.id));
    var aliases = Array.isArray(d.aliases) ? d.aliases : [];
    if (aliases.length) root.appendChild(el('div', 'detail-sub', '别名：' + aliases.join('、')));

    var metaBits = [];
    if (d.firstSeenYear || nd.year) metaBits.push('首见 ' + (d.firstSeenYear || nd.year));
    metaBits.push('度 ' + (typeof d.degree === 'number' ? d.degree : toNum(nd.degree, 0)));
    var papers = Array.isArray(d.papers) ? d.papers : [];
    if (papers.length) metaBits.push(papers.length + ' 篇论文');
    root.appendChild(el('div', 'detail-sub', metaBits.join(' · ')));

    root.appendChild(sectionTitle('在各论文中的定义 · ' + papers.length));
    if (!papers.length) {
      root.appendChild(el('p', 'muted', '还没有从原文中抽取到定义句。'));
    } else {
      papers.forEach(function (item) {
        if (!item) return;
        var title = item.title || (DETAILS[item.paperId] && DETAILS[item.paperId].title) || item.paperId || '未知论文';
        var button = el('button', 'quote-item');
        button.type = 'button';
        var cite = '《' + title + '》(' + (item.year || '—') + ') §' + (item.section || '—') + ':';
        button.appendChild(el('span', 'quote-cite', cite));
        button.appendChild(el('span', 'quote-text', item.quote || '（未记录原句）'));
        if (item.page) button.appendChild(el('span', 'quote-page', String(item.page)));
        if (item.paperId) {
          button.setAttribute('data-jump', String(item.paperId));
          button.title = '跳转到《' + title + '》';
        }
        root.appendChild(button);
      });
    }

    var related = Array.isArray(d.related) ? d.related : [];
    root.appendChild(sectionTitle('关联概念 · ' + related.length));
    if (!related.length) {
      root.appendChild(el('p', 'muted', '没有记录关联概念。'));
    } else {
      related.forEach(function (item) {
        if (!item) return;
        var box = el('div', 'related-item');
        var head = el('div', 'related-head');
        head.appendChild(jumpButton(item.name || item.conceptId || '未命名概念', item.conceptId));
        if (item.type) {
          var typeMeta = null;
          for (var i = 0; i < EDGE_TYPES.length; i++) {
            if (EDGE_TYPES[i].type === item.type) typeMeta = EDGE_TYPES[i];
          }
          var badge = el('span', 'role', typeMeta ? typeMeta.label : String(item.type));
          if (typeMeta) {
            badge.style.color = typeMeta.color;
            badge.style.borderColor = typeMeta.color;
          }
          head.appendChild(badge);
        }
        box.appendChild(head);
        if (item.rationale) box.appendChild(el('p', 'related-why', item.rationale));
        if (Array.isArray(item.evidencePaperIds) && item.evidencePaperIds.length) {
          box.appendChild(el('div', 'related-evidence', '证据论文：' + item.evidencePaperIds.join('、')));
        }
        root.appendChild(box);
      });
    }
    root.appendChild(el('div', 'detail-foot', '概念 ID：' + (nd.id || '') + ' · 度 ' + toNum(nd.degree, 0)));
    return root;
  }

  function openPanel(node) {
    var body = byId('panelBody');
    var panel = byId('panel');
    if (!body || !panel || !node) return;
    var data = node.data();
    var det = DETAILS[data.id] || null;
    body.innerHTML = '';
    body.appendChild(data.kind === 'paper' ? renderPaper(data, det) : renderConcept(data, det));
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    panelOpen = true;
    body.scrollTop = 0;
  }

  function closePanel() {
    var panel = byId('panel');
    if (!panel) return;
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    panelOpen = false;
  }

  /* ---------------- 选中 / 焦点 / 搜索 ---------------- */

  function selectNode(node) {
    if (!cy || !node) return;
    cy.elements().unselect();
    node.select();
    sphereSyncHighlight();
  }

  function jumpTo(id) {
    if (!cy) return;
    var node = cy.getElementById(String(id));
    if (!node || node.empty()) return;
    selectNode(node);
    openPanel(node);
    cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 1.15), duration: 320 });
    node.addClass('hit');
    window.setTimeout(function () { node.removeClass('hit'); }, 1600);
  }

  function enterFocus(node) {
    if (!cy || !node) return;
    var hop1 = node.closedNeighborhood();
    var hop2 = hop1.closedNeighborhood();
    var keep = hop2.union(hop1);
    cy.elements().not(keep).addClass('dim');
    keep.removeClass('dim');
    cy.elements().removeClass('focus-root');
    node.addClass('focus-root');
    focusId = node.id();
    var badge = byId('focusBadge');
    if (badge) {
      badge.hidden = false;
      badge.textContent = '焦点模式：「' + String(node.data('label')) + '」2 跳邻域 · 按 Esc 退出';
    }
    sphereSyncHighlight();
  }

  function exitFocus() {
    if (!cy) return;
    focusId = null;
    cy.elements().removeClass('dim');
    cy.elements().removeClass('focus-root');
    var badge = byId('focusBadge');
    if (badge) badge.hidden = true;
    sphereSyncHighlight();
  }

  function scoreMatch(text, query) {
    if (!text) return -1;
    var hay = String(text).toLowerCase();
    var needle = String(query).toLowerCase();
    if (!needle) return -1;
    if (hay === needle) return 1000;
    var at = hay.indexOf(needle);
    if (at === 0) return 900 - hay.length * 0.01;
    if (at > 0) return 700 - at - hay.length * 0.01;
    var cursor = 0;
    for (var i = 0; i < needle.length; i++) {
      var found = hay.indexOf(needle.charAt(i), cursor);
      if (found < 0) return -1;
      cursor = found + 1;
    }
    return 300;
  }

  function performSearch() {
    var input = byId('search');
    var hint = byId('searchHint');
    if (!input || !cy) return;
    var query = String(input.value || '').trim();
    if (!query) { if (hint) hint.textContent = ''; return; }
    var best = null;
    var bestScore = -1;
    NODES.forEach(function (node) {
      if (!node || !node.id) return;
      var score = scoreMatch(node.label || node.id, query);
      var det = DETAILS[node.id];
      if (det && Array.isArray(det.aliases)) {
        det.aliases.forEach(function (alias) {
          var aliasScore = scoreMatch(alias, query);
          if (aliasScore > 0) aliasScore -= 40;
          if (aliasScore > score) score = aliasScore;
        });
      }
      if (score > bestScore) { bestScore = score; best = node; }
    });
    if (!best || bestScore < 0) {
      if (hint) hint.textContent = '未找到匹配的节点';
      return;
    }
    var ele = cy.getElementById(String(best.id));
    if (!ele || ele.empty()) {
      if (hint) hint.textContent = '未找到匹配的节点';
      return;
    }
    if (ele.hidden()) {
      if (hint) hint.textContent = '匹配到「' + best.label + '」，但被过滤条件隐藏';
      return;
    }
    if (hint) hint.textContent = '已定位「' + best.label + '」';
    jumpTo(best.id);
    window.setTimeout(function () {
      if (hint && hint.textContent.indexOf(String(best.label)) >= 0) hint.textContent = '';
    }, 2600);
  }

  /* ---------------- 主题 / 导出 ---------------- */

  function applyTheme(next, persist) {
    theme = next === 'light' ? 'light' : 'dark';
    doc.documentElement.setAttribute('data-theme', theme);
    var button = byId('btnTheme');
    if (button) {
      button.textContent = theme === 'dark' ? '亮色' : '暗色';
      button.title = theme === 'dark' ? '切换到亮色主题' : '切换到暗色主题';
    }
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, theme); } catch (err) { /* 隐私模式忽略 */ }
    }
    if (cy) cy.style().fromJson(buildStyle()).update();
    if (sphereView) sphereView.setPalette(spherePalette());
  }

  function exportPng() {
    if (viewMode === 'sphere' && sphereView) {
      if (sphereView.exportPng('论文概念星系图.png')) return;
    }
    if (!cy) return;
    var p = palette();
    var uri = cy.png({ full: true, scale: 2, bg: p.bg, maxWidth: 12000, maxHeight: 12000 });
    if (!uri) return;
    var link = doc.createElement('a');
    link.href = uri;
    link.download = '论文概念星系图.png';
    doc.body.appendChild(link);
    link.click();
    doc.body.removeChild(link);
  }

  /* ---------------- 3D 球面星球视图 ---------------- */

  function spherePalette() {
    var p = palette();
    var colors = {};
    EDGE_TYPES.forEach(function (type) { colors[type.type] = type.color; });
    return { background: p.bg, paper: p.accent, concept: p.concept, label: p.text, edge: p.dim, colors: colors };
  }

  function ensureSphereLayout() {
    if (spherePositions) return;
    sphereNodes = NODES.map(function (node) {
      var isPaper = node.kind === 'paper';
      return {
        id: String(node.id),
        label: String(node.label || node.id),
        kind: isPaper ? 'paper' : 'concept',
        year: isPaper ? paperYearOf(node) : null,
        degree: degreeOf(node)
      };
    });
    sphereEdges = usableEdges.map(function (edge) {
      return { source: String(edge.source), target: String(edge.target), type: edge.type || 'related' };
    });
    spherePositions = computeSphereLayout(sphereNodes, sphereEdges);
  }

  function sphereSyncGraph(visibleNodes) {
    if (!sphereView) return;
    ensureSphereLayout();
    var ids = [];
    visibleNodes.forEach(function (node) { ids.push(node.id()); });
    sphereView.setGraph({ nodes: sphereNodes, edges: sphereEdges, positions: spherePositions, visibleIds: ids });
    sphereSyncHighlight();
  }

  function sphereSyncHighlight() {
    if (!sphereView || !cy) return;
    var selectedId = null;
    var selected = cy.$(':selected');
    if (selected && selected.length) selectedId = String(selected[0].id());
    var neighbors = null;
    if (focusId) {
      neighbors = [];
      cy.nodes().forEach(function (node) { if (!node.hasClass('dim')) neighbors.push(node.id()); });
    }
    sphereView.setHighlight({ selectedId: selectedId, pathIds: null, neighbors: neighbors });
  }

  function onSphereSelect(id) {
    if (!cy) return;
    if (!id) { cy.elements().unselect(); closePanel(); sphereSyncHighlight(); return; }
    var node = cy.getElementById(String(id));
    if (!node || node.empty()) return;
    selectNode(node);
    openPanel(node);
  }

  function onSphereOpen(id) {
    if (!cy || !id) return;
    var node = cy.getElementById(String(id));
    if (node && !node.empty()) enterFocus(node);
  }

  function initSphereView() {
    if (sphereView) return true;
    var host = byId('sphere');
    if (!host || typeof createSphereView !== 'function') return false;
    try { sphereView = createSphereView(host, { onSelect: onSphereSelect, onOpen: onSphereOpen }); } catch (err) { sphereView = null; }
    if (!sphereView) return false;
    ensureSphereLayout();
    sphereView.setPalette(spherePalette());
    sphereView.setAutoRotate(sphereSpin);
    applyFilters();
    return true;
  }

  function updateSpinButton() {
    var button = byId('btnSpin');
    if (!button) return;
    button.textContent = sphereSpin ? '暂停自转' : '继续自转';
    button.title = sphereSpin ? '暂停球体自转（悬停或选中节点时也会停转）' : '恢复球体缓慢自转';
    button.setAttribute('aria-pressed', sphereSpin ? 'true' : 'false');
    button.hidden = viewMode !== 'sphere';
  }

  function setViewMode(next) {
    if (next === 'sphere' && !sphereView) next = 'planar';
    viewMode = next === 'sphere' ? 'sphere' : 'planar';

    var cyHost = byId('cy');
    if (cyHost) cyHost.style.display = viewMode === 'planar' ? '' : 'none';
    var sphereHost = byId('sphere');
    if (sphereHost) sphereHost.style.display = viewMode === 'sphere' ? '' : 'none';
    var hint = byId('sphereHint');
    if (hint) hint.hidden = viewMode !== 'sphere';

    var tabs = doc.querySelectorAll('#viewSwitch [data-view]');
    Array.prototype.forEach.call(tabs, function (button) {
      var active = button.getAttribute('data-view') === viewMode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    var layoutSelect = byId('layoutSelect');
    var relayout = byId('btnRelayout');
    if (layoutSelect) layoutSelect.hidden = viewMode === 'sphere';
    if (relayout) relayout.hidden = viewMode === 'sphere';
    var layoutHint = byId('layoutHint');
    if (layoutHint) layoutHint.hidden = viewMode === 'sphere' || elementsTotal <= COSE_MAX_ELEMENTS;

    var fitButton = byId('btnFit');
    if (fitButton) {
      fitButton.textContent = viewMode === 'sphere' ? '重置视角' : '适应视图';
      fitButton.title = viewMode === 'sphere' ? '把球面星球转回初始视角' : '缩放并居中，显示全部节点';
    }
    updateSpinButton();
    if (sphereView) sphereView.setAutoRotate(viewMode === 'sphere' ? sphereSpin : false);
    if (viewMode === 'planar' && cy) cy.resize();
    if (viewMode === 'sphere' && sphereView) sphereSyncHighlight();
  }

  /* ---------------- 事件与初始化 ---------------- */

  var panelBody = byId('panelBody');
  if (panelBody) {
    panelBody.addEventListener('click', function (evt) {
      var target = evt.target;
      while (target && target !== panelBody) {
        if (target.getAttribute && target.getAttribute('data-jump')) {
          jumpTo(target.getAttribute('data-jump'));
          return;
        }
        target = target.parentNode;
      }
    });
  }

  function bindGraphEvents() {
    var lastTapId = null;
    var lastTapAt = 0;
    cy.on('select', 'node', function (evt) { openPanel(evt.target); });
    cy.on('tap', 'node', function (evt) {
      var node = evt.target;
      var now = Date.now();
      if (lastTapId === node.id() && now - lastTapAt < 350) {
        lastTapId = null;
        lastTapAt = 0;
        enterFocus(node);
        return;
      }
      lastTapId = node.id();
      lastTapAt = now;
    });
    cy.on('tap', function (evt) {
      if (evt.target === cy && focusId) exitFocus();
    });
  }

  function syncYearTrack(min, max) {
    var span = Math.max(1, yearHi - yearLo);
    var left = ((min - yearLo) / span) * 100;
    var right = ((yearHi - max) / span) * 100;
    var fill = byId('yearFill');
    if (fill) {
      fill.style.left = Math.max(0, Math.min(100, left)) + '%';
      fill.style.right = Math.max(0, Math.min(100, right)) + '%';
    }
    setText('yearLabel', hasYears ? (min + ' – ' + max) : '全部年份');
  }

  function wireControls() {
    var themeButton = byId('btnTheme');
    if (themeButton) {
      themeButton.addEventListener('click', function () { applyTheme(theme === 'dark' ? 'light' : 'dark', true); });
    }
    var fitButton = byId('btnFit');
    if (fitButton) {
      fitButton.addEventListener('click', function () {
        if (viewMode === 'sphere' && sphereView) sphereView.resetView();
        else if (cy) cy.animate({ fit: { padding: 44 }, duration: 260 });
      });
    }
    var pngButton = byId('btnPng');
    if (pngButton) pngButton.addEventListener('click', exportPng);

    var viewButtons = doc.querySelectorAll('#viewSwitch [data-view]');
    Array.prototype.forEach.call(viewButtons, function (button) {
      button.addEventListener('click', function () { setViewMode(button.getAttribute('data-view')); });
    });
    var spinButton = byId('btnSpin');
    if (spinButton) {
      spinButton.addEventListener('click', function () {
        sphereSpin = !sphereSpin;
        if (sphereView) sphereView.setAutoRotate(viewMode === 'sphere' && sphereSpin);
        updateSpinButton();
      });
    }

    var layoutSelect = byId('layoutSelect');
    var relayoutButton = byId('btnRelayout');
    var doRelayout = function () {
      if (!cy) return;
      runLayout(layoutSelect ? layoutSelect.value : 'cose', elementsTotal <= 600);
    };
    if (relayoutButton) relayoutButton.addEventListener('click', doRelayout);
    if (layoutSelect) layoutSelect.addEventListener('change', doRelayout);

    var search = byId('search');
    if (search) {
      search.addEventListener('keydown', function (evt) {
        if (evt.key === 'Enter') {
          evt.preventDefault();
          performSearch();
        }
      });
    }
    var panelClose = byId('panelClose');
    if (panelClose) panelClose.addEventListener('click', closePanel);

    var boxes = doc.querySelectorAll('[data-edge-type]');
    Array.prototype.forEach.call(boxes, function (box) {
      var type = box.getAttribute('data-edge-type');
      filters.types[type] = box.checked !== false;
      box.addEventListener('change', function () {
        filters.types[type] = box.checked;
        var label = box.parentNode;
        if (label && label.classList) label.classList.toggle('off', !box.checked);
        var row = doc.querySelector('[data-legend-type="' + type + '"]');
        if (row) row.classList.toggle('off', !box.checked);
        applyFilters();
      });
    });

    var kindButtons = doc.querySelectorAll('[data-kind]');
    Array.prototype.forEach.call(kindButtons, function (button) {
      button.addEventListener('click', function () {
        Array.prototype.forEach.call(kindButtons, function (other) {
          other.classList.toggle('active', other === button);
        });
        filters.kind = button.getAttribute('data-kind') || 'all';
        applyFilters();
      });
    });

    var minDegree = byId('minDegree');
    if (minDegree) {
      var onDegree = function () {
        filters.minDegree = Math.max(0, toNum(minDegree.value, 0));
        applyFilters();
      };
      minDegree.addEventListener('input', onDegree);
      minDegree.addEventListener('change', onDegree);
    }

    var yearMinInput = byId('yearMin');
    var yearMaxInput = byId('yearMax');
    if (yearMinInput && yearMaxInput) {
      if (!hasYears) {
        yearMinInput.disabled = true;
        yearMaxInput.disabled = true;
      }
      var onYear = function (which) {
        if (!hasYears) return;
        var lo = toNum(yearMinInput.value, yearLo);
        var hi = toNum(yearMaxInput.value, yearHi);
        if (lo > hi) {
          if (which === 'min') { hi = lo; yearMaxInput.value = String(hi); }
          else { lo = hi; yearMinInput.value = String(lo); }
        }
        filters.yearMin = lo;
        filters.yearMax = hi;
        syncYearTrack(lo, hi);
        applyFilters();
      };
      yearMinInput.addEventListener('input', function () { onYear('min'); });
      yearMaxInput.addEventListener('input', function () { onYear('max'); });
      syncYearTrack(yearLo, yearHi);
    }

    doc.addEventListener('keydown', function (evt) {
      if (evt.key === 'Escape') {
        if (panelOpen) { closePanel(); return; }
        if (focusId) { exitFocus(); return; }
      }
      if (evt.key === '/') {
        var active = doc.activeElement;
        var tag = active && active.tagName ? active.tagName : '';
        if (search && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          evt.preventDefault();
          search.focus();
        }
      }
    });
  }

  function showEmpty(message) {
    var box = byId('empty');
    if (box) {
      box.hidden = false;
      var title = box.querySelector('.empty-title');
      if (title && message) title.textContent = message;
    }
    var container = byId('cy');
    if (container) container.style.display = 'none';
    var sphereBox = byId('sphere');
    if (sphereBox) sphereBox.style.display = 'none';
    var hint = byId('sphereHint');
    if (hint) hint.hidden = true;
    var viewSwitch = byId('viewSwitch');
    if (viewSwitch) viewSwitch.style.display = 'none';
    var spinButton = byId('btnSpin');
    if (spinButton) spinButton.hidden = true;
  }

  function boot() {
    if (typeof cytoscape === 'undefined' || !cytoscape) {
      showEmpty('图表引擎未能加载');
      return;
    }
    var container = byId('cy');
    if (!container) return;
    cy = cytoscape({
      container: container,
      elements: buildElements(),
      style: buildStyle(),
      layout: { name: 'preset' },
      boxSelectionEnabled: true,
      selectionType: 'single',
      minZoom: 0.05,
      maxZoom: 3.5,
      textureOnViewport: heavy,
      hideEdgesOnViewport: heavy,
      motionBlur: heavy,
      motionBlurOpacity: 0.2
    });
    paintStats();
    applyFilters();
    bindGraphEvents();
    // 默认 cose；元素过多时先给一张能立刻交互的同心圆视图（下拉框同步显示）。
    var initialLayout = elementsTotal > COSE_MAX_ELEMENTS ? 'concentric' : 'cose';
    var layoutSelect = byId('layoutSelect');
    if (layoutSelect) layoutSelect.value = initialLayout;
    runLayout(initialLayout, false);
    // 默认进入 3D 球面星球视图；WebGL 不可用时留在平面视图。
    if (initSphereView()) setViewMode('sphere');
    else setViewMode('planar');
  }

  applyTheme(theme, false);
  wireControls();
  if (NODES.length) boot(); else showEmpty();
})();
`

/* ------------------------------------------------------------------ *
 * 片段渲染
 * ------------------------------------------------------------------ */

function renderEdgeCheckboxes(presentTypes) {
  if (!presentTypes.size) return '<span class="group-label">暂无关系边</span>'
  return EDGE_TYPES.filter((type) => presentTypes.has(type.type))
    .map(
      (type) =>
        `<label class="chk" title="${escapeHtml(type.desc)}"><input type="checkbox" data-edge-type="${escapeHtml(
          type.type
        )}" checked><span style="color:${escapeHtml(type.color)}">${escapeHtml(type.label)}</span></label>`
    )
    .join('')
}

function renderLegendEdgeRows(extraTypes) {
  const rows = EDGE_TYPES.map((type) => {
    const style = `border-top:2px ${type.dashed ? 'dashed' : 'solid'} ${type.color}`
    const arrow = type.arrow ? ' ▸' : ''
    return `      <div class="legend-row" data-legend-type="${escapeHtml(type.type)}"><span class="legend-line" style="${style}"></span><span>${escapeHtml(
      type.label
    )} ${escapeHtml(type.type)}${arrow}</span></div>`
  })
  extraTypes.forEach((type) => {
    rows.push(
      `      <div class="legend-row" data-legend-type="${escapeHtml(
        type
      )}"><span class="legend-line" style="border-top:2px solid #7b8aa5"></span><span>${escapeHtml(
        type
      )}（未登记类型）</span></div>`
    )
  })
  return rows.join('\n')
}

/* ------------------------------------------------------------------ *
 * 主渲染
 * ------------------------------------------------------------------ */

/**
 * 生成完整单文件 HTML。
 *
 * @param {object} input
 * @param {Array} input.nodes
 * @param {Array} input.edges
 * @param {object} input.details
 * @param {object} input.meta
 * @param {string} input.cytoscapeSource loadCytoscapeSource() 的返回值
 * @param {string} [input.threeSource] three.js 内联包，默认 loadThreeSource()
 * @param {string} [input.sphereEngineSource] 3D 球面视图引擎，默认 loadSphereEngineSource()
 * @returns {string} 完整 HTML 文档
 */
export function renderHtml({ nodes, edges, details, meta, cytoscapeSource, threeSource, sphereEngineSource }) {
  const nodeList = Array.isArray(nodes) ? nodes.filter((node) => node && node.id) : []
  const edgeList = Array.isArray(edges) ? edges.filter((edge) => edge && edge.source && edge.target) : []
  const detailMap = details && typeof details === 'object' ? details : {}
  const metaInfo = meta && typeof meta === 'object' ? meta : {}

  const source = cytoscapeSource === undefined || cytoscapeSource === null ? '' : String(cytoscapeSource)
  if (!source) {
    throw new TypeError('renderHtml 需要 cytoscapeSource（请先用 loadCytoscapeSource() 读取 vendored 库）')
  }

  const threeLib = threeSource === undefined || threeSource === null ? loadThreeSource() : String(threeSource)
  if (!threeLib) throw new TypeError('renderHtml 需要 threeSource（three.js 球面视图的内联包）')
  const sphereEngine =
    sphereEngineSource === undefined || sphereEngineSource === null ? loadSphereEngineSource() : String(sphereEngineSource)
  if (!sphereEngine) throw new TypeError('renderHtml 需要 sphereEngineSource（球面视图引擎源码）')

  const paperNodes = nodeList.filter((node) => node.kind === 'paper')
  const conceptNodes = nodeList.filter((node) => node.kind !== 'paper')
  const citationEdges = edgeList.filter((edge) => edge.type === 'citation')
  const conceptEdges = edgeList.filter((edge) => edge.type !== 'citation')

  const paperCount = Number.isFinite(metaInfo.papers) ? metaInfo.papers : paperNodes.length
  const conceptCount = Number.isFinite(metaInfo.concepts) ? metaInfo.concepts : conceptNodes.length
  const citationCount = Number.isFinite(metaInfo.citationEdges) ? metaInfo.citationEdges : citationEdges.length
  const conceptEdgeCount = Number.isFinite(metaInfo.conceptEdges) ? metaInfo.conceptEdges : conceptEdges.length

  const years = paperNodes
    .map((node) => node.year)
    .filter((year) => typeof year === 'number' && Number.isFinite(year))
  const yearLo = years.length ? Math.min(...years) : 0
  const yearHi = years.length ? Math.max(...years) : 0

  const presentTypes = new Set(edgeList.map((edge) => edge.type).filter(Boolean))
  const extraTypes = [...presentTypes].filter((type) => !EDGE_TYPES.some((known) => known.type === type))

  const subtitleParts = []
  if (metaInfo.corpus) subtitleParts.push(String(metaInfo.corpus))
  if (metaInfo.focusConcept) subtitleParts.push('焦点概念：' + String(metaInfo.focusConcept))
  if (metaInfo.generatedAt) subtitleParts.push('生成于 ' + String(metaInfo.generatedAt))
  const subtitle = subtitleParts.join(' · ') || '离线单文件 · 数据与视图全部内联'

  const titleText = metaInfo.focusConcept ? '论文—概念星系图 · ' + String(metaInfo.focusConcept) : '论文—概念星系图'

  const configScript =
    'var EDGE_TYPES = ' +
    jsonForScript(
      EDGE_TYPES.map((type) => ({
        type: type.type,
        label: type.label,
        color: type.color,
        width: type.width,
        dashed: type.dashed,
        arrow: type.arrow
      }))
    ) +
    ';\nvar FONT_STACK = ' +
    jsonForScript(FONT_STACK) +
    ';\nvar STORAGE_KEY = ' +
    jsonForScript(THEME_STORAGE_KEY) +
    ';\nvar COSE_MAX_ELEMENTS = 1200;\n'

  const graphPayload = jsonForScript({ nodes: nodeList, edges: edgeList, details: detailMap, meta: metaInfo })

  const emptyHidden = nodeList.length ? ' hidden' : ''
  const yearLabel = years.length ? `${yearLo} – ${yearHi}` : '全部年份'

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(titleText)}</title>
<style>${PAGE_CSS}</style>
<script>try{if(localStorage.getItem(${JSON.stringify(
    THEME_STORAGE_KEY
  )})==='light')document.documentElement.setAttribute('data-theme','light')}catch(e){}</script>
</head>
<body>
<div id="app">
  <header class="topbar">
    <div class="brand"><strong>论文—概念星系图</strong><span>${escapeHtml(subtitle)}</span></div>
    <div class="statbar">
      <span>论文 <b id="statPapers">${escapeHtml(paperCount)}</b></span>
      <span>概念 <b id="statConcepts">${escapeHtml(conceptCount)}</b></span>
      <span>引文边 <b id="statCitations">${escapeHtml(citationCount)}</b></span>
      <span>概念边 <b id="statConceptEdges">${escapeHtml(conceptEdgeCount)}</b></span>
      <span>生成时间 <b id="statTime">${escapeHtml(metaInfo.generatedAt || '未知')}</b></span>
    </div>
    <div class="actions">
      <div class="search-wrap">
        <input id="search" type="search" placeholder="搜索论文或概念（回车定位）" title="按名称与别名模糊匹配，回车定位并高亮" autocomplete="off" spellcheck="false">
        <span id="searchHint" class="hint" role="status" aria-live="polite"></span>
      </div>
      <div class="segmented" id="viewSwitch" role="group" aria-label="视图切换">
        <button type="button" data-view="sphere" class="active" title="球面星球视图：节点铺在可旋转的球面上" aria-pressed="true">星球</button>
        <button type="button" data-view="planar" title="平面力导向视图" aria-pressed="false">平面</button>
      </div>
      <button id="btnSpin" class="btn" type="button" title="暂停球体自转（悬停或选中节点时也会停转）" aria-pressed="true">暂停自转</button>
      <select id="layoutSelect" class="btn" title="选择布局算法">
        <option value="cose">力导向 cose</option>
        <option value="concentric">按度同心圆</option>
        <option value="breadthfirst">层次 BFS</option>
        <option value="grid">网格 grid</option>
      </select>
      <span id="layoutHint" class="layout-hint" role="status" aria-live="polite" hidden></span>
      <button id="btnRelayout" class="btn" type="button" title="用当前布局算法重新排布所有节点">重新布局</button>
      <button id="btnFit" class="btn" type="button" title="缩放到全部可见节点">适应视图</button>
      <button id="btnPng" class="btn" type="button" title="导出整图为 2 倍分辨率 PNG">导出 PNG</button>
      <button id="btnTheme" class="btn" type="button" title="切换亮色 / 暗色主题">亮色</button>
    </div>
  </header>

  <div class="toolbar">
    <div class="group" title="按关系类型显示或隐藏边">
      <span class="group-label">关系</span>
      ${renderEdgeCheckboxes(presentTypes)}
    </div>
    <div class="group" id="yearBox" data-year-lo="${escapeHtml(yearLo)}" data-year-hi="${escapeHtml(
    yearHi
  )}" title="按论文发表年份过滤（只影响论文节点及其边）">
      <span class="group-label">年份</span>
      <div class="dual">
        <div class="dual-track"></div>
        <div class="dual-fill" id="yearFill"></div>
        <input id="yearMin" type="range" min="${escapeHtml(yearLo)}" max="${escapeHtml(
    yearHi
  )}" step="1" value="${escapeHtml(yearLo)}" title="起始年份">
        <input id="yearMax" type="range" min="${escapeHtml(yearLo)}" max="${escapeHtml(
    yearHi
  )}" step="1" value="${escapeHtml(yearHi)}" title="结束年份">
      </div>
      <span id="yearLabel" class="mono year-label">${escapeHtml(yearLabel)}</span>
    </div>
    <div class="group" title="按节点类型显示">
      <span class="group-label">节点</span>
      <div class="segmented" id="kindSwitch">
        <button type="button" data-kind="all" class="active" title="显示全部节点">全部</button>
        <button type="button" data-kind="paper" title="只显示论文节点">仅论文</button>
        <button type="button" data-kind="concept" title="只显示概念节点">仅概念</button>
      </div>
    </div>
    <div class="group">
      <label class="group-label" for="minDegree">最小度</label>
      <input id="minDegree" type="number" min="0" max="999" step="1" value="0" title="度数小于该值的节点将被隐藏">
    </div>
    <span id="visibleNote" class="visible-note" role="status" aria-live="polite"></span>
  </div>

  <div id="stage">
    <div id="cy" aria-label="论文与概念的关系图"></div>
    <div id="sphere" aria-label="论文与概念的球面星球图"></div>
    <div id="sphereHint" hidden>拖动旋转 · 滚轮缩放 · 双击定焦 · 悬停/选中暂停自转</div>
    <div id="empty" class="empty-state"${emptyHidden}>
      <div class="empty-icon">✧</div>
      <h2 class="empty-title">还没有可绘制的节点</h2>
      <p>当前语料里没有论文或概念数据。导入 PDF 语料并完成一次抽取后，这里会自动生成星系图。</p>
    </div>
    <noscript><div class="noscript-note">此页面需要启用 JavaScript 才能渲染星系图。</div></noscript>
    <div id="focusBadge" hidden></div>
    <div id="legend" aria-label="图例">
      <div class="legend-title">图例</div>
      <div class="legend-row"><span class="legend-node"></span><span>论文（圆 · 大小 ∝ log 度）</span></div>
      <div class="legend-row"><span class="legend-node concept"></span><span>概念（菱形 · 按度缩放）</span></div>
      <div class="legend-sep"></div>
${renderLegendEdgeRows(extraTypes)}
    </div>
    <aside id="panel" aria-hidden="true" aria-label="节点详情">
      <div class="panel-head">
        <span class="panel-title">节点详情</span>
        <button id="panelClose" class="btn btn-icon" type="button" title="关闭详情（Esc）" aria-label="关闭详情">✕</button>
      </div>
      <div id="panelBody"></div>
    </aside>
  </div>
</div>
<script id="graph-data" type="application/json">${graphPayload}</script>
<script>${inlineScriptSource(source)}</script>
<script>${inlineScriptSource(threeLib)}</script>
<script>${inlineScriptSource(sphereEngine)}</script>
<script>${configScript}${CLIENT_APP}</script>
</body>
</html>
`
}
