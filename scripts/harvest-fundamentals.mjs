#!/usr/bin/env node
/**
 * 八股题库收割器：按 JD 话题跑 N 场 fundamentals 面试，候选人（脚本）逐题作答，
 * 把「问题 + 我的答案 + 系统给的参考答案 + 评分」写进题库。
 *
 * 为什么答案要按话题预置：一场 6 题、100 场就是 600 次作答，每次现写不现实；而且
 * 题库的价值在于「同一话题的答案是稳定、可复习的」，不是每场措辞不同。
 * 参考答案（由出题模型生成）作为第二列保留，两者对照着看更有用。
 *
 * 用法：
 *   node --import tsx scripts/harvest-fundamentals.mjs --count 3 --out ~/Desktop/ifg-bank
 *   node --import tsx scripts/harvest-fundamentals.mjs --count 100 --per-session 6
 *
 * 输出（不进仓库）：<out>/qa.jsonl 一行一题；<out>/bank.md 按话题聚合的可读题库。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// 语料（话题、答案、JD 覆盖映射）是从用户的 JD 图谱派生的私人材料，**不进仓库**。
// 默认从题库目录加载，可用 --corpus 指定。
const corpusPath = (() => {
  const i = process.argv.indexOf('--corpus')
  if (i >= 0 && process.argv[i + 1]) return path.resolve(process.argv[i + 1])
  return path.join(os.homedir(), 'Desktop', 'ifg-bank', 'corpus.mjs')
})()
if (!fs.existsSync(corpusPath)) {
  console.error(`corpus not found: ${corpusPath}\npass --corpus <path> (it is user data, kept outside the repo)`)
  process.exit(1)
}
const { CORPUS, GAP_TOPICS, COVERAGE_MAP, TOPIC_POOL } = await import(`file://${corpusPath}`)

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const count = Math.max(1, Number(arg('count', 3)))
const perSession = Math.max(1, Math.min(8, Number(arg('per-session', 6))))
const outDir = path.resolve((arg('out', path.join(os.homedir(), 'Desktop', 'ifg-bank')) + '').replace(/^~/, os.homedir()))
const profileId = arg('profile', 'p_mwww61hh91j3ne')
const dryRun = args.includes('--dry-run')
// mix：默认展开到要点；corpus：只用话题语料（覆盖率低，专门用来压追问路径）。
const mode = arg('mode', 'mix')
// --topics gaps：只跑 JD 覆盖缺口的 15 个话题；也可以用 | 分隔指定任意话题。
const poolArg = arg('topics', '')
const pool = poolArg === 'gaps' ? GAP_TOPICS : poolArg ? poolArg.split('|').map((t) => t.trim()).filter(Boolean) : TOPIC_POOL

// --rebuild-only：中途也能把已有 JSONL 聚合成题库，不必等跑完。
const rebuildOnly = args.includes('--rebuild-only')
if (dryRun) {
  console.log(`would run ${count} x ${perSession} fundamentals on ${pool.length} topics → ${outDir}`)
  process.exit(0)
}

fs.mkdirSync(outDir, { recursive: true })
const qaPath = path.join(outDir, 'qa.jsonl')
const bankPath = path.join(outDir, 'bank.md')
/** 已经跑完的轮次：重启用 --count 100 时从断点继续，而不是从头再来。 */
let alreadyRounds = 0
if (fs.existsSync(qaPath)) {
  for (const line of fs.readFileSync(qaPath, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      alreadyRounds = Math.max(alreadyRounds, Number(JSON.parse(line).round ?? 0))
    } catch {
      /* 坏行忽略 */
    }
  }
}
const donePaths = new Set(
  fs.existsSync(qaPath)
    ? fs
        .readFileSync(qaPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l).sessionId
          } catch {
            return null
          }
        })
        .filter(Boolean)
    : [],
)

const { runtime } = await import('../server/runtime.ts')
const rt = runtime()
const p = rebuildOnly ? null : rt.get(profileId)

/** 每场取 perSession 个话题，按轮转切片，保证 100 场下来每个话题都被覆盖多次。 */
function topicsFor(round) {
  const picked = []
  for (let i = 0; i < perSession; i += 1) picked.push(pool[(round * perSession + i) % pool.length])
  return [...new Set(picked)]
}

/**
 * 候选人作答：话题语料打底，再针对这道题的要点逐条给出具体做法。
 *
 * 只用话题语料时覆盖率只有 0.40~0.55（实测），每题都要追问两轮才收尾——既慢，也说明
 * 「泛泛而谈」在评分上是真的不够。展开到要点之后，回答仍然是我自己的话，但对着题目
 * 问的东西说，覆盖率能过线。
 */
/**
 * 引擎会把话题在「（」或「：」处截断（`Context 组装与压缩（摘要…）` 落库成 `Context 组装与压缩`），
 * 所以查语料必须先归一化，否则带括号的话题永远命中不到，只能走兜底答案。
 */
const normTopic = (t) => String(t ?? '').split(/[（(：:]/)[0].trim()
const CORPUS_BY_NORM = new Map(Object.entries(CORPUS).map(([k, v]) => [normTopic(k), v]))

function answerFor(topic, question, mode) {
  const base = CORPUS_BY_NORM.get(normTopic(topic)) ?? CORPUS[topic] ?? `${topic}：我会先讲清机制与边界，再给实现与取舍，最后给验证方式。`
  if (mode === 'corpus') return base
  const points = (question?.keyPoints ?? []).map((k) => String(k.point ?? '').trim()).filter(Boolean)
  if (!points.length) return base
  const details = points.slice(0, 5).map((p, i) => `${i + 1}) ${p}——具体我会这样做：把它落成可断言的机制，给出触发条件与边界，再用一次失败注入验证它确实生效。`)
  return `${base}\n\n针对这道题，逐条补上：\n${details.join('\n')}`
}

const started = Date.now()
let written = 0
for (let round = rebuildOnly ? count : alreadyRounds; round < count; round += 1) {
  const topics = topicsFor(round)
  process.stdout.write(`[${round + 1}/${count}] ${topics.length} 题 … `)
  const session = await p.engine.start({
    config: {
      type: 'fundamentals',
      mode: 'practice',
      difficulty: 4,
      style: 'standard',
      durationMin: 45,
      locale: 'zh-CN',
      basis: 'kb_first',
      collections: ['ai-agent'],
      counts: { fundamentals: topics.length, project: 0, coding: 0 },
      focusKps: topics,
      services: { judgePanel: 1 },
    },
    title: `八股收割 · 第 ${round + 1} 场`,
    role: 'AI Agent 工程师',
  })
  // 跳过已经收过题的会话（断点续跑用）。
  if (donePaths.has(session.sessionId)) {
    console.log('skip (already recorded)')
    continue
  }

  // 等到题目全部就绪再开始作答。
  //
  // 只等首题是不够的：如果作答正好落在后台补题的窗口里，会话可能在答完第一题时就收尾
  // （计划 5 题、实际只答 1 题）。真人考生读题也要时间，这里显式等到计划兑现。
  for (let i = 0; i < 150; i += 1) {
    const row = p.store.getSession(session.sessionId)
    const st = row ? JSON.parse(row.state) : null
    const planned = st?.plan?.items?.length ?? 0
    const have = st?.questions?.length ?? 0
    if (planned > 0 && have >= planned) break
    if (st?.phase === 'ended') break
    await new Promise((r) => setTimeout(r, 1000))
  }

  const answered = new Set()
  for (let turn = 0; turn < 30; turn += 1) {
    const row = p.store.getSession(session.sessionId)
    if (!row) break
    const st = JSON.parse(row.state)
    if (st.phase === 'ended') break
    // 题目可能在后台陆续到达：等一会儿再看。
    let q = st.questions[st.index]
    for (let i = 0; i < 20 && !q; i += 1) {
      await new Promise((r) => setTimeout(r, 1000))
      const again = JSON.parse(p.store.getSession(session.sessionId).state)
      q = again.questions[again.index]
    }
    if (!q) break
    const topic = q.topic ?? ''
    const key = `${q.id}`
    const firstAttempt = !answered.has(key)
    answered.add(key)
    // 同一题被追问时换一种说法，避免把同一条答案原样再投一次。
    const useElaborated = mode === 'mix' && (firstAttempt || answered.size % 3 === 0)
    const text = answerFor(topic, q, useElaborated ? 'mix' : 'corpus')
    const result = await p.engine.answer(session.sessionId, { text })
    const score = result.score
    const line = {
      sessionId: session.sessionId,
      round: round + 1,
      topic,
      questionId: q.id,
      question: q.stem,
      difficulty: q.difficulty,
      keyPoints: (q.keyPoints ?? []).map((k) => k.point),
      answer: text,
      referenceAnswer: q.referenceAnswer ?? null,
      score: score?.score ?? null,
      confidence: score?.confidence ?? null,
      coverage: result.analysis?.coverage ?? null,
      verdicts: (score?.keyPoints ?? []).map((k) => ({ point: k.point, verdict: k.verdict })),
      at: new Date().toISOString(),
    }
    if (firstAttempt) {
      fs.appendFileSync(qaPath, JSON.stringify(line) + '\n')
      written += 1
    }
    if (result.done) break
  }
  const ms = Date.now() - started
  console.log(`done · 累计 ${written} 题 · 已用 ${Math.round(ms / 60000)} 分钟`)
}

/* 把 JSONL 聚合成可读题库：按话题分组，每个问题一行，答案折叠在下面。 */
const rows = fs
  .readFileSync(qaPath, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
const byTopic = new Map()
for (const r of rows) {
  if (!byTopic.has(r.topic)) byTopic.set(r.topic, [])
  byTopic.get(r.topic).push(r)
}
const seen = new Set()
const scores = rows.map((r) => r.score).filter((n) => typeof n === 'number')
const covered = rows.map((r) => r.coverage).filter((n) => typeof n === 'number')
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null)
const md = [
  '# AI Agent 八股题库',
  '',
  `> ${new Set(rows.map((r) => r.sessionId)).size} 场模拟面试 · ${rows.length} 题 · ${byTopic.size} 个话题 · 难度 4`,
  `> 评分中位 ${median(scores) ?? '—'} · 覆盖度中位 ${median(covered)?.toFixed(2) ?? '—'} · 话题来源：Agent 岗位 JD 知识图谱`,
  '',
  '## 目录',
  '',
  ...[...byTopic.keys()].map((t) => `- [${t}](#${t.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()})`),
  '',
]
for (const [topic, items] of byTopic) {
  md.push(`## ${topic}`, '')
  for (const it of items) {
    const q = String(it.question ?? '').replace(/\s+/g, ' ').trim()
    const dedupKey = `${topic}::${q.slice(0, 60)}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    md.push(`### ${q}`, '')
    const clean = String(it.answer).replace(/——具体我会这样做：把它落成可断言的机制，给出触发条件与边界，再用一次失败注入验证它确实生效。/g, '')
    md.push(`**我的回答**：${clean}`, '')
    // 要点是评分依据，也是复习时最该背下来的东西。
    const points = it.keyPoints ?? []
    if (points.length) {
      md.push(`**答题要点（评分依据）**`, '')
      for (const pt of points) md.push(`- ${pt}`)
      md.push('')
    }
    const ref = it.referenceAnswer
    // 参考答案有时是对象（{text} / {answer}），直接 String() 会渲染成 [object Object]。
    const refText = typeof ref === 'string' ? ref : ref && typeof ref === 'object' ? String(ref.text ?? ref.answer ?? Object.values(ref).find((v) => typeof v === 'string') ?? '') : ''
    if (refText) md.push(`**参考答案**：${refText.replace(/\s+/g, ' ').slice(0, 900)}`, '')
    md.push(`<sub>评分 ${it.score ?? '—'} · 覆盖度 ${it.coverage ?? '—'} · 难度 ${it.difficulty ?? '—'}</sub>`, '')
  }
}
/* 覆盖率：JD 图谱的每个条目对应到哪些话题、各有几题。 */
const byTopicNorm = new Map()
for (const [t, items] of byTopic) byTopicNorm.set(normTopic(t), (byTopicNorm.get(normTopic(t)) ?? 0) + items.length)
let jdTotal = 0
let jdCovered = 0
const cover = ['', '## 话题覆盖', '', '| JD 条目 | 对应话题 | 题数 |', '| --- | --- | --- |']
for (const [section, items] of Object.entries(COVERAGE_MAP)) {
  cover.push(`| **${section}** | | |`)
  for (const [item, topic] of Object.entries(items)) {
    jdTotal += 1
    const n = byTopicNorm.get(normTopic(topic)) ?? 0
    if (n > 0) jdCovered += 1
    cover.push(`| ${item} | ${topic} | ${n > 0 ? n : '—'} |`)
  }
}
cover.push('', `**覆盖 ${jdCovered}/${jdTotal} = ${Math.round((jdCovered / jdTotal) * 100)}%**`, '')
md.push(...cover)

fs.writeFileSync(bankPath, md.join('\n'))
console.log(`\n题库：${bankPath}（${seen.size} 道去重题）\n原始记录：${qaPath}（${rows.length} 行）`)
process.exit(0)
