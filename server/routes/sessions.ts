/**
 * Session lifecycle: create, answer, hint, pause, code, score, report, export.
 * Extracted verbatim from the monolithic api.ts; behaviour is unchanged.
 */
import { z } from 'zod'
import { streamSSE } from 'hono/streaming'
import type { Hono } from 'hono'
import { nowIso } from '../config'
import { json } from '../db'
import { rt, profileOf, sessionDto, readJson } from '../http'
import { analyzeJd } from '../capabilities/jd'
import { assertBudget } from '../capabilities/budget'
import { sessionSummary } from '../dto'
import { applySessionCleanup, planSessionCleanup, setSessionLock } from '../capabilities/session-retention'
import { idempotencyKeyFrom, withIdempotency } from '../capabilities/idempotency'
import { encodeEventBatch } from '../capabilities/sse'
import { assistantReply, trimIncompleteReply } from '../capabilities/assistant'
import { buildReportDiff } from '../capabilities/report-diff'
import { listCollections } from '../capabilities/kb'
import { persistCitationCoverage, verifySessionCitations } from '../capabilities/citation'
import { renderHtmlToPdf, sessionReportHtml } from '../capabilities/report-export'
import { reportHash } from '../interview/report-hash'
import { signReportHash, verifyReportSignature } from '../interview/report-signature'
import { waitForSessionEvent } from '../events'

export function registerSessions(app: Hono) {
/* ---------------- sessions ---------------- */

const configSchema = z.object({
  type: z.enum(['mixed', 'fundamentals', 'project', 'coding']).optional(),
  mode: z.enum(['simulation', 'practice']).optional(),
  durationMin: z.number().int().min(5).max(180).optional(),
  difficulty: z.number().int().min(1).max(5).optional(),
  style: z.enum(['calm', 'standard', 'sharp']).optional(),
  basis: z.enum(['kb_strict', 'kb_first', 'kb_web', 'llm_only']).optional(),
  webTiming: z.enum(['off', 'prepare', 'live', 'auto']).optional(),
  locale: z.enum(['zh-CN', 'en-US']).optional(),
  collections: z.array(z.string()).optional(),
  resumeId: z.string().optional(),
  counts: z.object({ fundamentals: z.number().int().min(0).max(10), project: z.number().int().min(0).max(10), coding: z.number().int().min(0).max(10) }).optional(),
  services: z.record(z.string(), z.any()).optional(),
  title: z.string().optional(),
  company: z.string().optional(),
  recruiterRole: z.string().optional(),
  jd: z.string().max(20000).optional(),
  focusKp: z.string().max(200).optional(),
  focusKps: z.array(z.string().max(200)).max(20).optional(),
})

app.post('/api/v1/assistant/chat', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const input = await readJson(c, z.object({ message: z.string().min(1).max(2000) }))
  const grounded = assistantReply(p.store, input.message)
  const route = rt.system.routes()['chat.fast']
  const hasKey = Boolean(route && route.providerId !== 'mock' && rt.system.providerKey(route.providerId))
  if (!hasKey) return c.json({ reply: grounded, engine: 'deterministic' })
  try {
    const result = await rt.gateway.stream(
      {
        agent: 'director',
        tier: 'fast',
        messages: [
          { role: 'system', content: `你是 InterviewForge 的求职助手。只基于以下本地 Profile 数据回答，不编造。数据：${JSON.stringify(grounded)}` },
          { role: 'user', content: input.message },
        ],
        json: false,
        // Plans and multi-day tables routinely exceed the provider default (1600); without
        // headroom the reply gets cut mid-line and renders as broken markdown.
        maxTokens: 3000,
        meta: { profileId: p.store.profileId, sessionId: '', runId: `assistant_${Date.now()}`, step: 0, streamText: false },
      },
      {},
      AbortSignal.timeout(40_000),
    )
    const text = trimIncompleteReply(String(result.text ?? ''), result.finishReason)
    if (text) return c.json({ reply: { paragraphs: [text], bullets: [], cites: ['本地 Profile 数据'] }, engine: 'llm' })
  } catch (err: any) {
    // Falling back silently hides provider problems; keep a line in the log for `ifg doctor` users.
    console.warn('[assistant] model call failed, using grounded reply:', String(err?.message ?? err).slice(0, 200))
  }
  return c.json({ reply: grounded, engine: 'deterministic' })
})

app.get('/api/v1/overview', (c) => {
  const p = profileOf(c)
  const sessions = p.store.listSessions(200) as any[]
  const completed = sessions.filter((s) => s.status === 'completed' && s.score != null)
  const latest = completed[0] ?? null
  const recent = completed.slice(0, 5)
  const avgScore = recent.length ? Math.round(recent.reduce((a, b) => a + Number(b.score), 0) / recent.length) : null
  const since = new Date(Date.now() - 7 * 86400000).toISOString()
  const week = completed.filter((s) => s.started_at >= since).length
  const dates = [...new Set(completed.map((s) => String(s.started_at).slice(0, 10)))].sort().reverse()
  let streak = 0
  const cursor = new Date()
  for (let i = 0; i < 365; i += 1) {
    const day = cursor.toISOString().slice(0, 10)
    if (dates.includes(day)) streak += 1
    else if (i > 0) break
    cursor.setDate(cursor.getDate() - 1)
  }
  const due = (p.store.db.prepare('SELECT COUNT(*) AS n FROM review_queue WHERE due_at <= ?').get(new Date().toISOString()) as any).n
  const masteryRow = p.store.db
    .prepare(
      'SELECT SUM(mastery * importance) / SUM(importance) AS m FROM learner_kp WHERE attempts > 0',
    )
    .get() as any
  const mastery = masteryRow?.m ?? null
  const usage = p.store.db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens+output_tokens),0) AS tokens, COALESCE(SUM(cost),0) AS cost FROM usage').get() as any
  return c.json({
    sessions: sessions.length,
    completed: completed.length,
    week,
    streak,
    latestScore: latest ? Number(latest.score) : null,
    latestTitle: latest?.title ?? null,
    latestId: latest?.id ?? null,
    latestConfig: latest ? json<any>(latest.config, null) : null,
    avgScore,
    reviewsDue: due,
    mastery: mastery == null ? null : Math.round(Number(mastery) * 100),
    costUsd: Number(usage.cost ?? 0),
    budgetUsd: Math.max(1, Number(rt.system.settings().costBudgetUsd ?? 5)),
    budgetUsedPct: Math.min(100, Math.round((Number(usage.cost ?? 0) / Math.max(1, Number(rt.system.settings().costBudgetUsd ?? 5))) * 100)),
    calls: Number(usage.calls ?? 0),
    tokens: Number(usage.tokens ?? 0),
    radar: (() => {
      const latestReport = latest?.report ? json<any>(latest.report, {}) : null
      const dims = latestReport?.dimensions ?? []
      if (!dims.length) return null
      const prior = completed.slice(1, 4).map((s) => (s.report ? json<any>(s.report, {}) : null)).filter(Boolean)
      return dims.map((d: any) => {
        const base = prior.map((r) => (r.dimensions ?? []).find((x: any) => x.name === d.name)?.value).filter((x: any) => typeof x === 'number')
        const previous = base.length ? Math.round(base.reduce((a: number, b: number) => a + b, 0) / base.length) : d.previous ?? d.value
        return { name: d.name, value: Number(d.value), previous: Number(previous) }
      })
    })(),
    trend: [...completed].reverse().slice(-8).map((s) => ({
      label: new Date(s.started_at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }),
      score: Number(s.score),
    })),
    reviews: (p.store.db.prepare('SELECT id,kp_id,due_at,reason FROM review_queue WHERE due_at <= ? ORDER BY due_at ASC LIMIT 5').all(new Date().toISOString()) as any[]).map((r) => ({
      id: r.id,
      kp: r.kp_id,
      dueAt: r.due_at,
      due: new Date(r.due_at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }),
      dueTone: new Date(r.due_at).getTime() <= Date.now() ? 'today' : 'soon',
      reason: r.reason,
    })),
    active: sessions
      .filter((s) => s.status === 'active')
      .map((s) => {
        const state = json<any>(s.state, {}) || {}
        const questions = (state.questions ?? []).length
        const ageSec = Math.max(0, Math.round((Date.now() - Date.parse(s.started_at ?? s.updated_at ?? new Date().toISOString())) / 1000))
        // A session that never got past planning after a few minutes is an orphan of an
        // interrupted start: it can be opened but nothing will arrive.
        const phase = state.phase ?? s.phase ?? 'planning'
        // A paused session with no questions means preparation failed: it will never fill in.
        const stale = questions === 0 && (phase === 'paused' || ageSec > 180)
        return {
          id: s.id,
          title: s.title,
          startedAt: s.started_at,
          phase,
          questions,
          ageSec,
          state: questions > 0 ? 'ready' : stale ? 'stale' : 'preparing',
        }
      }),
    recent: sessions.slice(0, 4).map((s) => ({
      id: s.id,
      title: s.title,
      score: s.score == null ? null : Number(s.score),
      startedAt: s.started_at,
      status: s.status,
      questions: (json<any>(s.state, {})?.questions ?? []).length,
    })),
  })
})

app.get('/api/v1/sessions/search', (c) => {
  const p = profileOf(c)
  const q = String(c.req.query('q') ?? '').trim().toLowerCase()
  const all = p.store.listSessions(100)
  const rows = q ? all.filter((r: any) => `${r.title} ${r.id} ${r.report ?? ''}`.toLowerCase().includes(q)) : all
  return c.json({ sessions: rows.slice(0, 8).map((r) => sessionDto(p.store, r)) })
})

app.get('/api/v1/sessions', (c) => {
  const p = profileOf(c)
  const archived = c.req.query('archived') === '1'
  const rows = p.store.listSessions(50, archived || c.req.query('all') === '1')
  // Summary shape: the list views never read full state or report, and shipping them made this
  // endpoint megabytes large on a real corpus.
  return c.json({ sessions: rows.filter((r: any) => (archived ? r.archived : true)).map((r) => sessionSummary(p.store, r)) })
})

app.post('/api/v1/sessions', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const input = await readJson(c, z.object({ config: configSchema.optional(), title: z.string().optional(), company: z.string().optional(), role: z.string().optional() }))
  // Return as soon as the session exists: preparing the plan and the questions takes
  // tens of seconds with a real model, and the UI shows progress while it runs.
  const started = await p.engine.startAsync(input as any)
  const row = p.store.getSession(started.sessionId)!
  return c.json({ sessionId: started.sessionId, preparing: true, session: sessionDto(p.store, row) })
})

app.post('/api/v1/sessions/:id/archive', (c) => {
  const p = profileOf(c)
  const row = p.store.getSession(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const archived = c.req.query('archived') !== '0'
  p.store.archiveSession(row.id, archived)
  p.store.appendEvent({ sessionId: row.id, audience: 'debug', type: 'session.archive', data: { archived } })
  return c.json({ ok: true, archived })
})

app.delete('/api/v1/sessions/:id/purge', (c) => {
  const p = profileOf(c)
  const row = p.store.getSession(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const out = p.store.purgeSession(row.id)
  return c.json({ ok: true, ...out })
})

app.post('/api/v1/sessions/:id/retry', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ sameQuestions: z.boolean().optional() }))
  const source = p.store.getSession(c.req.param('id'))
  if (!source) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const out = await p.engine.retry(source.id, { sameQuestions: input.sameQuestions })
  p.ledger.flush()
  const row = p.store.getSession(out.sessionId)!
  return c.json({ sessionId: out.sessionId, retryOf: source.id, session: sessionDto(p.store, row), state: out.state, firstQuestion: out.firstQuestion })
})

// Registered before the `:id` routes: Hono matches in order, so `cleanup` would otherwise be
// treated as a session id and 404.
/**
 * Preview what an age-based cleanup would remove. Nothing is deleted here.
 * `days` is required: there is no "sensible default" for deleting someone's interviews.
 */
app.get('/api/v1/sessions/cleanup', (c) => {
  const p = profileOf(c)
  const days = Number(c.req.query('days') ?? 0)
  if (!Number.isFinite(days) || days <= 0) {
    return c.json({ code: 'bad_request', message: 'days is required', retryable: false }, 400)
  }
  return c.json({ plan: planSessionCleanup(p.store, { days }) })
})

/** Apply the cleanup the user confirmed. `confirm` must echo the count they saw. */
app.post('/api/v1/sessions/cleanup', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const input = await readJson(c, z.object({ days: z.number().int().min(1).max(3650), confirm: z.number().int().min(0) }))
  const plan = planSessionCleanup(p.store, { days: input.days })
  // The confirmation must match what the preview showed; otherwise the plan changed under the
  // user (a completion landed, someone unlocked a session) and they are confirming something else.
  if (plan.candidates.length !== input.confirm) {
    return c.json(
      {
        code: 'plan_changed',
        message: `可清理的场次从 ${input.confirm} 变成 ${plan.candidates.length}，请重新预览后再确认。`,
        retryable: true,
        plan,
      },
      409,
    )
  }
  const out = applySessionCleanup(p.store, plan.candidates.map((x) => x.id))
  p.store.db.pragma('wal_checkpoint(TRUNCATE)')
  p.store.lineage.pragma('wal_checkpoint(TRUNCATE)')
  return c.json({ ok: true, ...out, plan })
})

/** Lock or unlock a session. Locked sessions are exempt from every cleanup path. */
app.patch('/api/v1/sessions/:id/lock', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ locked: z.boolean() }))
  if (!setSessionLock(p.store, c.req.param('id'), input.locked)) {
    return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  }
  return c.json({ ok: true, session: sessionSummary(p.store, p.store.getSession(c.req.param('id'))) })
})

app.get('/api/v1/sessions/:id', (c) => {
  const p = profileOf(c)
  const row = p.store.getSession(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  return c.json({ session: sessionDto(p.store, row), runs: p.store.listRuns(row.id, 30), interrupts: p.store.pendingInterrupts(row.id) })
})

app.get('/api/v1/sessions/:id/options', (c) => {
  const p = profileOf(c)
  if (!p.store.getSession(c.req.param('id'))) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  return c.json({
    engines: rt.system.routes(),
    providers: rt.system.providers().filter((x) => x.enabled).map((x) => ({ id: x.id, name: x.name, protocol: x.protocol, hasKey: Boolean(rt.system.providerKey(x.id)), capabilities: json(x.capabilities, []) })),
    collections: listCollections(p.store),
    estimate: null,
  })
})

app.get('/api/v1/sessions/:id/events', async (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  if (!p.store.getSession(id)) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const from = Number(c.req.header('last-event-id') ?? c.req.query('fromSeq') ?? 0)
  const debug = c.req.query('audience') === 'debug'
  const audience: ('candidate' | 'debug')[] = debug ? ['candidate', 'debug'] : ['candidate']
  let closed = false
  c.req.raw.signal.addEventListener('abort', () => {
    closed = true
  })
  return streamSSE(c, async (stream) => {
    stream.onAbort(() => {
      closed = true
    })
    let cursor = Number.isFinite(from) ? from : 0
    let idle = 0
    const started = Date.now()
    while (!closed && Date.now() - started < 15 * 60_000) {
      const events = p.store.eventsSince(id, cursor, audience)
      if (events.length) {
        cursor = events[events.length - 1].seq
        idle = 0
        // One write per batch instead of one per event: a busy answer produces dozens of
        // frames, and each awaited write is a flush the client has to receive separately.
        // The client parser already splits frames, so this only changes how they are packed.
        const written = await Promise.race([
          stream.write(encodeEventBatch(events)).then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
        ])
        if (!written) {
          closed = true
          break
        }
      }
      if (closed) break
      if (!events.length) idle += 1
      const session = p.store.getSession(id)
      if (!events.length && session?.status === 'completed' && idle > 6) break
      if (!events.length && idle > 2400) break
      // Wait for the next write instead of polling: a notification wakes this immediately, and
      // the timeout only bounds how long the stream can sit without re-reading the table.
      await waitForSessionEvent(p.store.profileId, id, 15_000)
    }
  })
})

app.post('/api/v1/sessions/:id/answers', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const id = c.req.param('id')
  const input = await readJson(
    c,
    z.object({
      text: z.string().min(1),
      inputMode: z.enum(['text', 'voice']).optional(),
      rawTranscript: z.string().optional(),
      durationSec: z.number().optional(),
      // Sent by the room so a stale tab cannot answer a question that already moved on.
      questionId: z.string().optional(),
    }),
  )
  // A retry after a timeout must not append the answer twice or bill a second judge run.
  const key = idempotencyKeyFrom(c.req.header() as any, 'answers')
  const { value: result, replayed } = await withIdempotency(p.store, key, async () => {
    const out = await p.engine.answer(id, input as any)
    p.ledger.flush()
    return {
      sessionId: id,
      state: out.state,
      done: out.done,
      report: out.report ?? null,
      followUp: out.followUp ?? false,
      analysis: out.analysis ?? null,
      score: out.score ?? null,
    }
  })
  const row = p.store.getSession(id)!
  return c.json({
    session: sessionDto(p.store, row),
    state: result.state,
    done: result.done,
    report: result.report,
    followUp: result.followUp,
    analysis: result.analysis,
    score: result.score,
    replayed,
  })
})

app.post('/api/v1/sessions/:id/hints', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const id = c.req.param('id')
  const key = idempotencyKeyFrom(c.req.header() as any, 'hints')
  const { value: out, replayed } = await withIdempotency(p.store, key, async () => {
    const hint = await p.engine.hint(id)
    p.ledger.flush()
    return { text: hint.text, level: hint.level, state: hint.state }
  })
  return c.json({
    hint: out.text,
    level: out.level,
    state: out.state,
    session: sessionDto(p.store, p.store.getSession(id)!),
    replayed,
  })
})

app.post('/api/v1/sessions/:id/code', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ code: z.string().min(1), language: z.enum(['python', 'javascript', 'cpp', 'java']).optional() }))
  const result = await p.engine.runCode(c.req.param('id'), input.code, input.language)
  return c.json(result)
})

app.post('/api/v1/sessions/:id/pause', async (c) => {
  const p = profileOf(c)
  const state = await p.engine.pause(c.req.param('id'))
  return c.json({ state, session: sessionDto(p.store, p.store.getSession(c.req.param('id'))!) })
})

app.post('/api/v1/sessions/:id/resume', async (c) => {
  const p = profileOf(c)
  const state = await p.engine.resume(c.req.param('id'))
  return c.json({ state, session: sessionDto(p.store, p.store.getSession(c.req.param('id'))!) })
})

app.post('/api/v1/sessions/:id/end', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const state = await p.engine.end(c.req.param('id'))
  p.ledger.flush()
  return c.json({ state, report: state.report, session: sessionDto(p.store, p.store.getSession(c.req.param('id'))!) })
})

app.get('/api/v1/sessions/:id/versions', (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  const row = p.store.getSession(id)
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const count = (p.store.db.prepare('SELECT COUNT(*) AS n FROM report_versions WHERE session_id = ?').get(id) as any).n
  if (!count && row.report) {
    p.store.db
      .prepare('INSERT INTO report_versions(id,session_id,version,score,verdict,report,hash,model,note,meta,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(`rv_${id}_1`, id, 1, row.score, JSON.parse(row.report).verdict, row.report, null, 'agent-kernel', 'legacy report', JSON.stringify({ legacy: true }), nowIso())
  }
  const legacyRows = p.store.db.prepare('SELECT id, report FROM report_versions WHERE session_id = ? AND (hash IS NULL OR signature IS NULL)').all(id) as any[]
  for (const r of legacyRows) {
    try {
      const hash = reportHash(JSON.parse(r.report))
      p.store.db.prepare('UPDATE report_versions SET hash = ?, signature = ? WHERE id = ?').run(hash, signReportHash(hash), r.id)
    } catch {
      /* skip malformed legacy */
    }
  }
  const rows = p.store.db
    .prepare('SELECT id, version, score, verdict, model, note, hash, signature, meta, created_at FROM report_versions WHERE session_id = ? ORDER BY version DESC')
    .all(id) as any[]
  return c.json({ versions: rows, current: p.store.getSession(id)?.active_report_version ?? rows[0]?.version ?? 0 })
})




app.get('/api/v1/sessions/:id/compare/:otherId', (c) => {
  const p = profileOf(c)
  const a = p.store.getSession(c.req.param('id'))
  const b = p.store.getSession(c.req.param('otherId'))
  if (!a || !b) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const ra = json<any>(a.report, null)
  const rb = json<any>(b.report, null)
  if (!ra || !rb) return c.json({ code: 'bad_request', message: 'both sessions need a report', retryable: false }, 400)
  return c.json({
    from: { id: a.id, title: a.title, score: Number(a.score ?? 0) },
    to: { id: b.id, title: b.title, score: Number(b.score ?? 0) },
    ...buildReportDiff(ra, rb),
  })
})

app.get('/api/v1/sessions/:id/versions/compare', (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  const fromVersion = Number(c.req.query('from'))
  const toVersion = Number(c.req.query('to'))
  if (!Number.isFinite(fromVersion) || !Number.isFinite(toVersion)) {
    return c.json({ code: 'bad_request', message: 'from and to are required', retryable: false }, 400)
  }
  const load = (v: number) => p.store.db.prepare('SELECT * FROM report_versions WHERE session_id = ? AND version = ?').get(id, v) as any
  const a = load(fromVersion)
  const b = load(toVersion)
  if (!a || !b) return c.json({ code: 'not_found', message: 'report version not found', retryable: false }, 404)
  const ra = json<any>(a.report, {})
  const rb = json<any>(b.report, {})
  const metaA = json<any>(a.meta, {})
  const metaB = json<any>(b.meta, {})
  const labels = new Set<string>([...(ra.typeScores ?? []).map((x: any) => x.label), ...(rb.typeScores ?? []).map((x: any) => x.label)])
  const typeScores = [...labels].map((label) => {
    const av = Number((ra.typeScores ?? []).find((x: any) => x.label === label)?.value ?? 0)
    const bv = Number((rb.typeScores ?? []).find((x: any) => x.label === label)?.value ?? 0)
    return { label, from: av, to: bv, delta: bv - av }
  })
  const dimLabels = new Set<string>([...(ra.dimensions ?? []).map((x: any) => x.name), ...(rb.dimensions ?? []).map((x: any) => x.name)])
  const dimensions = [...dimLabels].map((name) => {
    const av = Number((ra.dimensions ?? []).find((x: any) => x.name === name)?.value ?? 0)
    const bv = Number((rb.dimensions ?? []).find((x: any) => x.name === name)?.value ?? 0)
    return { name, from: av, to: bv, delta: bv - av }
  })
  const fromQuestions = new Map((ra.questions ?? []).map((q: any) => [q.questionId, q]))
  const questions = (rb.questions ?? []).map((q: any) => {
    const old = fromQuestions.get(q.questionId) as any
    const oldKps = new Map((old?.keyPoints ?? []).map((k: any) => [k.point, k]))
    const keyPoints = (q.keyPoints ?? []).map((k: any) => {
      const prev = oldKps.get(k.point) as any
      return {
        point: k.point,
        fromVerdict: prev?.verdict ?? null,
        toVerdict: k.verdict,
        fromEvidence: prev?.evidence ?? '',
        toEvidence: k.evidence ?? '',
        changed: (prev?.verdict ?? null) !== k.verdict,
      }
    })
    return {
      questionId: q.questionId,
      topic: q.topic,
      stem: q.stem,
      fromScore: old?.score ?? 0,
      toScore: q.score,
      delta: q.score - (old?.score ?? 0),
      keyPoints,
    }
  })
  const changedQuestions = questions.filter((q: any) => q.delta !== 0).length
  const changedKeyPoints = questions.reduce((n: number, q: any) => n + q.keyPoints.filter((k: any) => k.changed).length, 0)
  const improvedDimensions = dimensions.filter((d: any) => d.delta > 0).length
  const declinedDimensions = dimensions.filter((d: any) => d.delta < 0).length
  const deltaScore = Number(b.score ?? 0) - Number(a.score ?? 0)
  const summary =
    deltaScore === 0 && changedQuestions === 0 && changedKeyPoints === 0
      ? '两个版本在总分、维度与逐题证据上完全一致。'
      : `总分 ${Number(a.score ?? 0)} → ${Number(b.score ?? 0)}（${deltaScore > 0 ? '+' : ''}${deltaScore}）；${improvedDimensions} 个维度提升、${declinedDimensions} 个维度下降；${changedQuestions} 道题分数变化，${changedKeyPoints} 个要点判定变化。`
  return c.json({
    from: { version: a.version, score: a.score, verdict: a.verdict, note: a.note, model: a.model, meta: metaA, citationCoverage: ra.citationCoverage ?? null, citationCounts: ra.citationCounts ?? null, createdAt: a.created_at },
    to: { version: b.version, score: b.score, verdict: b.verdict, note: b.note, model: b.model, meta: metaB, citationCoverage: rb.citationCoverage ?? null, citationCounts: rb.citationCounts ?? null, createdAt: b.created_at },
    deltaScore,
    summary,
    typeScores,
    dimensions,
    questions,
  })
})

app.get('/api/v1/sessions/:id/versions/:version', (c) => {
  const p = profileOf(c)
  const row = p.store.db
    .prepare('SELECT * FROM report_versions WHERE session_id = ? AND version = ?')
    .get(c.req.param('id'), Number(c.req.param('version'))) as any
  if (!row) return c.json({ code: 'not_found', message: 'report version not found', retryable: false }, 404)
  return c.json({ version: row.version, report: json(row.report, null), model: row.model, note: row.note, createdAt: row.created_at })
})

app.get('/api/v1/sessions/:id/versions/:version/verify', (c) => {
  const p = profileOf(c)
  const row = p.store.db.prepare('SELECT * FROM report_versions WHERE session_id = ? AND version = ?').get(c.req.param('id'), Number(c.req.param('version'))) as any
  if (!row) return c.json({ code: 'not_found', message: 'report version not found', retryable: false }, 404)
  const actual = reportHash(JSON.parse(row.report))
  if (!row.hash) {
    row.hash = actual
    row.signature = signReportHash(actual)
    p.store.db.prepare('UPDATE report_versions SET hash = ?, signature = ? WHERE id = ?').run(row.hash, row.signature, row.id)
  } else if (!row.signature) {
    row.signature = signReportHash(row.hash)
    p.store.db.prepare('UPDATE report_versions SET signature = ? WHERE id = ?').run(row.signature, row.id)
  }
  return c.json({ ok: true, valid: row.hash === actual, signatureValid: verifyReportSignature(actual, row.signature), stored: row.hash, actual })
})

app.post('/api/v1/sessions/:id/versions/:version/activate', (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  const row = p.store.db.prepare('SELECT * FROM report_versions WHERE session_id = ? AND version = ?').get(id, Number(c.req.param('version'))) as any
  if (!row) return c.json({ code: 'not_found', message: 'report version not found', retryable: false }, 404)
  const report = json<any>(row.report, null)
  const session = p.store.getSession(id)
  if (!session) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  const state = json<any>(session.state, {})
  state.report = report
  p.store.db.prepare('UPDATE sessions SET active_report_version = ? WHERE id = ?').run(row.version, id)
  p.store.updateSession(id, { state, score: report.score, report })
  p.store.appendEvent({ sessionId: id, audience: 'debug', type: 'report.version.activate', data: { version: row.version } })
  return c.json({ ok: true, version: row.version, report })
})

app.post('/api/v1/sessions/:id/rescore', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const input = await readJson(c, z.object({ note: z.string().optional() }))
  const out = await p.engine.rescore(c.req.param('id'), input.note ?? '重新评分')
  p.ledger.flush()
  return c.json({ version: out.version, report: out.report, state: out.state, session: sessionDto(p.store, p.store.getSession(c.req.param('id'))!) })
})


/**
 * Turn `basis: ["K7"]` into labelled refs. The judge emits bare ids, and the report UI
 * has nothing to print for them — the citation chips rendered empty.
 */
function resolveCitations(store: any, report: any) {
  const ids = new Set<string>()
  for (const q of report?.questions ?? []) {
    for (const kp of q.keyPoints ?? []) {
      for (const b of kp.basis ?? []) {
        const id = typeof b === 'string' ? b : b?.id
        if (id) ids.add(String(id))
      }
    }
    for (const s of q.sources ?? []) {
      const id = typeof s === 'string' ? s : s?.id
      if (id) ids.add(String(id))
    }
    for (const s of q.referenceAnswer?.sources ?? []) {
      const id = typeof s === 'string' ? s : s?.id
      if (id) ids.add(String(id))
    }
  }
  for (const s of report?.sources ?? []) {
    const id = typeof s === 'string' ? s : s?.id
    if (id) ids.add(String(id))
  }
  // The Coach writes ids into prose ("…一致（Se87fee24d4、K7）"). Pick those up so the UI
  // can turn them into readable chips instead of raw tokens.
  const prose = [
    report?.summary,
    report?.verdict,
    ...(report?.strengths ?? []),
    ...(report?.improvements ?? []),
    ...(report?.questions ?? []).flatMap((q: any) => [q.analysis?.summary, q.review, ...(q.keyPoints ?? []).flatMap((k: any) => [k.evidence, k.rationale])]),
  ]
    .filter((t) => typeof t === 'string')
    .join('\n')
  // K = kb chunk, S = kb doc/web snapshot, L = model knowledge (L01…).
  for (const m of prose.matchAll(/\b([KSL]\d{1,5}|S[0-9a-f]{8,12})\b/gi)) ids.add(m[1])
  if (!ids.size) return report

  const labels = new Map<string, { id: string; kind: string; label: string }>()
  const list = [...ids]
  // Lineage nodes carry the human label recorded when the source was first cited.
  try {
    const stmt = store.lineage.prepare('SELECT id, type, label, meta FROM nodes WHERE id = ?')
    for (const id of list) {
      const row: any = stmt.get(id)
      if (!row) continue
      const meta = row.meta ? JSON.parse(row.meta) : {}
      // A node can exist with an empty label (created before the source was resolved);
      // treat that as unresolved so the KB lookup below can fill it in.
      if (!row.label) continue
      labels.set(id, { id, kind: meta.kind ?? (row.type === 'Source' ? 'kb' : 'llm'), label: row.label })
    }
  } catch {
    /* lineage is best-effort here */
  }
  // Fall back to the knowledge base itself: a chunk id still maps to a document heading.
  const missing = [...ids].filter((id) => !labels.has(id))
  if (missing.length) {
    try {
      const stmt = store.db.prepare(
        'SELECT c.id, c.heading, d.title FROM kb_chunks c LEFT JOIN kb_documents d ON d.id = c.document_id WHERE c.id = ?',
      )
      for (const id of missing) {
        const row: any = stmt.get(id)
        if (!row) continue
        const label = row.heading || row.title || id
        labels.set(id, { id, kind: 'kb', label })
      }
    } catch {
      /* KB shapes differ across versions; keep the id fallback */
    }
  }
  // Anything still unresolved still gets an index entry: a chip with the id beats no chip.
  for (const id of ids) {
    if (labels.has(id)) continue
    labels.set(id, { id, kind: /^(L\d+|llm|model)$/i.test(id) ? 'llm' : 'kb', label: id })
  }
  // Anything still unresolved falls back to a readable id so the UI never renders a blank chip.
  const resolve = (b: any) => {
    const id = typeof b === 'string' ? b : b?.id
    if (!id) return b
    return labels.get(String(id)) ?? { id: String(id), kind: /^(L\d+|llm|model)$/i.test(String(id)) ? 'llm' : 'kb', label: typeof b === 'object' && b?.label ? b.label : String(id) }
  }
  const out = { ...report }
  out.questions = (report.questions ?? []).map((q: any) => ({
    ...q,
    sources: (q.sources ?? []).map(resolve),
    ...(q.referenceAnswer
      ? { referenceAnswer: { ...q.referenceAnswer, sources: (q.referenceAnswer.sources ?? []).map(resolve) } }
      : {}),
    keyPoints: (q.keyPoints ?? []).map((kp: any) => ({ ...kp, basis: (kp.basis ?? []).map(resolve) })),
  }))
  if (out.sources) out.sources = out.sources.map(resolve)
  // Full index (all referenced ids) so inline prose mentions can resolve on the client.
  out.citations = Object.fromEntries([...labels.entries()])
  return out
}

app.get('/api/v1/sessions/:id/report', (c) => {
  const p = profileOf(c)
  const row = p.store.getSession(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  p.ledger.flush()
  const config = json(row.config, {} as any)
  const jd = config.jd ? analyzeJd(p.store, config.jd, config.resumeId) : null
  const report = row.report ? json<any>(row.report, null) : null
  return c.json({ report: report ? resolveCitations(p.store, report) : null, session: sessionDto(p.store, row), jd })
})

app.get('/api/v1/sessions/:id/report.html', (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  try {
    const { html, title } = sessionReportHtml(p.store, c.req.param('id'))
    c.header('content-type', 'text/html; charset=utf-8')
    c.header('content-disposition', `inline; filename="${encodeURIComponent(title)}.html"`)
    return c.body(html)
  } catch (err: any) {
    const status = err?.status ?? 500
    return c.json({ code: 'report_html_failed', message: String(err?.message ?? err).slice(0, 240), retryable: true }, status)
  }
})

app.get('/api/v1/sessions/:id/report.pdf', async (c) => {
  const p = profileOf(c)
  p.ledger.flush()
  try {
    const { html, title } = sessionReportHtml(p.store, c.req.param('id'))
    const pdf = await renderHtmlToPdf(html)
    if (!pdf) {
      return c.json({ code: 'pdf_unavailable', message: '本机未安装 Chrome（headless）无法生成 PDF，请使用 report.html 或浏览器打印。', retryable: false }, 501)
    }
    c.header('content-type', 'application/pdf')
    c.header('content-disposition', `attachment; filename="${encodeURIComponent(title)}.pdf"`)
    return c.body(pdf as any)
  } catch (err: any) {
    const status = err?.status ?? 500
    return c.json({ code: 'report_pdf_failed', message: String(err?.message ?? err).slice(0, 240), retryable: true }, status)
  }
})


app.post('/api/v1/sessions/:id/verify-citations', async (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  const row = p.store.getSession(id)
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  // Scope to the latest report version so earlier scorings' claims are not double-counted.
  const latest = p.store.db.prepare('SELECT MAX(version) AS v FROM report_versions WHERE session_id = ?').get(id) as any
  const suffix = Number(latest?.v ?? 1) > 1 ? `:v${latest.v}` : ''
  const out = verifySessionCitations(p.store, p.ledger, id, suffix)
  persistCitationCoverage(p.store, id, out)
  return c.json({ ok: true, ...out })
})

app.get('/api/v1/sessions/:id/validation', (c) => {
  const p = profileOf(c)
  const rows = p.store.db.prepare("SELECT payload FROM events WHERE session_id = ? AND type = 'agent.validation' ORDER BY seq ASC").all(c.req.param('id')) as any[]
  const byAgent: Record<string, { count: number; issues: string[] }> = {}
  for (const r of rows) {
    const d = json<any>(r.payload, {})
    const key = d.agent ?? 'unknown'
    if (!byAgent[key]) byAgent[key] = { count: 0, issues: [] }
    byAgent[key].count += 1
    byAgent[key].issues.push(...(d.issues ?? []).slice(0, 10))
  }
  return c.json({ events: rows.length, byAgent })
})

app.get('/api/v1/sessions/:id/timeline', (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  const audience = c.req.query('audience') === 'debug' ? ['candidate', 'debug'] : ['candidate']
  return c.json({ events: p.store.eventsSince(id, 0, audience as any) })
})
}
