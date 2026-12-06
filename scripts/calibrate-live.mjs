#!/usr/bin/env node
/**
 * Run real interviews, then calibrate the coverage threshold against them.
 *
 * The replay tool (`calibrate-coverage.mjs`) refuses to recommend anything from mock data, because
 * the mock analyst is deterministic and never reaches the 0.62 close threshold. This script
 * produces the data that tool needs: it drives the real provider through N complete interviews,
 * answering each question with a substantive canned answer, and then prints the report.
 *
 * It spends real tokens. Run it deliberately:
 *
 *   node scripts/calibrate-live.mjs --count 3 --profile lin
 *   node scripts/calibrate-live.mjs --count 3 --dry-run     # show what it would do
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const count = Math.max(1, Number(arg('count', 3)))
const profile = arg('profile', 'lin')
const dryRun = args.includes('--dry-run')

// A first attempt answered every question with the same canned text, and the analyst correctly
// scored it zero: the questions were about ThreadPoolExecutor while the answers were about
// caching. Coverage measures the answer against *this* question, so the answer has to be on
// topic — otherwise the run only measures the cap, which is what happened.
//
// A good candidate answers with what the question itself says a good answer contains: the
// reference answer when the generator produced one, otherwise its key points.
function answerFor(question) {
  const reference = String(question?.referenceAnswer ?? '').trim()
  if (reference.length > 40) return reference
  const points = (question?.keyPoints ?? []).map((k) => String(k.point ?? '').trim()).filter(Boolean)
  if (points.length) {
    return points.map((p, i) => `${i + 1}. ${p}：我会先说明它在整条链路里的位置，再给出触发条件、具体做法与取舍，并补上验证方式和回滚方案。`).join('\n')
  }
  return ''
}

// Used only when a question has neither a reference answer nor key points.
const ANSWERS = [
  '我会先确认触发条件与影响面：看监控里的命中率、回源 QPS 和 P99 延迟，确认是缓存击穿而不是雪崩或穿透。处理上分两层：单飞（singleflight）让同一个 key 只回源一次；逻辑过期让热点 key 在后台异步刷新，前台继续读旧值。最后补上熔断与降级，并给出回滚方案和验证指标。',
  '先对齐目标：这个项目要把订单查询的 P99 从 800ms 降到 200ms。我做了三件事：把 N+1 查询合并成批量查询；给热点数据加两级缓存，并处理缓存与数据库的一致性（先更新库再删缓存，加延迟双删兜底）；把大事务拆小，减少锁持有时间。上线后按 5% 灰度，观察错误率与延迟，异常自动回滚。',
  '一致性上我选择最终一致：用本地消息表保证「业务写入」和「消息投递」在同一个事务里，再由后台任务重试投递，消费端做幂等（唯一键 + 版本号）。代价是存在短暂不一致窗口，我们通过前端乐观提示和后台对账来兜底，每天跑一次全量对账，差异进入人工队列。',
  '如果让我重新做，我会先做可观测性：把关键路径的 span 打通，再谈优化。当时是先优化后观测，导致有两次优化其实没打到瓶颈。另外我会更早引入压测，把容量假设写成可执行的基准，而不是拍脑袋。',
]

if (dryRun) {
  console.log(`would run ${count} interview(s) on profile "${profile}" using the configured provider`)
  console.log(`answers prepared: ${ANSWERS.length}`)
  process.exit(0)
}

const { runtime } = await import('../server/runtime.ts')
const rt = runtime()
const p = rt.get(profile)
let completed = 0
for (let i = 0; i < count; i += 1) {
  process.stdout.write(`interview ${i + 1}/${count}: starting… `)
  const started = await p.engine.start({
    config: { type: 'mixed', mode: 'practice', durationMin: 30, counts: { fundamentals: 2, project: 1, coding: 0 } },
  })
  let answered = 0
  for (;;) {
    const session = p.store.getSession(started.sessionId)
    const state = session ? JSON.parse(session.state) : null
    if (!state || state.phase === 'ended') break
    const question = state.questions?.[state.index]
    if (!question) break
    const text = answerFor(question) || ANSWERS[answered % ANSWERS.length]
    const result = await p.engine.answer(started.sessionId, { text })
    answered += 1
    if (result.done) break
    if (answered > 12) break
  }
  const final = p.store.getSession(started.sessionId)
  const state = final ? JSON.parse(final.state) : null
  if (state?.phase !== 'ended') {
    await p.engine.finish(started.sessionId).catch(() => {})
  }
  const report = p.store.getSession(started.sessionId)
  const parsed = report?.report ? JSON.parse(report.report) : null
  console.log(`done (${answered} answers, score ${parsed?.score ?? 'n/a'})`)
  completed += 1
}

console.log(`\n${completed} interview(s) recorded. Now:`)
console.log('  node scripts/calibrate-coverage.mjs')
process.exit(0)
