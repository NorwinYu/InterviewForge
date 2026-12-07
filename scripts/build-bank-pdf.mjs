#!/usr/bin/env node
/**
 * 把题库整理成一份按「岗位优先级 → 难度 → 得分」重排、可直接打印的 PDF。
 *
 * 原始题库（qa.jsonl）只读；本脚本不改它，只生成一个复习视图：
 *   1. P0 必答 / P1 加分 / P2 按岗补 三卷
 *   2. 卷内按难度升序、同难度按我的得分升序（先练答得差的）
 *   3. 每题：题干 / 难度 / 评分 / 我的作答 / 答题要点 / 参考答案
 *
 * 渲染用本机 Chrome（headless），中文与分页都由浏览器负责，不依赖额外字体包。
 *
 *   node --import tsx scripts/build-bank-pdf.mjs --data ~/Desktop/ifg-bank/qa.jsonl \
 *     --corpus ~/Desktop/ifg-bank/corpus.mjs --out ~/Desktop/ifg-bank/bank.pdf
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const expand = (p) => p.replace(/^~(?=\/)/, os.homedir())
const dataPath = expand(arg('data', path.join(os.homedir(), 'Desktop', 'ifg-bank', 'qa.jsonl')))
const corpusPath = expand(arg('corpus', path.join(os.homedir(), 'Desktop', 'ifg-bank', 'corpus.mjs')))
const outPath = expand(arg('out', path.join(os.homedir(), 'Desktop', 'ifg-bank', 'bank.pdf')))
const htmlPath = outPath.replace(/\.pdf$/, '.html')

if (!fs.existsSync(dataPath)) throw new Error(`data not found: ${dataPath}`)
const { TIER_MAP } = await import(`file://${corpusPath}`)

const rows = fs
  .readFileSync(dataPath, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))

/** 引擎存话题时会截断括号，比较时统一归一化。 */
const norm = (t) => String(t ?? '').split(/[（(：:]/)[0].trim()
const tierOf = new Map()
for (const [tier, topics] of Object.entries(TIER_MAP)) for (const t of topics) tierOf.set(norm(t), tier)

// 同一话题内按题干去重，保留得分最低的那次（复习优先看答得差的）。
const byTopic = new Map()
for (const r of rows) {
  const key = norm(r.topic)
  if (!byTopic.has(key)) byTopic.set(key, new Map())
  const bucket = byTopic.get(key)
  const qk = String(r.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const prev = bucket.get(qk)
  if (!prev || (r.score ?? 100) < (prev.score ?? 100)) bucket.set(qk, r)
}

const tierOrder = Object.keys(TIER_MAP)
const sections = tierOrder.map((tier) => {
  const topics = []
  for (const [topicKey, bucket] of byTopic) {
    if (tierOf.get(topicKey) !== tier) continue
    const items = [...bucket.values()].sort(
      (a, b) => (a.difficulty ?? 4) - (b.difficulty ?? 4) || (a.score ?? 0) - (b.score ?? 0),
    )
    const scores = items.map((i) => i.score).filter((n) => typeof n === 'number' && n > 0)
    topics.push({
      name: items[0]?.topic ?? topicKey,
      items,
      count: items.length,
      avg: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    })
  }
  topics.sort((a, b) => b.count - a.count)
  return { tier, topics, total: topics.reduce((n, t) => n + t.count, 0) }
})

/** 模拟面试里一次作答包含「基础回答 + 针对要点逐条补充」，复习时只需要基础段；补充部分与『答题要点』重复。 */
const baseAnswer = (text) => {
  const t = String(text ?? '')
  const cut = t.indexOf('针对这道题')
  const base = cut > 0 ? t.slice(0, cut) : t
  return base.replace(/——具体我会这样做：[^\n]*/g, '').trim()
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}
const refText = (ref) => {
  if (!ref) return ''
  if (typeof ref === 'string') return ref
  if (typeof ref === 'object') return String(ref.text ?? ref.answer ?? Object.values(ref).find((v) => typeof v === 'string') ?? '')
  return String(ref)
}

const totalQuestions = sections.reduce((n, s) => n + s.total, 0)
const generatedAt = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })

const toc = sections
  .map(
    (s) =>
      `<li><span class="toc-tier">${esc(s.tier)}</span><span class="toc-count">${s.total} 题</span>
       <ul>${s.topics.map((t) => `<li><a href="#t-${esc(t.name).replace(/[^\p{L}\p{N}]+/gu, '-')}">${esc(t.name)}</a><span class="toc-count">${t.count}</span></li>`).join('')}</ul></li>`,
  )
  .join('')

const body = sections
  .map(
    (s) => `
  <section class="tier">
    <h1 class="tier-title">${esc(s.tier)}</h1>
    <p class="tier-meta">${s.topics.length} 个话题 · ${s.total} 题</p>
    ${s.topics
      .map(
        (t) => `
    <section class="topic" id="t-${esc(t.name).replace(/[^\p{L}\p{N}]+/gu, '-')}">
      <h2>${esc(t.name)}<span class="topic-meta">${t.count} 题${t.avg ? ` · 平均 ${t.avg} 分` : ''}</span></h2>
      ${t.items
        .map(
          (q, i) => `
      <article class="card">
        <div class="q">
          <span class="idx">${i + 1}</span>
          <span class="qtext">${esc(q.question)}</span>
        </div>
        <div class="tags">
          <span class="tag d">难度 ${q.difficulty ?? '—'}</span>
          <span class="tag s">评分 ${q.score ?? '—'}</span>
          <span class="tag c">覆盖 ${typeof q.coverage === 'number' ? q.coverage.toFixed(2) : '—'}</span>
        </div>
        <div class="block mine"><b>我的作答</b><p>${esc(clip(baseAnswer(q.answer), 260))}</p></div>
        <div class="block points"><b>答题要点（评分依据）</b><ul>${(q.keyPoints ?? []).map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>
        <div class="block ref"><b>参考答案</b><p>${esc(clip(refText(q.referenceAnswer), 520))}</p></div>
      </article>`,
        )
        .join('')}
    </section>`,
      )
      .join('')}
  </section>`,
  )
  .join('')

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>AI Agent 八股题库</title>
<style>
  @page { size: A4; margin: 13mm 13mm 16mm; }
  @page :first { margin: 0; }
  * { box-sizing: border-box; }
  body { font-family: "PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;
         color: #1a1a1a; font-size: 9.4pt; line-height: 1.5; margin: 0; }
  .cover { height: 297mm; padding: 46mm 22mm; background: #0f172a; color: #f8fafc; page-break-after: always; }
  .cover h1 { font-size: 30pt; margin: 0 0 6mm; letter-spacing: 1px; }
  .cover .sub { font-size: 12pt; color: #94a3b8; margin-bottom: 18mm; }
  .cover .stats { display: grid; grid-template-columns: repeat(3,1fr); gap: 6mm; margin-bottom: 16mm; }
  .cover .stat { border: 1px solid #334155; border-radius: 3mm; padding: 5mm; }
  .cover .stat b { display: block; font-size: 20pt; color: #38bdf8; }
  .cover .stat span { font-size: 9pt; color: #94a3b8; }
  .cover .note { font-size: 9pt; color: #cbd5e1; border-top: 1px solid #334155; padding-top: 6mm; }
  .howto { page-break-after: always; padding-top: 4mm; }
  .howto h2 { font-size: 15pt; margin: 0 0 5mm; }
  .howto ol { padding-left: 6mm; }
  .howto li { margin-bottom: 3mm; }
  .toc { page-break-after: always; }
  .toc h2 { font-size: 15pt; margin: 0 0 5mm; }
  .toc ul { list-style: none; padding: 0; margin: 0; }
  .toc > ul > li { margin-bottom: 5mm; }
  .toc .toc-tier { font-weight: 700; font-size: 12pt; }
  .toc ul ul { padding-left: 6mm; margin-top: 2mm; }
  .toc ul ul li { font-size: 9.5pt; color: #334155; display: flex; justify-content: space-between; }
  .toc-count { color: #94a3b8; font-size: 9pt; margin-left: 4mm; }
  .tier { page-break-before: always; }
  .tier-title { font-size: 22pt; margin: 0 0 2mm; padding-bottom: 3mm; border-bottom: 2px solid #0f172a; }
  .tier-meta { color: #64748b; margin: 0 0 8mm; font-size: 9.5pt; }
  .topic { margin-bottom: 8mm; }
  .topic h2 { font-size: 12.5pt; margin: 8mm 0 4mm; padding-left: 3mm; border-left: 3px solid #38bdf8; page-break-after: avoid; }
  .topic-meta { font-size: 9pt; color: #94a3b8; font-weight: 400; margin-left: 4mm; }
  .card { border: 1px solid #e2e8f0; border-radius: 2mm; padding: 3mm 3.5mm; margin-bottom: 3mm; }
  p, li { orphans: 3; widows: 3; }
  .q { display: flex; gap: 2.5mm; font-weight: 500; font-size: 9.6pt; }
  .qtext { font-weight: 500; }
  .idx { flex: 0 0 auto; color: #38bdf8; }
  .tags { margin: 2mm 0 3mm 7mm; }
  .tag { display: inline-block; font-size: 8.4pt; padding: 0.6mm 2.2mm; border-radius: 1.4mm; margin-right: 2mm; }
  .tag.d { background: #eef2ff; color: #3730a3; }
  .tag.s { background: #ecfdf5; color: #065f46; }
  .tag.c { background: #f1f5f9; color: #475569; }
  .block { margin: 2mm 0 0 6mm; }
  .block b { font-size: 9pt; color: #475569; display: block; margin-bottom: 1mm; }
  .block p { margin: 0; }
  .block ul { margin: 0; padding-left: 5mm; }
  .block li { margin-bottom: 1mm; }
  .block.mine { color: #334155; }
  .block.ref { background: #f8fafc; border-left: 2px solid #cbd5e1; padding: 2mm 3mm; }
</style></head>
<body>
  <div class="cover">
    <h1>AI Agent 八股题库</h1>
    <div class="sub">按岗位优先级重排 · 复习版</div>
    <div class="stats">
      <div class="stat"><b>${totalQuestions}</b><span>道题（去重后）</span></div>
      <div class="stat"><b>${sections.reduce((n, s) => n + s.topics.length, 0)}</b><span>个话题 · 三卷</span></div>
      <div class="stat"><b>100%</b><span>JD 条目覆盖</span></div>
    </div>
    <div class="note">
      排序规则：先按岗位优先级分卷（${esc(tierOrder.join(' / '))}），卷内按难度升序，同难度按本轮模拟面试得分升序——先练答得差的。<br>
      每题包含：题干 · 难度 · 评分 · 我的作答 · 答题要点（评分依据）· 参考答案。<br>
      数据来源：${generatedAt} 完成的模拟面试记录（题库为本地生成，未入库）。
    </div>
  </div>
  <div class="howto">
    <h2>怎么用这份题库</h2>
    <ol>
      <li><b>先过 P0，按难度递增</b>。开头几题是难度最低的，适合热身；同难度里分数低的排在前面，那是你上一轮答得最差的地方。</li>
      <li><b>先自己答，再看要点</b>。「答题要点」就是评分依据——面试官按这些点给分，覆盖到就有分，讲不清就是没答到。</li>
      <li><b>参考答案用来对齐表达</b>：它把要点组织成了有结构的回答，重点看它的「先讲机制 → 再给取舍 → 最后给验证」的骨架。</li>
      <li><b>P1 用来拉开差距</b>，P2 按目标岗位补（如果岗位写的是平台/Infra，就重点看推理性能与弹性容量）。</li>
      <li>分数低于 60 的题值得重答一遍；分数高但覆盖度低的题，说明你讲多了但没打到点上。</li>
    </ol>
  </div>
  <div class="toc">
    <h2>目录</h2>
    <ul>${toc}</ul>
  </div>
  ${body}
</body></html>`

fs.writeFileSync(htmlPath, html)
console.log(`HTML: ${htmlPath} (${(html.length / 1024 / 1024).toFixed(2)} MB)`)

const { chromium } = await import('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
await page.goto(`file://${htmlPath}`, { waitUntil: 'load' })
await page.emulateMedia({ media: 'print' })
await page.pdf({
  path: outPath,
  format: 'A4',
  printBackground: true,
  preferCSSPageSize: true,
  displayHeaderFooter: true,
  headerTemplate: '<div style="width:100%;font-size:7pt;color:#94a3b8;padding:0 13mm;text-align:right;">AI Agent 八股题库 · 复习版</div>',
  footerTemplate: '<div style="width:100%;font-size:7pt;color:#94a3b8;padding:0 13mm;text-align:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
})
await browser.close()
console.log(`PDF: ${outPath} (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`)
