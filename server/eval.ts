import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Deterministic trajectory evaluation for the Agent Kernel.
 * Runs real sessions against the offline model and checks structural invariants.
 * Usage: pnpm eval
 */

process.env.IFG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-eval-'))
process.env.IFG_MOCK = '1'
// The checks address the seeded demo profiles (rt.get('lin')), so seeding must be on for a
// bare `pnpm eval` to work — it used to depend on whatever the caller's shell had set.
process.env.IFG_SEED_DEMO = '1'

const { Runtime } = await import('./runtime')
const { ContextEngine } = await import('./kernel/context')
const { AGENTS } = await import('./kernel/agents')
const rt = new Runtime()

type Result = { name: string; ok: boolean; detail: string }
const results: Result[] = []
const check = (name: string, ok: boolean, detail = '') => results.push({ name, ok, detail })

const answers = {
  strong:
    '结论先行：用本地消息表记录双写任务，旧库写成功后再写新库；新库失败保留任务并由补偿重试。' +
    '重试三次仍失败进入死信表并告警，定时对账扫描漂移并触发修复，人工兜底处理无法自动修复的记录。' +
    '一致性等级与业务绑定：订单与账务强一致，资料类最终一致，用对账差异、延迟和恢复时间量化。' +
    'Redis AOF 重写依赖 fork 写时复制，增量写入重写缓冲区，子进程完成后主线程合并；大内存 fork 停顿与缓冲区溢出是主要风险。',
  weak: '就是加个补偿，失败了重试一下，最后对账。Redis 用 fork。',
}

async function runScenario(name: string, config: any, answer: string) {
  const started = await rt.get('lin').engine.start({ config })
  const sid = started.sessionId
  let state = started.state
  let done = false
  let turns = 0
  while (!done && turns < 8) {
    turns += 1
    const out = await rt.get('lin').engine.answer(sid, { text: answer, inputMode: 'text' })
    state = out.state
    done = out.done
  }
  return { sid, state, turns }
}

// 1. Interviewer context isolation: no reference answer or key points.
{
  const p = rt.get('lin')
  const q: any = {
    id: 'q_secret',
    type: 'fundamentals',
    topic: 'Redis',
    stem: 'AOF 重写如何避免阻塞主线程？',
    difficulty: 3,
    keyPoints: [{ point: 'TOP_SECRET_KEY_POINT', sources: [] }],
    referenceAnswer: { text: 'TOP_SECRET_REFERENCE_ANSWER', sources: [] },
    sources: [],
  }
  const state: any = {
    phase: 'round',
    config: { type: 'mixed', mode: 'practice', durationMin: 45, difficulty: 3, counts: { fundamentals: 1, project: 0, coding: 0 } },
    plan: null,
    questions: [q],
    index: 0,
    answers: [],
    scores: [],
    followUps: 0,
    hintsUsed: 0,
    counters: { tokens: 0, costUsd: 0, toolCalls: 0 },
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  const assembled = new ContextEngine(p.store).assemble(AGENTS.interviewer, state, {
    task: { question: { stem: q.stem, topic: q.topic, sources: [] }, first: true },
    taskLabel: '提问',
  })
  const text = JSON.stringify(assembled.messages)
  check('interviewer context omits key points', !text.includes('TOP_SECRET_KEY_POINT'))
  check('interviewer context omits reference answer', !text.includes('TOP_SECRET_REFERENCE_ANSWER'))
  check('interviewer manifest is populated', assembled.manifest.length > 0, `${assembled.manifest.length} refs`)
}

// 2. Full interview trajectories.
for (const scenario of [
  { name: 'fundamentals / strong', config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } }, answer: answers.strong },
  { name: 'project / weak', config: { type: 'project', counts: { fundamentals: 0, project: 1, coding: 0 } }, answer: answers.weak },
  { name: 'mixed / strong', config: { type: 'mixed', counts: { fundamentals: 1, project: 1, coding: 0 } }, answer: answers.strong },
]) {
  const { sid } = await runScenario(scenario.name, scenario.config, scenario.answer)
  rt.get('lin').ledger.flush()
  const p = rt.get('lin')
  const row = p.store.getSession(sid)!
  const report = JSON.parse(row.report ?? '{}')
  const events = p.store.eventsSince(sid, 0, ['candidate', 'debug'])
  const candidate = events.filter((e) => e.audience === 'candidate')
  const beforeReport = candidate.filter((e) => e.type !== 'ReportReady')
  const serialized = beforeReport.map((e) => JSON.stringify(e.data)).join('\n')
  const claims = p.store.lineage.prepare('SELECT status, COUNT(*) AS n FROM claims GROUP BY status').all() as any[]
  const invalid = (claims.find((c) => c.status === 'invalid')?.n ?? 0) + (claims.find((c) => c.status === 'unsupported')?.n ?? 0)
  const calls = p.store.lineage.prepare('SELECT agent FROM calls WHERE session_id = ?').all(sid) as any[]

  check(`${scenario.name}: completed`, row.status === 'completed' && report.score > 0, `score ${report.score}`)
  check(`${scenario.name}: report has questions`, (report.questions?.length ?? 0) > 0, `${report.questions?.length ?? 0} questions`)
  check(
    `${scenario.name}: candidate stream excludes kernel events`,
    candidate.every((e) => !['tool.started', 'tool.finished', 'context.assembled', 'step.finished', 'run.started', 'run.finished', 'usage', 'decision', 'QuestionPrepared'].includes(e.type)),
  )
  check(`${scenario.name}: no reference answer in candidate events`, !serialized.includes('referenceAnswer'), `${beforeReport.length} events`)
  check(`${scenario.name}: no key points in candidate events`, !serialized.includes('keyPoints'))
  check(`${scenario.name}: all claims cited`, invalid === 0, `${invalid} invalid/unsupported`)
  check(
    `${scenario.name}: interviewer and judge are separate runs`,
    calls.some((c) => c.agent === 'interviewer') && calls.some((c) => c.agent === 'judge'),
    `${new Set(calls.map((c) => c.agent)).size} agents`,
  )
  check(`${scenario.name}: kernel produced tool calls`, events.some((e) => e.type === 'tool.started'), `${events.filter((e) => e.type === 'tool.started').length} tools`)
}

// 3. Provenance graph integrity.
{
  const p = rt.get('lin')
  const stats = p.store.lineage
    .prepare("SELECT (SELECT COUNT(*) FROM nodes) AS nodes, (SELECT COUNT(*) FROM edges) AS edges, (SELECT COUNT(*) FROM claims WHERE status='verified') AS verified")
    .get() as any
  check('provenance graph has nodes and edges', stats.nodes > 0 && stats.edges > 0, `${stats.nodes} nodes / ${stats.edges} edges`)
  check('verified claims exist', stats.verified > 0, `${stats.verified} verified`)
  const dangling = p.store.lineage
    .prepare('SELECT COUNT(*) AS n FROM edges e LEFT JOIN nodes a ON a.id = e.from_id LEFT JOIN nodes b ON b.id = e.to_id WHERE a.id IS NULL OR b.id IS NULL')
    .get() as any
  check('provenance edges are not dangling', dangling.n === 0, `${dangling.n} dangling`)
}

console.log('\nInterviewForge trajectory evaluation\n')
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  · ${r.detail}` : ''}`)
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
rt.close()
fs.rmSync(process.env.IFG_DATA_DIR!, { recursive: true, force: true })
if (failed.length) process.exit(1)
