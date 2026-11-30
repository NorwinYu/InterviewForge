/**
 * Provenance routes, extracted from the monolithic api.ts. Behaviour unchanged.
 */
import { profileOf } from '../http'
import { nowIso } from '../config'
import { json } from '../db'
import zlib from 'node:zlib'
import type { Hono } from 'hono'

export function registerProvenance(app: Hono) {
/* ---------------- provenance ---------------- */

// Payload blobs are zlib-compressed at write time; older rows may hold plain text.
function decodePayload(db: any, ref: string): string {
  if (!ref) return ''
  try {
    const row = db.prepare('SELECT data FROM payloads WHERE hash = ?').get(ref) as any
    if (!row) return ''
    const buf = Buffer.from(row.data)
    try {
      return zlib.inflateSync(buf).toString('utf8')
    } catch {
      return buf.toString('utf8')
    }
  } catch {
    return ''
  }
}

app.get('/api/v1/lineage/calls', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const sessionId = c.req.query('sessionId')
  const calls = sessionId
    ? p.store.lineage.prepare('SELECT * FROM calls WHERE session_id = ? ORDER BY started_at ASC').all(sessionId)
    : p.store.lineage.prepare('SELECT * FROM calls ORDER BY started_at DESC LIMIT 100').all()
  return c.json({ calls: (calls as any[]).map((x) => ({ ...x, context: json(x.context, []), saw: json(x.saw, []) })) })
})

app.get('/api/v1/lineage/claims', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const rows = p.store.lineage.prepare('SELECT * FROM claims ORDER BY created_at DESC LIMIT 300').all() as any[]
  return c.json({ claims: rows.map((r) => ({ ...r, source_ids: json(r.source_ids, []) })) })
})

app.get('/api/v1/lineage/stats', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  return c.json({
    calls: p.store.lineage.prepare('SELECT COUNT(*) AS n FROM calls').get(),
    claims: p.store.lineage.prepare('SELECT COUNT(*) AS n FROM claims').get(),
    nodes: p.store.lineage.prepare('SELECT type, COUNT(*) AS n FROM nodes GROUP BY type').all(),
    invalid: p.store.lineage.prepare("SELECT COUNT(*) AS n FROM claims WHERE status IN ('invalid','unsupported')").get(),
    pendingOutbox: p.store.db.prepare('SELECT COUNT(*) AS n FROM lineage_outbox WHERE projected_at IS NULL').get(),
  })
})

app.get('/api/v1/lineage/graph', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const from = c.req.query('from')
  const depth = Math.min(6, Number(c.req.query('depth') ?? 2))
  const allNodes = p.store.lineage.prepare('SELECT * FROM nodes').all() as any[]
  const allEdges = p.store.lineage.prepare('SELECT * FROM edges').all() as any[]
  const selected = new Set<string>()
  if (from) {
    selected.add(from)
    for (let d = 0; d < depth; d += 1) {
      for (const e of allEdges) {
        if (selected.has(e.from_id)) selected.add(e.to_id)
        if (selected.has(e.to_id)) selected.add(e.from_id)
      }
    }
  } else {
    for (const e of allEdges) {
      selected.add(e.from_id)
      selected.add(e.to_id)
    }
  }
  // The whole graph is ~2 MB / 4k nodes: too much to ship to a browser by default. Cap it and
  // report truncation so the UI can say "showing N of M" instead of silently dropping data.
  const maxNodes = Math.max(100, Math.min(5000, Number(c.req.query('limit') ?? 800)))
  const matched = allNodes.filter((n) => selected.has(n.id))
  const kept = matched.slice(0, maxNodes)
  const keptIds = new Set(kept.map((n) => n.id))
  const edges = allEdges.filter((e) => keptIds.has(e.from_id) && keptIds.has(e.to_id))
  return c.json({
    nodes: kept.map((n) => ({ ...n, meta: json(n.meta, {}) })),
    edges,
    total: { nodes: matched.length, edges: allEdges.length },
    truncated: matched.length > kept.length,
    limit: maxNodes,
  })
})

app.get('/api/v1/lineage/search', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const q = String(c.req.query('q') ?? '').trim()
  if (!q) return c.json({ q, hits: [], tookMs: 0 })
  const started = Date.now()
  const needle = q.toLowerCase()
  const decode = (ref: string) => decodePayload(p.store.lineage, ref)
  const hits: { call: string; type: string; text: string; id: string }[] = []
  const calls = p.store.lineage
    .prepare('SELECT id, agent, model, request_ref, response_ref, started_at FROM calls ORDER BY started_at DESC LIMIT 400')
    .all() as any[]
  for (const call of calls) {
    if (hits.length >= 30) break
    const label = `${call.agent} · ${call.model ?? ''}`.trim()
    for (const [type, ref] of [
      ['提示词 / 上下文', call.request_ref],
      ['输出', call.response_ref],
    ] as const) {
      const body = decode(ref)
      if (!body) continue
      const idx = body.toLowerCase().indexOf(needle)
      if (idx >= 0) {
        const from = Math.max(0, idx - 60)
        hits.push({ call: label, type, text: `…${body.slice(from, idx + 120).replace(/\s+/g, ' ')}…`, id: call.id })
        break
      }
    }
  }
  const claims = p.store.lineage.prepare('SELECT id, text, status FROM claims ORDER BY created_at DESC LIMIT 300').all() as any[]
  for (const claim of claims) {
    if (hits.length >= 40) break
    if (String(claim.text ?? '').toLowerCase().includes(needle)) {
      hits.push({ call: `claim · ${claim.status}`, type: '结论', text: String(claim.text).slice(0, 160), id: claim.id })
    }
  }
  return c.json({ q, hits, tookMs: Date.now() - started })
})

app.get('/api/v1/lineage/export', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const calls = p.store.lineage.prepare('SELECT id,session_id,agent,engine,model,protocol,prompt_version,started_at,duration_ms,input_tokens,output_tokens,cost,context FROM calls ORDER BY started_at ASC').all() as any[]
  const claims = p.store.lineage.prepare('SELECT id,session_id,artifact_id,question_id,status,source_ids,verification,created_at FROM claims ORDER BY created_at ASC').all() as any[]
  const nodes = p.store.lineage.prepare("SELECT id,type,label,meta,created_at FROM nodes WHERE type IN ('Source','ToolCall')").all() as any[]
  const edges = p.store.lineage.prepare("SELECT from_id,to_id,type FROM edges WHERE type IN ('USED','CITES')").all() as any[]
  const payload = {
    exportedAt: nowIso(),
    note: '脱敏导出：不含提示词、模型输出、作答原文与简历正文',
    sessions: p.store.listSessions(500, true).map((r: any) => ({ id: r.id, title: r.title, type: r.type, status: r.status, score: r.score, startedAt: r.started_at, endedAt: r.ended_at })),
    calls: calls.map((x) => ({
      id: x.id,
      sessionId: x.session_id,
      agent: x.agent,
      engine: x.engine,
      model: x.model,
      protocol: x.protocol,
      promptVersion: x.prompt_version,
      startedAt: x.started_at,
      durationMs: x.duration_ms,
      inputTokens: x.input_tokens,
      outputTokens: x.output_tokens,
      cost: x.cost,
      contextIds: json<string[]>(x.context, []).map((m: any) => m?.id ?? m),
    })),
    claims: claims.map((x) => ({
      id: x.id,
      sessionId: x.session_id,
      artifactId: x.artifact_id,
      questionId: x.question_id,
      status: x.status,
      sourceIds: json<string[]>(x.source_ids, []),
      verification: x.verification,
      createdAt: x.created_at,
    })),
    sources: nodes.map((n) => ({ id: n.id, type: n.type, label: n.label, meta: json<any>(n.meta, {}) })),
    edges,
  }
  c.header('content-type', 'application/json; charset=utf-8')
  c.header('content-disposition', `attachment; filename="InterviewForge_lineage_${p.store.profileId}_${new Date().toISOString().slice(0, 10)}.json"`)
  return c.body(JSON.stringify(payload, null, 2))
})

app.get('/api/v1/lineage/nodes/:id', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const node = p.store.lineage.prepare('SELECT * FROM nodes WHERE id = ?').get(c.req.param('id')) as any
  if (!node) return c.json({ code: 'not_found', message: 'node not found', retryable: false }, 404)
  const edges = p.store.lineage.prepare('SELECT * FROM edges WHERE from_id = ? OR to_id = ?').all(node.id, node.id)
  return c.json({ node: { ...node, meta: json(node.meta, {}) }, edges })
})

app.get('/api/v1/llm-calls/:id', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const call = p.store.lineage.prepare('SELECT * FROM calls WHERE id = ?').get(c.req.param('id')) as any
  if (!call) return c.json({ code: 'not_found', message: 'call not found', retryable: false }, 404)
  return c.json({ call: { ...call, context: json(call.context, []), saw: json(call.saw, []) } })
})

app.get('/api/v1/lineage/calls/:id/payload', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  const call = p.store.lineage.prepare('SELECT request_ref, response_ref, thinking FROM calls WHERE id = ?').get(c.req.param('id')) as any
  if (!call) return c.json({ code: 'not_found', message: 'call not found', retryable: false }, 404)
  return c.json({
    request: decodePayload(p.store.lineage, call.request_ref),
    response: decodePayload(p.store.lineage, call.response_ref),
    thinking: String(call.thinking ?? ''),
  })
})

}
