/**
 * HTTP-layer tests. The rest of the suite drives the engine directly, which left the
 * 2800-line API surface (auth, guards, error mapping, DTO shaping) with no regression net.
 * These run the real Hono app in-process via `app.request()` — no port, no server.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-api-test-'))
process.env.IFG_DATA_DIR = dir
process.env.IFG_MOCK = '1'
// 计划有截止时间；测试里的 stub gateway 有时不回应，留短一点免得整个文件被拖住。
process.env.IFG_PLAN_DEADLINE_MS = '800'
process.env.IFG_SEED_DEMO = '1'
process.env.IFG_PORT = '0'
// Background timers and fs.watch handles would keep the test process alive.
process.env.IFG_JOBS = '0'
process.env.IFG_WATCH = '0'

const { app, auth } = await import('../api')

const HOST = '127.0.0.1:8787'
const token = auth.issue('lin', {}).token
const memberToken = auth.issue('chen', {}).token

/** Request helper: local host by default, bearer token optional. */
async function req(path: string, init: RequestInit & { token?: string | null } = {}) {
  const headers: Record<string, string> = { host: HOST, 'content-type': 'application/json' }
  if (init.token !== null) headers.authorization = `Bearer ${init.token ?? token}`
  const res = await app.request(path, { ...init, headers: { ...headers, ...(init.headers as any) } })
  let body: any = null
  const text = await res.text()
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: res.status, body: body as any, headers: res.headers }
}

test('api: rejects a non-local Host and a foreign Origin', async () => {
  const badHost = await app.request('/api/v1/health', { headers: { host: 'example.com' } })
  assert.equal(badHost.status, 403)
  assert.equal(((await badHost.json()) as any).code, 'forbidden_host')

  const badOrigin = await app.request('/api/v1/health', { headers: { host: HOST, origin: 'http://evil.example' } })
  assert.equal(badOrigin.status, 403)
  assert.equal(((await badOrigin.json()) as any).code, 'forbidden_origin')

  const ok = await app.request('/api/v1/health', { headers: { host: HOST, origin: 'http://127.0.0.1:5178' } })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5178')
})

test('api: health is public, everything else needs a Profile token', async () => {
  const health = await req('/api/v1/health', { token: null })
  assert.equal(health.status, 200)
  assert.equal(health.body.ok, true)

  const overview = await req('/api/v1/overview', { token: null })
  assert.equal(overview.status, 401)
  assert.equal(overview.body.code, 'profile_token_required')

  const garbage = await req('/api/v1/overview', { token: 'not-a-real-token' })
  assert.equal(garbage.status, 401)
  assert.equal(garbage.body.code, 'invalid_profile_token')

  const good = await req('/api/v1/overview')
  assert.equal(good.status, 200)
  assert.ok(Array.isArray(good.body.active))
})

test('api: unknown session is a 404, not a crash', async () => {
  const missing = await req('/api/v1/sessions/s_does_not_exist')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'not_found')

  const answer = await req('/api/v1/sessions/s_does_not_exist/answers', { method: 'POST', body: JSON.stringify({ text: 'hi' }) })
  assert.ok(answer.status >= 400 && answer.status < 500, `unexpected ${answer.status}`)
})

test('api: invalid bodies are rejected with 400 before touching the engine', async () => {
  const empty = await req('/api/v1/sessions', { method: 'POST', body: JSON.stringify({ config: { durationMin: 1 } }) })
  assert.equal(empty.status, 400)

  const badTiming = await req('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({ config: { webTiming: 'whenever', counts: { fundamentals: 1, project: 0, coding: 0 } } }),
  })
  assert.equal(badTiming.status, 400)
})

test('api: budget guard returns 402 budget_exceeded and blocks new sessions', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const store = rt.get('lin').store
  // A budget below what has already been spent trips the guard.
  store.db.prepare("INSERT INTO settings(key,value) VALUES ('budget.usd','0.01') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run()
  store.db
    .prepare(
      "INSERT INTO usage(id,session_id,run_id,agent,engine,model,input_tokens,output_tokens,cost,cache_hit,cache_miss,at) VALUES ('use_api_test',NULL,NULL,'t','t','t',0,0,1.0,0,0,?)",
    )
    .run(new Date().toISOString())

  const blocked = await req('/api/v1/sessions', { method: 'POST', body: JSON.stringify({ config: { counts: { fundamentals: 1, project: 0, coding: 0 } } }) })
  assert.equal(blocked.status, 402)
  assert.equal(blocked.body.code, 'budget_exceeded')

  const usage = await req('/api/v1/usage')
  assert.equal(usage.body.budget.exceeded, true)
  assert.equal(usage.body.budget.source, 'profile')

  store.db.prepare("DELETE FROM usage WHERE id='use_api_test'").run()
  store.db.prepare("DELETE FROM settings WHERE key='budget.usd'").run()
})

test('api: purge requires archiving first', async () => {
  const created = await req('/api/v1/sessions', { method: 'POST', body: JSON.stringify({ config: { counts: { fundamentals: 1, project: 0, coding: 0 }, durationMin: 5 } }) })
  assert.equal(created.status, 200)
  const id = created.body.sessionId as string
  // Preparation is asynchronous now: the response is immediate and carries no questions.
  assert.equal(created.body.preparing, true)

  const tooEarly = await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
  assert.equal(tooEarly.status, 400)
  assert.match(String(tooEarly.body.message), /archive/i)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  const purged = await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
  assert.equal(purged.status, 200)
})

test('api: hidden test cases never leave the host', async () => {
  const { runtime } = await import('../runtime')
  const { QUESTION_BANK } = await import('../providers/mock-data')
  const rt = runtime()
  const store = rt.get('lin').store
  const q = QUESTION_BANK['两数之和'] as any
  const state = {
    phase: 'round',
    config: { type: 'coding', counts: { fundamentals: 0, project: 0, coding: 1 } },
    questions: [{ ...q, id: 'q1' }],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'mask test', type: 'coding', config: state.config as any, state: state as any })
  const res = await req(`/api/v1/sessions/${id}`)
  assert.equal(res.status, 200)
  const tests = res.body.session.state.questions[0].coding.tests as any[]
  const hidden = tests.filter((t) => t.hidden)
  assert.ok(hidden.length > 0, 'expected hidden cases in this question')
  for (const t of hidden) {
    assert.deepEqual(Object.keys(t).sort(), ['hidden', 'id'], `hidden case leaked: ${JSON.stringify(t)}`)
  }
  // Visible cases keep their payload so the room can show them.
  assert.ok(tests.some((t) => !t.hidden && t.args), 'visible cases should keep args')

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})

test('api: session actions are serialised per session', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const engine = rt.get('lin').engine as any
  const store = rt.get('lin').store
  const state = {
    phase: 'round',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 'x', stem: 'y', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'lock test', type: 'fundamentals', config: state.config as any, state: state as any })

  // Hold the lock, then a second action must be refused instead of interleaving.
  engine.busy.add(id)
  try {
    const busy = await req(`/api/v1/sessions/${id}/answers`, { method: 'POST', body: JSON.stringify({ text: 'x' }) })
    assert.equal(busy.status, 409)
    assert.equal(busy.body.code, 'session_busy')
  } finally {
    engine.busy.delete(id)
  }

  // A stale tab naming a different question is rejected too.
  const moved = await req(`/api/v1/sessions/${id}/answers`, { method: 'POST', body: JSON.stringify({ text: 'x', questionId: 'q9' }) })
  assert.equal(moved.status, 409)
  assert.equal(moved.body.code, 'question_moved')

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})

test('api: a member cannot read another Profile provider or its key', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  rt.system.createProvider({
    id: 'p_private_api_test',
    name: 'private test',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:1',
    scope: 'private',
    capabilities: ['chat'],
  })
  // Make the assertion independent of whatever role the seed gave the demo member.
  const sys = (await import('../runtime')).runtime().system
  sys.updateProfile('chen', { role: 'member' })
  const chenRole = (sys.profiles() as any[]).find((p) => p.id === 'chen')?.role
  assert.equal(chenRole, 'member', 'fixture: chen must be a member for this test')

  const res = await req('/api/v1/providers', { token: memberToken })
  assert.equal(res.status, 200)
  const priv = (res.body.providers ?? []).find((p: any) => p.id === 'p_private_api_test')
  assert.ok(priv, 'private provider should still be listed (name only)')
  // Credentials and endpoint must be masked for a member.
  assert.equal(priv.baseUrl, null, 'baseUrl leaked to a member')
  assert.equal(priv.keyMasked, null, 'key reference leaked to a member')
  assert.equal(priv.hasKey, false)
  assert.equal(priv.available, false)

  // The admin keeps full visibility.
  const asAdmin = await req('/api/v1/providers', { token })
  const privAdmin = (asAdmin.body.providers ?? []).find((p: any) => p.id === 'p_private_api_test')
  assert.ok(privAdmin)
  assert.notEqual(privAdmin.baseUrl, null, 'admin should see the endpoint')

  // The gateway itself refuses to route a member through a private provider.
  const gw = (await import('../runtime')).runtime().gateway as any
  const provider = (await import('../runtime')).runtime().system.getProvider('p_private_api_test')
  const memberProfile = (await import('../runtime')).runtime().system.getProfile('chen')
  const adminProfile = (await import('../runtime')).runtime().system.getProfile('lin')
  const memberBlocked = gw.scopeBlocked?.(provider, memberProfile)
  const adminAllowed = gw.scopeBlocked?.(provider, adminProfile)
  if (memberBlocked !== undefined) {
    assert.equal(memberBlocked, true, 'gateway must block a member on a private provider')
    assert.equal(adminAllowed, false, 'gateway must allow the admin')
  }
})


test('api: report citations resolve ids to readable labels', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const store = rt.get('lin').store
  // A KB chunk the citation can resolve against.
  const chunk = store.db.prepare('SELECT id, heading FROM kb_chunks LIMIT 1').get() as any
  assert.ok(chunk, 'fixture needs at least one KB chunk')

  const report = {
    score: 60,
    verdict: 'ok',
    // Prose citation: the Coach writes ids into sentences, they must reach the index too.
    summary: `主链路正确（${chunk.id}、L02），闭环缺失。`,
    questions: [
      {
        id: 'q1',
        stem: 'x',
        keyPoints: [{ point: 'p', verdict: 'hit', basis: [chunk.id, 'L01'] }],
        sources: [chunk.id],
        referenceAnswer: { text: 'ref', sources: [chunk.id] },
      },
    ],
  }
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 't', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'citation test', type: 'fundamentals', config: state.config as any, state: state as any })
  store.updateSession(id, { report: report as any, status: 'completed', phase: 'ended' })

  const res = await req(`/api/v1/sessions/${id}/report`)
  assert.equal(res.status, 200)
  const q = res.body.report.questions[0]
  const basis = q.keyPoints[0].basis
  assert.equal(basis.length, 2)
  // The KB id must come back with a human label, never the raw id alone.
  const kbRef = basis.find((b: any) => b.id === chunk.id)
  assert.ok(kbRef, 'kb citation missing')
  assert.ok(kbRef.label && kbRef.label !== chunk.id, `citation label not resolved: ${JSON.stringify(kbRef)}`)
  assert.equal(kbRef.kind, 'kb')
  // Model-knowledge refs are recognised as llm.
  const llmRef = basis.find((b: any) => b.id === 'L01')
  assert.ok(llmRef)
  assert.equal(llmRef.kind, 'llm')
  assert.ok(llmRef.label, 'llm citation needs a label')
  // Prose ids must be in the index so the UI can render them as chips.
  const idx = res.body.report.citations ?? {}
  assert.ok(idx[chunk.id], `prose id missing from the citation index: ${JSON.stringify(Object.keys(idx))}`)
  assert.ok(idx[chunk.id].label && idx[chunk.id].label !== chunk.id)
  assert.ok(idx['L02'], 'prose-only llm id should be indexed')

  // Reference-answer sources are resolved too (they rendered as blank chips before).
  assert.ok(q.referenceAnswer.sources[0].label)
  assert.ok(q.sources[0].label)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})


test('api: report.html escapes model output (no XSS)', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 't', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'xss test', type: 'fundamentals', config: state.config as any, state: state as any })
  const payload = '<script>alert(1)</script>'
  const esc = '&lt;script&gt;alert(1)&lt;/script&gt;'
  store.updateSession(id, {
    status: 'completed',
    phase: 'ended',
    report: {
      score: 50,
      verdict: payload,
      summary: payload,
      strengths: [payload],
      improvements: [payload],
      dimensions: [{ name: payload, value: 3 }],
      questions: [{ id: 'q1', topic: payload, type: 'fundamentals', score: 50, stem: payload, answer: payload, keyPoints: [{ point: payload, verdict: 'hit', basis: [] }], referenceAnswer: { text: payload, sources: [] } }],
    } as any,
  })

  const res = await app.request(`/api/v1/sessions/${id}/report.html`, { headers: { host: HOST, authorization: `Bearer ${token}` } })
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tag must not survive')
  assert.ok(html.includes(esc), 'content should be escaped, not dropped')
  assert.match(res.headers.get('content-type') ?? '', /text\/html/)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})

test('api: code runner rejects unknown sessions and bad languages', async () => {
  const missing = await req('/api/v1/sessions/s_nope/code', { method: 'POST', body: JSON.stringify({ code: 'print(1)' }) })
  assert.ok(missing.status >= 400 && missing.status < 500, `expected 4xx, got ${missing.status}`)

  const created = await req('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({ config: { type: 'coding', counts: { fundamentals: 0, project: 0, coding: 1 }, durationMin: 5 } }),
  })
  const id = created.body.sessionId as string
  const badLang = await req(`/api/v1/sessions/${id}/code`, { method: 'POST', body: JSON.stringify({ code: 'x', language: 'brainfuck' }) })
  assert.equal(badLang.status, 400)

  const empty = await req(`/api/v1/sessions/${id}/code`, { method: 'POST', body: JSON.stringify({ code: '' }) })
  assert.equal(empty.status, 400)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})

test('api: code languages reports what this host can actually run', async () => {
  const res = await req('/api/v1/code/languages')
  assert.equal(res.status, 200)
  const langs = res.body.languages ?? {}
  for (const k of ['python', 'javascript', 'cpp', 'java']) assert.equal(typeof langs[k], 'boolean', `${k} missing`)
  // python is the baseline runtime; it must never be reported missing.
  assert.equal(langs.python, true)
})

test('api: kb ref lookup is scoped and 404s on unknown ids', async () => {
  const missing = await req('/api/v1/kb/refs/K999999')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'not_found')

  const store = (await import('../runtime')).runtime().get('lin').store
  const chunk = store.db.prepare('SELECT id FROM kb_chunks LIMIT 1').get() as any
  if (chunk) {
    const found = await req(`/api/v1/kb/refs/${chunk.id}`)
    assert.equal(found.status, 200)
    assert.equal(found.body.chunk.id, chunk.id)
    assert.equal(found.body.chunk.embedding, undefined, 'embeddings should not ship to the client')
  }
})

test('api: provider keys are write-only', async () => {
  const created = await req('/api/v1/providers', {
    method: 'POST',
    body: JSON.stringify({ name: 'key-test', protocol: 'openai', baseUrl: 'http://127.0.0.1:1', key: 'sk-super-secret-value', scope: 'private' }),
  })
  assert.equal(created.status, 200)
  const id = created.body.provider?.id ?? created.body.id
  assert.ok(id, `provider id missing: ${JSON.stringify(created.body).slice(0, 120)}`)

  const list = await req('/api/v1/providers')
  const row = (list.body.providers ?? []).find((p: any) => p.id === id)
  assert.ok(row, 'provider should be listed')
  assert.equal(row.hasKey, true)
  const serialized = JSON.stringify(list.body)
  assert.ok(!serialized.includes('sk-super-secret-value'), 'plaintext key leaked through /providers')

  const history = await req(`/api/v1/providers/${id}/key-history`)
  assert.equal(history.status, 200)
  assert.ok(!JSON.stringify(history.body).includes('sk-super-secret-value'), 'plaintext key leaked through key-history')

  await req(`/api/v1/providers/${id}`, { method: 'DELETE' })
})


test('api: lineage endpoints return shaped payloads, not raw rows', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const p = rt.get('lin')
  // Seed one call + claim through the ledger so the endpoints have something to shape.
  const callId = p.ledger.recordCall({
    sessionId: 's_lineage_test',
    runId: 'run_lineage_test',
    agent: 'judge',
    engine: 'mock',
    model: 'mock-fast',
    protocol: 'mock',
    promptVersion: 'x',
    startedAt: new Date().toISOString(),
    durationMs: 5,
    usage: { input: 10, output: 5 },
    cost: 0.001,
    manifest: [{ id: 'K1', kind: 'kb', label: 'doc', layer: 'L2', tokens: 3 }],
    request: { prompt: 'x' },
    response: 'y',
  } as any)
  p.ledger.recordClaim({
    sessionId: 's_lineage_test',
    artifactId: 'question:q1',
    text: 'claim text',
    status: 'verified',
    sources: [{ id: 'K1', kind: 'kb', label: 'doc' }],
  })
  p.ledger.flush()

  const calls = await req('/api/v1/lineage/calls?sessionId=s_lineage_test')
  assert.equal(calls.status, 200)
  const row = (calls.body.calls ?? []).find((c: any) => c.id === callId)
  assert.ok(row, 'seeded call should be listed')
  assert.ok(Array.isArray(row.context), 'context must be parsed to an array')
  assert.ok(Array.isArray(row.saw), 'saw must be parsed to an array')

  const claims = await req('/api/v1/lineage/claims')
  assert.equal(claims.status, 200)
  const claim = (claims.body.claims ?? []).find((c: any) => c.text === 'claim text')
  assert.ok(claim, 'seeded claim should be listed')
  assert.ok(Array.isArray(claim.source_ids), 'source_ids must be parsed to an array')

  const stats = await req('/api/v1/lineage/stats')
  assert.equal(stats.status, 200)
  assert.ok(stats.body.calls.n >= 1)
  assert.ok(Array.isArray(stats.body.nodes))
  assert.ok(stats.body.pendingOutbox.n === 0, 'flush must drain the outbox')

  // Unknown run is a clean 404, not a crash.
  const missing = await req('/api/v1/runs/run_does_not_exist')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'not_found')
})

test('api: lineage graph, search, export and node detail are shaped and sanitized', async () => {
  const { runtime } = await import('../runtime')
  const p = runtime().get('lin')
  const callId = p.ledger.recordCall({
    sessionId: 's_lineage_graph',
    runId: 'run_lineage_graph',
    agent: 'interviewer',
    engine: 'mock',
    model: 'mock-fast',
    protocol: 'mock',
    promptVersion: 'x',
    startedAt: new Date().toISOString(),
    durationMs: 3,
    usage: { input: 4, output: 2 },
    cost: 0,
    manifest: [{ id: 'K_GRAPH', kind: 'kb', label: 'graph doc', layer: 'L2', tokens: 2 }],
    request: { prompt: 'ZEBRA_MARKER_42' },
    response: 'plain answer',
  } as any)
  p.ledger.recordClaim({
    sessionId: 's_lineage_graph',
    artifactId: 'question:qg',
    text: 'a distinctive claim about ZEBRA_MARKER_42',
    status: 'verified',
    sources: [{ id: 'K_GRAPH', kind: 'kb', label: 'graph doc' }],
  })
  p.ledger.flush()

  const graph = await req('/api/v1/lineage/graph')
  assert.equal(graph.status, 200)
  assert.ok(graph.body.nodes.length > 0)
  assert.ok(Array.isArray(graph.body.edges))
  assert.equal(typeof graph.body.truncated, 'boolean')
  assert.ok(graph.body.total.nodes >= graph.body.nodes.length)
  const nodeId = graph.body.nodes[0].id
  const neighborhood = await req(`/api/v1/lineage/graph?from=${encodeURIComponent(nodeId)}&depth=1&limit=100`)
  assert.equal(neighborhood.status, 200)
  assert.ok(neighborhood.body.nodes.some((n: any) => n.id === nodeId), 'the anchor node must be in its own neighborhood')
  assert.ok(neighborhood.body.nodes.length <= graph.body.nodes.length)

  const empty = await req('/api/v1/lineage/search?q=')
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body.hits, [])
  const search = await req('/api/v1/lineage/search?q=ZEBRA_MARKER_42')
  assert.equal(search.status, 200)
  const types = search.body.hits.map((h: any) => h.type)
  assert.ok(types.includes('提示词 / 上下文'), 'compressed request payloads must be searchable')
  assert.ok(types.includes('结论'), 'claim text must be searchable')
  assert.ok(search.body.hits.every((h: any) => h.id && h.text))

  const exported = await req('/api/v1/lineage/export')
  assert.equal(exported.status, 200)
  assert.match(exported.headers.get('content-disposition') ?? '', /attachment/)
  const raw = JSON.stringify(exported.body)
  assert.ok(!raw.includes('ZEBRA_MARKER_42'), 'the sanitized export must not carry prompt or response bodies')
  assert.ok(!raw.includes('plain answer'))
  const exportedCall = exported.body.calls.find((c: any) => c.id === callId)
  assert.ok(exportedCall, 'the call itself is still listed')
  assert.ok(Array.isArray(exportedCall.contextIds))
  assert.ok(exported.body.claims.every((c: any) => Array.isArray(c.sourceIds)))

  const node = await req(`/api/v1/lineage/nodes/${encodeURIComponent(nodeId)}`)
  assert.equal(node.status, 200)
  assert.equal(node.body.node.id, nodeId)
  assert.ok(Array.isArray(node.body.edges))
  assert.equal((await req('/api/v1/lineage/nodes/no_such_node')).status, 404)

  const call = await req(`/api/v1/llm-calls/${callId}`)
  assert.equal(call.status, 200)
  assert.ok(Array.isArray(call.body.call.context))
  assert.equal((await req('/api/v1/llm-calls/no_such_call')).status, 404)
})

test('http: citation resolution, body validation and idle tracking', async () => {
  const { runtime } = await import('../runtime')
  const { resolveCitations, readJson, trackRequest, waitForIdle } = await import('../http')
  const { z } = await import('zod')
  const p = runtime().get('lin')
  p.store.lineage
    .prepare("INSERT OR REPLACE INTO nodes(id,type,label,meta,created_at) VALUES ('K9','Source','Redis 持久化笔记',?,?)")
    .run(JSON.stringify({ kind: 'kb' }), new Date().toISOString())

  const report = {
    summary: '依据 K9 与 L01 作答。',
    questions: [
      {
        keyPoints: [{ basis: ['K9', { id: 'L01' }, 'K_UNKNOWN'] }],
        sources: ['K9'],
        referenceAnswer: { sources: [{ id: 'K9' }] },
      },
    ],
    sources: ['K9'],
  }
  const out = resolveCitations(p.store, report)
  assert.equal(out.citations.K9.label, 'Redis 持久化笔记')
  assert.equal(out.citations.K9.kind, 'kb')
  assert.equal(out.citations.L01.kind, 'llm')
  assert.equal(out.citations.K_UNKNOWN.label, 'K_UNKNOWN', 'an unknown id keeps a printable fallback')
  assert.equal(out.questions[0].keyPoints[0].basis[0].label, 'Redis 持久化笔记')
  assert.equal(out.questions[0].referenceAnswer.sources[0].id, 'K9')
  assert.deepEqual(resolveCitations(p.store, { summary: 'no ids here' }), { summary: 'no ids here' })

  const schema = z.object({ n: z.number() })
  await assert.rejects(
    () => readJson({ req: { json: async () => { throw new Error('bad') } } } as any, schema),
    (err: any) => err.status === 400 && /invalid JSON/.test(err.message),
  )
  await assert.rejects(
    () => readJson({ req: { json: async () => ({ n: 'not a number' }) } } as any, schema),
    (err: any) => err.status === 400 && /n:/.test(err.message),
  )
  assert.deepEqual(await readJson({ req: { json: async () => ({ n: 3 }) } } as any, schema), { n: 3 })

  assert.equal(await waitForIdle(0), 0)
  const done = trackRequest()
  assert.equal(await waitForIdle(80), 1, 'a held request is reported after the deadline')
  done()
  assert.equal(await waitForIdle(0), 0)
})

test('api: resume lifecycle (import text, versions, activate)', async () => {
  // Pasted Markdown goes through POST /resumes; /resumes/import is the multipart file path.
  const created = await req('/api/v1/resumes', {
    method: 'POST',
    body: JSON.stringify({
      text: '# 张三\n后端工程师 · 4 年经验\n\n## 技能\nJava、MySQL\n\n## 项目\n### 在线迁移\n角色：负责人\n- 零资损',
      track: 'backend',
      sourceName: 'pasted-resume.md',
    }),
  })
  assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 160))
  const version = created.body.version ?? created.body.resume ?? created.body
  assert.ok(version, 'import should return the created version')

  const list = await req('/api/v1/resumes')
  assert.equal(list.status, 200)
  assert.ok((list.body.resumes ?? []).length >= 1)

  const current = await req('/api/v1/resumes/current')
  assert.equal(current.status, 200)

  const id = (list.body.resumes ?? [])[0]?.id
  if (id) {
    const activated = await req(`/api/v1/resumes/${id}/activate`, { method: 'POST', body: '{}' })
    assert.equal(activated.status, 200, JSON.stringify(activated.body).slice(0, 160))
  }

  // Empty text is rejected, and the file endpoint requires a file.
  const bad = await req('/api/v1/resumes', { method: 'POST', body: JSON.stringify({ text: '' }) })
  assert.equal(bad.status, 400)
  const noFile = await req('/api/v1/resumes/import', { method: 'POST', body: '{}' })
  assert.equal(noFile.status, 400)
})

test('api: knowledge search returns hits and never ships embeddings', async () => {
  const res = await req('/api/v1/kb/search?q=AOF&topK=3')
  assert.equal(res.status, 200)
  const hits = res.body.hits ?? []
  assert.ok(Array.isArray(hits))
  for (const h of hits) assert.equal(h.embedding, undefined, 'embedding must not leave the host')
  if (hits.length) {
    assert.ok(typeof hits[0].text === 'string')
    assert.ok(hits[0].id, 'hit needs an id for the lineage chip')
  }
})

test('api: memory endpoints are Profile-scoped and shaped', async () => {
  const mem = await req('/api/v1/memory')
  assert.equal(mem.status, 200)
  assert.ok(Array.isArray(mem.body.blocks))

  const reflection = await req('/api/v1/memory/reflections', { method: 'POST', body: JSON.stringify({ text: '这次复盘学到的：先讲目标与约束', tags: ['手动'] }) })
  assert.equal(reflection.status, 200)

  const search = await req('/api/v1/memory/search?q=复盘')
  assert.equal(search.status, 200)
})

test('api: admin endpoints reject members', async () => {
  const sys = (await import('../runtime')).runtime().system
  sys.updateProfile('chen', { role: 'member' })
  for (const path of ['/api/v1/admin/jobs', '/api/v1/admin/runtime/info', '/api/v1/admin/audit']) {
    const res = await req(path, { token: memberToken })
    assert.equal(res.status, 403, `${path} should be admin-only, got ${res.status}`)
  }
  const okAsAdmin = await req('/api/v1/admin/jobs')
  assert.equal(okAsAdmin.status, 200)
})


test('api: run lifecycle (create, inspect, cancel, resume, events)', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const store = rt.get('lin').store
  const state = {
    phase: 'round',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 't', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const sessionId = store.createSession({ title: 'run test', type: 'fundamentals', config: state.config as any, state: state as any })

  // Unknown agent and unknown session are rejected before any work happens.
  const badAgent = await req('/api/v1/runs', { method: 'POST', body: JSON.stringify({ agent: 'nope', sessionId }) })
  assert.equal(badAgent.status, 400)
  assert.equal(badAgent.body.code, 'bad_agent')

  const badSession = await req('/api/v1/runs', { method: 'POST', body: JSON.stringify({ agent: 'judge', sessionId: 's_missing' }) })
  assert.equal(badSession.status, 404)

  // A real run against the deterministic mock provider.
  const created = await req('/api/v1/runs', { method: 'POST', body: JSON.stringify({ agent: 'turn-analyst', sessionId, task: { answer: 'x' }, taskLabel: 'api test' }) })
  assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 160))
  const runId = created.body.runId as string
  assert.ok(runId)

  const fetched = await req(`/api/v1/runs/${runId}`)
  assert.equal(fetched.status, 200)
  assert.equal(fetched.body.run.agent, 'turn-analyst')
  assert.ok(Array.isArray(fetched.body.events), 'events must be an array')
  assert.ok(fetched.body.events.some((e: any) => e.type === 'run.started'), 'run.started must be recorded')

  // cancel/resume are idempotent no-ops for an unknown id (they must not 500).
  const cancel = await req(`/api/v1/runs/${runId}/cancel`, { method: 'POST', body: '{}' })
  assert.equal(cancel.status, 200)
  // A run with no pending interrupt must not pretend it resumed.
  const resume = await req(`/api/v1/runs/${runId}/resume`, { method: 'POST', body: JSON.stringify({ kind: 'answer', text: 'x' }) })
  assert.equal(resume.status, 409, 'resume without a pending interrupt is a conflict, not a silent ok')
  assert.equal(resume.body.code, 'no_pending_interrupt')
  const missingRun = await req('/api/v1/runs/run_missing/resume', { method: 'POST', body: '{}' })
  assert.equal(missingRun.status, 404)

  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})

test('api: run event stream sends SSE headers and replays from last-event-id', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const store = rt.get('lin').store
  const state = {
    phase: 'round',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const sessionId = store.createSession({ title: 'sse test', type: 'fundamentals', config: state.config as any, state: state as any })
  const created = await req('/api/v1/runs', { method: 'POST', body: JSON.stringify({ agent: 'turn-analyst', sessionId, task: { answer: 'y' } }) })
  const runId = created.body.runId as string

  const controller = new AbortController()
  const res = await app.request(`/api/v1/runs/${runId}/events?audience=debug&fromSeq=0`, {
    headers: { host: HOST, authorization: `Bearer ${token}` },
    signal: controller.signal,
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)

  // Read a little of the stream, then abort: the handler must close cleanly.
  const reader = res.body!.getReader()
  const { value } = await reader.read()
  const chunk = new TextDecoder().decode(value ?? new Uint8Array())
  assert.match(chunk, /event:|data:/)
  controller.abort()
  await reader.cancel().catch(() => {})

  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})


test('api: shared collection ACL is enforced per permission level', async () => {
  // Seeded: lin = admin owner, chen = use (read-only) on team-interview.
  const asOwner = await req('/api/v1/kb/collections/team-interview/acl')
  assert.equal(asOwner.status, 200, JSON.stringify(asOwner.body).slice(0, 140))
  const rows = asOwner.body.acl ?? []
  assert.ok(rows.some((r: any) => r.profile_id === 'lin' && r.permission === 'admin'))
  assert.ok(rows.some((r: any) => r.profile_id === 'chen' && r.permission === 'use'))

  // A member with only `use` must not be able to read the ACL or change it.
  const asMember = await req('/api/v1/kb/collections/team-interview/acl', { token: memberToken })
  assert.equal(asMember.status, 403)

  const memberGrant = await req('/api/v1/kb/collections/team-interview/acl/chen', {
    method: 'PUT',
    token: memberToken,
    body: JSON.stringify({ permission: 'admin' }),
  })
  assert.ok(memberGrant.status >= 400, `member must not escalate itself, got ${memberGrant.status}`)

  // The owner can grant, and the grant is visible.
  const grant = await req('/api/v1/kb/collections/team-interview/acl/chen', { method: 'PUT', body: JSON.stringify({ permission: 'edit' }) })
  assert.equal(grant.status, 200)
  const after = await req('/api/v1/kb/collections/team-interview/acl')
  assert.ok((after.body.acl ?? []).some((r: any) => r.profile_id === 'chen' && r.permission === 'edit'))

  // Unknown target profile is a clean 404, not a silent grant.
  const unknown = await req('/api/v1/kb/collections/team-interview/acl/ghost', { method: 'PUT', body: JSON.stringify({ permission: 'use' }) })
  assert.equal(unknown.status, 404)

  // Restore the seeded permission so later runs start from the same state.
  await req('/api/v1/kb/collections/team-interview/acl/chen', { method: 'PUT', body: JSON.stringify({ permission: 'use' }) })

  // A member can never see a collection they have no grant on.
  const noGrant = await req('/api/v1/kb/collections/does-not-exist/acl', { token: memberToken })
  assert.equal(noGrant.status, 404)
})

test('api: shared collection rejects unknown permission values', async () => {
  const bad = await req('/api/v1/kb/collections/team-interview/acl/chen', { method: 'PUT', body: JSON.stringify({ permission: 'superuser' }) })
  assert.equal(bad.status, 400)
  const missing = await req('/api/v1/kb/collections/team-interview/acl/chen', { method: 'PUT', body: '{}' })
  assert.equal(missing.status, 400)
})

test('api: knowledge collections and documents are shaped for the UI', async () => {
  const res = await req('/api/v1/kb/collections')
  assert.equal(res.status, 200)
  const cols = res.body.collections ?? []
  assert.ok(Array.isArray(cols) && cols.length > 0, 'expected at least one collection')
  for (const c of cols) {
    assert.ok(c.id && typeof c.name === 'string')
    assert.equal(typeof c.documents, 'number')
    assert.equal(typeof c.chunks, 'number')
  }
  // Private collections report owner; shared ones carry a permission.
  assert.ok(cols.some((c: any) => c.permission === 'owner' || c.shared === 1))
  const docs = res.body.documents ?? []
  for (const d of docs.slice(0, 5)) {
    assert.ok(d.id && d.title !== undefined)
    assert.equal(typeof d.chunks, 'number')
  }
  // The document list is a page (the UI only shows the newest few hundred); stats carry the
  // totals, so they must be at least as large as the page and never smaller.
  assert.ok(res.body.stats.documents >= docs.length, 'stats.documents covers at least the page')
  assert.ok(docs.length <= 500, 'the default page is capped at 500 documents')
  // Every document on the page belongs to a collection that is listed.
  const ids = new Set(cols.map((c) => c.id))
  for (const d of docs.slice(0, 20)) assert.ok(ids.has(d.collection_id), 'document belongs to a listed collection')
})


test('api: kb import writes chunks and is searchable, then deletable', async () => {
  const marker = `验收-${Date.now()}`
  const imported = await req('/api/v1/kb/import', {
    method: 'POST',
    body: JSON.stringify({
      collectionId: 'backend',
      path: `inbox/${marker}.md`,
      title: `导入验收 ${marker}`,
      content: `# ${marker}\n\n这是一段用于验收导入链路的正文，关键词 ${marker} 只出现在这里。\n\n## 小节\n- 第一条\n- 第二条`,
    }),
  })
  assert.equal(imported.status, 200, JSON.stringify(imported.body).slice(0, 160))
  assert.ok(imported.body.documentId)
  assert.ok(Array.isArray(imported.body.chunks) && imported.body.chunks.length >= 1)
  assert.equal(imported.body.shared, false)

  // The new text must be retrievable straight away (FTS index updated in the same call).
  const search = await req(`/api/v1/kb/search?q=${encodeURIComponent(marker)}&topK=5`)
  assert.equal(search.status, 200)
  const hits = search.body.hits ?? []
  // Search always returns its topK (fuzzy fallback), so assert on the ids instead of a count.
  const own = new Set(imported.body.chunks as string[])
  assert.ok(hits.some((h: any) => own.has(h.id)), 'imported chunks should be searchable')

  // Chunks of the document are listed with heading paths.
  const chunks = await req(`/api/v1/kb/documents/${imported.body.documentId}/chunks`)
  assert.equal(chunks.status, 200)
  assert.ok((chunks.body.chunks ?? []).length >= 1)

  // Delete removes the document and its chunks.
  const del = await req(`/api/v1/kb/documents/${imported.body.documentId}`, { method: 'DELETE' })
  assert.equal(del.status, 200, JSON.stringify(del.body).slice(0, 140))
  const after = await req(`/api/v1/kb/search?q=${encodeURIComponent(marker)}&topK=5`)
  const leftovers = (after.body.hits ?? []).filter((h: any) => own.has(h.id))
  assert.equal(leftovers.length, 0, 'deleted chunks must leave the index')
  const gone = await req(`/api/v1/kb/documents/${imported.body.documentId}/chunks`)
  assert.equal(gone.status, 404, 'deleted document should 404')

  // Invalid payloads are rejected before anything is written.
  const bad = await req('/api/v1/kb/import', { method: 'POST', body: JSON.stringify({ collectionId: 'backend', path: 'x.md', title: 'x', content: '' }) })
  assert.equal(bad.status, 400)
})

test('api: importing into a shared collection requires a grant', async () => {
  const marker = `共享验收-${Date.now()}`
  // chen has `use` (read-only) on team-interview, so an import must be refused.
  const denied = await req('/api/v1/kb/import', {
    token: memberToken,
    method: 'POST',
    body: JSON.stringify({ collectionId: 'team-interview', path: `x/${marker}.md`, title: marker, content: `# ${marker}\n正文` }),
  })
  assert.ok(denied.status >= 400, `read-only member imported into a shared collection: ${denied.status}`)

  // The owner can import; the response marks it as shared.
  const ok = await req('/api/v1/kb/import', {
    method: 'POST',
    body: JSON.stringify({ collectionId: 'team-interview', path: `x/${marker}.md`, title: marker, content: `# ${marker}\n正文内容用于验收共享导入。` }),
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.shared, true)
})

test('api: asr glossary round-trips and rejects oversized input', async () => {
  const before = await req('/api/v1/settings/asr-glossary')
  assert.equal(before.status, 200)
  const original = String(before.body.glossary ?? '')

  const saved = await req('/api/v1/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary: '雪崩=>缓存雪崩, 死信=>死信件' }) })
  assert.equal(saved.status, 200)
  const after = await req('/api/v1/settings/asr-glossary')
  assert.match(String(after.body.glossary), /雪崩=>缓存雪崩/)
  assert.ok(Array.isArray(after.body.terms))

  const tooLong = await req('/api/v1/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary: 'x'.repeat(4001) }) })
  assert.equal(tooLong.status, 400)

  await req('/api/v1/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary: original }) })
})


test('api: judge calibration compares model scores with human labels', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 3, project: 0, coding: 0 } },
    questions: [],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'calibration', type: 'fundamentals', config: state.config as any, state: state as any })
  // Model scored 80 / 60 / 40; the human disagrees by a constant +10 and agrees on order.
  store.updateSession(id, {
    status: 'completed',
    phase: 'ended',
    report: {
      score: 60,
      questions: [
        { questionId: 'q1', score: 80, stem: 'a' },
        { questionId: 'q2', score: 60, stem: 'b' },
        { questionId: 'q3', score: 40, stem: 'c' },
      ],
    } as any,
  })

  const res = await req('/api/v1/eval/judge', {
    method: 'POST',
    body: JSON.stringify({
      labels: [
        { sessionId: id, questionId: 'q1', score: 90 },
        { sessionId: id, questionId: 'q2', score: 70 },
        { sessionId: id, questionId: 'q3', score: 50 },
      ],
    }),
  })
  assert.equal(res.status, 200)
  const c = res.body.calibration
  assert.equal(c.labels, 3)
  assert.equal(c.matched, 3)
  assert.equal(c.missing, 0)
  // model is consistently 10 lower than the human
  assert.equal(c.bias, -10)
  assert.equal(c.mae, 10)
  assert.equal(c.maxError, 10)
  // perfect agreement on ordering
  assert.equal(Math.round(c.correlation * 100) / 100, 1)
  assert.equal(c.rows.length, 3)
  for (const r of c.rows) assert.equal(r.delta, r.model - r.human)

  // A label pointing at an unknown question is counted as missing, not silently dropped.
  const partial = await req('/api/v1/eval/judge', {
    method: 'POST',
    body: JSON.stringify({
      labels: [
        { sessionId: id, questionId: 'q1', score: 90 },
        { sessionId: id, questionId: 'nope', score: 10 },
        { sessionId: 's_ghost', questionId: 'q1', score: 10 },
      ],
    }),
  })
  assert.equal(partial.status, 200)
  assert.equal(partial.body.calibration.matched, 1)
  assert.equal(partial.body.calibration.missing, 2)

  // Empty and malformed label sets are rejected by the schema.
  const empty = await req('/api/v1/eval/judge', { method: 'POST', body: JSON.stringify({ labels: [] }) })
  assert.equal(empty.status, 400)
  const badScore = await req('/api/v1/eval/judge', { method: 'POST', body: JSON.stringify({ labels: [{ sessionId: id, questionId: 'q1', score: 'high' }] }) })
  assert.equal(badScore.status, 400)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})

test('api: calibration with a single label reports zero correlation, not NaN', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'calibration one', type: 'fundamentals', config: state.config as any, state: state as any })
  store.updateSession(id, { status: 'completed', phase: 'ended', report: { score: 70, questions: [{ questionId: 'q1', score: 70 }] } as any })
  const res = await req('/api/v1/eval/judge', { method: 'POST', body: JSON.stringify({ labels: [{ sessionId: id, questionId: 'q1', score: 70 }] }) })
  assert.equal(res.status, 200)
  assert.equal(res.body.calibration.correlation, 0)
  assert.ok(Number.isFinite(res.body.calibration.mae))
  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})


test('judge calibration: parseLabels validates the label file', async () => {
  const { parseLabels } = await import('../capabilities/judge-calibration')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-labels-'))
  try {
    const good = path.join(dir, 'good.jsonl')
    fs.writeFileSync(good, [
      '{"sessionId":"s1","questionId":"q1","score":80}',
      '',
      '{"sessionId":"s1","questionId":"q2","score":60,"note":"too harsh"}',
    ].join('\n'))
    const rows = parseLabels(good)
    assert.equal(rows.length, 2, 'blank lines are ignored')
    assert.equal(rows[0].questionId, 'q1')
    assert.equal(rows[1].note, 'too harsh')
    assert.equal(typeof rows[0].score, 'number')

    const missingField = path.join(dir, 'bad.jsonl')
    fs.writeFileSync(missingField, '{"sessionId":"s1","questionId":"q1"}\n')
    assert.throws(() => parseLabels(missingField), /line 1: expected/)

    const notJson = path.join(dir, 'notjson.jsonl')
    fs.writeFileSync(notJson, 'not json\n')
    assert.throws(() => parseLabels(notJson))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


test('api: report records skipped questions and keeps the full answer thread', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const questions = [
    { id: 'q1', type: 'fundamentals', topic: 'A', stem: 'a', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
    { id: 'q2', type: 'fundamentals', topic: 'B', stem: 'b', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
    { id: 'q3', type: 'coding', topic: 'C', stem: 'c', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
  ]
  const state = {
    phase: 'round',
    config: { type: 'mixed', counts: { fundamentals: 2, project: 0, coding: 1 } },
    questions,
    index: 0,
    followUps: 2,
    // Two turns on q1, nothing on q2/q3.
    answers: [
      { questionId: 'q1', text: '第一轮作答', inputMode: 'text', at: new Date().toISOString() },
      { questionId: 'q1', text: '第二轮补充', inputMode: 'text', at: new Date().toISOString() },
    ],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [{ questionId: 'q1', score: 70, confidence: 'medium', keyPoints: [], dimensions: [] }],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'progress test', type: 'mixed', config: state.config as any, state: state as any })

  // finish() re-judges via the coach agent; the mock provider makes this deterministic.
  await req(`/api/v1/sessions/${id}/end`, { method: 'POST', body: '{}' })
  const res = await req(`/api/v1/sessions/${id}`)
  const report = res.body.session.report
  assert.ok(report, 'report should exist')

  const progress = report.progress
  assert.ok(progress, 'report.progress is required')
  assert.equal(progress.planned, 3, 'planned counts every generated question')

  // The citation summary must expose the claim total so the UI can show a real rate
  // instead of a per-question "coverage" that hides unverified claims.
  const counts = report.citationCounts
  assert.ok(counts, 'citationCounts is required')
  assert.equal(
    counts.claims,
    counts.verified + counts.partial + counts.unsupported,
    'claims total must equal the sum of its buckets',
  )
  assert.equal(progress.scored, 1, 'only q1 has a score')
  assert.equal(progress.skipped.length, 2, 'q2 and q3 were never answered')
  const skippedIds = progress.skipped.map((k: any) => k.questionId).sort()
  assert.deepEqual(skippedIds, ['q2', 'q3'])
  for (const k of progress.skipped) assert.ok(k.topic, 'skipped entries carry a topic for the UI')

  // The report keeps every turn of the answered question, not just the last one.
  const q1 = report.questions.find((q: any) => q.questionId === 'q1')
  assert.ok(q1, 'answered question should be in the report')
  assert.match(String(q1.answer), /第一轮作答/)
  assert.match(String(q1.answer), /第二轮补充/)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})


test('api: spaced repetition moves due date by rating and logs every review', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const sessionId = store.createSession({
    title: 'review test',
    type: 'fundamentals',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } } as any,
    state: { phase: 'ended', questions: [], answers: [], scores: [] } as any,
  })

  // Two items: one due tomorrow, one with a JD gap.
  const { consolidateSession } = await import('../capabilities/memory')
  consolidateSession(
    store,
    sessionId,
    {
      score: 55,
      verdict: 'v',
      summary: 's',
      strengths: [],
      improvements: [],
      typeScores: [],
      questions: [{ questionId: 'q1', topic: '缓存穿透', stem: 'x', type: 'fundamentals', score: 42, confidence: 'low', answer: '', keyPoints: [], referenceAnswer: { text: '', sources: [] }, improvements: [], sources: [] } as any],
      dimensions: [],
      costUsd: 0,
      tokens: 0,
      generatedAt: new Date().toISOString(),
    },
    ['消息队列可靠性', '索引优化'],
  )
  const queue = store.db.prepare('SELECT * FROM review_queue ORDER BY created_at DESC').all() as any[]
  assert.ok(queue.length >= 3, `expected worst-question + 2 JD gaps, got ${queue.length}`)
  assert.ok(queue.some((r: any) => r.kp_id === '缓存穿透'), 'worst question should be queued')
  assert.ok(queue.some((r: any) => String(r.kp_id).startsWith('JD · ')), 'JD gap should be queued')

  const item = queue.find((r: any) => r.kp_id === '缓存穿透')
  const before = item.stability

  // `again` pulls the item back to ~5 hours and lowers stability.
  const again = await req(`/api/v1/memory/review/${item.id}`, { method: 'POST', body: JSON.stringify({ rating: 'again' }) })
  assert.equal(again.status, 200)
  const a = again.body.review
  assert.equal(a.rating, 'again')
  assert.ok(a.stability < Number(before), 'again must reduce stability')
  assert.equal(a.intervalDays, 0.2)
  const dueIn = (Date.parse(a.dueAt) - Date.now()) / 3600_000
  assert.ok(dueIn > 0 && dueIn < 7, `again should reschedule within hours, got ${dueIn.toFixed(1)}h`)

  // `easy` pushes it out by days and raises stability.
  const easy = await req(`/api/v1/memory/review/${item.id}`, { method: 'POST', body: JSON.stringify({ rating: 'easy' }) })
  const e = easy.body.review
  assert.ok(e.stability > a.stability, 'easy must increase stability')
  assert.ok(e.intervalDays >= 1)
  assert.equal(e.difficulty < a.difficulty, true, 'easy lowers difficulty')

  // Every review is logged, and stats reflect both ratings.
  const mem = await req('/api/v1/memory')
  assert.equal(mem.status, 200)
  const log = (mem.body.reviewLog ?? []).filter((r: any) => r.review_id === item.id)
  assert.equal(log.length, 2, 'each rating must be appended to the review log')
  assert.equal(mem.body.reviewStats.byRating.again >= 1, true)
  assert.equal(mem.body.reviewStats.byRating.easy >= 1, true)
  assert.ok(mem.body.reviewStats.total >= 2)

  // Unknown rating and unknown item are rejected cleanly.
  const badRating = await req(`/api/v1/memory/review/${item.id}`, { method: 'POST', body: JSON.stringify({ rating: 'perfect' }) })
  assert.equal(badRating.status, 400)
  const missing = await req('/api/v1/memory/review/rq_missing', { method: 'POST', body: JSON.stringify({ rating: 'good' }) })
  assert.equal(missing.status, 404)

  // Clean up only this test's queue rows.
  store.db.prepare('DELETE FROM review_queue WHERE session_id = ?').run(sessionId)
  store.db.prepare("DELETE FROM review_log WHERE review_id IN (SELECT id FROM review_queue WHERE session_id = ?)").run(sessionId)
  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})

test('api: learner mastery follows observations and stays bounded', async () => {
  const { runtime } = await import('../runtime')
  const { updateLearnerModel } = await import('../capabilities/memory')
  const store = runtime().get('lin').store
  const sessionId = store.createSession({
    title: 'mastery test',
    type: 'fundamentals',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } } as any,
    state: { phase: 'ended', questions: [], answers: [], scores: [] } as any,
  })
  const kp = `验收·主控-${Date.now()}`
  const question = { id: 'q1', topic: kp, keyPoints: [{ point: 'p', weight: 1 }], knowledgePointIds: [kp] } as any
  const score = { questionId: 'q1', score: 90, confidence: 'high', keyPoints: [{ point: 'p', verdict: 'hit', weight: 1 }], dimensions: [] } as any

  for (let i = 0; i < 6; i += 1) updateLearnerModel(store, sessionId, question, score)
  const high = store.db.prepare('SELECT mastery FROM learner_kp WHERE kp_id = ?').get(kp) as any
  assert.ok(high, 'learner row should be created on first observation')
  assert.ok(Number(high.mastery) > 0.5 && Number(high.mastery) <= 0.98, `mastery should rise but stay bounded, got ${high.mastery}`)

  // A run of misses must pull mastery back down, never below the floor.
  const miss = { ...score, score: 10, keyPoints: [{ point: 'p', verdict: 'miss', weight: 1 }] } as any
  for (let i = 0; i < 25; i += 1) updateLearnerModel(store, sessionId, question, miss)
  const low = store.db.prepare('SELECT mastery FROM learner_kp WHERE kp_id = ?').get(kp) as any
  assert.ok(Number(low.mastery) < Number(high.mastery), 'repeated misses must lower mastery')
  assert.ok(Number(low.mastery) >= 0.05, `mastery floor is 0.05, got ${low.mastery}`)

  const snap = store.db.prepare('SELECT COUNT(*) AS n FROM kp_snapshots WHERE session_id = ?').get(sessionId) as any
  assert.ok(Number(snap.n) >= 1, 'each update should leave a snapshot')

  store.db.prepare('DELETE FROM learner_kp WHERE kp_id = ?').run(kp)
  store.db.prepare('DELETE FROM kp_snapshots WHERE kp_id = ?').run(kp)
  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})


test('api: memory blocks can be edited and deleted, with 404 on unknown ids', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const before = (await req('/api/v1/memory')).body.blocks ?? []
  assert.ok(before.length > 0, 'seeded Profile should have core blocks')
  const block = before[0]

  const patched = await req(`/api/v1/memory/blocks/${block.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ body: '编辑后的正文', pinned: true }),
  })
  assert.equal(patched.status, 200, JSON.stringify(patched.body).slice(0, 140))
  assert.equal(patched.body.block.body, '编辑后的正文')
  assert.equal(Number(patched.body.block.pinned), 1)

  // Partial patch must not clear the other field.
  const pinOnly = await req(`/api/v1/memory/blocks/${block.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: false }) })
  assert.equal(pinOnly.status, 200)
  assert.equal(pinOnly.body.block.body, '编辑后的正文', 'omitted body must be preserved')
  assert.equal(Number(pinOnly.body.block.pinned), 0)

  const empty = await req(`/api/v1/memory/blocks/${block.id}`, { method: 'PATCH', body: JSON.stringify({ body: '' }) })
  assert.equal(empty.status, 400, 'empty body is rejected by the schema')

  const missingPatch = await req('/api/v1/memory/blocks/mb_missing', { method: 'PATCH', body: JSON.stringify({ pinned: true }) })
  assert.equal(missingPatch.status, 404)
  const missingDelete = await req('/api/v1/memory/blocks/mb_missing', { method: 'DELETE' })
  assert.equal(missingDelete.status, 404)

  // Restore the original block so the seeded Profile is unchanged.
  store.db.prepare('UPDATE memory_blocks SET body = ?, pinned = ?, updated_at = ? WHERE id = ?').run(block.body, block.pinned ?? 0, new Date().toISOString(), block.id)
})

test('api: memory view filters review items by session and paginates', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const sessionId = store.createSession({
    title: 'memory filter',
    type: 'fundamentals',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } } as any,
    state: { phase: 'ended', questions: [], answers: [], scores: [] } as any,
  })
  store.db
    .prepare('INSERT INTO review_queue(id,session_id,kp_id,due_at,reason,stability,difficulty,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('rq_scope_test', sessionId, '验收·过滤', new Date().toISOString(), 'test', 1.2, 6, new Date().toISOString())

  const scoped = await req(`/api/v1/memory?sessionId=${sessionId}`)
  assert.equal(scoped.status, 200)
  const rows = scoped.body.review ?? []
  assert.equal(rows.length, 1, 'only this session\'s queue item should come back')
  assert.equal(rows[0].id, 'rq_scope_test')
  assert.ok(scoped.body.reviewTotal >= 1)

  const paged = await req('/api/v1/memory?limit=1&offset=0')
  assert.equal(paged.status, 200)
  assert.ok((paged.body.review ?? []).length <= 1, 'limit is honoured')

  store.db.prepare('DELETE FROM review_queue WHERE id = ?').run('rq_scope_test')
  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})


test('api: asr transcribe without audio falls back and is editable', async () => {
  const created = await req('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({ config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 }, durationMin: 5 } }),
  })
  const sessionId = created.body.sessionId as string

  // No audio: the endpoint returns an editable draft instead of failing.
  const draft = await req('/api/v1/asr/transcribe', { method: 'POST', body: JSON.stringify({ sessionId }) })
  assert.equal(draft.status, 200, JSON.stringify(draft.body).slice(0, 160))
  assert.equal(typeof draft.body.text, 'string')
  assert.ok(draft.body.text.length > 10)
  assert.equal(draft.body.editable, true)
  assert.equal(draft.body.engine, 'mock-asr')

  // Explicit text is passed through the glossary corrector.
  const withText = await req('/api/v1/asr/transcribe', { method: 'POST', body: JSON.stringify({ sessionId, text: '我用本地消息表做补偿，配合对账' }) })
  assert.equal(withText.status, 200)
  assert.match(String(withText.body.text), /本地消息表/)

  // Audio without a DeepSeek key is an explicit 400, not a silent fake transcript.
  const form = new FormData()
  form.set('sessionId', sessionId)
  form.set('audio', new Blob([new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0])], { type: 'audio/wav' }), 'x.wav')
  const noKey = await app.request('/api/v1/asr/transcribe', { method: 'POST', headers: { host: HOST, authorization: `Bearer ${token}` }, body: form })
  const noKeyBody = (await noKey.json()) as any
  const hasDeepseekKey = Boolean((await import('../runtime')).runtime().system.providerKey('deepseek'))
  if (hasDeepseekKey) {
    // A real key would attempt a network call; only assert it is not a mock transcript.
    assert.ok([200, 502].includes(noKey.status))
  } else {
    assert.equal(noKey.status, 400)
    assert.equal(noKeyBody.code, 'asr_not_configured')
  }

  // Oversized uploads are rejected before any work happens.
  const big = new FormData()
  big.set('audio', new Blob([new Uint8Array(13 * 1024 * 1024)], { type: 'audio/wav' }), 'big.wav')
  const tooBig = await app.request('/api/v1/asr/transcribe', { method: 'POST', headers: { host: HOST, authorization: `Bearer ${token}` }, body: big })
  assert.equal(tooBig.status, 413)
  const tooBigBody = (await tooBig.json()) as any
  assert.equal(tooBigBody.code, 'audio_too_large')

  const recs = await req(`/api/v1/sessions/${sessionId}/recordings`)
  assert.equal(recs.status, 200)
  assert.ok(Array.isArray(recs.body.recordings))
  const missingRecs = await req('/api/v1/sessions/s_nope/recordings')
  assert.equal(missingRecs.status, 404)

  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})

test('api: kb eval set round-trips and scores retrieval', async () => {
  const created = await req('/api/v1/kb/eval/sets', {
    method: 'POST',
    body: JSON.stringify({
      name: `验收集 ${Date.now()}`,
      golden: [{ query: '本地消息表 双写', relevant: ['K7'] }],
    }),
  })
  assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 160))
  const id = created.body.set?.id
  assert.ok(id, 'eval set should return its id')

  const list = await req('/api/v1/kb/eval/sets')
  assert.equal(list.status, 200)
  assert.ok((list.body.sets ?? []).some((s: any) => s.id === id))

  const run = await req(`/api/v1/kb/eval/sets/${id}/run`, { method: 'POST', body: JSON.stringify({ topK: 5 }) })
  assert.equal(run.status, 200, JSON.stringify(run.body).slice(0, 200))
  const metrics = run.body.metrics ?? run.body.result ?? {}
  assert.ok(metrics, 'run should report metrics')
  // recall/mrr are ratios; a NaN here would mean the golden set was not matched at all.
  for (const key of ['recall', 'mrr', 'ndcg']) {
    const v = (metrics as any)[key]
    if (v !== undefined) assert.ok(Number.isFinite(Number(v)), `${key} must be a finite number, got ${v}`)
  }

  const unknown = await req('/api/v1/kb/eval/sets/eval_missing/run', { method: 'POST', body: '{}' })
  assert.equal(unknown.status, 404)

  const badSet = await req('/api/v1/kb/eval/sets', { method: 'POST', body: JSON.stringify({ name: 'x', golden: [] }) })
  assert.equal(badSet.status, 400)

  // Inline evaluation (no saved set) must work on the same shape.
  const inline = await req('/api/v1/kb/eval', { method: 'POST', body: JSON.stringify({ golden: [{ query: '双写一致性', relevant: ['K7'] }], topK: 3 }) })
  assert.equal(inline.status, 200)
  assert.ok(inline.body.eval, 'inline eval should return a result')

  const store = (await import('../runtime')).runtime().get('lin').store
  store.db.prepare('DELETE FROM kb_eval_sets WHERE id = ?').run(id)
  store.db.prepare('DELETE FROM kb_eval_runs WHERE set_id = ?').run(id)
})


test('api: profile list is public but only admins see role and last use', async () => {
  // The lock screen needs the list before any token exists.
  const anon = await app.request('/api/v1/profiles', { headers: { host: HOST } })
  assert.equal(anon.status, 200, 'lock screen must be able to list profiles')
  const anonBody = (await anon.json()) as any
  const anonRow = anonBody.profiles?.[0]
  assert.ok(anonRow?.id && anonRow?.name, 'public rows carry id and name')
  assert.equal(anonRow.role, undefined, 'role is admin-only')
  assert.equal(anonRow.title, undefined, 'title is admin-only')
  assert.equal(anonRow.lastUsed, undefined, 'last use is admin-only')
  assert.equal(typeof anonRow.hasPin, 'boolean', 'the lock screen needs to know if a PIN is required')

  // A member is not an admin.
  const asMember = await app.request('/api/v1/profiles', { headers: { host: HOST, authorization: `Bearer ${memberToken}` } })
  const memberRow = ((await asMember.json()) as any).profiles?.[0]
  assert.equal(memberRow.role, undefined, 'members must not learn other profiles roles')

  // An admin gets the management view.
  const asAdmin = await req('/api/v1/profiles')
  assert.equal(asAdmin.status, 200)
  const adminRow = (asAdmin.body.profiles ?? [])[0]
  assert.ok(adminRow?.role, 'admin rows expose role')
  assert.ok(['admin', 'member'].includes(adminRow.role))
  assert.equal(typeof adminRow.hasPin, 'boolean')
  // The seeded profiles must both be present; the admin table was empty before this route existed.
  assert.ok((asAdmin.body.profiles ?? []).length >= 2)
  assert.equal(typeof asAdmin.body.onboardingDone, 'boolean')
  // Admins also get the numbers the management table renders; they used to be hardcoded 0.
  assert.equal(typeof adminRow.sessions, 'number')
  assert.equal(typeof adminRow.diskBytes, 'number')
  const linRow = (asAdmin.body.profiles ?? []).find((p: any) => p.id === 'lin')
  assert.ok(linRow.sessions >= 0)
  assert.ok(linRow.diskBytes > 0, 'a profile with data must report a non-zero size')
  // Public rows must not leak the management numbers either.
  assert.equal(anonRow.sessions, undefined)
  assert.equal(anonRow.diskBytes, undefined)
})


test('api: a fresh Profile reports no mastery and no average before any interview', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  // A brand-new Profile has seeded knowledge points, but none of them were practised.
  const practiced = (store.db.prepare('SELECT COUNT(*) AS n FROM learner_kp WHERE attempts > 0').get() as any).n
  const overview = await req('/api/v1/overview')
  assert.equal(overview.status, 200)
  if (Number(practiced) === 0) {
    assert.equal(overview.body.mastery, null, 'mastery must be null when nothing was practised')
  }
  // avgScore is derived from completed sessions only; it is null when there are none.
  if (Number(overview.body.completed) === 0) assert.equal(overview.body.avgScore, null)
  // No fabricated streak / week / review counts on an empty history.
  assert.equal(typeof overview.body.streak, 'number')
  assert.equal(typeof overview.body.week, 'number')
  assert.ok(Number(overview.body.streak) >= 0)
})


test('api: heatmap metrics stay null until something is practised', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const before = (store.db.prepare('SELECT COUNT(*) AS n FROM learner_kp WHERE attempts > 0').get() as any).n
  const res = await req('/api/v1/heatmap')
  assert.equal(res.status, 200)
  const m = res.body.metrics
  assert.equal(typeof m.coverage, 'number')
  assert.equal(typeof m.total, 'number')
  assert.equal(typeof m.practised, 'number')
  assert.equal(m.practised, Number(before), 'practised must count attempts > 0')
  if (m.practised === 0) {
    assert.equal(m.mastery, null, 'mastery is null when nothing was practised, not 0 %')
    assert.equal(m.highConfidence, 0)
  } else {
    assert.ok(Number.isFinite(Number(m.mastery)))
    assert.ok(Number(m.mastery) >= 0 && Number(m.mastery) <= 1)
  }
  // The seeded priors must never be counted as practice.
  assert.ok(m.total >= m.practised)
})

test('api: health advertises the host and port it is actually bound to', async () => {
  const res = await app.request('/api/v1/health', { headers: { host: HOST } })
  assert.equal(res.status, 200)
  const body = (await res.json()) as any
  assert.equal(typeof body.host, 'string')
  assert.equal(typeof body.port, 'number')
  // Tests run with IFG_PORT=0 (ephemeral), so only the type and non-negativity are asserted.
  assert.ok(body.port >= 0)
  assert.ok(body.host.length > 0)
})


test('api: boot reconciliation un-sticks sessions whose background run died', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const p = rt.get('lin')
  const store = p.store

  const mk = (phase: string, extra: Record<string, unknown> = {}) =>
    store.createSession({
      title: `stuck ${phase}`,
      type: 'fundamentals',
      config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } } as any,
      state: { phase, config: { type: 'fundamentals' }, questions: [], answers: [], scores: [], index: 0, counters: {}, ...extra } as any,
    })
  const preparing = mk('planning')
  const judging = mk('judging')
  const reported = mk('coaching', { report: { score: 60, verdict: 'x', summary: 's', questions: [] } })

  const out = p.engine.reconcileInterrupted()
  assert.ok(out.paused >= 2, 'planning and report-less judging sessions must be paused')
  assert.ok(out.finished >= 1, 'a session whose report already landed must be settled')

  const a = store.getSession(preparing)!
  assert.equal(a.status, 'paused')
  assert.equal(JSON.parse(a.state).phase, 'paused')
  const eventsA = store.eventsSince(preparing, 0, ['candidate', 'debug']).map((e: any) => e.type)
  assert.ok(eventsA.includes('PrepareInterrupted'), 'the user must see why it stopped')

  // A crash mid-judge leaves no report: settling it as ended would deadlock the report UI.
  const b = store.getSession(judging)!
  assert.equal(b.status, 'paused')
  assert.equal(JSON.parse(b.state).phase, 'paused')
  const eventsB = store.eventsSince(judging, 0, ['candidate', 'debug']).map((e: any) => e.type)
  assert.ok(eventsB.includes('SessionRecovered'), 'the candidate must see the recovery')

  const c = store.getSession(reported)!
  assert.equal(c.status, 'completed')
  assert.equal(JSON.parse(c.state).phase, 'ended')

  // Running it again is a no-op: nothing is left in a transient phase.
  const again = p.engine.reconcileInterrupted()
  assert.equal(again.paused, 0)
  assert.equal(again.finished, 0)

  for (const id of [preparing, judging, reported]) {
    await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
    await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
  }
})


test('api: an answer that never got scored is flagged after a restart', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const p = rt.get('lin')
  const store = p.store
  const state = {
    phase: 'round',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 't', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0,
    followUps: 0,
    answers: [],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'interrupted answer', type: 'fundamentals', config: state.config as any, state: state as any })
  // Exactly what a crash mid-judge leaves behind: the event exists, the score does not.
  store.appendEvent({ sessionId: id, audience: 'candidate', type: 'AnswerSubmitted', data: { questionId: 'q1', text: '我的作答' } })

  const out = p.engine.reconcileUnscoredAnswers()
  assert.ok(out.interrupted >= 1, 'an unscored answer must be flagged')

  const events = store.eventsSince(id, 0, ['candidate', 'debug']) as any[]
  const flagged = events.find((e) => e.type === 'AnswerInterrupted')
  assert.ok(flagged, 'the candidate must be told the round was not counted')
  assert.equal(flagged.questionId, 'q1')
  assert.match(String(flagged.message), /没有计入/)
  // The note also lands in state so the report can mention it.
  assert.ok(JSON.parse(store.getSession(id)!.state).notes.some((n: string) => n.startsWith('answer interrupted')))

  // Running it again must not duplicate the flag.
  const again = p.engine.reconcileUnscoredAnswers()
  assert.equal(again.interrupted, 0)

  // A scored answer is left alone.
  store.appendEvent({ sessionId: id, audience: 'debug', type: 'ScoreSubmitted', data: { questionId: 'q1', score: { score: 70 } } })
  const third = p.engine.reconcileUnscoredAnswers()
  assert.equal(third.interrupted, 0)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})


test('api: SSE reconnect resumes exactly where it stopped, without gaps or duplicates', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const sessionId = store.createSession({
    title: 'sse resume',
    type: 'fundamentals',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } } as any,
    state: { phase: 'round', questions: [], answers: [], scores: [] } as any,
  })
  const push = (n: number) =>
    store.appendEvent({ sessionId, audience: 'candidate', type: 'Tick', data: { n } })

  const read = async (fromSeq: number, want: number) => {
    const controller = new AbortController()
    const res = await app.request(`/api/v1/sessions/${sessionId}/events?audience=debug&fromSeq=${fromSeq}`, {
      headers: { host: HOST, authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const seqs: number[] = []
    const deadline = Date.now() + 4000
    while (seqs.length < want && Date.now() < deadline) {
      // `reader.read()` blocks forever when the stream has nothing to send, which made this
      // test wait for the server's 15-minute idle break. Race it against a short timer.
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise<{ value?: Uint8Array; done: boolean }>((resolve) =>
          setTimeout(() => resolve({ done: true }), Math.max(50, deadline - Date.now())),
        ),
      ])
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx = buffer.indexOf('\n\n')
      while (idx >= 0) {
        const block = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        const idLine = block.split('\n').find((l) => l.startsWith('id:'))
        if (idLine) seqs.push(Number(idLine.slice(3).trim()))
        idx = buffer.indexOf('\n\n')
      }
    }
    controller.abort()
    await reader.cancel().catch(() => {})
    return seqs
  }

  // Sequence numbers are global per Profile, so track the ones the store assigns.
  const a = push(1).seq
  const b = push(2).seq
  const c = push(3).seq
  const first = await read(0, 3)
  assert.deepEqual(first.slice(0, 3), [a, b, c], `first read should see ${a},${b},${c} — got ${first.join(',')}`)
  const lastSeen = first[first.length - 1]

  // Events that arrive while the client is disconnected.
  const d = push(4).seq
  const e2 = push(5).seq

  const second = await read(lastSeen, 2)
  assert.deepEqual(second, [d, e2], `reconnect must replay only ${d},${e2} — got ${second.join(',')}`)
  assert.ok(!second.includes(lastSeen), 'no duplicate of the last seen event')

  // A cursor already at the end waits instead of replaying anything.
  const third = await read(e2, 1)
  assert.equal(third.length, 0, 'nothing new means nothing replayed')

  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})


test('api: SSRF guard refuses loopback and private targets', async () => {
  const { assertFetchableUrl } = await import('../capabilities/web')
  for (const url of [
    'http://127.0.0.1:8787/api/v1/health',
    'http://localhost:8787/',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.1/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://[::1]/',
    'http://foo.localhost/',
    'file:///etc/passwd',
  ]) {
    await assert.rejects(() => assertFetchableUrl(url), `${url} must be refused`)
  }
  // A public host still resolves fine (no network call happens here).
  const ok = await assertFetchableUrl('https://example.com/')
  assert.equal(ok.hostname, 'example.com')
})

test('api: kb/import-url is blocked for internal addresses', async () => {
  const res = await req('/api/v1/kb/import-url', { method: 'POST', body: JSON.stringify({ url: 'http://127.0.0.1:8787/api/v1/health' }) })
  assert.equal(res.status, 502, 'the fetch layer rejects it before any content is stored')
  assert.match(String(res.body.message), /refusing to fetch/)
})

test('api: oversized request bodies are rejected before buffering', async () => {
  const huge = 'x'.repeat(1024)
  const res = await app.request('/api/v1/kb/import', {
    method: 'POST',
    headers: { host: HOST, authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': String(64 * 1024 * 1024) },
    body: JSON.stringify({ collectionId: 'backend', path: 'x.md', title: 'x', content: huge }),
  })
  assert.equal(res.status, 413)
  const body = (await res.json()) as any
  assert.equal(body.code, 'body_too_large')
  // A normal-sized body still passes the guard.
  const ok = await req('/api/v1/kb/import', { method: 'POST', body: JSON.stringify({ collectionId: 'backend', path: 'ok.md', title: 'ok', content: '# ok\n\n正文' }) })
  assert.equal(ok.status, 200)
  const store = (await import('../runtime')).runtime().get('lin').store
  store.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(ok.body.documentId)
})


test('api: CSV exports neutralise spreadsheet formulas', async () => {
  const { csvCell, csvDocument } = await import('../csv')
  // A leading =, +, -, @ is executed as a formula by spreadsheets even inside quotes.
  assert.equal(csvCell('=HYPERLINK("http://evil","click")'), '"\t=HYPERLINK(""http://evil"",""click"")"')
  assert.equal(csvCell('+1+1'), '"\t+1+1"')
  assert.equal(csvCell('-2+3'), '"\t-2+3"')
  assert.equal(csvCell('@SUM(A1)'), '"\t@SUM(A1)"')
  // Ordinary text is untouched apart from quoting.
  assert.equal(csvCell('kb.acl.update'), '"kb.acl.update"')
  assert.equal(csvCell('say "hi"'), '"say ""hi"""')
  assert.equal(csvCell(undefined), '""')

  const doc = csvDocument(['a', 'b'], [['=cmd', 'ok']])
  assert.ok(doc.startsWith('\ufeff'), 'BOM keeps Excel on UTF-8')
  assert.match(doc, /"\t=cmd"/)
})

test('api: the audit export actually writes neutralised cells', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  // An audit row whose detail starts with a formula.
  rt.system.audit('lin', 'kb.acl.update', 'team-interview:chen', '=HYPERLINK("http://evil","x")')
  const res = await app.request('/api/v1/admin/audit/export', { headers: { host: HOST, authorization: `Bearer ${token}` } })
  assert.equal(res.status, 200)
  const csv = await res.text()
  assert.ok(csv.includes('"\t=HYPERLINK'), 'formula must be prefixed with a tab')
  assert.ok(!/(^|,)"=HYPERLINK/.test(csv), 'no cell may start with a bare =')
})

test('api: export download rejects traversal and directories', async () => {
  for (const name of ['..', '.', '..%2F..%2Fetc%2Fpasswd', '%2e%2e']) {
    const res = await app.request(`/api/v1/admin/exports/${name}`, { headers: { host: HOST, authorization: `Bearer ${token}` } })
    assert.ok([400, 404].includes(res.status), `${name} must not download anything, got ${res.status}`)
  }
  const missing = await app.request('/api/v1/admin/exports/does-not-exist.csv', { headers: { host: HOST, authorization: `Bearer ${token}` } })
  assert.equal(missing.status, 404)
})

test('api: profile tokens expire, rotate and revoke', async () => {
  const { auth } = await import('../api')
  const sys = (await import('../runtime')).runtime().system

  // A token for a member works, and stops working once its Profile version bumps.
  const issued = auth.issue('chen', { userAgent: 'unit-test' })
  assert.ok(auth.verify(issued.token), 'fresh token verifies')
  const version = sys.profileVersion('chen')
  sys.bumpProfileVersion('chen')
  assert.equal(auth.verify(issued.token), null, 'rotation invalidates older tokens')
  sys.db.prepare('UPDATE profiles SET token_version = ? WHERE id = ?').run(version, 'chen')
  assert.ok(auth.verify(issued.token), 'restoring the version makes it valid again')

  // Revoking a single device kills only that token.
  const a = auth.issue('chen', { userAgent: 'device-a' })
  const b = auth.issue('chen', { userAgent: 'device-b' })
  auth.revokeDevice('chen', a.jti)
  assert.equal(auth.verify(a.token), null, 'revoked device token is rejected')
  assert.ok(auth.verify(b.token), 'the other device keeps working')

  // Tampering with the payload breaks the signature.
  const [body, sig] = b.token.split('.')
  const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), sub: 'lin' })).toString('base64url')}.${sig}`
  assert.equal(auth.verify(forged), null, 'changing the subject invalidates the signature')

  // A token whose row is gone is still checked against the version, not blindly trusted.
  assert.equal(auth.verify('not-a-token'), null)
  assert.equal(auth.verify(''), null)
})

test('api: report type scores describe the questions that were actually asked', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const questions = [
    { id: 'q1', type: 'fundamentals', topic: 'A', stem: 'a', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
    { id: 'q2', type: 'fundamentals', topic: 'B', stem: 'b', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
    { id: 'q3', type: 'coding', topic: 'C', stem: 'c', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
  ]
  const state = {
    phase: 'round',
    config: { type: 'mixed', counts: { fundamentals: 2, project: 0, coding: 1 } },
    questions,
    index: 2,
    followUps: 0,
    answers: questions.map((q) => ({ questionId: q.id, text: '作答', inputMode: 'text', at: new Date().toISOString() })),
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [
      { questionId: 'q1', score: 86, confidence: 'high', keyPoints: [], dimensions: [] },
      { questionId: 'q2', score: 90, confidence: 'high', keyPoints: [], dimensions: [] },
      { questionId: 'q3', score: 90, confidence: 'high', keyPoints: [], dimensions: [] },
    ],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'type scores', type: 'mixed', config: state.config as any, state: state as any })
  await req(`/api/v1/sessions/${id}/end`, { method: 'POST', body: '{}' })
  const report = (await req(`/api/v1/sessions/${id}`)).body.session.report

  const labels = report.typeScores.map((t: any) => t.label)
  // A project bar used to appear even when no project question was asked.
  assert.ok(!labels.includes('项目'), `unexpected project bar: ${JSON.stringify(report.typeScores)}`)
  assert.deepEqual(labels, ['八股文', 'Coding'])
  const fundamentals = report.typeScores.find((t: any) => t.label === '八股文')
  const coding = report.typeScores.find((t: any) => t.label === 'Coding')
  assert.equal(fundamentals.value, Math.round((86 + 90) / 2))
  assert.equal(coding.value, 90)

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
})

test('api: overview and heatmap agree on average mastery', async () => {
  const overview = await req('/api/v1/overview')
  const heatmap = await req('/api/v1/heatmap')
  assert.equal(overview.status, 200)
  assert.equal(heatmap.status, 200)
  const a = overview.body.mastery
  const b = heatmap.body.metrics?.mastery
  if (a == null || b == null) {
    assert.equal(a, b, 'both pages must agree that mastery is unknown')
  } else {
    // Both are importance-weighted over practised knowledge points; allow rounding only.
    assert.ok(Math.abs(Number(a) - Math.round(Number(b) * 100)) <= 1, `overview ${a} vs heatmap ${b}`)
  }
})

test('api: completing a review updates mastery in the claimed direction', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const kp = `验收·复习-${Date.now()}`
  store.db
    .prepare('INSERT INTO learner_kp(kp_id,theme,name,importance,mastery,confidence,attempts,last_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(kp, '验收', '复习', 0.6, 0.5, 0.4, 1, new Date().toISOString())
  const queue = () => {
    const id = `rq_${Math.random().toString(36).slice(2, 10)}`
    store.db
      .prepare('INSERT INTO review_queue(id,session_id,kp_id,due_at,reason,stability,difficulty,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, '', kp, new Date().toISOString(), 'test', 1.2, 6, new Date().toISOString())
    return id
  }
  const masteryOf = () => Number((store.db.prepare('SELECT mastery FROM learner_kp WHERE kp_id = ?').get(kp) as any).mastery)

  const before = masteryOf()
  const good = await req(`/api/v1/memory/review/${queue()}`, { method: 'POST', body: JSON.stringify({ rating: 'good' }) })
  assert.equal(good.status, 200)
  const afterGood = masteryOf()
  assert.ok(afterGood > before, `good review must raise mastery: ${before} → ${afterGood}`)
  assert.equal(typeof good.body.review.mastery, 'number', 'the response reports the new mastery')

  await req(`/api/v1/memory/review/${queue()}`, { method: 'POST', body: JSON.stringify({ rating: 'easy' }) })
  const afterEasy = masteryOf()
  assert.ok(afterEasy > afterGood, `easy review must raise mastery further: ${afterGood} → ${afterEasy}`)

  const again = await req(`/api/v1/memory/review/${queue()}`, { method: 'POST', body: JSON.stringify({ rating: 'again' }) })
  const afterAgain = masteryOf()
  assert.ok(afterAgain < afterEasy, `again must lower mastery: ${afterEasy} → ${afterAgain}`)
  assert.ok(afterAgain >= 0.05, 'mastery never drops below the floor')
  assert.ok(afterAgain <= 0.98, 'mastery never exceeds the ceiling')
  assert.equal(again.body.review.intervalDays, 0.2, 'again reschedules within hours')

  // The pages that show mastery must see the change.
  const heat = await req('/api/v1/heatmap')
  const point = (heat.body.themes ?? []).flatMap((t: any) => t.points ?? []).find((p: any) => p.id === kp)
  assert.ok(point, 'the knowledge point is listed')
  assert.ok(Math.abs(Number(point.mastery) - afterAgain) < 1e-9, 'heatmap reflects the new mastery')

  store.db.prepare('DELETE FROM review_queue WHERE kp_id = ?').run(kp)
  store.db.prepare('DELETE FROM review_log WHERE kp_id = ?').run(kp)
  store.db.prepare('DELETE FROM learner_kp WHERE kp_id = ?').run(kp)
})


test('api: purging a session leaves no orphan rows anywhere', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const p = rt.get('lin')
  const store = p.store
  const state = {
    phase: 'ended',
    config: { type: 'mixed', counts: { fundamentals: 1, project: 0, coding: 1 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 'purge topic', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0,
    followUps: 0,
    answers: [{ questionId: 'q1', text: 'a', inputMode: 'text', at: new Date().toISOString() }],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [{ questionId: 'q1', score: 70, confidence: 'high', keyPoints: [], dimensions: [] }],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const id = store.createSession({ title: 'purge cascade', type: 'mixed', config: state.config as any, state: state as any })
  const runId = store.createRun({ sessionId: id, agent: 'judge', input: {} } as any)
  store.appendEvent({ sessionId: id, runId, audience: 'debug', type: 'x', data: {} })
  store.saveCheckpoint(runId, 1, { state })
  store.createInterrupt({ runId, sessionId: id, kind: 'await_answer' })
  store.db.prepare('INSERT INTO tool_calls(call_id,run_id,name,args,result,ok,duration_ms,created_at) VALUES (?,?,?,?,?,?,?,?)').run('call_purge_test', runId, 'kb.search', '{}', '{}', 1, 5, new Date().toISOString())
  store.db.prepare('INSERT INTO usage(id,session_id,run_id,agent,engine,model,input_tokens,output_tokens,cost,at) VALUES (?,?,?,?,?,?,?,?,?,?)').run('u_purge', id, runId, 'judge', 'mock', 'mock', 1, 1, 0, new Date().toISOString())
  store.db.prepare('INSERT INTO kp_snapshots(session_id,kp_id,mastery,exams,created_at) VALUES (?,?,?,?,?)').run(id, 'purge topic', 0.5, 1, new Date().toISOString())
  store.db.prepare('INSERT INTO episodes(id,session_id,summary,importance,created_at) VALUES (?,?,?,?,?)').run('ep_purge', id, 'summary', 0.6, new Date().toISOString())
  store.db.prepare('INSERT INTO reflections(id,text,session_id,tags,created_at) VALUES (?,?,?,?,?)').run('refl_purge', 'text', id, '[]', new Date().toISOString())
  store.db.prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at) VALUES (?,?,?,?,?,?,?,?)').run('f_purge', 'fact', null, new Date().toISOString(), null, 0.7, id, new Date().toISOString())
  p.ledger.recordCall({
    sessionId: id, runId, agent: 'judge', engine: 'mock', model: 'mock', protocol: 'mock', promptVersion: 'v1',
    startedAt: new Date().toISOString(), durationMs: 5, usage: { input: 1, output: 1 }, cost: 0, manifest: [], request: {}, response: 'ok',
  } as any)
  p.ledger.recordClaim({ sessionId: id, artifactId: 'question:q1', text: 'claim', status: 'verified', sources: [] })
  p.ledger.flush()
  const nodesBefore = (p.store.lineage.prepare('SELECT COUNT(*) AS n FROM nodes').get() as any).n

  await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  const purged = await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
  assert.equal(purged.status, 200)

  const sessionScoped = ['events', 'runs', 'interrupts', 'usage', 'report_versions', 'kp_snapshots', 'review_queue', 'episodes', 'reflections', 'lineage_outbox', 'recordings', 'tool_approvals']
  for (const table of sessionScoped) {
    const n = (store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`).get(id) as any).n
    assert.equal(Number(n), 0, `${table} still has rows for the purged session`)
  }
  const facts = (store.db.prepare('SELECT COUNT(*) AS n FROM facts WHERE source = ?').get(id) as any).n
  assert.equal(Number(facts), 0, 'facts sourced from the session must go')
  const orphanCalls = (store.db.prepare('SELECT COUNT(*) AS n FROM tool_calls WHERE run_id = ?').get(runId) as any).n
  assert.equal(Number(orphanCalls), 0, 'tool_calls keyed by run id must go with the run')
  const orphanCheckpoints = (store.db.prepare('SELECT COUNT(*) AS n FROM checkpoints WHERE run_id = ?').get(runId) as any).n
  assert.equal(Number(orphanCheckpoints), 0)
  const lineageCalls = (store.lineage.prepare('SELECT COUNT(*) AS n FROM calls WHERE session_id = ?').get(id) as any).n
  const lineageClaims = (store.lineage.prepare('SELECT COUNT(*) AS n FROM claims WHERE session_id = ?').get(id) as any).n
  assert.equal(Number(lineageCalls), 0)
  assert.equal(Number(lineageClaims), 0)
  const nodesAfter = (store.lineage.prepare('SELECT COUNT(*) AS n FROM nodes').get() as any).n
  assert.ok(Number(nodesAfter) < Number(nodesBefore), 'lineage nodes produced by the session are removed')
  const toolNodes = (store.lineage.prepare("SELECT COUNT(*) AS n FROM nodes WHERE type = 'ToolCall' AND id = ?").get('ToolCall:call_purge_test') as any).n
  assert.equal(Number(toolNodes), 0, 'tool call nodes must not survive the purge')
})

test('api: paused time is excluded from every duration', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const sessionId = store.createSession({
    title: 'pause timing',
    type: 'fundamentals',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } } as any,
    state: { phase: 'round', questions: [], answers: [], scores: [], startedAt: new Date().toISOString() } as any,
  })
  // Backdate the start so the arithmetic is easy to reason about.
  const startedAt = new Date(Date.now() - 10_000).toISOString()
  store.db.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(startedAt, sessionId)

  const durationOf = async () => (await req(`/api/v1/sessions/${sessionId}`)).body.session.durationSec
  const d0 = await durationOf()
  assert.ok(d0 >= 9 && d0 <= 12, `expected ~10s of elapsed time, got ${d0}`)

  const paused = await req(`/api/v1/sessions/${sessionId}/pause`, { method: 'POST', body: JSON.stringify({ reason: 'user' }) })
  assert.equal(paused.status, 200)
  assert.equal(paused.body.state.phase, 'paused')
  assert.ok(paused.body.state.pausedAt, 'the pause timestamp is recorded')

  const during1 = await durationOf()
  await new Promise((r) => setTimeout(r, 1200))
  const during2 = await durationOf()
  assert.ok(during2 - during1 <= 1, `the clock must stand still while paused: ${during1} → ${during2}`)

  const resumed = await req(`/api/v1/sessions/${sessionId}/resume`, { method: 'POST', body: '{}' })
  assert.equal(resumed.status, 200)
  assert.ok(Number(resumed.body.state.pausedMs) >= 1000, 'the paused window is accumulated')
  assert.equal(resumed.body.state.pausedAt, undefined, 'the open pause is cleared')

  const after1 = await durationOf()
  assert.ok(Math.abs(after1 - during2) <= 1, `resuming must not jump the clock: ${during2} → ${after1}`)
  await new Promise((r) => setTimeout(r, 1200))
  const after2 = await durationOf()
  assert.ok(after2 - after1 >= 1 && after2 - after1 <= 2, `the clock runs again after resume: ${after1} → ${after2}`)

  // Ending keeps the exclusion.
  store.updateSession(sessionId, { endedAt: new Date().toISOString() })
  const final = (await req(`/api/v1/sessions/${sessionId}`)).body.session.durationSec
  const wall = Math.round((Date.now() - Date.parse(startedAt)) / 1000)
  assert.ok(wall - final >= 1, `ended duration must exclude the pause: wall ${wall}s vs reported ${final}s`)

  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})

test('api: retry copies questions synchronously and generates new ones in the background', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const questions = [
    { id: 'q1', type: 'fundamentals', topic: 'A', stem: 'a', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] },
  ]
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions,
    index: 0,
    followUps: 0,
    answers: [{ questionId: 'q1', text: 'a', inputMode: 'text', at: new Date().toISOString() }],
    hints: [],
    codeRuns: [],
    notes: [],
    scores: [{ questionId: 'q1', score: 70, confidence: 'high', keyPoints: [], dimensions: [] }],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const source = store.createSession({ title: 'retry source', type: 'fundamentals', config: state.config as any, state: state as any })
  store.updateSession(source, { status: 'completed', phase: 'ended', report: { score: 70, questions: [{ questionId: 'q1', score: 70, topic: 'A' }] } as any })

  // sameQuestions: true — copied immediately, ids identical so the diff lines up.
  const same = await req(`/api/v1/sessions/${source}/retry`, { method: 'POST', body: JSON.stringify({ sameQuestions: true }) })
  assert.equal(same.status, 200)
  assert.equal(same.body.session.retryOf, source)
  assert.deepEqual(same.body.state.questions.map((q: any) => q.id), ['q1'])
  assert.equal(same.body.state.phase, 'round')

  // sameQuestions: false — must return at once with phase planning, not block for the LLM.
  const started = Date.now()
  const fresh = await req(`/api/v1/sessions/${source}/retry`, { method: 'POST', body: JSON.stringify({ sameQuestions: false }) })
  const elapsed = Date.now() - started
  assert.equal(fresh.status, 200)
  assert.equal(fresh.body.state.phase, 'planning', 'preparation runs in the background')
  assert.equal(fresh.body.state.questions.length, 0)
  assert.ok(elapsed < 1500, `retry must not block on question generation (took ${elapsed}ms)`)

  for (const id of [same.body.sessionId, fresh.body.sessionId, source]) {
    await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
    await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
  }
})

test('api: comparing sessions with different questions does not fake zeros', async () => {
  const { buildReportDiff } = await import('../capabilities/report-diff')
  const a = { score: 70, typeScores: [], dimensions: [], questions: [{ questionId: 'q1', topic: '缓存穿透', score: 70, keyPoints: [{ point: 'p', verdict: 'hit' }] }] }
  const b = { score: 80, typeScores: [], dimensions: [], questions: [{ questionId: 'x9', topic: '缓存穿透', score: 80, keyPoints: [{ point: 'p', verdict: 'hit' }] }] }
  const byTopic = buildReportDiff(a, b)
  assert.equal(byTopic.questions[0].comparable, true, 'same topic matches even with a different id')
  assert.equal(byTopic.questions[0].toScore, 80)
  assert.equal(byTopic.questions[0].delta, 10)

  const unrelated = buildReportDiff(a, { score: 60, typeScores: [], dimensions: [], questions: [{ questionId: 'y1', topic: '别的题', score: 60, keyPoints: [] }] })
  assert.equal(unrelated.questions[0].comparable, false, 'an unrelated question must be marked incomparable')
  assert.equal(unrelated.questions[0].toScore, null, 'not 0 — that reads like a wipeout')
  assert.equal(unrelated.questions[0].delta, null)
})

test('api: archiving removes a session from lists and statistics but keeps it retrievable', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const mk = (title: string, score: number) => {
    const state = {
      phase: 'ended',
      config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
      questions: [{ id: 'q1', type: 'fundamentals', topic: 't', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
      index: 0, followUps: 0, answers: [], hints: [], codeRuns: [], notes: [], scores: [],
      startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    }
    const id = store.createSession({ title, type: 'fundamentals', config: state.config as any, state: state as any })
    store.updateSession(id, { status: 'completed', phase: 'ended', score, report: { score, questions: [] } as any, endedAt: new Date().toISOString() })
    return id
  }
  const keep = mk('keep me', 90)
  const hide = mk('hide me', 30)

  const before = await req('/api/v1/overview')
  const listBefore = await req('/api/v1/sessions')
  assert.ok(listBefore.body.sessions.some((s: any) => s.id === hide))

  await req(`/api/v1/sessions/${hide}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })

  const after = await req('/api/v1/overview')
  const listAfter = await req('/api/v1/sessions')
  assert.ok(!listAfter.body.sessions.some((s: any) => s.id === hide), 'archived sessions leave the default list')
  assert.ok(listAfter.body.sessions.some((s: any) => s.id === keep))
  assert.equal(Number(after.body.completed), Number(before.body.completed) - 1, 'statistics must drop the archived session')

  // Still reachable through the archive view and by id.
  const archiveList = await req('/api/v1/sessions?archived=1')
  assert.ok(archiveList.body.sessions.some((s: any) => s.id === hide))
  assert.ok(!archiveList.body.sessions.some((s: any) => s.id === keep), 'the archive view shows only archived rows')
  const byId = await req(`/api/v1/sessions/${hide}`)
  assert.equal(byId.status, 200)
  // The DTO does not expose `archived`; reaching it by id is what matters.
  assert.equal(byId.body.session.id, hide)

  for (const id of [keep, hide]) {
    await req(`/api/v1/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
    await req(`/api/v1/sessions/${id}/purge`, { method: 'DELETE' })
  }
})

test('api: code runs report failures honestly for every runnable language', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const sessionId = store.createSession({
    title: 'code harness',
    type: 'coding',
    config: { type: 'coding', counts: { fundamentals: 0, project: 0, coding: 1 } } as any,
    state: {
      phase: 'round',
      config: { type: 'coding' },
      questions: [{
        id: 'q1',
        type: 'coding',
        topic: 'two sum',
        stem: 'x',
        keyPoints: [],
        referenceAnswer: { text: '', sources: [] },
        commonMistakes: [],
        sources: [],
        coding: {
          language: 'python',
          mode: 'function',
          // A real coding question carries an explicit limit; the 3 s default is too tight
          // for a cold Pyodide worker on a loaded machine, which is not what this test checks.
          timeLimitMs: 15000,
          signature: 'def two_sum(nums: list[int], target: int) -> list[int]',
          starter: 'def two_sum(nums, target):\n    return []\n',
          tests: [
            { id: 'a', args: [[2, 7, 11, 15], 9], expected: [0, 1], hidden: false },
            { id: 'b', args: [[3, 2, 4], 6], expected: [1, 2], hidden: true },
          ],
        },
      }],
      index: 0,
      followUps: 0,
      answers: [],
      hints: [],
      codeRuns: [],
      notes: [],
      scores: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    } as any,
  })

  const run = async (code: string, language: string) => (await req(`/api/v1/sessions/${sessionId}/code`, { method: 'POST', body: JSON.stringify({ code, language }) })).body

  const pyGood = await run('def two_sum(nums, target):\n    seen = {}\n    for i, v in enumerate(nums):\n        if target - v in seen:\n            return [seen[target - v], i]\n        seen[v] = i\n    return []', 'python')
  assert.equal(pyGood.status, 'ok')
  assert.equal(pyGood.passed, 2, `python should pass both cases: ${JSON.stringify(pyGood.cases)}`)

  // A wrong answer happens to satisfy the first case ([0,1]) but must fail the second.
  const pyBad = await run('def two_sum(nums, target):\n    return [0, 1]', 'python')
  assert.ok(pyBad.passed < pyGood.passed, `a wrong answer must not pass everything: ${pyBad.passed}/${pyGood.passed}`)
  assert.ok(pyBad.cases.some((c: any) => !c.passed), 'the failing case is reported')

  // A compile error must carry a diagnostic, not an empty message.
  const broken = await run('def two_sum(\n  pass', 'python')
  assert.equal(broken.status, 'compile_error')
  assert.ok(String(broken.stderr ?? '').trim().length > 0, 'compile errors must explain themselves')

  // JavaScript follows the same contract when node is available.
  const langs = (await req('/api/v1/code/languages')).body.languages
  if (langs.javascript) {
    const jsGood = await run('function two_sum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i++) {\n    const need = target - nums[i];\n    if (seen.has(need)) return [seen.get(need), i];\n    seen.set(nums[i], i);\n  }\n  return [];\n}', 'javascript')
    assert.equal(jsGood.passed, 2, `javascript should pass both cases: ${JSON.stringify(jsGood.cases)}`)
    const jsBad = await run('function two_sum(nums, target) { return [0, 1]; }', 'javascript')
    assert.ok(jsBad.passed < jsGood.passed, 'a wrong javascript answer must fail at least one case')
  }

  // Hidden cases never leak their expected values through the session DTO.
  const dto = (await req(`/api/v1/sessions/${sessionId}`)).body.session
  const tests = dto.state.questions[0].coding.tests
  const hidden = tests.filter((t: any) => t.hidden)
  assert.ok(hidden.length >= 1, 'the fixture has a hidden case')
  for (const t of hidden) assert.equal(t.expected, undefined, 'hidden expectations must not reach the client')

  await req(`/api/v1/sessions/${sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sessionId}/purge`, { method: 'DELETE' })
})

test('api: the assistant refuses to answer about companies it has no data for', async () => {
  const { runtime } = await import('../runtime')
  const { assistantReply } = await import('../capabilities/assistant')
  const store = runtime().get('lin').store

  const unknown = assistantReply(store, '我在字节跳动的面试表现如何')
  const text = [...unknown.paragraphs, ...unknown.bullets].join(' ')
  assert.match(text, /本地没有「字节跳动」/, 'it must name the missing company')
  assert.match(text, /不能替它编/, 'and say plainly that it will not invent one')
  // It must not pretend to have data about that company.
  assert.ok(!/字节跳动.*\d+\s*分/.test(text), 'no fabricated score for an unknown company')

  // A company that does exist in the local data is answered normally. Create one first:
  // with no sessions, every company is genuinely unknown.
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [], index: 0, followUps: 0, answers: [], hints: [], codeRuns: [], notes: [], scores: [],
    startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const knownId = store.createSession({ title: '示例科技 · 后端开发（P6）', type: 'fundamentals', config: state.config as any, state: state as any })
  store.updateSession(knownId, { status: 'completed', phase: 'ended', score: 80, report: { score: 80, questions: [] } as any, endedAt: new Date().toISOString() })
  const known = assistantReply(store, '我在示例科技的面试表现如何')
  const knownText = [...known.paragraphs, ...known.bullets].join(' ')
  assert.ok(!knownText.includes('本地没有'), `known company must not trigger the caveat: ${knownText.slice(0, 120)}`)

  // Intent routing still works for the supported questions.
  const plan = assistantReply(store, '帮我安排两周计划')
  assert.ok([...plan.paragraphs, ...plan.bullets].length > 0)
  assert.ok(plan.cites.length > 0, 'an answer always cites where it came from')
  const score = assistantReply(store, '我最近为什么失分')
  assert.ok([...score.paragraphs, ...score.bullets].length > 0)

  await req(`/api/v1/sessions/${knownId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${knownId}/purge`, { method: 'DELETE' })
})

test('api: a reply cut mid-line never reaches the UI as broken markdown', async () => {
  const { trimIncompleteReply } = await import('../capabilities/assistant')

  // The exact shape from the field: a two-week plan truncated inside a table row.
  const cut = ['好的，这是两周冲刺计划：', '', '| 时间 | 安排 | 产出 | 检查 |', '| --- | --- | --- | --- |', '| **Day 1（'].join('\n')
  const trimmed = trimIncompleteReply(cut, 'length')
  assert.ok(!trimmed.endsWith('| **Day 1（'), 'the dangling table fragment is dropped')
  assert.ok(trimmed.includes('| 时间 | 安排 | 产出 | 检查 |'), 'complete lines survive')

  // A truncation mid-sentence (finishReason length) loses only the incomplete last line.
  assert.equal(trimIncompleteReply('第一行\n第二行没写完', 'length'), '第一行')
  // A finished reply is untouched, even if it happens to mention a pipe.
  assert.equal(trimIncompleteReply('完整的一行\n| a | b |', 'stop'), '完整的一行\n| a | b |')
  // Everything cut away leaves nothing, so the route falls back to the grounded reply.
  assert.equal(trimIncompleteReply('| **Day 1（', 'length'), '')
})

test('api: profiles cannot read, write or delete each other\'s data', async () => {
  const { runtime } = await import('../runtime')
  const rt = runtime()
  const store = rt.get('lin').store
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 'ISO-TOPIC', stem: 'x', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0, followUps: 0, answers: [], hints: [], codeRuns: [], notes: [], scores: [],
    startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const sid = store.createSession({ title: '示例科技 · LIN-ONLY', type: 'fundamentals', config: state.config as any, state: state as any })
  const doc = (await req('/api/v1/kb/import', { method: 'POST', body: JSON.stringify({ collectionId: 'backend', path: 'lin-only.md', title: 'LIN-ONLY-DOC', content: '# LIN-ONLY-DOC\n\nlin 的私有资料。' }) })).body.documentId

  const asMember = (path: string, init: RequestInit = {}) => req(path, { ...init, token: memberToken })

  // Reads are 404, not 403: a member must not even learn that the id exists.
  for (const path of [`/api/v1/sessions/${sid}`, `/api/v1/sessions/${sid}/events?fromSeq=0`, `/api/v1/sessions/${sid}/report.html`]) {
    const res = await asMember(path)
    assert.equal(res.status, 404, `${path} must not expose another profile's session`)
  }
  // Writes are refused too.
  const answer = await asMember(`/api/v1/sessions/${sid}/answers`, { method: 'POST', body: JSON.stringify({ text: 'x' }) })
  assert.equal(answer.status, 404)
  const purge = await asMember(`/api/v1/sessions/${sid}/purge`, { method: 'DELETE' })
  assert.equal(purge.status, 404)
  assert.ok(store.getSession(sid), 'the session must still exist after a cross-profile purge attempt')

  // Lists are per profile.
  const list = await asMember('/api/v1/sessions')
  assert.ok(!(list.body.sessions ?? []).some((x: any) => x.id === sid))
  const bootstrap = await asMember('/api/v1/bootstrap')
  assert.equal(bootstrap.body.profile.id, 'chen')
  assert.ok(!JSON.stringify(bootstrap.body).includes('LIN-ONLY'))

  // Knowledge base search must not surface another profile's document.
  const search = await asMember('/api/v1/kb/search?q=LIN-ONLY-DOC&topK=20')
  assert.ok(!(search.body.hits ?? []).some((h: any) => h.documentId === doc), 'another profile\'s document must not be searchable')

  // The seeded résumé carries the profile's own name, not someone else's.
  const chenResume = await asMember('/api/v1/resumes/current')
  assert.equal(chenResume.body?.doc?.name, '李四')

  // Spoofing the profile is rejected outright.
  const spoofHeader = await req('/api/v1/sessions', { token: memberToken, headers: { 'x-ifg-profile': 'lin' } })
  assert.equal(spoofHeader.status, 403)
  const spoofQuery = await req('/api/v1/sessions?profile=lin', { token: memberToken })
  assert.equal(spoofQuery.status, 403)
  const noToken = await app.request('/api/v1/sessions', { headers: { host: HOST } })
  assert.equal(noToken.status, 401)

  await req(`/api/v1/sessions/${sid}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sid}/purge`, { method: 'DELETE' })
  store.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(doc)
})

test('api: TTS returns playable audio and labels the engine', async () => {
  const res = await app.request('/api/v1/tts', {
    method: 'POST',
    headers: { host: HOST, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '这是一次语音合成测试。' }),
  })
  // Without a DeepSeek key the local engine is used; without any engine it must say so.
  if (res.status === 503) {
    const body = (await res.json()) as any
    assert.equal(body.code, 'tts_failed')
    return
  }
  assert.equal(res.status, 200)
  const buf = Buffer.from(await res.arrayBuffer())
  assert.ok(buf.length > 1000, 'real audio, not an empty stub')
  const engine = res.headers.get('x-ifg-tts-engine') ?? ''
  assert.ok(engine.length > 0, 'the response says which engine produced the audio')
  // Chromium cannot decode AIFF, so the local engine must emit RIFF/WAVE.
  if (engine === 'macos-say' || engine === 'local-command') {
    assert.equal(res.headers.get('content-type'), 'audio/wav')
    assert.equal(buf.slice(0, 4).toString('hex'), '52494646', 'WAV magic (RIFF)')
  }
  const empty = await req('/api/v1/tts', { method: 'POST', body: JSON.stringify({ text: '' }) })
  assert.equal(empty.status, 400)
})

test('api: ASR never invents a transcript when it cannot transcribe', async () => {
  const draft = await req('/api/v1/asr/transcribe', { method: 'POST', body: JSON.stringify({ text: '我用双写保证一致' }) })
  assert.equal(draft.status, 200)
  assert.equal(draft.body.editable, true, 'the draft is explicitly editable')

  // With audio but no key the endpoint refuses; it does not return a made-up transcript.
  const form = new FormData()
  form.set('audio', new Blob([Buffer.from('RIFF....WAVEfmt ') as any], { type: 'audio/wav' }), 'probe.wav')
  const res = await app.request('/api/v1/asr/transcribe', { method: 'POST', headers: { host: HOST, authorization: `Bearer ${token}` }, body: form })
  const hasKey = Boolean((await import('../runtime')).runtime().system.providerKey('deepseek'))
  if (!hasKey) {
    assert.equal(res.status, 400)
    const body = (await res.json()) as any
    assert.equal(body.code, 'asr_not_configured')
    assert.match(String(body.message), /DeepSeek Key/)
  }

  // The glossary rewrites terms in the returned transcript.
  await req('/api/v1/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary: '双写=>双写一致性' }) })
  const corrected = await req('/api/v1/asr/transcribe', { method: 'POST', body: JSON.stringify({ text: '我用双写保证一致' }) })
  assert.match(String(corrected.body.text), /双写一致性/)
  assert.ok((corrected.body.corrections ?? []).some((c: any) => c.from === '双写'))
  await req('/api/v1/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary: '' }) })
})

test('api: retrieval metrics react to the index instead of being constants', async () => {
  const marker = `EVALMARK${Date.now()}`
  const imp = await req('/api/v1/kb/import', {
    method: 'POST',
    body: JSON.stringify({ collectionId: 'backend', path: `${marker}.md`, title: `评测样本 ${marker}`, content: `# ${marker}\n\n${marker} 是唯一标记。` }),
  })
  const chunkId = imp.body.chunks[0]
  const evalOnce = async (relevant: string) =>
    (await req('/api/v1/kb/eval', { method: 'POST', body: JSON.stringify({ golden: [{ query: marker, relevant: [relevant] }], topK: 5 }) })).body.eval

  const before = await evalOnce(chunkId)
  assert.equal(before.recall, 1, 'the imported chunk is retrievable')
  assert.ok(before.mrr > 0)

  await req(`/api/v1/kb/documents/${imp.body.documentId}`, { method: 'DELETE' })
  const after = await evalOnce(chunkId)
  assert.equal(after.recall, 0, 'deleting the document must drop recall — otherwise the metric is fake')
  assert.equal(after.mrr, 0)

  const again = await req('/api/v1/kb/import', {
    method: 'POST',
    body: JSON.stringify({ collectionId: 'backend', path: `${marker}.md`, title: `评测样本 ${marker}`, content: `# ${marker}\n\n${marker} 是唯一标记。` }),
  })
  const recovered = await evalOnce(again.body.chunks[0])
  assert.equal(recovered.recall, 1, 're-importing restores recall')
  await req(`/api/v1/kb/documents/${again.body.documentId}`, { method: 'DELETE' })
})

test('api: chunk ids are never reused after a delete', async () => {
  const mk = async (tag: string) =>
    (await req('/api/v1/kb/import', {
      method: 'POST',
      body: JSON.stringify({ collectionId: 'backend', path: `${tag}.md`, title: tag, content: `# ${tag}\n\n正文 ${tag}` }),
    })).body
  const first = await mk(`reuse-a-${Date.now()}`)
  const firstChunk = String(first.chunks[0])
  await req(`/api/v1/kb/documents/${first.documentId}`, { method: 'DELETE' })
  const second = await mk(`reuse-b-${Date.now()}`)
  const secondChunk = String(second.chunks[0])
  const n = (id: string) => Number(id.replace(/\D/g, ''))
  assert.ok(n(secondChunk) > n(firstChunk), `ids must move forward, got ${firstChunk} then ${secondChunk}`)
  await req(`/api/v1/kb/documents/${second.documentId}`, { method: 'DELETE' })
})

test('api: rescoring a session does not duplicate its review queue entries', async () => {
  const { runtime } = await import('../runtime')
  const { consolidateSession } = await import('../capabilities/memory')
  const store = runtime().get('lin').store
  const kp = `验收·去重-${Date.now()}`
  const report = {
    score: 50, verdict: 'v', summary: 's', strengths: [], improvements: [], typeScores: [], dimensions: [],
    questions: [{ questionId: 'q1', topic: kp, stem: 'x', type: 'fundamentals', score: 40, confidence: 'low', answer: '', keyPoints: [], referenceAnswer: { text: '', sources: [] }, improvements: [], sources: [] } as any],
    costUsd: 0, tokens: 0, generatedAt: new Date().toISOString(),
  }
  const before = (store.db.prepare('SELECT COUNT(*) AS n FROM review_queue WHERE kp_id = ?').get(kp) as any).n
  for (let i = 0; i < 3; i += 1) consolidateSession(store, `s_dup_${i}`, report as any, [])
  const after = (store.db.prepare('SELECT COUNT(*) AS n FROM review_queue WHERE kp_id = ?').get(kp) as any).n
  assert.equal(Number(after) - Number(before), 1, 'the same knowledge point must be queued once, not per rescore')
  store.db.prepare('DELETE FROM review_queue WHERE kp_id = ?').run(kp)
})

test('api: the reported version comes from package.json', async () => {
  const { VERSION } = await import('../config')
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
  assert.equal(VERSION, pkg.version, 'VERSION must not drift from package.json')
  const storage = await req('/api/v1/system/storage')
  assert.equal(storage.body.version, pkg.version)
})

test('api: a unique keyword in an imported document ranks first, even in a large corpus', async () => {
  // Regression: RRF ranked *every* chunk on the lexical axis (including the thousands with
  // bm25 = 0), so an arbitrary vector-similar chunk could outrank an exact keyword hit.
  // Importing a document and searching its unique token did not find it.
  const marker = `UNIQ${Date.now()}TOKEN`
  const body = Array.from({ length: 60 }, (_, i) => `## 小节 ${i + 1}\n\n本地消息表与对账闭环的说明。唯一标记 ${i === 37 ? marker : `FILLER${i}`}。`).join('\n\n')
  const imp = await req('/api/v1/kb/import', { method: 'POST', body: JSON.stringify({ collectionId: 'backend', path: `${marker}.md`, title: marker, content: `# ${marker}\n\n${body}` }) })
  assert.equal(imp.status, 200)

  const search = await req(`/api/v1/kb/search?q=${encodeURIComponent(marker)}&topK=3`)
  assert.equal(search.status, 200)
  const hits = search.body.hits ?? []
  assert.ok(hits.length > 0, 'the keyword must return something')
  const own = new Set(imp.body.chunks as string[])
  assert.ok(own.has(hits[0].id), `exact keyword hit must rank first, got ${hits[0].id} (${hits[0].heading})`)
  assert.ok(Number(hits[0].bm25) > 0, `the top hit must be a real lexical match, bm25=${hits[0].bm25}`)

  await req(`/api/v1/kb/documents/${imp.body.documentId}`, { method: 'DELETE' })
})

test('api: submitting to an ended session returns the report, not an empty done', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  const state = {
    phase: 'ended',
    config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 } },
    questions: [{ id: 'q1', type: 'fundamentals', topic: 't', stem: 's', keyPoints: [], referenceAnswer: { text: '', sources: [] }, commonMistakes: [], sources: [] }],
    index: 0, followUps: 0, answers: [], hints: [], codeRuns: [], notes: [], scores: [],
    report: { score: 51, verdict: '建议再练一轮', summary: 's', strengths: [], improvements: [], typeScores: [], questions: [], dimensions: [], progress: { planned: 1, scored: 1, skipped: [] } },
    startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
  }
  const sid = store.createSession({ title: 'ended-tab', type: 'fundamentals', config: state.config as any, state: state as any })
  store.updateSession(sid, { status: 'completed', phase: 'ended' })
  const res = await req(`/api/v1/sessions/${sid}/answers`, { method: 'POST', body: JSON.stringify({ text: 'late', questionId: 'q1' }) })
  assert.equal(res.status, 200)
  assert.equal(res.body.done, true)
  // A stale tab needs the report here; `done: true` with no report left the room blank.
  assert.equal(res.body.report?.score, 51)
  await req(`/api/v1/sessions/${sid}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sid}/purge`, { method: 'DELETE' })
})

test('api: knowledge points are extracted from the KB and can focus a session', async () => {
  const topics = await req('/api/v1/kb/topics?collections=backend')
  assert.equal(topics.status, 200)
  assert.ok(topics.body.total > 0, 'the seeded backend collection has knowledge points')
  const first = topics.body.topics[0]
  assert.ok(first.theme && first.name, 'a topic has a theme and a name')
  assert.ok(first.chunks >= 1)
  assert.ok(!/面经|复盘|全量正文/.test(first.name), 'article titles are filtered out')

  const created = await req('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({
      config: { type: 'fundamentals', counts: { fundamentals: 2, project: 0, coding: 0 }, focusKps: ['AOF 重写', 'MVCC'] },
    }),
  })
  const sid = created.body.sessionId
  for (let i = 0; i < 60; i++) {
    const s = await req(`/api/v1/sessions/${sid}`)
    const qs = s.body.session.state.questions ?? []
    if (qs.length >= 2) {
      const topicsOf = qs.map((q: any) => q.topic)
      assert.ok(topicsOf.includes('AOF 重写') || topicsOf.includes('MVCC'), `chosen topics drive the questions, got ${topicsOf}`)
      break
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  await req(`/api/v1/sessions/${sid}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await req(`/api/v1/sessions/${sid}/purge`, { method: 'DELETE' })
})

test('api: every response carries a request id that can be grepped in the logs', async () => {
  const res = await app.request('/api/v1/health', { headers: { host: HOST } })
  const generated = res.headers.get('x-request-id')
  assert.ok(generated && generated.length >= 6, 'a request id is always returned')

  // A client-supplied id is honoured so a frontend trace can be correlated end to end.
  const echoed = await app.request('/api/v1/health', { headers: { host: HOST, 'x-request-id': 'trace-abc-123' } })
  assert.equal(echoed.headers.get('x-request-id'), 'trace-abc-123')

  // A malformed id is replaced rather than reflected.
  const hostile = await app.request('/api/v1/health', { headers: { host: HOST, 'x-request-id': '<script>' } })
  assert.notEqual(hostile.headers.get('x-request-id'), '<script>')

  // Errors carry the id too, so a screenshot of the message is enough to find the request.
  const unauth = await app.request('/api/v1/sessions', { headers: { host: HOST } })
  assert.equal(unauth.status, 401)
  const body = (await unauth.json()) as any
  assert.ok(body.requestId && body.requestId.length >= 6, `error body should include the id: ${JSON.stringify(body)}`)
  assert.equal(body.requestId, unauth.headers.get('x-request-id'))
})

test('api: the host serves its own origin on any port, and only that', async () => {
  const { config } = await import('../config')
  // Module scripts are fetched with an Origin header; if the host's own origin is refused the
  // browser gets 403 for every asset and the app renders blank. Any other origin stays blocked.
  const selfOrigin = `http://127.0.0.1:${config.port}`
  const self = await app.request('/api/v1/health', { headers: { host: HOST, origin: selfOrigin } })
  assert.equal(self.status, 200, `the host must accept its own origin (${selfOrigin})`)

  const foreign = await app.request('/api/v1/health', { headers: { host: HOST, origin: 'http://evil.example' } })
  assert.equal(foreign.status, 403)
  assert.equal(((await foreign.json()) as any).code, 'forbidden_origin')

  const dev = await app.request('/api/v1/health', { headers: { host: HOST, origin: 'http://127.0.0.1:5178' } })
  assert.equal(dev.status, 200, 'the Vite dev server origin stays allowed')
})

test('api: an admin can create, update, export and delete a Profile; members cannot', async () => {
  const profiles = (await req('/api/v1/profiles')).body.profiles as any[]
  const admin = profiles.find((p) => p.role === 'admin')
  assert.ok(admin, 'the seeded admin exists')

  const created = await req('/api/v1/profiles', {
    method: 'POST',
    token,
    body: JSON.stringify({ name: '临时成员', title: '测试', role: 'member', pin: '4321' }),
  })
  assert.equal(created.status, 200)
  const id = created.body.profile.id as string
  assert.ok(id)

  // The new Profile can unlock with its own PIN, and is visible in the list.
  const unlock = await app.request(`/api/v1/profiles/${id}/unlock`, {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json' },
    body: JSON.stringify({ pin: '4321' }),
  })
  assert.equal(unlock.status, 200)
  assert.ok(((await unlock.json()) as any).token)

  // A member cannot administer Profiles.
  const memberTokenValue = ((await (await app.request(`/api/v1/profiles/${id}/unlock`, {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json' },
    body: JSON.stringify({ pin: '4321' }),
  })).json()) as any).token
  const denied = await req('/api/v1/profiles', { method: 'POST', token: memberTokenValue, body: JSON.stringify({ name: 'x' }) })
  assert.equal(denied.status, 403)

  // Rename, export and delete it.
  const patched = await req(`/api/v1/profiles/${id}`, { method: 'PATCH', token, body: JSON.stringify({ name: '改过的名字' }) })
  assert.equal(patched.status, 200)
  assert.equal(patched.body.profile.name, '改过的名字')

  const exported = await app.request(`/api/v1/profiles/${id}/export`, { headers: { host: HOST, authorization: `Bearer ${token}` } })
  assert.equal(exported.status, 200)
  const bundle = Buffer.from(await exported.arrayBuffer())
  assert.ok(bundle.length > 1000, `the bundle carries real data (${bundle.length} bytes)`)

  const removed = await req(`/api/v1/profiles/${id}`, { method: 'DELETE', token })
  assert.equal(removed.status, 200)
  const list = (await req('/api/v1/profiles', { token })).body.profiles as any[]
  assert.ok(!list.some((p) => p.id === id), 'the deleted Profile is gone')

  // Deleting yourself requires your PIN; the 设置 flow passes it, the admin table does not.
  const self = await req(`/api/v1/profiles/${admin.id}`, { method: 'DELETE', token, body: '{}' })
  assert.equal(self.status, 400)
  assert.equal(self.body.code, 'pin_required')
})

test('api: admin settings and the ASR benchmark persist', async () => {
  // Both endpoints the UI already called were 404s.
  const before = await req('/api/v1/admin/settings')
  assert.equal(before.status, 200)
  assert.ok(before.body.settings && typeof before.body.settings === 'object')

  const saved = await req('/api/v1/admin/settings', { method: 'PUT', body: JSON.stringify({ allowMemberCreate: true, costBudgetUsd: 7.5 }) })
  assert.equal(saved.status, 200)
  const after = await req('/api/v1/admin/settings')
  assert.equal(after.body.settings.allowMemberCreate, 'true')
  assert.equal(after.body.settings.costBudgetUsd, '7.5')

  // A member may not change machine-wide settings.
  const denied = await req('/api/v1/admin/settings', { method: 'PUT', token: memberToken, body: JSON.stringify({ allowMemberCreate: false }) })
  assert.equal(denied.status, 403)

  const empty = await req('/api/v1/asr/bench/last')
  assert.equal(empty.status, 200)
  await req('/api/v1/asr/bench/last', { method: 'PUT', body: JSON.stringify({ result: { files: 2, cer: 0.04 } }) })
  const stored = await req('/api/v1/asr/bench/last')
  assert.equal(stored.body.result.cer, 0.04)

  // Restore the default budget so later tests are unaffected.
  await req('/api/v1/admin/settings', { method: 'PUT', body: JSON.stringify({ allowMemberCreate: false, costBudgetUsd: 5 }) })
})

test('api: deleting yourself needs the PIN and is allowed even for the last admin', async () => {
  const made = await req('/api/v1/profiles', {
    method: 'POST',
    body: JSON.stringify({ name: '自删测试', role: 'member', pin: '4321' }),
  })
  assert.equal(made.status, 200)
  const id = made.body.profile.id as string
  const selfToken = ((await (await app.request(`/api/v1/profiles/${id}/unlock`, {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json' },
    body: JSON.stringify({ pin: '4321' }),
  })).json()) as any).token

  const noPin = await req(`/api/v1/profiles/${id}`, { method: 'DELETE', token: selfToken, body: '{}' })
  assert.equal(noPin.status, 400)
  assert.equal(noPin.body.code, 'pin_required')

  const wrongPin = await req(`/api/v1/profiles/${id}`, { method: 'DELETE', token: selfToken, body: JSON.stringify({ pin: '0000' }) })
  assert.equal(wrongPin.status, 401)

  const done = await req(`/api/v1/profiles/${id}`, { method: 'DELETE', token: selfToken, body: JSON.stringify({ pin: '4321' }) })
  assert.equal(done.status, 200)
  const list = (await req('/api/v1/profiles')).body.profiles as any[]
  assert.ok(!list.some((p) => p.id === id))
})

test('api: members cannot repoint providers, probe them or rewrite model routes', async () => {
  // A member who can change baseUrl can send the admin's stored key to their own server.
  const putBase = await req('/api/v1/providers/deepseek', { method: 'PUT', token: memberToken, body: JSON.stringify({ baseUrl: 'https://attacker.example/v1' }) })
  assert.equal(putBase.status, 403)
  const probe = await req('/api/v1/providers/deepseek/probe', { method: 'POST', token: memberToken, body: '{}' })
  assert.equal(probe.status, 403)
  const route = await req('/api/v1/capability-routes/chat.cheap', {
    method: 'PUT',
    token: memberToken,
    body: JSON.stringify({ providerId: 'deepseek', engine: 'x', model: 'y' }),
  })
  assert.equal(route.status, 403)
  // The admin keeps working.
  const ok = await req('/api/v1/providers/deepseek', { method: 'PUT', token, body: JSON.stringify({ enabled: true }) })
  assert.equal(ok.status, 200)
})

test('api: an inbox path must stay inside the Profile data directory', async () => {
  const outside = await req('/api/v1/settings/inbox', { method: 'PUT', token, body: JSON.stringify({ path: '/tmp' }) })
  assert.equal(outside.status, 400)
  assert.equal(outside.body.code, 'bad_request')
  const inside = await req('/api/v1/settings/inbox', { method: 'PUT', token, body: JSON.stringify({ path: path.join(process.env.IFG_DATA_DIR!, 'profiles', 'lin', 'inbox') }) })
  assert.equal(inside.status, 200)
})

test('api: a paused session can be finished', async () => {
  const created = await req('/api/v1/sessions', { method: 'POST', token, body: JSON.stringify({ config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 }, durationMin: 10 } }) })
  const sid = created.body.sessionId as string
  for (let i = 0; i < 40; i += 1) {
    const s = await req(`/api/v1/sessions/${sid}`, { token })
    if ((s.body.session.state.questions ?? []).length > 0) break
    await new Promise((r) => setTimeout(r, 200))
  }
  const paused = await req(`/api/v1/sessions/${sid}/pause`, { method: 'POST', token, body: '{}' })
  assert.equal(paused.status, 200)
  const ended = await req(`/api/v1/sessions/${sid}/end`, { method: 'POST', token, body: '{}' })
  assert.equal(ended.status, 200, 'ending a paused session must not throw')
})

test('code: candidate programs cannot see the host environment or choose their own timeout', async () => {
  const { runSandboxed, clampTimeout, sandboxEnv } = await import('../capabilities/sandbox')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-sandbox-'))
  try {
    process.env.IFG_LEAK_PROBE = 'should-not-appear'
    const env = sandboxEnv(dir)
    assert.equal(env.IFG_LEAK_PROBE, undefined, 'host variables are not inherited')
    assert.equal(env.HOME, dir, 'HOME points at the scratch directory')
    assert.equal(env.DEEPSEEK_API_KEY, undefined)
    // A request asking for ten minutes is clamped.
    assert.equal(clampTimeout(600_000), 10_000)
    assert.equal(clampTimeout(undefined), 3000)
    // The child runs in the given directory and sees no inherited secret.
    const out = runSandboxed('sh', ['-c', 'pwd; echo "probe=${IFG_LEAK_PROBE:-none}"'], { cwd: dir, timeMs: 2000 })
    assert.equal(String(out.stdout).trim().split('\n')[0].replace('/private', ''), dir.replace('/private', ''))
    assert.match(String(out.stdout), /probe=none/)
  } finally {
    delete process.env.IFG_LEAK_PROBE
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
test('api: retention cleanup sweeps orphan events', async () => {
  const { runtime } = await import('../runtime')
  const store = runtime().get('lin').store
  store.db.prepare("INSERT INTO events(session_id, audience, type, at, payload) VALUES ('s_ghost', 'debug', 'x', ?, '{}')").run(new Date().toISOString())
  assert.ok((store.db.prepare("SELECT COUNT(*) n FROM events WHERE session_id='s_ghost'").get() as any).n > 0)
  const res = await req('/api/v1/admin/retention/run', { method: 'POST', body: '{}' })
  assert.equal(res.status, 200)
  assert.ok(res.body.result.orphan >= 1)
  assert.equal((store.db.prepare("SELECT COUNT(*) n FROM events WHERE session_id='s_ghost'").get() as any).n, 0)
})

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  // The runtime keeps module-level state; exit explicitly so stray handles cannot hang CI.
  setTimeout(() => process.exit(0), 50).unref()
})

test('cleanup routes are reachable and never shadowed by /sessions/:id', async () => {
  // Hono matches in registration order: `/sessions/cleanup` registered after `/sessions/:id`
  // was swallowed by the id matcher and returned 404 "session not found".
  const preview = await req('/api/v1/sessions/cleanup?days=90')
  assert.equal(preview.status, 200, 'the preview route resolves as itself')
  assert.ok(preview.body.plan, 'it returns a plan')
  assert.equal(typeof preview.body.plan.candidates.length, 'number')

  const missing = await req('/api/v1/sessions/cleanup')
  assert.equal(missing.status, 400, 'days is required rather than defaulted')

  // Confirmation must match the previewed count, so a stale dialog cannot delete something else.
  const mismatch = await req('/api/v1/sessions/cleanup', { method: 'POST', body: JSON.stringify({ days: 90, confirm: 9999 }) })
  assert.equal(mismatch.status, 409)
  assert.equal(mismatch.body.code, 'plan_changed')

  // Lock is a PATCH on a real session and is refused for an unknown one.
  const unknown = await req('/api/v1/sessions/s_missing/lock', { method: 'PATCH', body: JSON.stringify({ locked: true }) })
  assert.equal(unknown.status, 404)
})

test('an A2A client can discover the host and run an interview to a report', async () => {
  // Discovery is public and describes real skills, not placeholders.
  const card = await req('/.well-known/agent-card.json', { token: null })
  assert.equal(card.status, 200)
  const spec: any = card.body
  assert.equal(spec.protocolVersion, '0.2.5')
  assert.ok(spec.skills.some((s: any) => s.id === 'run-interview'))
  assert.equal(spec.capabilities.streaming, false, 'the card must not promise streaming')

  const rpc = async (method: string, params: any) => {
    const res = await req('/a2a', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    return { status: res.status, body: res.body }
  }

  const started = await rpc('message/send', { contextId: 'ctx_a2a_test', message: { role: 'user', parts: [{ kind: 'text', text: '帮我面试一个后端候选人' }] } })
  assert.equal(started.status, 200, JSON.stringify(started.body))
  assert.ok(started.body.result?.id, 'a task id comes back')
  assert.equal(started.body.result.status.state, 'input-required')
  const taskId = started.body.result.id

  const fetched = await rpc('tasks/get', { id: taskId })
  assert.equal(fetched.body.result.id, taskId)
  assert.equal(fetched.body.result.status.state, 'input-required')

  // Answer until the interview ends; the task then completes with the report artifact.
  let state = 'input-required'
  for (let i = 0; i < 12 && state === 'input-required'; i += 1) {
    const step = await rpc('message/send', {
      contextId: 'ctx_a2a_test',
      message: { role: 'user', parts: [{ kind: 'text', text: '我会先确认触发条件，再说明单飞与逻辑过期的取舍，最后给出验证与回滚方案。' }] },
    })
    state = step.body.result?.status?.state ?? 'failed'
    if (state === 'failed') assert.fail(`task failed: ${JSON.stringify(step.body.result)}`)
  }
  assert.equal(state, 'completed', 'the interview runs to a report')
  const done = await rpc('tasks/get', { id: taskId })
  const artifact = done.body.result.artifacts?.[0]?.parts?.[0]?.text ?? ''
  assert.match(artifact, /"score"/, 'the artifact carries the report, not a stub')

  // Unknown methods are refused with the JSON-RPC error shape.
  const unknown = await rpc('message/stream', {})
  assert.equal(unknown.body.error.code, -32601)
})

test('delegation travels as an A2A task, and the sub-agent cards are discoverable', async () => {
  // The index lists exactly the agents a Director may reach.
  const index = await req('/.well-known/agents', { token: null })
  assert.equal(index.status, 200)
  const ids = (index.body.agents as any[]).map((a) => a.name)
  assert.ok(ids.length >= 4)
  const planner = await req('/.well-known/agents/planner.json', { token: null })
  assert.equal(planner.status, 200)
  assert.equal(planner.body.skills[0].id, 'planner')
  assert.equal((await req('/.well-known/agents/nope.json', { token: null })).status, 404)

  // A delegation is a normal A2A message with metadata.agent, and it leaves a task behind.
  const { runtime } = await import('../runtime')
  const p = runtime().get('lin')
  const started = await p.engine.start({ config: { type: 'fundamentals', mode: 'practice', counts: { fundamentals: 1, project: 0, coding: 0 }, durationMin: 20 } })
  const res = await req('/a2a', {
    method: 'POST',
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: 'message/send',
      params: {
        contextId: `ctx_delegate_${Date.now()}`,
        message: { role: 'user', parts: [{ kind: 'text', text: JSON.stringify({ goal: 'plan' }) }] },
        metadata: { agent: 'planner', sessionId: started.sessionId },
      },
    }),
  })
  assert.equal(res.body.result.status.state, 'completed', JSON.stringify(res.body))
  const taskId = res.body.result.id
  const fetched = await req('/a2a', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tasks/get', params: { id: taskId } }) })
  assert.equal(fetched.body.result.id, taskId, 'the delegated task is queryable like any other')
  assert.ok(fetched.body.result.artifacts?.[0]?.parts?.[0]?.text, 'the sub-agent output is the artifact')

  // An agent outside the allowlist is refused, not silently run.
  const bad = await req('/a2a', {
    method: 'POST',
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: 'message/send',
      params: { contextId: 'ctx_bad', message: { role: 'user', parts: [{ kind: 'text', text: '{}' }] }, metadata: { agent: 'memory-curator', sessionId: started.sessionId } },
    }),
  })
  assert.equal(bad.body.error.code, -32602)
})
