const url = 'http://127.0.0.1:8787/mcp'
let n = 0
const rpc = async (method, params) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ifg-profile': 'lin' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) })
  const data = await res.json()
  if (data.error) throw new Error(`${method}: ${data.error.message}`)
  return data.result
}
const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mcp-check', version: '1' } })
console.log('initialize', init.serverInfo.name, init.protocolVersion)
const tools = await rpc('tools/list', {})
console.log('tools', tools.tools.map((t) => t.name).join(', '))
const started = await rpc('tools/call', { name: 'start_interview', arguments: { type: 'fundamentals', mode: 'practice', counts: { fundamentals: 1, project: 0, coding: 0 } } })
const session = started.structuredContent.sessionId
console.log('session', session, 'question', started.structuredContent.firstQuestion.stem.slice(0, 50))
let answer
for (let i = 0; i < 6; i++) {
  answer = await rpc('tools/call', { name: 'submit_answer', arguments: { sessionId: session, text: '结论先行：fork 子进程写时复制；重写期间增量写入重写缓冲区，子进程完成后主线程合并；大内存实例注意 fork 停顿与缓冲区溢出；Redis 7 多段 AOF 与 manifest 降低重写压力。先给失败路径和对账闭环，再量化指标。' } })
  console.log('answer', i + 1, 'done', answer.structuredContent.done, 'next', answer.structuredContent.nextQuestion?.topic ?? '—')
  if (answer.structuredContent.done) break
}
const report = await rpc('tools/call', { name: 'get_report', arguments: { sessionId: session } })
console.log('report score', report.structuredContent.score, 'questions', report.structuredContent.questions.length)
const transcript = await rpc('tools/call', { name: 'get_transcript', arguments: { sessionId: session } })
console.log('transcript lines', transcript.structuredContent.lines.length)
const kb = await rpc('tools/call', { name: 'search_kb', arguments: { query: 'Redis AOF 重写', topK: 3 } })
console.log('kb hits', kb.structuredContent.hits.map((h) => h.id).join(','))
const list = await rpc('tools/call', { name: 'list_sessions', arguments: { limit: 3 } })
console.log('sessions', list.structuredContent.sessions.length)
console.log('MCP OK')
