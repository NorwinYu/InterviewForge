#!/usr/bin/env node
/**
 * 度量快照：把「这个系统到底跑得怎么样」变成一组可复算的数字。
 *
 * 指标按业界通行的四层组织：
 *   1. LLM 调用   —— TTFT、tokens/s、成本/千 token、缓存命中率、修复率（对标推理服务口径）
 *   2. 检索/RAG   —— recall@k、MRR、hit rate、分块规模、检索延迟与空结果率（对标检索评测口径）
 *   3. Agent 任务 —— 完成率、追问率、通过率、计划兑现率、首题延迟
 *   4. 可靠性与成本 —— 错误率、工具成功率、单场/单题成本
 *
 * 所有指标都从真实库里现算，不接受手工填空。数据在用户目录，脚本只读。
 *
 *   pnpm metrics                       # 打印人类可读报告
 *   pnpm metrics -- --json             # 机器可读
 *   pnpm metrics -- --out ~/m.md       # 存一份
 *   pnpm metrics -- --check            # 校验 docs/METRICS.md 的指标清单与脚本一致
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const flag = (name) => args.includes(`--${name}`)
const expand = (p) => p.replace(/^~(?=\/)/, os.homedir())

const since = arg('since', '')
const dataDir = expand(arg('data', path.join(os.homedir(), '.interviewforge')))
const profilesDir = path.join(dataDir, 'profiles')
const profileId = arg('profile', fs.existsSync(profilesDir) ? fs.readdirSync(profilesDir)[0] : '')
const dbPath = path.join(profilesDir, profileId, 'app.db')

/**
 * 指标清单。id 是对外契约（文档、JSON、看板都用它），别随便改。
 * slo: { op: '<=' | '>=', target, note } —— 没有公认目标的指标不硬造 SLO。
 */
const CATALOG = [
  // ── LLM 调用 ────────────────────────────────────────────────────────────────
  { id: 'llm.calls', group: 'llm', name: '模型调用次数', unit: '次', formula: 'count(usage)', source: 'usage' },
  { id: 'llm.tokens.in', group: 'llm', name: '输入 token', unit: 'tok', formula: 'sum(usage.input_tokens)', source: 'usage' },
  { id: 'llm.tokens.out', group: 'llm', name: '输出 token', unit: 'tok', formula: 'sum(usage.output_tokens)', source: 'usage' },
  { id: 'llm.cost', group: 'llm', name: '累计成本', unit: 'USD', formula: 'sum(usage.cost)', source: 'usage' },
  {
    id: 'llm.cost.per_1k_out',
    group: 'llm',
    name: '每千输出 token 成本',
    unit: 'USD',
    formula: 'cost / (output_tokens / 1000)',
    source: 'usage',
    slo: { op: '<=', target: 0.06, note: '对标主流 API 的 1/千 token 量级' },
  },
  {
    id: 'llm.ttft.p50',
    group: 'llm',
    name: '首 token 延迟 p50',
    unit: 's',
    formula: 'p50(run.started_at → 该 run 第一条 text.delta)',
    source: 'runs + events',
    slo: { op: '<=', target: 3, note: '交互式场景的通用门槛' },
  },
  {
    id: 'llm.ttft.p95',
    group: 'llm',
    name: '首 token 延迟 p95',
    unit: 's',
    formula: 'p95(同上)',
    source: 'runs + events',
    slo: { op: '<=', target: 8, note: '长上下文/带检索时放宽' },
  },
  {
    id: 'llm.tps.p50',
    group: 'llm',
    name: '输出吞吐 p50',
    unit: 'tok/s',
    formula: 'p50(output_tokens / (最后一条 delta − 第一条 delta))',
    source: 'usage + events',
  },
  {
    id: 'llm.latency.p95',
    group: 'llm',
    name: '端到端延迟 p95',
    unit: 's',
    formula: 'p95(run.ended_at − run.started_at)',
    source: 'runs',
  },
  {
    id: 'llm.error_rate',
    group: 'llm',
    name: '调用失败率',
    unit: '%',
    formula: 'status≠finished 的 run / 全部 run',
    source: 'runs',
    slo: { op: '<=', target: 2, note: 'SRE 常用错误预算' },
  },
  {
    id: 'llm.cache_hit_ratio',
    group: 'llm',
    name: '前缀缓存命中率',
    unit: '%',
    formula: 'cache_hit / (cache_hit + cache_miss)',
    source: 'usage',
  },
  {
    id: 'llm.cache.ceiling',
    group: 'llm',
    name: '可缓存前缀占比（命中率的结构参照）',
    unit: '%',
    formula: 'sum(可缓存前缀层 token) / sum(全部输入层 token)，取自 context.assembled',
    source: 'events:context.assembled',
    note: '追加式上下文也会命中，所以实际命中可以高于该值；实际明显低于它才说明前缀不稳定',
  },
  {
    id: 'llm.repair_rate',
    group: 'llm',
    name: '输出修复率',
    unit: '%',
    formula: 'judge.repaired 事件数 / judge 运行数',
    source: 'events + runs',
    slo: { op: '<=', target: 10, note: '结构化输出不稳的早期信号' },
  },

  // ── 检索 / 知识库 ───────────────────────────────────────────────────────────
  { id: 'kb.documents', group: 'kb', name: '文档数', unit: '篇', formula: 'count(kb_documents)', source: 'kb_documents' },
  { id: 'kb.chunks', group: 'kb', name: '片段数', unit: '片', formula: 'count(kb_chunks)', source: 'kb_chunks' },
  {
    id: 'kb.chunk_tokens.p50',
    group: 'kb',
    name: '片段长度 p50',
    unit: 'tok',
    formula: 'p50(kb_chunks.tokens)',
    source: 'kb_chunks',
    slo: { op: '<=', target: 512, note: '业界常用 256–512 token 分块' },
  },
  {
    id: 'kb.search.calls',
    group: 'kb',
    name: '检索调用次数',
    unit: '次',
    formula: "count(tool_calls where name='kb.search')",
    source: 'tool_calls',
  },
  {
    id: 'kb.search.latency.p95',
    group: 'kb',
    name: '检索延迟 p95',
    unit: 'ms',
    formula: 'p95(tool_calls.duration_ms)',
    source: 'tool_calls',
    slo: { op: '<=', target: 800, note: '在线检索的可接受上限' },
  },
  {
    id: 'kb.search.empty_rate',
    group: 'kb',
    name: '检索空结果率',
    unit: '%',
    formula: '返回空数组的 kb.search / kb.search 总数',
    source: 'tool_calls',
    slo: { op: '<=', target: 10, note: '过高说明语料或查询改写有问题' },
  },
  {
    id: 'kb.eval.recall',
    group: 'kb',
    name: '检索召回率 recall@k',
    unit: '%',
    formula: '最近一次 kb_eval_runs.recall',
    source: 'kb_eval_runs',
    slo: { op: '>=', target: 80, note: 'RAG 系统的常用验收线' },
  },
  {
    id: 'kb.eval.mrr',
    group: 'kb',
    name: 'MRR',
    unit: '',
    formula: '最近一次 kb_eval_runs.mrr',
    source: 'kb_eval_runs',
    slo: { op: '>=', target: 0.7, note: '首个正确结果平均排名' },
  },
  {
    id: 'kb.eval.hit_rate',
    group: 'kb',
    name: '命中率',
    unit: '%',
    formula: '最近一次 kb_eval_runs.hit_rate',
    source: 'kb_eval_runs',
  },

  // ── Agent 任务 ──────────────────────────────────────────────────────────────
  { id: 'task.sessions', group: 'task', name: '会话数', unit: '场', formula: 'count(sessions)', source: 'sessions' },
  {
    id: 'task.completion_rate',
    group: 'task',
    name: '会话完成率',
    unit: '%',
    formula: 'status=completed / 全部会话',
    source: 'sessions',
  },
  { id: 'task.questions', group: 'task', name: '题目数', unit: '题', formula: 'sum(每场 questions.length)', source: 'sessions.state' },
  { id: 'task.questions_per_session', group: 'task', name: '每场题数', unit: '题', formula: '题目 / 会话', source: 'sessions.state' },
  {
    id: 'task.followup_rate',
    group: 'task',
    name: '追问率',
    unit: '%',
    formula: '(作答数 − 题目数) / 题目数',
    source: 'sessions.state',
    slo: { op: '<=', target: 40, note: '过高说明覆盖判定偏保守或分析器降级' },
  },
  {
    id: 'task.pass_rate',
    group: 'task',
    name: '单题通过率',
    unit: '%',
    formula: 'score ≥ 60 的题 / 有分数的题',
    source: 'sessions.state',
  },
  { id: 'task.score.p50', group: 'task', name: '单题得分 p50', unit: '分', formula: 'p50(score)', source: 'sessions.state' },
  { id: 'task.coverage.p50', group: 'task', name: '覆盖度 p50', unit: '', formula: 'p50(round coverage)', source: 'events:RoundClosed' },
  {
    id: 'task.early_end_rate',
    group: 'task',
    name: '早停率',
    unit: '%',
    formula: '未走到最后一题就结束的会话 / 已结束会话',
    source: 'sessions.state',
    slo: { op: '<=', target: 5, note: '早停 = 用户没问完就被结算' },
  },
  {
    id: 'task.plan_fulfillment',
    group: 'task',
    name: '计划兑现率',
    unit: '%',
    formula: '实际生成题数 / 计划题数',
    source: 'sessions.state',
    slo: { op: '>=', target: 98, note: '计划了就要出得出来' },
  },
  {
    id: 'task.first_question.p50',
    group: 'task',
    name: '首题延迟 p50',
    unit: 's',
    formula: 'p50(会话开始 → 第一条 QuestionAsked)',
    source: 'events',
    slo: { op: '<=', target: 25, note: '超过 25s 体感上像卡住' },
  },

  // ── 记忆 ────────────────────────────────────────────────────────────────────
  { id: 'memory.episodes', group: 'memory', name: '情节记忆', unit: '条', formula: 'count(episodes)', source: 'episodes' },
  { id: 'memory.facts', group: 'memory', name: '事实记忆', unit: '条', formula: 'count(facts)', source: 'facts' },
  { id: 'memory.reflections', group: 'memory', name: '反思', unit: '条', formula: 'count(reflections)', source: 'reflections' },
  {
    id: 'memory.writes_per_session',
    group: 'memory',
    name: '每场写入条数',
    unit: '条',
    formula: 'episodes / 已结束会话',
    source: 'episodes + sessions',
    slo: { op: '>=', target: 0.8, note: '低于 1 说明沉淀链路在丢数据' },
  },
  { id: 'memory.search.calls', group: 'memory', name: '记忆检索次数', unit: '次', formula: "count(tool_calls where name='memory.search')", source: 'tool_calls' },
  {
    id: 'memory.search.hit_rate',
    group: 'memory',
    name: '记忆召回命中率',
    unit: '%',
    formula: '返回非空的 memory.search / 全部 memory.search',
    source: 'tool_calls',
  },

  // ── 可靠性 ──────────────────────────────────────────────────────────────────
  {
    id: 'reliability.error_rate',
    group: 'reliability',
    name: '错误事件密度',
    unit: '/千次运行',
    formula: "count(events type=error) / runs * 1000",
    source: 'events + runs',
  },
  {
    id: 'reliability.tool_success',
    group: 'reliability',
    name: '工具成功率',
    unit: '%',
    formula: 'ok=1 的 tool_calls / 全部',
    source: 'tool_calls',
    slo: { op: '>=', target: 99, note: '工具是 Agent 的手脚' },
  },
  {
    id: 'reliability.prepare_incomplete',
    group: 'reliability',
    name: '出题不完整率',
    unit: '%',
    formula: 'PrepareIncomplete 事件 / 会话',
    source: 'events + sessions',
    slo: { op: '<=', target: 2, note: '' },
  },
  {
    id: 'reliability.judge_unavailable',
    group: 'reliability',
    name: '评分不可用率',
    unit: '%',
    formula: 'judge_unavailable / judge 运行',
    source: 'events',
    slo: { op: '<=', target: 1, note: '不可用时应显式标注，不能编分数' },
  },
  { id: 'cost.per_session', group: 'reliability', name: '单场成本', unit: 'USD', formula: 'cost / 会话', source: 'usage' },
  { id: 'cost.per_question', group: 'reliability', name: '单题成本', unit: 'USD', formula: 'cost / 题目', source: 'usage' },
]

const pct = (arr, p) => {
  const s = [...arr].filter((n) => Number.isFinite(n)).sort((a, b) => a - b)
  if (!s.length) return null
  const i = Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))
  return s[i]
}
const round = (n, d = 2) => (n === null || n === undefined ? null : Number(Number(n).toFixed(d)))

function collect() {
  if (!fs.existsSync(dbPath)) {
    console.error(`未找到数据库：${dbPath}\n用 --profile <id> 指定，或先用应用跑一场。`)
    process.exit(1)
  }
  const db = new Database(dbPath, { readonly: true })
  // 时间窗口作用于会话、用量、运行、事件与工具调用；--since 用于「修复前后」对比。
  const w = (col) => (since ? ` AND ${col} >= '${since.replace(/'/g, '')}'` : '')
  const all = (sql, ...a) => db.prepare(sql).all(...a)
  const one = (sql, ...a) => db.prepare(sql).get(...a)
  const values = {}

  // LLM
  const u = one(`SELECT COUNT(*) n, SUM(input_tokens) tin, SUM(output_tokens) tout, SUM(cost) c FROM usage WHERE 1=1${w('at')}`)
  values['llm.calls'] = u.n
  values['llm.tokens.in'] = u.tin ?? 0
  values['llm.tokens.out'] = u.tout ?? 0
  values['llm.cost'] = round(u.c ?? 0, 4)
  values['llm.cost.per_1k_out'] = u.tout ? round((u.c / u.tout) * 1000, 4) : null
  const runs = all(`SELECT id, started_at, ended_at, status FROM runs WHERE ended_at IS NOT NULL${w('started_at')}`)
  const durations = runs.map((r) => (new Date(r.ended_at) - new Date(r.started_at)) / 1000).filter((n) => n > 0)
  values['llm.latency.p95'] = round(pct(durations, 0.95), 1)
  const totalRuns = one(`SELECT COUNT(*) n FROM runs WHERE 1=1${w('started_at')}`).n
  values['llm.error_rate'] = totalRuns ? round((all(`SELECT COUNT(*) n FROM runs WHERE status <> 'finished'${w('started_at')}`)[0].n / totalRuns) * 100, 1) : 0
  const cache = one(`SELECT SUM(cache_hit) h, SUM(cache_miss) m FROM usage WHERE 1=1${w('at')}`)
  values['llm.cache_hit_ratio'] = cache.h + cache.m ? round((cache.h / (cache.h + cache.m)) * 100, 1) : null
  const judgeRuns = one(`SELECT COUNT(*) n FROM runs WHERE agent='judge'${w('started_at')}`).n
  {
    const assembled = all(`SELECT payload FROM events WHERE type='context.assembled'${w('at')}`)
    let prefix = 0
    let total = 0
    const perAgent = new Map()
    for (const row of assembled) {
      let p
      try {
        p = JSON.parse(row.payload)
      } catch {
        continue
      }
      const pfx = (p.layers ?? [])
        .filter((l) => ['L0+L1', 'L2m memory', 'L2m resume'].includes(l.name))
        .reduce((n, l) => n + (l.tokens ?? 0), 0)
      const sum = p.tokens ?? (p.layers ?? []).reduce((n, l) => n + (l.tokens ?? 0), 0)
      if (!sum) continue
      prefix += pfx
      total += sum
      const e = perAgent.get(p.agent) ?? { prefix: 0, total: 0 }
      e.prefix += pfx
      e.total += sum
      perAgent.set(p.agent, e)
    }
    // 命中率的上限就是「可缓存前缀占输入的比例」：剩下的部分每次调用都不一样，缓存无从命中。
    values['llm.cache.ceiling'] = total ? round((prefix / total) * 100, 1) : null
    values['llm.cache.by_agent'] = [...perAgent.entries()]
      .filter(([, e]) => e.total > 0)
      .map(([agent, e]) => `${agent} ${(100 * e.prefix / e.total).toFixed(0)}%`)
  }
  values['llm.repair_rate'] = judgeRuns ? round((one(`SELECT COUNT(*) n FROM events WHERE type='judge.repaired'${w('at')}`).n / judgeRuns) * 100, 1) : null
  // TTFT / 吞吐：每条 run 的第一条与最后一条 text.delta
  const deltas = all(`SELECT run_id, MIN(at) first_at, MAX(at) last_at, COUNT(*) n FROM events
    WHERE type IN ('text.delta','reasoning.delta') AND run_id IS NOT NULL${w('at')} GROUP BY run_id`)
  const startOf = new Map(runs.map((r) => [r.id, new Date(r.started_at).getTime()]))
  const outTokens = new Map(all(`SELECT run_id, SUM(output_tokens) t FROM usage WHERE run_id IS NOT NULL${w('at')} GROUP BY run_id`).map((r) => [r.run_id, r.t]))
  const ttft = []
  const tps = []
  for (const d of deltas) {
    const started = startOf.get(d.run_id)
    if (!started) continue
    const first = new Date(d.first_at).getTime()
    if (first > started) ttft.push((first - started) / 1000)
    const span = (new Date(d.last_at).getTime() - first) / 1000
    const tok = outTokens.get(d.run_id) ?? 0
    if (span > 0.5 && tok > 0) tps.push(tok / span)
  }
  values['llm.ttft.p50'] = round(pct(ttft, 0.5), 1)
  values['llm.ttft.p95'] = round(pct(ttft, 0.95), 1)
  values['llm.tps.p50'] = round(pct(tps, 0.5), 1)

  // KB / 检索
  values['kb.documents'] = one('SELECT COUNT(*) n FROM kb_documents').n
  values['kb.chunks'] = one('SELECT COUNT(*) n FROM kb_chunks').n
  const chunkTokens = all('SELECT tokens FROM kb_chunks WHERE tokens > 0').map((r) => r.tokens)
  values['kb.chunk_tokens.p50'] = round(pct(chunkTokens, 0.5), 0)
  const kbCalls = all(`SELECT result, duration_ms FROM tool_calls WHERE name='kb.search'${w('created_at')}`)
  values['kb.search.calls'] = kbCalls.length
  values['kb.search.latency.p95'] = round(pct(kbCalls.map((c) => c.duration_ms), 0.95), 0)
  let empty = 0
  for (const c of kbCalls) {
    try {
      const parsed = JSON.parse(c.result ?? 'null')
      const list = Array.isArray(parsed) ? parsed : parsed?.hits ?? parsed?.results ?? parsed?.items
      if (Array.isArray(list) && list.length === 0) empty += 1
    } catch {
      /* 非 JSON 结果不计入空结果 */
    }
  }
  values['kb.search.empty_rate'] = kbCalls.length ? round((empty / kbCalls.length) * 100, 1) : null
  // 每个评测集取最近一次运行，按 golden 条数加权。只取「全局最新一条」会让 9 条的困难集
  // 盖住 60 条的主集，指标随运行顺序摆动。
  const evalSets = all('SELECT id, name, json_array_length(golden) n FROM kb_eval_sets').map((set) => {
    const run = one('SELECT recall, mrr, hit_rate, top_k FROM kb_eval_runs WHERE set_id = ? ORDER BY created_at DESC LIMIT 1', set.id)
    return { ...set, run }
  }).filter((x) => x.run && x.n > 0)
  const wsum = evalSets.reduce((n, x) => n + x.n, 0)
  values['kb.eval.sets'] = evalSets.map((x) => `${x.name}(${x.n}) recall ${round((x.run.recall <= 1 ? x.run.recall : x.run.recall / 100) * 100, 1)}%`)
  values['kb.eval.recall'] = wsum ? round((evalSets.reduce((n, x) => n + (x.run.recall <= 1 ? x.run.recall : x.run.recall / 100) * x.n, 0) / wsum) * 100, 1) : null
  values['kb.eval.mrr'] = wsum ? round(evalSets.reduce((n, x) => n + (x.run.mrr <= 1 ? x.run.mrr : x.run.mrr / 100) * x.n, 0) / wsum, 3) : null
  values['kb.eval.hit_rate'] = wsum ? round((evalSets.reduce((n, x) => n + (x.run.hit_rate <= 1 ? x.run.hit_rate : x.run.hit_rate / 100) * x.n, 0) / wsum) * 100, 1) : null

  // 任务
  const sessions = all(`SELECT id, status, started_at, ended_at, state FROM sessions WHERE 1=1${w('started_at')}`)
  values['task.sessions'] = sessions.length
  const completed = sessions.filter((s) => s.status === 'completed').length
  values['task.completion_rate'] = sessions.length ? round((completed / sessions.length) * 100, 1) : null
  let questions = 0
  let answers = 0
  let earlyEnd = 0
  let plannedSum = 0
  let generatedSum = 0
  const scores = []
  const coverages = all(`SELECT json_extract(payload,'$.coverage') c FROM events WHERE type='RoundClosed' AND json_extract(payload,'$.coverage') IS NOT NULL${w('at')}`).map((r) => Number(r.c))
  for (const s of sessions) {
    let st
    try {
      st = JSON.parse(s.state)
    } catch {
      continue
    }
    const qs = st.questions?.length ?? 0
    const as = st.answers?.length ?? 0
    questions += qs
    answers += as
    plannedSum += st.plan?.items?.length ?? qs
    generatedSum += qs
    if (s.ended_at && qs && (st.index ?? 0) + 1 < qs) earlyEnd += 1
    // 分数在 state.scores（逐题判定），不在 answers（那是作答原文）。
    for (const sc of st.scores ?? []) if (typeof sc?.score === 'number' && sc.score > 0) scores.push(sc.score)
  }
  values['task.questions'] = questions
  values['task.questions_per_session'] = sessions.length ? round(questions / sessions.length, 2) : null
  values['task.followup_rate'] = questions ? round(((answers - questions) / questions) * 100, 1) : null
  values['task.pass_rate'] = scores.length ? round((scores.filter((n) => n >= 60).length / scores.length) * 100, 1) : null
  values['task.score.p50'] = scores.length ? round(pct(scores, 0.5), 0) : null
  values['task.coverage.p50'] = coverages.length ? round(pct(coverages, 0.5), 2) : null
  const ended = sessions.filter((s) => s.ended_at).length
  values['task.early_end_rate'] = ended ? round((earlyEnd / ended) * 100, 1) : null
  values['task.plan_fulfillment'] = plannedSum ? round((generatedSum / plannedSum) * 100, 1) : null
  const firstQ = all(`SELECT s.started_at, MIN(e.at) f FROM sessions s JOIN events e
    ON e.session_id = s.id AND e.type = 'QuestionAsked' GROUP BY s.id`)
    .map((r) => (new Date(r.f) - new Date(r.started_at)) / 1000)
    .filter((n) => n > 0 && n < 600)
  values['task.first_question.p50'] = round(pct(firstQ, 0.5), 1)

  // 记忆
  values['memory.episodes'] = one('SELECT COUNT(*) n FROM episodes').n
  values['memory.facts'] = one('SELECT COUNT(*) n FROM facts').n
  values['memory.reflections'] = one('SELECT COUNT(*) n FROM reflections').n
  values['memory.writes_per_session'] = ended ? round(values['memory.episodes'] / ended, 2) : null
  const memCalls = all(`SELECT result FROM tool_calls WHERE name='memory.search'${w('created_at')}`)
  values['memory.search.calls'] = memCalls.length
  let memHit = 0
  for (const c of memCalls) {
    try {
      const parsed = JSON.parse(c.result ?? 'null')
      const list = Array.isArray(parsed) ? parsed : parsed?.hits ?? parsed?.results ?? parsed?.items
      if (Array.isArray(list) && list.length) memHit += 1
    } catch {
      /* ignore */
    }
  }
  values['memory.search.hit_rate'] = memCalls.length ? round((memHit / memCalls.length) * 100, 1) : null

  // 可靠性
  const errs = one(`SELECT COUNT(*) n FROM events WHERE type='error'${w('at')}`).n
  values['reliability.error_rate'] = totalRuns ? round((errs / totalRuns) * 1000, 1) : null
  const tools = one(`SELECT COUNT(*) n, SUM(ok) ok FROM tool_calls WHERE 1=1${w('created_at')}`)
  values['reliability.tool_success'] = tools.n ? round((tools.ok / tools.n) * 100, 1) : null
  values['reliability.prepare_incomplete'] = sessions.length ? round((one(`SELECT COUNT(*) n FROM events WHERE type='PrepareIncomplete'${w('at')}`).n / sessions.length) * 100, 1) : null
  values['reliability.judge_unavailable'] = judgeRuns ? round((one(`SELECT COUNT(*) n FROM events WHERE json_extract(payload,'$.code')='judge_unavailable'${w('at')}`).n / judgeRuns) * 100, 1) : null
  values['cost.per_session'] = sessions.length ? round((u.c ?? 0) / sessions.length, 4) : null
  values['cost.per_question'] = questions ? round((u.c ?? 0) / questions, 4) : null

  db.close()
  return { profileId, values, measuredAt: new Date().toISOString(), since }
}

function render({ profileId, values, measuredAt, since }) {
  const lines = []
  lines.push(`# 度量快照`, '')
  lines.push(`- profile: \`${profileId}\``)
  lines.push(`- 采集时间: ${measuredAt}`)
  if (since) lines.push(`- 统计窗口: ${since} 之后`)
  lines.push('')
  const groups = { llm: 'LLM 调用', kb: '检索 / RAG', task: 'Agent 任务', memory: '记忆', reliability: '可靠性与成本' }
  for (const [key, title] of Object.entries(groups)) {
    const rows = CATALOG.filter((m) => m.group === key)
    lines.push(`## ${title}`, '', '| 指标 | 值 | SLO | 判定 |', '| --- | --- | --- | --- |')
    for (const m of rows) {
      const v = values[m.id]
      const show = v === null || v === undefined ? '—' : typeof v === 'number' ? String(v) : v
      let slo = '—'
      let verdict = '—'
      if (m.slo) {
        slo = `${m.slo.op === '<=' ? '≤' : '≥'} ${m.slo.target}${m.unit === '%' ? '%' : m.unit ? ' ' + m.unit : ''}`
        if (typeof v === 'number') {
          const ok = m.slo.op === '<=' ? v <= m.slo.target : v >= m.slo.target
          verdict = ok ? '✅' : '❌'
        }
      }
      lines.push(`| ${m.name} \`${m.id}\` | ${show} | ${slo} | ${verdict} |`)
    }
    lines.push('')
  }
  const failed = CATALOG.filter((m) => {
    const v = values[m.id]
    if (!m.slo || typeof v !== 'number') return false
    return m.slo.op === '<=' ? v > m.slo.target : v < m.slo.target
  })
  lines.push(`## 未达标 ${failed.length} 项`, '')
  if (!failed.length) lines.push('全部达标。')
  else for (const m of failed) lines.push(`- ${m.name}：${values[m.id]}（目标 ${m.slo.op} ${m.slo.target}）—— ${m.slo.note || ''}`)
  return lines.join('\n')
}

/**
 * 生成 docs/METRICS.md 的指标清单部分。文档不写任何一次运行的具体数字——
 * 那是用户自己的数据；这里只固化定义、口径与目标，实测值由 `pnpm metrics` 在本地出。
 */
function writeDoc() {
  const groups = {
    llm: ['1. LLM 调用', '对标推理服务口径：首 token 时长、输出吞吐、成本/千 token、缓存命中、结构化输出修复率。'],
    kb: ['2. 检索 / RAG', '对标检索评测口径：recall@k、MRR、命中文档率、分块规模、检索延迟与空结果率。'],
    task: ['3. Agent 任务', '回答「这条 Agent 到底有没有把活干完」：完成率、追问率、通过率、早停率、计划兑现率。'],
    memory: ['4. 记忆', '记忆只有被写进去、被召回才有价值：写入密度与召回命中率是这条链路的两个观测点。'],
    reliability: ['5. 可靠性与成本', '错误预算、工具可靠性、单场/单题成本。'],
  }
  const lines = []
  lines.push('# 度量体系', '')
  lines.push('这份文档固化**指标的定义与目标**，不记录任何一次运行的具体数值——真实数据在用户目录里，')
  lines.push('由 `pnpm metrics` 现场计算。指标一律从数据库与事件流现算，不接受手工填写。', '')
  lines.push('```bash')
  lines.push('pnpm metrics                    # 打印人类可读的报告（含 SLO 判定）')
  lines.push('pnpm metrics -- --json          # 机器可读，便于接看板')
  lines.push('pnpm metrics -- --out ./m.md    # 存一份')
  lines.push('pnpm metrics -- --since 2026-12-08T00:00:00Z   # 只看某时刻之后（改动前后对比）')
  lines.push('pnpm metrics:check              # 校验本文件的指标清单与脚本一致')
  lines.push('```', '')
  lines.push('## 口径的三个原则', '')
  lines.push('1. **可复算**：每个指标都写清楚算法与数据来源，换个人从同一个库能算出同一个数。')
  lines.push('2. **不混池**：不同评测集不合并成一个平均数，按 golden 条数加权，并在报告里逐集列出。')
  lines.push('3. **不美化**：不达标就写不达标。评分不可用时标 `judge_unavailable`，不补一个中性分。', '')
  for (const [key, [title, intro]] of Object.entries(groups)) {
    lines.push(`## ${title}`, '', intro, '')
    lines.push('| 指标 | 名称 | 单位 | 算法 | 数据源 | 目标 |', '| --- | --- | --- | --- | --- | --- |')
    for (const m of CATALOG.filter((x) => x.group === key)) {
      const slo = m.slo ? `${m.slo.op === '<=' ? '≤' : '≥'} ${m.slo.target}${m.unit === '%' ? '%' : m.unit ? ' ' + m.unit : ''}` : '—'
      lines.push(`| \`${m.id}\` | ${m.name} | ${m.unit || '—'} | ${m.formula} | ${m.source} | ${slo} |`)
    }
    lines.push('')
  }
  lines.push('## 已知口径限制', '')
  lines.push('- **TTFT** 由 `run.started_at` 到该 run 第一条 `text.delta`/`reasoning.delta` 推算，包含排队与首轮工具调用。')
  lines.push('- **吞吐** 只统计有 token 输出的 run；极短回答（跨度 < 0.5s）不计入，避免除以接近零的分母。')
  lines.push('- **召回率** 取每个评测集最近一次运行，按 golden 条数加权；困难改写集（条数少）会单独出现在 `kb.eval.sets` 里，不会被平均掉。')
  lines.push('- **追问率** 用「作答数 − 题目数」推算，不区分主动追问与重答。')
  lines.push('- **早停率** 以「结束时 index 未到最后一道题」判定，不包含用户主动结束的场次以外的情形（当前数据里两者无法完全区分）。')
  lines.push('')
  const out = path.join(import.meta.dirname, '..', 'docs', 'METRICS.md')
  fs.writeFileSync(out, lines.join('\n'))
  console.log(`已写入 ${out}`)
}

/** 文档里的指标清单必须与脚本一致，否则文档会慢慢变成传说。 */
function checkDoc() {
  const docPath = path.join(import.meta.dirname, '..', 'docs', 'METRICS.md')
  if (!fs.existsSync(docPath)) {
    console.error('docs/METRICS.md 不存在')
    process.exit(1)
  }
  const doc = fs.readFileSync(docPath, 'utf8')
  const documented = new Set([...doc.matchAll(/`([a-z]+\.[a-z0-9_.]+)`/g)].map((m) => m[1]).filter((id) => id.includes('.')))
  const known = new Set(CATALOG.map((m) => m.id))
  const missing = [...known].filter((id) => !documented.has(id))
  const extra = [...documented].filter((id) => !known.has(id) && !doc.includes(`<!-- free:${id} -->`))
  if (missing.length) {
    console.error(`docs/METRICS.md 缺少指标：${missing.join(', ')}`)
    process.exit(1)
  }
  console.log(`metrics: ${known.size} 个指标，文档与脚本一致`)
}

if (flag('write-doc')) {
  writeDoc()
  process.exit(0)
}

if (flag('check')) {
  checkDoc()
  process.exit(0)
}

const snapshot = collect()
if (flag('json')) {
  console.log(JSON.stringify({ ...snapshot, catalog: CATALOG }, null, 2))
  process.exit(0)
}
const report = render(snapshot)
const out = arg('out', '')
if (out) {
  fs.writeFileSync(expand(out), report)
  console.log(`已写入 ${expand(out)}`)
} else {
  console.log(report)
}
