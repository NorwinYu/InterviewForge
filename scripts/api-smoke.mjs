const base = 'http://127.0.0.1:8787'
const j = async (path, opts = {}) => {
  const res = await fetch(base + path, { headers: { 'content-type': 'application/json', 'x-ifg-profile': 'lin', ...(opts.headers ?? {}) }, ...opts })
  const body = await res.json()
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`)
  return body
}
const started = Date.now()
const create = await j('/api/v1/sessions', {
  method: 'POST',
  body: JSON.stringify({ config: { type: 'mixed', mode: 'practice', counts: { fundamentals: 1, project: 1, coding: 0 }, durationMin: 30 } }),
})
const sid = create.sessionId
console.log('session', sid, 'phase', create.state.phase, 'questions', create.state.questions.length)
console.log('first:', create.firstQuestion.stem.slice(0, 80))
let state = create.state
let done = false
let turn = 0
while (!done && turn < 8) {
  turn += 1
  const answer =
    '我会先把结论说清楚：用本地消息表记录双写任务，旧库写成功后再写新库；新库失败时保留任务并由补偿任务重试。' +
    '重试三次仍失败就进入死信表并告警，定时对账任务扫描漂移并触发修复，人工兜底处理无法自动修复的记录。' +
    '一致性等级和业务绑定，订单与账务必须强一致，资料类可以接受分钟级最终一致，并用对账差异和延迟指标验证。' +
    'Redis AOF 重写依赖 fork 的写时复制，主线程把增量写入重写缓冲区，子进程结束后合并；大内存实例的 fork 停顿与缓冲区溢出是需要注意的风险。' +
    '线程池的扩容顺序是核心线程、队列、最大线程、拒绝策略，拒绝后需要降级或补偿。'
  const out = await j(`/api/v1/sessions/${sid}/answers`, { method: 'POST', body: JSON.stringify({ text: answer, inputMode: 'text' }) })
  state = out.state
  done = out.done
  console.log(`turn ${turn}: q=${out.state.index + 1} phase=${out.state.phase} followUp=${out.followUp} score=${out.score?.score} done=${out.done}`)
}
const report = await j(`/api/v1/sessions/${sid}/report`)
console.log('report score', report.report?.score, 'questions', report.report?.questions?.length, 'cost', report.report?.costUsd)
const calls = await j(`/api/v1/lineage/calls?sessionId=${sid}`)
console.log('lineage calls', calls.calls.length, calls.calls.map((c) => `${c.agent}:${c.engine}`).join(' '))
const claims = await j('/api/v1/lineage/claims')
console.log('claims', claims.claims.length, claims.claims.slice(0, 3).map((c) => c.status).join(','))
const stats = await j('/api/v1/lineage/stats')
console.log('stats', JSON.stringify(stats))
const mem = await j('/api/v1/memory')
console.log('memory facts', mem.facts.length, 'episodes', mem.episodes.length, 'learner', mem.learner.length)
const hm = await j('/api/v1/heatmap')
console.log('heatmap themes', hm.themes.length, 'coverage', hm.metrics.coverage.toFixed(2), 'mastery', hm.metrics.mastery.toFixed(2))
console.log('elapsed ms', Date.now() - started)
