import http from 'node:http'

// Minimal OpenAI-compatible streaming stub used by the provider E2E check.
const PLAN = {
  title: 'E2E 计划',
  role: '后端工程师',
  durationMin: 10,
  rationale: 'provider e2e',
  items: [{ type: 'fundamentals', topic: 'Redis AOF', knowledgePointId: 'Redis · AOF', difficulty: 3 }],
}

function payloadFor(system, user, json) {
  const s = `${system}\n${user}`
  if (/生成面试计划|Planner/i.test(s)) return JSON.stringify(PLAN)
  if (/出题|Question Smith/i.test(s)) {
    return JSON.stringify({
      id: 'q1',
      type: 'fundamentals',
      topic: 'Redis AOF',
      knowledgePointIds: ['Redis · AOF'],
      difficulty: 3,
      stem: '请解释 Redis AOF 重写的触发条件与不阻塞主线程的机制。',
      keyPoints: [
        { point: 'fork 子进程写时复制', evidence: '说明 COW', sources: [] },
        { point: '重写缓冲区合并', evidence: '说明增量合并', sources: [] },
      ],
      referenceAnswer: { text: 'fork 子进程持有快照，增量写重写缓冲区，完成后合并替换。', sources: [] },
      commonMistakes: [],
      sources: [],
    })
  }
  if (/评分|Judge/i.test(s)) {
    return JSON.stringify({
      score: 78,
      confidence: 'medium',
      keyPoints: [
        { point: 'fork 子进程写时复制', verdict: 'hit', evidence: '提到了 fork 与 COW', basis: [] },
        { point: '重写缓冲区合并', verdict: 'partial', evidence: '提到缓冲区', basis: [] },
      ],
      dimensions: [{ name: '正确性', level: 4, rationale: '机制基本正确' }],
    })
  }
  if (/总评|Coach/i.test(s)) {
    return JSON.stringify({
      score: 78,
      verdict: '需要加强',
      summary: '由本地 OpenAI 兼容 stub 生成的报告。',
      strengths: ['机制解释清楚'],
      improvements: ['补充失败路径'],
      typeScores: [{ label: '八股文', value: 78 }],
      dimensions: [{ name: '正确性', value: 78, previous: 70 }],
    })
  }
  if (/分析|Analyst/i.test(s)) {
    return JSON.stringify({ coverage: 0.7, action: 'next', hits: [{ point: 'fork 子进程写时复制', verdict: 'hit' }], direction: '', summary: '覆盖充分' })
  }
  if (/记忆|Curator/i.test(s)) return JSON.stringify({ episode: 'E2E 场次', importance: 0.5, facts: [], reflection: 'provider e2e' })
  if (/你好|ping/i.test(s)) return 'pong'
  return json ? '{}' : '来自本地 stub 的回复。'
}

const server = http.createServer((req, res) => {
  if (!req.url?.endsWith('/chat/completions')) {
    res.writeHead(404).end('not found')
    return
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    let payload = {}
    try {
      payload = JSON.parse(body)
    } catch {}
    const system = payload.messages?.find((m) => m.role === 'system')?.content ?? ''
    const user = payload.messages?.filter((m) => m.role === 'user').map((m) => m.content).join('\n') ?? ''
    const text = payloadFor(system, user, Boolean(payload.response_format))
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    const chunks = text.match(/[\s\S]{1,48}/g) ?? [text]
    for (const c of chunks) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c }, index: 0 }] })}\n\n`)
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop', index: 0 }], usage: { prompt_tokens: 120, completion_tokens: 60 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
})

server.listen(8899, '127.0.0.1', () => console.log('openai stub 8899'))
