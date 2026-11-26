import http from 'node:http'

// Minimal Anthropic Messages streaming stub for adapter E2E checks.
const PLAN = {
  title: 'Anthropic E2E',
  role: '后端工程师',
  durationMin: 10,
  rationale: 'anthropic adapter e2e',
  items: [{ type: 'fundamentals', topic: 'MySQL MVCC', knowledgePointId: 'MySQL · MVCC', difficulty: 3 }],
}

function payloadFor(text, json) {
  if (/生成面试计划|Planner/i.test(text)) return JSON.stringify(PLAN)
  if (/出题|Question Smith/i.test(text)) {
    return JSON.stringify({
      id: 'q1',
      type: 'fundamentals',
      topic: 'MySQL MVCC',
      knowledgePointIds: ['MySQL · MVCC'],
      difficulty: 3,
      stem: '请解释 MySQL InnoDB 的 MVCC 如何实现可重复读，并说明长事务的代价。',
      keyPoints: [
        { point: 'undo 版本链与 Read View', evidence: '说明可见性判断', sources: [] },
        { point: '长事务阻止 purge', evidence: '说明 undo 膨胀', sources: [] },
      ],
      referenceAnswer: { text: '通过 undo 版本链与 Read View 判断可见性；长事务阻止 purge 导致 undo 膨胀。', sources: [] },
      commonMistakes: [],
      sources: [],
    })
  }
  if (/评分|Judge/i.test(text)) {
    return JSON.stringify({
      score: 81,
      confidence: 'medium',
      keyPoints: [
        { point: 'undo 版本链与 Read View', verdict: 'hit', evidence: '提到 Read View', basis: [] },
        { point: '长事务阻止 purge', verdict: 'hit', evidence: '提到 purge', basis: [] },
      ],
      dimensions: [{ name: '正确性', level: 4, rationale: '机制正确' }],
    })
  }
  if (/总评|Coach/i.test(text)) {
    return JSON.stringify({
      score: 81,
      verdict: '建议进入下一轮',
      summary: '由本地 Anthropic 兼容 stub 生成的报告。',
      strengths: ['MVCC 机制解释完整'],
      improvements: ['补充隔离级别对比'],
      typeScores: [{ label: '八股文', value: 81 }],
      dimensions: [{ name: '正确性', value: 81, previous: 74 }],
    })
  }
  if (/分析|Analyst/i.test(text)) return JSON.stringify({ coverage: 0.8, action: 'next', hits: [], direction: '', summary: '覆盖充分' })
  if (/记忆|Curator/i.test(text)) return JSON.stringify({ episode: 'Anthropic E2E', importance: 0.5, facts: [], reflection: 'anthropic e2e' })
  if (/ping/i.test(text)) return 'pong'
  return json ? '{}' : 'anthropic stub reply'
}

const server = http.createServer((req, res) => {
  if (!req.url?.endsWith('/v1/messages')) {
    res.writeHead(404).end('not found')
    return
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const payload = JSON.parse(body || '{}')
    const text = [
      payload.system ?? '',
      ...(payload.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))),
    ].join('\n')
    const out = payloadFor(text, true)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 140 } } })}\n\n`)
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`)
    for (const c of out.match(/[\s\S]{1,48}/g) ?? [out]) {
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: c } })}\n\n`)
    }
    res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`)
    res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 70 } })}\n\n`)
    res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`)
    res.end()
  })
})
server.listen(8898, '127.0.0.1', () => console.log('anthropic stub 8898'))
