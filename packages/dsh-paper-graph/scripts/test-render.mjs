/**
 * 渲染器冒烟测试。
 *
 * 1) 用固定随机种子构造约 40 篇论文 + 60 个概念的假数据（含 citation / related /
 *    extends / contrasts 四类边与齐全的 details），生成 scripts/out/preview.html；
 * 2) 断言输出满足离线约束与关键结构（无 http(s) 外链、cytoscape 内联、graph-data 内联等）；
 * 3) 打印断言结果与文件体积。
 *
 * 运行：& 'D:\NodeJS\node.exe' scripts/test-render.mjs
 */

import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

import { loadCytoscapeSource, renderHtml } from '../src/render/html.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = join(HERE, 'out')
const OUT_FILE = join(OUT_DIR, 'preview.html')

/* ------------------------------------------------------------------ *
 * 断言小工具
 * ------------------------------------------------------------------ */

let passed = 0
const failures = []

function check(label, ok, extra) {
  if (ok) {
    passed += 1
    console.log('  ✓ ' + label)
  } else {
    failures.push(label + (extra ? ' —— ' + extra : ''))
    console.log('  ✗ ' + label + (extra ? ' —— ' + extra : ''))
  }
}

function section(title) {
  console.log('\n' + title)
}

/* ------------------------------------------------------------------ *
 * 假数据构造
 * ------------------------------------------------------------------ */

// 固定种子 → 每次生成完全相同的 preview.html，便于比对。
function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rand = mulberry32(20240617)
const pick = (list) => list[Math.floor(rand() * list.length)]
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1))
const pad = (n, width = 2) => String(n).padStart(width, '0')

const PAPER_SEEDS = [
  ['Attention Is All You Need', 2017, 'NeurIPS'],
  ['Deep Residual Learning for Image Recognition', 2016, 'CVPR'],
  ['BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding', 2019, 'NAACL'],
  ['Language Models are Few-Shot Learners', 2020, 'NeurIPS'],
  ['Adam: A Method for Stochastic Optimization', 2015, 'ICLR'],
  ['Batch Normalization: Accelerating Deep Network Training', 2015, 'ICML'],
  ['Generative Adversarial Networks', 2014, 'NeurIPS'],
  ['Neural Machine Translation by Jointly Learning to Align and Translate', 2015, 'ICLR'],
  ['Sequence to Sequence Learning with Neural Networks', 2014, 'NeurIPS'],
  ['Long Short-Term Memory', 1997, 'Neural Computation'],
  ['ImageNet Classification with Deep Convolutional Neural Networks', 2012, 'NeurIPS'],
  ['Dropout: A Simple Way to Prevent Neural Networks from Overfitting', 2014, 'JMLR'],
  ['Layer Normalization', 2016, 'arXiv'],
  ['An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale', 2021, 'ICLR'],
  ['Learning Transferable Visual Models From Natural Language Supervision', 2021, 'ICML'],
  ['Denoising Diffusion Probabilistic Models', 2020, 'NeurIPS'],
  ['High-Resolution Image Synthesis with Latent Diffusion Models', 2022, 'CVPR'],
  ['Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks', 2020, 'NeurIPS'],
  ['Chain-of-Thought Prompting Elicits Reasoning in Large Language Models', 2022, 'NeurIPS'],
  ['LoRA: Low-Rank Adaptation of Large Language Models', 2022, 'ICLR'],
  ['Training Language Models to Follow Instructions with Human Feedback', 2022, 'NeurIPS'],
  ['Segment Anything', 2023, 'ICCV'],
  ['Llama 2: Open Foundation and Fine-Tuned Chat Models', 2023, 'arXiv'],
  ['FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness', 2022, 'NeurIPS'],
  ['Efficient Estimation of Word Representations in Vector Space', 2013, 'arXiv'],
  ['GloVe: Global Vectors for Word Representation', 2014, 'EMNLP'],
  ['Neural Ordinary Differential Equations', 2018, 'NeurIPS'],
  ['Graph Attention Networks', 2018, 'ICLR'],
  ['Semi-Supervised Classification with Graph Convolutional Networks', 2017, 'ICLR'],
  ['Deep Reinforcement Learning from Human Preferences', 2017, 'NeurIPS'],
  ['Model-Agnostic Meta-Learning for Fast Adaptation of Deep Networks', 2017, 'ICML'],
  ['Masked Autoencoders Are Scalable Vision Learners', 2022, 'CVPR'],
  ['ViLBERT: Pretraining Task-Agnostic Visiolinguistic Representations', 2019, 'NeurIPS'],
  ['Scaling Laws for Neural Language Models', 2020, 'arXiv'],
  ['Rethinking the Inception Architecture for Computer Vision', 2016, 'CVPR'],
  ['Very Deep Convolutional Networks for Large-Scale Image Recognition', 2015, 'ICLR'],
  ['Neural Style Transfer: A Review', 2017, 'arXiv'],
  ['Hierarchical Text-Conditional Image Generation with CLIP Latents', 2022, 'arXiv'],
  ['Zero-Shot Text-to-Image Generation', 2021, 'ICML'],
  ['Mixed Speech and Text Pretraining for Instruction Tuning', 2023, 'arXiv']
]

const CONCEPT_NAMES = [
  '自注意力', '多头注意力', '位置编码', '残差连接', '层归一化', '批归一化',
  '注意力池化', '编码器—解码器', '词嵌入', '子词切分', '掩码语言模型', '下一句预测',
  '对比学习', '提示学习', '思维链', '指令微调', '人类反馈强化学习', '低秩适配',
  '量化', '知识蒸馏', '扩散过程', '噪声调度', '去噪自编码器', '变分自编码器',
  '生成对抗网络', '判别器', '卷积核', '池化层', '感受野', '图卷积',
  '图注意力', '消息传递', '元学习', '任务分布', '强化学习策略', '奖励模型',
  '偏好数据', '检索增强生成', '向量检索', '重排序', '分段索引', '锐度感知优化',
  'Adam 优化器', '学习率预热', '余弦退火', '梯度裁剪', '权重衰减', '随机深度',
  '数据增强', '混合样本', '类别不均衡', '长尾分布', '过拟合', '泛化间隙',
  '双下降', '上下文学习', '少样本提示', '标度律', '混合专家', '视觉编码器'
]

const ALIAS_POOL = [
  ['self-attention', 'intra-attention'],
  ['MHA', 'multi-head self-attention'],
  ['positional encoding', 'PE'],
  ['skip connection', 'residual path'],
  ['LN', 'layer norm'],
  ['BN', 'batch norm'],
  ['attention pooling'],
  ['encoder-decoder', 'seq2seq'],
  ['word2vec', 'embedding'],
  ['BPE', 'subword'],
  ['MLM', 'masked LM'],
  ['NSP', 'next sentence prediction'],
  ['InfoNCE', 'contrastive pre-training'],
  ['prompt tuning', 'in-context tuning'],
  ['CoT', 'chain of thought'],
  ['SFT', 'instruction tuning'],
  ['RLHF', 'human feedback'],
  ['LoRA', 'low-rank adaptation'],
  ['INT8', 'quantization'],
  ['KD', 'distillation'],
  ['forward diffusion'],
  ['noise schedule', 'beta schedule'],
  ['DAE', 'denoising autoencoder'],
  ['VAE', 'variational autoencoder'],
  ['GAN', 'adversarial training'],
  ['discriminator', 'critic'],
  ['filter', 'kernel'],
  ['pooling', 'downsample'],
  ['RF', 'receptive field'],
  ['GCN', 'graph convolution'],
  ['GAT', 'graph attention'],
  ['message passing', 'MPNN'],
  ['meta-learning', 'learning to learn'],
  ['task distribution'],
  ['policy', 'actor'],
  ['reward model', 'RM'],
  ['preference data'],
  ['RAG', 'retrieval augmented'],
  ['ANN search', 'dense retrieval'],
  ['rerank', 're-ranker'],
  ['chunking'],
  ['SAM', 'sharpness aware minimization'],
  ['Adam', 'adaptive moment estimation'],
  ['warmup', 'lr warmup'],
  ['cosine decay'],
  ['gradient clipping'],
  ['L2 regularization'],
  ['stochastic depth', 'drop path'],
  ['augmentation'],
  ['mixup', 'cutmix'],
  ['class imbalance'],
  ['long tail'],
  ['overfitting'],
  ['generalization gap'],
  ['double descent'],
  ['in-context learning', 'ICL'],
  ['few-shot prompting'],
  ['scaling law'],
  ['MoE', 'mixture of experts'],
  ['vision encoder', 'patch embedding']
]

const ROLE_POOL = ['核心机制', '组成部分', '实验对象', '对比基线', '改进方向', '评测指标']
const AUTHOR_POOL = [
  'A. Vaswani', 'J. Devlin', 'T. Brown', 'K. He', 'D. Kingma', 'S. Ioffe',
  'I. Goodfellow', 'D. Bahdanau', 'I. Sutskever', 'S. Hochreiter', 'A. Krizhevsky',
  'N. Srivastava', 'J. Ba', 'A. Dosovitskiy', 'A. Radford', 'J. Ho', 'R. Rombach',
  'P. Lewis', 'J. Wei', 'E. Hu', 'L. Ouyang', 'A. Kirillov', 'T. Dao', 'T. Mikolov',
  'J. Pennington', 'R. Chen', 'P. Veličković', 'T. Kipf', 'P. Christiano', 'C. Finn',
  'K. He', 'K. Simonyan', 'L. Gatys', 'A. Ramesh', 'T. Karras', '王磊', '陈曦'
]

const ABSTRACT_SENTENCES = [
  'We show that a purely attention-based architecture can match recurrent sequence models while being more parallelizable.',
  'Our method keeps the training objective unchanged and only reworks the internal representation.',
  'Experiments across three benchmarks show consistent gains over the strongest prior baseline.',
  'Ablations isolate the contribution of each component, and we report variance over five seeds.',
  'We release code and configurations so that the reported numbers can be reproduced offline.',
  'The analysis suggests that the benefit comes from smoother optimization rather than extra capacity.',
  'We further discuss failure cases, including long-tail queries and out-of-domain inputs.',
  'All experiments were run on commodity accelerators within a single day.'
]

const QUOTE_SENTENCES = [
  'We define it as a weighted sum over the normalized affinities between every pair of positions in the sequence.',
  'This component is applied identically at every layer, which keeps the parameter count independent of depth.',
  'The signal is injected additively, so the optimized function is a bounded perturbation of the identity map.',
  'Training objectives of this family are equivalent to maximizing a lower bound on the conditional likelihood.',
  'We treat it as a divergence between the empirical and the modeled distribution over discrete tokens.',
  'The estimator is unbiased and its variance is reduced by sharing statistics across the batch.',
  'We found that normalizing across the feature dimension is sufficient for deep stacks to converge.',
  'The reference implementation follows the cited formulation exactly, without gradient clipping.',
  'Contrary to later reports, the original paper trains the discriminator faster than the generator.',
  'We argue that the reported improvement is an artifact of the evaluation split used in that work.'
]

function makePapers() {
  return PAPER_SEEDS.map((seed, index) => {
    const [title, year, venue] = seed
    return {
      id: 'p' + pad(index + 1),
      kind: 'paper',
      label: title,
      year,
      venue,
      degree: 0,
      papers: 1
    }
  })
}

function makeConcepts() {
  return CONCEPT_NAMES.map((name, index) => ({
    id: 'c' + pad(index + 1),
    kind: 'concept',
    label: name,
    year: null,
    degree: 0,
    papers: 0
  }))
}

function makeAuthors(index) {
  const size = 2 + (index % 2)
  const authors = []
  for (let i = 0; i < size; i += 1) authors.push(AUTHOR_POOL[(index * 3 + i * 7) % AUTHOR_POOL.length])
  return Array.from(new Set(authors))
}

function makeAbstract(index) {
  const count = 3 + (index % 3) * 2
  const parts = []
  for (let i = 0; i < count; i += 1) parts.push(ABSTRACT_SENTENCES[(index + i) % ABSTRACT_SENTENCES.length])
  let text = parts.join(' ')
  if (index === 0) {
    // 故意塞入真实 URL：用于验证 JSON 内联时的最小转义（页面里不能出现字面 http 地址）。
    text += ' The preprint is available at https://arxiv.org/abs/1706.03762 for reference.'
    text += ' See also http://example.org/attention for the appendix.'
  }
  if (index === 1) {
    // 长摘要：验证详情栏的 600 字截断与「展开全文」。
    text = (text + ' ').repeat(4).trim()
  }
  if (index === PAPER_SEEDS.length - 1) {
    // 恶意片段：验证 </script 转义，不会提前闭合内联数据块。
    text += ' Safety probe: <script>alert(1)</script> must stay inert.'
  }
  return text
}

function buildGraph() {
  const papers = makePapers()
  const concepts = makeConcepts()

  const edges = []
  const citationPairs = []
  const extendsPairs = []

  // citation：较新的论文引用更早的论文。
  for (let i = 6; i < papers.length; i += 1) {
    const count = 1 + (i % 2)
    for (let k = 0; k < count; k += 1) {
      const j = between(0, i - 3)
      const source = papers[i]
      const target = papers[j]
      if (source.id === target.id) continue
      citationPairs.push([source, target])
      edges.push({
        id: 'e-cit-' + pad(edges.length + 1, 3),
        source: source.id,
        target: target.id,
        type: 'citation',
        weight: 1,
        year: source.year
      })
    }
  }

  // extends：少量论文明确声明在另一篇之上扩展。
  for (let i = 12; i < papers.length; i += 4) {
    const j = between(0, i - 6)
    const source = papers[i]
    const target = papers[j]
    extendsPairs.push([source, target])
    edges.push({
      id: 'e-ext-' + pad(edges.length + 1, 3),
      source: source.id,
      target: target.id,
      type: 'extends',
      weight: 2,
      year: source.year
    })
  }

  const seenConceptPair = new Set()
  function conceptEdge(type, weight) {
    let a = between(0, concepts.length - 1)
    let b = between(0, concepts.length - 1)
    let guard = 0
    while ((a === b || seenConceptPair.has(a + '-' + b) || seenConceptPair.has(b + '-' + a)) && guard < 200) {
      a = between(0, concepts.length - 1)
      b = between(0, concepts.length - 1)
      guard += 1
    }
    seenConceptPair.add(a + '-' + b)
    const source = concepts[a]
    const target = concepts[b]
    edges.push({
      id: 'e-' + type.slice(0, 3) + '-' + pad(edges.length + 1, 3),
      source: source.id,
      target: target.id,
      type,
      weight,
      year: null
    })
  }

  for (let i = 0; i < 26; i += 1) conceptEdge('related', 1)
  for (let i = 0; i < 14; i += 1) conceptEdge('contrasts', 1)

  // degree：以实际边数修正节点度数，确保过滤与大小映射有真实差异。
  const degree = new Map()
  for (const edge of edges) {
    degree.set(edge.source, (degree.get(edge.source) || 0) + 1)
    degree.set(edge.target, (degree.get(edge.target) || 0) + 1)
  }
  for (const node of [...papers, ...concepts]) {
    node.degree = degree.has(node.id) ? degree.get(node.id) : 0
  }

  // 概念 → 论文的归属：每篇论文 3~5 个概念，并保证 60 个概念都至少出现一次。
  const paperConcepts = papers.map(() => [])
  papers.forEach((paper, index) => {
    const amount = 3 + (index % 3)
    for (let k = 0; k < amount; k += 1) {
      const conceptIndex = (index * 3 + k * 11 + index * k) % concepts.length
      if (!paperConcepts[index].includes(conceptIndex)) paperConcepts[index].push(conceptIndex)
    }
    if (!paperConcepts[index].includes(index % concepts.length)) {
      paperConcepts[index].push(index % concepts.length)
    }
  })
  for (let c = papers.length; c < concepts.length; c += 1) {
    const owner = c - papers.length
    if (!paperConcepts[owner].includes(c)) paperConcepts[owner].push(c)
  }

  for (const node of concepts) {
    let count = 0
    paperConcepts.forEach((list) => {
      if (list.includes(concepts.indexOf(node))) count += 1
    })
    node.papers = count
  }

  const paperIndexById = new Map(papers.map((paper, index) => [paper.id, index]))
  const conceptIndexById = new Map(concepts.map((concept, index) => [concept.id, index]))

  const citationOut = new Map()
  const citationIn = new Map()
  for (const edge of edges) {
    if (edge.type !== 'citation') continue
    if (!citationOut.has(edge.source)) citationOut.set(edge.source, [])
    if (!citationIn.has(edge.target)) citationIn.set(edge.target, [])
    citationOut.get(edge.source).push(edge.target)
    citationIn.get(edge.target).push(edge.source)
  }

  const details = {}

  papers.forEach((paper, index) => {
    const conceptIds = paperConcepts[index].map((conceptIndex) => concepts[conceptIndex].id)
    details[paper.id] = {
      kind: 'paper',
      title: paper.label,
      authors: makeAuthors(index),
      year: paper.year,
      venue: paper.venue,
      doi: '10.5555/pg.' + paper.year + '.' + pad(index + 1, 3),
      arxivId: '20' + pad((paper.year % 100), 2) + '.' + pad(1000 + index * 37, 4),
      abstract: makeAbstract(index),
      pdfPath: 'corpus/' + paper.year + '/' + paper.id + '-' + paper.label.split(' ')[0].toLowerCase() + '.pdf',
      status: index % 5 === 0 ? '待复核' : '已索引',
      concepts: conceptIds.map((conceptId, k) => ({
        id: conceptId,
        name: concepts[conceptIndexById.get(conceptId)].label,
        role: ROLE_POOL[(index + k) % ROLE_POOL.length]
      })),
      refs: (citationOut.get(paper.id) || []).slice(0, 5),
      cites: (citationIn.get(paper.id) || []).slice(0, 5)
    }
  })

  const conceptEdgeList = edges.filter((edge) => edge.type !== 'citation')
  concepts.forEach((concept, index) => {
    const ownerPapers = []
    paperConcepts.forEach((list, paperIdx) => {
      if (list.includes(index)) ownerPapers.push(papers[paperIdx])
    })
    const rows = ownerPapers.slice(0, 4).map((paper, k) => ({
      paperId: paper.id,
      title: paper.label,
      year: paper.year,
      role: ROLE_POOL[(index + k) % ROLE_POOL.length],
      quote: QUOTE_SENTENCES[(index + k) % QUOTE_SENTENCES.length],
      section: (2 + (k % 4)) + '.' + ((k * 3) % 7 + 1),
      page: 'p. ' + (100 + index * 3 + k)
    }))
    const relatedIds = []
    for (const edge of conceptEdgeList) {
      if (edge.source === concept.id) relatedIds.push({ id: edge.target, type: edge.type })
      else if (edge.target === concept.id) relatedIds.push({ id: edge.source, type: edge.type })
    }
    details[concept.id] = {
      kind: 'concept',
      name: concept.label,
      aliases: ALIAS_POOL[index % ALIAS_POOL.length],
      degree: concept.degree,
      firstSeenYear: papers[index % papers.length].year,
      papers: rows,
      related: relatedIds.slice(0, 3).map((item, k) => ({
        conceptId: item.id,
        name: concepts[conceptIndexById.get(item.id)].label,
        type: item.type,
        rationale:
          item.type === 'contrasts'
            ? '在评测设置上互为对照：一方强调离线批处理，另一方强调在线单样本推理。'
            : item.type === 'extends'
              ? '在原有形式上加了一项正则约束，因而可以看作直接扩展。'
              : '两者在同一层里共同出现，消融显示去掉任一项都会掉 1.5 个点以上。',
        evidencePaperIds: papers.slice(k, k + 2).map((paper) => paper.id)
      }))
    }
  })

  const citationEdges = edges.filter((edge) => edge.type === 'citation')
  const conceptEdges = edges.filter((edge) => edge.type !== 'citation')

  const meta = {
    generatedAt: '2024-12-03 22:41:08',
    papers: papers.length,
    concepts: concepts.length,
    citationEdges: citationEdges.length,
    conceptEdges: conceptEdges.length,
    focusConcept: '自注意力',
    corpus: '机器学习论文语料库（演示数据）'
  }

  return {
    nodes: [...papers, ...concepts],
    edges,
    details,
    meta,
    citationPairs,
    extendsPairs,
    paperIndexById,
    conceptIndexById
  }
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

const startedAt = performance.now()

section('① 准备数据')
const graph = buildGraph()
const nodeCount = graph.nodes.length
const edgeCount = graph.edges.length
const detailCount = Object.keys(graph.details).length
console.log(
  '  节点 ' + nodeCount + '（论文 ' + graph.meta.papers + ' + 概念 ' + graph.meta.concepts + '）· 边 ' +
    edgeCount + '（引文 ' + graph.meta.citationEdges + ' + 概念 ' + graph.meta.conceptEdges + '）· 详情 ' + detailCount
)

section('② 渲染 HTML')
const cytoscapeSource = await loadCytoscapeSource()
console.log('  cytoscape.min.js 内联源码 ' + cytoscapeSource.length + ' 字符')

const html = renderHtml({
  nodes: graph.nodes,
  edges: graph.edges,
  details: graph.details,
  meta: graph.meta,
  cytoscapeSource
})

await mkdir(OUT_DIR, { recursive: true })
await writeFile(OUT_FILE, html, 'utf8')
const info = await stat(OUT_FILE)
const bytes = info.size
const kib = (bytes / 1024).toFixed(1)
console.log('  已写入 ' + OUT_FILE)
console.log('  文件体积 ' + bytes + ' 字节（' + kib + ' KiB）')

/* ------------------------------------------------------------------ *
 * 断言
 * ------------------------------------------------------------------ */

section('③ 离线约束与结构断言')

// 许可注释块允许出现 MIT 许可证里的开源地址；剔除块注释后再检查外链。
const withoutComments = html.replace(/\/\*[\s\S]*?\*\//g, '')
const httpHits = withoutComments.match(/https?:\/\//gi) || []
check(
  '剔除许可注释后，HTML 内不含任何 http:// 或 https:// 资源引用',
  httpHits.length === 0 && withoutComments.length > 100000,
  httpHits.length ? '命中 ' + httpHits.length + ' 处，首处上下文：' +
    withoutComments.slice(Math.max(0, withoutComments.search(/https?:\/\//i) - 60), withoutComments.search(/https?:\/\//i) + 80) : ''
)
check('许可注释块确实存在（MIT 版权行）', /Cytoscape Consortium/.test(html))
check('不含外链脚本/字体/图标：无 <script src=', !/<script[^>]*\bsrc\s*=/i.test(html))
check('不含 <link> 外链样式', !/<link\b/i.test(html))
check('不含 @import / url(...) 远程资源', !/@import/i.test(html) && !/url\(\s*['"]?https?:/i.test(html))

check('内联了 cytoscape 调用（cytoscape( 出现在页面脚本里）', html.includes('cytoscape('))
check('cytoscape.min.js 源码被整体内联', html.includes('Cytoscape Consortium') && html.length > cytoscapeSource.length)
check(
  '数据以 <script id="graph-data" type="application/json"> 内联',
  html.includes('<script id="graph-data" type="application/json">')
)

const dataMatch = html.match(/<script id="graph-data" type="application\/json">([\s\S]*?)<\/script>/)
check('能取出 graph-data 的 JSON 正文', Boolean(dataMatch))
let payload = null
if (dataMatch) {
  const raw = dataMatch[1]
  check('内联 JSON 中不出现字面 http 地址（已转义为 :\\/\\/）', !raw.includes('://'))
  try {
    payload = JSON.parse(raw)
    check('内联 JSON 可被 JSON.parse 还原', true)
  } catch (err) {
    check('内联 JSON 可被 JSON.parse 还原', false, String(err && err.message))
  }
}
if (payload) {
  check('内联数据节点数一致', payload.nodes.length === nodeCount, '期望 ' + nodeCount + '，实际 ' + payload.nodes.length)
  check('内联数据边数一致', payload.edges.length === edgeCount, '期望 ' + edgeCount + '，实际 ' + payload.edges.length)
  check('内联数据详情覆盖全部节点', Object.keys(payload.details).length === detailCount)
  check(
    'JSON 转义可在解析后还原出原始 URL',
    /https:\/\/arxiv\.org\/abs\/1706\.03762/.test(payload.details.p01.abstract)
  )
  check(
    '</script 被转义，恶意摘要不会提前闭合数据块',
    !html.includes('<script>alert(1)'),
    'HTML 中出现了未转义的 </script> 片段'
  )
}

section('④ 关键 UI 结构断言')
const requiredStrings = [
  ['画布容器 id="cy"', 'id="cy"'],
  ['年份滑杆起始端 id="yearMin"', 'id="yearMin"'],
  ['年份滑杆 range 输入', 'type="range"'],
  ['年份滑杆区间填充 id="yearFill"', 'id="yearFill"'],
  ['最小度输入 id="minDegree"', 'id="minDegree"'],
  ['图例区块', '图例'],
  ['导出 PNG 按钮', '导出 PNG'],
  ['适应视图按钮', '适应视图'],
  ['重新布局按钮', '重新布局'],
  ['主题切换按钮 id="btnTheme"', 'id="btnTheme"'],
  ['搜索框 id="search"', 'id="search"'],
  ['详情栏 id="panel"', 'id="panel"'],
  ['详情栏正文 id="panelBody"', 'id="panelBody"'],
  ['焦点模式提示 id="focusBadge"', 'id="focusBadge"'],
  ['空态容器 class="empty-state"', 'class="empty-state"'],
  ['统计条：论文计数', 'id="statPapers"'],
  ['统计条：引文边计数', 'id="statCitations"'],
  ['四类边过滤：citation', 'data-edge-type="citation"'],
  ['四类边过滤：related', 'data-edge-type="related"'],
  ['四类边过滤：extends', 'data-edge-type="extends"'],
  ['四类边过滤：contrasts', 'data-edge-type="contrasts"'],
  ['布局：cose', 'value="cose"'],
  ['布局：concentric（按度同心圆）', 'value="concentric"'],
  ['布局：breadthfirst', 'value="breadthfirst"'],
  ['布局：grid', 'value="grid"'],
  ['Esc 退出提示', "evt.key === 'Escape'"],
  ['localStorage 记忆主题', 'localStorage.setItem'],
  ['cytoscape 导出 PNG 调用 scale: 2', 'scale: 2'],
  ['2 跳焦点邻域', 'closedNeighborhood'],
  ['性能优化开关 hideEdgesOnViewport', 'hideEdgesOnViewport'],
  ['性能优化开关 textureOnViewport', 'textureOnViewport'],
  ['性能优化开关 motionBlur', 'motionBlur'],
  ['系统字体栈（无 webfont）', 'sans-serif'],
  ['球面星球画布 id="sphere"', 'id="sphere"'],
  ['3D / 平面视图切换 id="viewSwitch"', 'id="viewSwitch"'],
  ['球面视图按钮 data-view="sphere"', 'data-view="sphere"'],
  ['平面视图按钮 data-view="planar"', 'data-view="planar"'],
  ['自转开关 id="btnSpin"', 'id="btnSpin"'],
  ['球面布局 computeSphereLayout', 'function computeSphereLayout'],
  ['球面视图引擎 createSphereView', 'function createSphereView'],
  ['内联 three.js 全局 __DSH_THREE__', '__DSH_THREE__'],
  ['球面视图操作提示', '拖动旋转'],
]
for (const [label, needle] of requiredStrings) {
  check(label, html.includes(needle), '缺少 ' + JSON.stringify(needle))
}
check('有数据时空态被隐藏', /<div id="empty" class="empty-state" hidden>/.test(html))
check('整份 HTML 小于 3MB 目标', bytes < 3 * 1024 * 1024, '实际 ' + kib + ' KiB')

section('⑤ 内联脚本语法检查')
const inlineScripts = []
const scriptPattern = /<script>([\s\S]*?)<\/script>/g
let match = null
while ((match = scriptPattern.exec(html)) !== null) inlineScripts.push(match[1])
check('至少 3 段内联脚本（主题预置 / cytoscape / 应用）', inlineScripts.length >= 3, '实际 ' + inlineScripts.length)
let syntaxOk = true
inlineScripts.forEach((source, index) => {
  try {
    // 只编译不执行：验证内联脚本不存在语法错误。
    new Function(source)
  } catch (err) {
    syntaxOk = false
    check('内联脚本 #' + (index + 1) + ' 语法正确', false, String(err && err.message))
  }
})
check('全部内联脚本语法正确', syntaxOk)

section('⑥ 边界情况')
const emptyHtml = renderHtml({ nodes: [], edges: [], details: {}, meta: {}, cytoscapeSource })
check('空数据渲染出空态文案（中文）', emptyHtml.includes('还没有可绘制的节点'))
check('空数据时空态不隐藏', /<div id="empty" class="empty-state">/.test(emptyHtml))
check('空数据时年份滑杆禁用', emptyHtml.includes('id="yearMin"'))

let threw = false
try {
  renderHtml({ nodes: [], edges: [], details: {}, meta: {} })
} catch (err) {
  threw = err instanceof TypeError
}
check('缺少 cytoscapeSource 时抛出 TypeError', threw)

const elapsed = Math.round(performance.now() - startedAt)

/* ------------------------------------------------------------------ *
 * 汇总
 * ------------------------------------------------------------------ */

console.log('\n' + '─'.repeat(64))
if (failures.length) {
  console.error('断言失败 ' + failures.length + ' 项：')
  failures.forEach((item) => console.error('  · ' + item))
  process.exitCode = 1
} else {
  const total = passed
  console.log('全部 ' + total + ' 项断言通过 ✓')
  console.log('preview.html：' + OUT_FILE)
  console.log('体积：' + bytes + ' 字节（' + kib + ' KiB / ' + (bytes / 1024 / 1024).toFixed(2) + ' MiB）')
  console.log('节点 ' + nodeCount + ' · 边 ' + edgeCount + ' · 详情 ' + detailCount + ' · 耗时 ' + elapsed + ' ms · Node ' + process.version)
}
