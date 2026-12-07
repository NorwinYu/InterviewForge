#!/usr/bin/env node
/**
 * 精简版：一个话题一页的速查卡。
 *
 * 不是把 474 题压短，而是重新选：每个话题保留最能代表它的 2~3 道题（用评分要点做集合覆盖，
 * 选最少的题覆盖最多的要点），要点跨题合并去重，最后给一句可以直接说出口的答法。
 *
 * 原始记录只读。
 *
 *   node --import tsx scripts/build-bank-cheatsheet.mjs --data ~/Desktop/ifg-bank/qa.jsonl \
 *     --corpus ~/Desktop/ifg-bank/corpus.mjs --out ~/Desktop/ifg-bank/cheatsheet.pdf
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
const outPath = expand(arg('out', path.join(os.homedir(), 'Desktop', 'ifg-bank', 'cheatsheet.pdf')))
const htmlPath = outPath.replace(/\.pdf$/, '.html')

const { TIER_MAP } = await import(`file://${corpusPath}`)
const rows = fs.readFileSync(dataPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

const norm = (t) => String(t ?? '').split(/[（(：:]/)[0].trim()
const normText = (t) =>
  String(t ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, '')
const tierOf = new Map()
for (const [tier, topics] of Object.entries(TIER_MAP)) for (const t of topics) tierOf.set(norm(t), tier)

const byTopic = new Map()
for (const r of rows) {
  const k = norm(r.topic)
  if (!byTopic.has(k)) byTopic.set(k, [])
  byTopic.get(k).push(r)
}

/**
 * 选代表题：用评分要点做集合覆盖——每次都挑「能覆盖最多尚未覆盖要点」的那道。
 * 这样同一话题下的近重复题自然被去掉，留下的是互补的。
 */
function pickRepresentatives(items, limit = 3) {
  const pointKey = (p) => normText(p).slice(0, 40)
  const seenQ = new Set()
  const pool = []
  for (const it of items) {
    const qk = normText(it.question).slice(0, 80)
    if (seenQ.has(qk)) continue
    seenQ.add(qk)
    pool.push(it)
  }
  const covered = new Set()
  const chosen = []
  const pointsOf = (it) => (it.keyPoints ?? []).map(pointKey).filter(Boolean)
  while (chosen.length < limit && pool.length) {
    let best = null
    let bestGain = -1
    for (const it of pool) {
      const gain = pointsOf(it).filter((p) => !covered.has(p)).length
      if (gain > bestGain) {
        bestGain = gain
        best = it
      }
    }
    if (!best || bestGain <= 0) break
    chosen.push(best)
    for (const p of pointsOf(best)) covered.add(p)
    pool.splice(pool.indexOf(best), 1)
  }
  // 要点都没覆盖满时，补一道分最高的，保证话题不至于只剩半页。
  if (!chosen.length) chosen.push(...items.slice(0, 1))
  return chosen
}

/** 要点合并去重，按「被几道题提到」排序——重复出现的才是这个岗位反复考的点。 */
function mergePoints(items, limit = 9) {
  const map = new Map()
  for (const it of items) {
    for (const p of it.keyPoints ?? []) {
      const raw = String(p ?? '').replace(/\s+/g, ' ').trim()
      if (raw.length < 8) continue
      const k = normText(raw).slice(0, 50)
      if (!map.has(k)) map.set(k, { text: raw, hits: 0 })
      map.get(k).hits += 1
    }
  }
  return [...map.values()].sort((a, b) => b.hits - a.hits || b.text.length - a.text.length).slice(0, limit)
}

/** 要点只留前一个分句：速查卡上要的是「想起这句话」，不是完整论述。 */
function gist(point) {
  const t = String(point ?? '').replace(/\s+/g, ' ').trim()
  const cut = t.split(/[；。]/)[0]
  return clipAt(cut, 95)
}

/** 一句可以直接说出口的话：取最高分那题参考答案的第一句。 */
function oneLiner(items) {
  const best = [...items].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0]
  const ref = best?.referenceAnswer
  const text = typeof ref === 'string' ? ref : ref && typeof ref === 'object' ? String(ref.text ?? ref.answer ?? '') : ''
  const cleaned = text
    .replace(/^[（(]?\s*(一|二|三|四|五|六|七|八|九|十|1|2|3|4|5)[、.．)）]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const sentences = cleaned.split(/[。；]/).map((x) => x.trim()).filter((x) => x.length >= 18)
  const first = sentences[0] ?? cleaned
  return clipAt(first, 110)
}

/** 在标点处截断，避免出现「inval…」这种半截词。 */
function clipAt(text, limit) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= limit) return t
  const head = t.slice(0, limit)
  const at = Math.max(head.lastIndexOf('、'), head.lastIndexOf('，'), head.lastIndexOf('；'), head.lastIndexOf('）'), head.lastIndexOf('。'))
  const cut = at > limit * 0.55 ? head.slice(0, at) : head
  return `${cut.replace(/[、，；]$/, '')}…`
}

/** 问题只留「提示语」：截到第一个句末标点，避免出现半截话。 */
function cue(question) {
  const t = String(question ?? '').replace(/\s+/g, ' ').trim()
  const m = t.match(/^.{20,}?[。？！]/)
  const head = m ? m[0] : t.slice(0, 90)
  return clipAt(head, 110)
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const tierOrder = Object.keys(TIER_MAP)
const sections = tierOrder.map((tier) => {
  const topics = []
  for (const [k, items] of byTopic) {
    if (tierOf.get(k) !== tier) continue
    const scores = items.map((i) => i.score).filter((n) => typeof n === 'number' && n > 0)
    topics.push({
      name: items[0]?.topic ?? k,
      count: items.length,
      avg: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
      picks: pickRepresentatives(items, tier === 'P0 必须能讲透' ? 3 : 2),
      points: mergePoints(items, 9),
      line: oneLiner(items),
    })
  }
  topics.sort((a, b) => (a.avg ?? 0) - (b.avg ?? 0))
  return { tier, topics }
})

const totalTopics = sections.reduce((n, s) => n + s.topics.length, 0)
const totalPicks = sections.reduce((n, s) => n + s.topics.reduce((m, t) => m + t.picks.length, 0), 0)

const pages = sections
  .map(
    (s) => `
  <section class="tier">
    <h1>${esc(s.tier)}<span class="tier-n">${s.topics.length} 个话题</span></h1>
    ${s.topics
      .map(
        (t) => `
    <article class="sheet">
      <header>
        <h2>${esc(t.name)}</h2>
        <div class="meta">${t.count} 题里选出 ${t.picks.length} 道 · 平均 ${t.avg ?? '—'} 分</div>
      </header>
      <div class="one"><b>一句话答法</b>${esc(t.line || '（这题参考答案缺失，以要点为准）')}</div>
      <div class="qs">
        <b>核心问题（凭这几句回忆场景）</b>
        <ol>${t.picks.map((q) => `<li>${esc(cue(q.question))}</li>`).join('')}</ol>
      </div>
      <div class="ps">
        <b>必背要点</b>
        <ul>${t.points.map((p) => `<li>${esc(gist(p.text))}</li>`).join('')}</ul>
      </div>
    </article>`,
      )
      .join('')}
  </section>`,
  )
  .join('')

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AI Agent 八股速查</title>
<style>
  @page { size: A4; margin: 12mm 12mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: "PingFang SC","Hiragino Sans GB",system-ui,sans-serif; color: #111827; font-size: 8.8pt; line-height: 1.45; margin: 0; }
  .cover { height: 273mm; padding: 40mm 16mm; background: #0f172a; color: #f8fafc; page-break-after: always; }
  .cover h1 { font-size: 26pt; margin: 0 0 4mm; }
  .cover .sub { color: #94a3b8; font-size: 11pt; margin-bottom: 14mm; }
  .cover .grid { display: grid; grid-template-columns: repeat(3,1fr); gap: 5mm; margin-bottom: 12mm; }
  .cover .cell { border: 1px solid #334155; border-radius: 2.5mm; padding: 4mm; }
  .cover .cell b { display: block; font-size: 18pt; color: #38bdf8; }
  .cover .cell span { font-size: 8.5pt; color: #94a3b8; }
  .cover .note { font-size: 8.5pt; color: #cbd5e1; border-top: 1px solid #334155; padding-top: 5mm; }
  .tier { page-break-before: always; }
  .tier h1 { font-size: 18pt; margin: 0 0 5mm; padding-bottom: 2.5mm; border-bottom: 2px solid #0f172a; }
  .tier-n { font-size: 9pt; color: #64748b; font-weight: 400; margin-left: 4mm; }
  .sheet { border: 1px solid #e2e8f0; border-radius: 2mm; padding: 3.5mm 4mm; margin-bottom: 3.5mm; page-break-inside: avoid; }
  .sheet header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px dashed #e2e8f0; padding-bottom: 1.5mm; margin-bottom: 2mm; }
  .sheet h2 { font-size: 11pt; margin: 0; }
  .meta { font-size: 7.6pt; color: #94a3b8; }
  .one { background: #f0f9ff; border-left: 2px solid #38bdf8; padding: 1.8mm 2.5mm; margin-bottom: 2mm; }
  .one b, .qs b, .ps b { display: block; font-size: 7.8pt; color: #475569; margin-bottom: 1mm; }
  .one b { display: inline; margin-right: 2mm; }
  .qs ol, .ps ul { margin: 0; padding-left: 4.5mm; }
  .qs li { margin-bottom: 1mm; }
  .ps li { margin-bottom: 0.6mm; color: #1f2937; }
  .ps { margin-top: 1.5mm; }
  p, li { orphans: 2; widows: 2; }
</style></head><body>
  <div class="cover">
    <h1>AI Agent 八股速查</h1>
    <div class="sub">一个话题一页 · 只留最该会的</div>
    <div class="grid">
      <div class="cell"><b>${totalTopics}</b><span>个话题</span></div>
      <div class="cell"><b>${totalPicks}</b><span>道核心题</span></div>
      <div class="cell"><b>${sections.reduce((n, s) => n + s.topics.reduce((m, t) => m + t.points.length, 0), 0)}</b><span>条必背要点</span></div>
    </div>
    <div class="note">
      从 474 道题里选出来的：每个话题用「评分要点覆盖」挑最少的互补题，要点跨题合并去重，
      被多道题反复提到的那几条排在前面——那才是这个岗位真正常考的点。<br>
      用法：面试前 10 分钟翻 P0 卷；每题先自己说一遍，卡住就看要点，不要背整段答案。
    </div>
  </div>
  ${pages}
</body></html>`

fs.writeFileSync(htmlPath, html)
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
  headerTemplate: '<div style="width:100%;font-size:6.5pt;color:#94a3b8;padding:0 12mm;text-align:right;">AI Agent 八股速查</div>',
  footerTemplate: '<div style="width:100%;font-size:6.5pt;color:#94a3b8;padding:0 12mm;text-align:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
})
await browser.close()

const raw = fs.readFileSync(outPath)
const pages_ = raw.filter((b, i) => raw.slice(i, i).length) && null
console.log(`PDF: ${outPath} · ${(raw.length / 1024 / 1024).toFixed(1)} MB · ${totalTopics} 话题 / ${totalPicks} 题`)
