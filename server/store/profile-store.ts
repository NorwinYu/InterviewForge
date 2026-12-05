import fs from 'node:fs'
import path from 'node:path'
import type { DB } from '../db'
import { json } from '../db'
import { nowIso, profileDir, shortId } from '../config'
import type {
  AgentEvent,
  Audience,
  Checkpoint,
  InterruptRecord,
  Phase,
  QuestionScore,
  SessionConfig,
  SessionReport,
  SessionState,
} from '../kernel/types'
import { notifySessionEvent } from '../events'

export interface SessionRow {
  id: string
  title: string
  role: string | null
  type: string | null
  config: string
  state: string
  status: string
  phase: string | null
  started_at: string | null
  ended_at: string | null
  score: number | null
  report: string | null
  cost: number
  tokens: number
  archived?: number
  active_report_version?: number | null
  /** Optimistic-lock counter, bumped by every write to the row. */
  version?: number
  retry_of?: string | null
  updated_at: string | null
}

export class ProfileStore {
  constructor(
    readonly profileId: string,
    readonly db: DB,
    readonly lineage: DB,
  ) {}

  /* ---------------- events ---------------- */

  /** Sessions removed while a background job may still be writing to them. */
  private purged = new Set<string>()


  /**
   * Run several writes as one transaction. A kernel step writes events, usage, tool results and
   * a checkpoint — as separate autocommits that is a dozen journal commits per step.
   */
  batch<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  appendEvent(input: {
    sessionId: string
    runId?: string
    audience: Audience
    type: string
    data?: Record<string, unknown>
    at?: string
  }): AgentEvent {
    if (input.sessionId && this.purged.has(input.sessionId)) {
      // The session was deleted while this job was still running: drop the write.
      return { seq: 0, at: input.at ?? nowIso(), sessionId: input.sessionId, runId: input.runId ?? '', audience: input.audience, type: input.type, ...(input.data ?? {}) }
    }
    const at = input.at ?? nowIso()
    const payload = JSON.stringify(input.data ?? {})
    const info = this.db
      .prepare('INSERT INTO events(session_id, run_id, audience, type, at, payload) VALUES (?,?,?,?,?,?)')
      .run(input.sessionId, input.runId ?? null, input.audience, input.type, at, payload)
    // Wake the streams waiting on this session. The row is already committed, so a woken reader
    // that queries immediately sees it; the notification is a hint, never the data.
    notifySessionEvent(this.profileId, input.sessionId)
    return {
      seq: Number(info.lastInsertRowid),
      at,
      sessionId: input.sessionId,
      runId: input.runId ?? '',
      audience: input.audience,
      type: input.type,
      ...(input.data ?? {}),
    }
  }

  lastEventSeq(sessionId: string): number {
    const row = this.db.prepare('SELECT MAX(seq) AS seq FROM events WHERE session_id = ?').get(sessionId) as
      | { seq: number | null }
      | undefined
    return row?.seq ?? 0
  }

  eventsSince(sessionId: string, fromSeq: number, audiences: Audience[]): AgentEvent[] {
    const marks = audiences.map(() => '?').join(',')
    const rows = this.db
      .prepare(
        `SELECT seq, at, session_id, run_id, audience, type, payload FROM events
         WHERE session_id = ? AND seq > ? AND audience IN (${marks}) ORDER BY seq ASC`,
      )
      .all(sessionId, fromSeq, ...audiences) as any[]
    return rows.map((r) => ({
      seq: r.seq,
      at: r.at,
      sessionId: r.session_id,
      runId: r.run_id ?? '',
      audience: r.audience,
      type: r.type,
      ...json<Record<string, unknown>>(r.payload, {}),
    }))
  }

  allEvents(sessionId: string): AgentEvent[] {
    return this.eventsSince(sessionId, 0, ['candidate', 'debug'])
  }

  /* ---------------- sessions ---------------- */

  createSession(input: {
    id?: string
    title: string
    role?: string
    type?: string
    config: SessionConfig
    state: SessionState
    retryOf?: string
  }): string {
    const id = input.id ?? shortId('s')
    this.db
      .prepare(
        `INSERT INTO sessions(id,title,role,type,config,state,status,phase,started_at,cost,tokens,retry_of,updated_at)
         VALUES (?,?,?,?,?,?,'active',?,?,0,0,?,?)`,
      )
      .run(
        id,
        input.title,
        input.role ?? null,
        input.type ?? null,
        JSON.stringify(input.config),
        JSON.stringify(input.state),
        input.state.phase,
        input.state.startedAt,
        input.retryOf ?? null,
        nowIso(),
      )
    return id
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
  }

  /** The version a caller must hand back when it saves, to detect a concurrent write. */
  sessionVersion(id: string): number {
    const row = this.db.prepare('SELECT version FROM sessions WHERE id = ?').get(id) as any
    return Number(row?.version ?? 0)
  }

  listSessions(limit = 30, includeArchived = false): SessionRow[] {
    return this.db
      .prepare(`SELECT * FROM sessions ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY started_at DESC LIMIT ?`)
      .all(limit) as SessionRow[]
  }

  purgeSession(id: string) {
    const row = this.getSession(id)
    if (!row) return false
    if (!row.archived) throw Object.assign(new Error('archive the session before purging'), { status: 400 })
    const recordings = this.db.prepare('SELECT path FROM recordings WHERE session_id = ?').all(id) as any[]
    for (const r of recordings) fs.rmSync(path.join(profileDir(this.profileId), r.path), { force: true })
    const runs = this.db.prepare('SELECT id FROM runs WHERE session_id = ?').all(id) as any[]
    // Lineage nodes are keyed by call/claim id and carry no session id, so collect the ids
    // before the rows that map them are deleted.
    const callIds = (this.lineage.prepare('SELECT id FROM calls WHERE session_id = ?').all(id) as any[]).map((r) => r.id)
    const claimIds = (this.lineage.prepare('SELECT id FROM claims WHERE session_id = ?').all(id) as any[]).map((r) => r.id)
    const toolCallIds = runs.length
      ? (this.db.prepare(`SELECT call_id FROM tool_calls WHERE run_id IN (${runs.map(() => '?').join(',')})`).all(...runs.map((r) => r.id)) as any[]).map((r) => r.call_id)
      : []
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM recordings WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM events WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM tool_approvals WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM interrupts WHERE session_id = ?').run(id)
      for (const r of runs) {
        this.db.prepare('DELETE FROM checkpoints WHERE run_id = ?').run(r.id)
        // tool_calls is keyed by run id only, so it was left behind after the run was gone.
        this.db.prepare('DELETE FROM tool_calls WHERE run_id = ?').run(r.id)
      }
      this.db.prepare('DELETE FROM runs WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM usage WHERE session_id = ?').run(id)
      this.db
        .prepare('DELETE FROM review_log WHERE review_id IN (SELECT id FROM review_queue WHERE session_id = ?)')
        .run(id)
      this.db.prepare('DELETE FROM review_queue WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM report_versions WHERE session_id = ?').run(id)
      // Derived learner data that still pointed at this session.
      this.db.prepare('DELETE FROM kp_snapshots WHERE session_id = ?').run(id)
      // Record what is about to disappear before deleting it, so a later "why did I forget
      // this" has an answer instead of a shrug.
      const evict = this.db.prepare('INSERT INTO memory_evictions(id, kind, ref_id, reason, detail, at) VALUES (?,?,?,?,?,?)')
      const now = new Date().toISOString()
      for (const [kind, sql, col] of [
        ['episode', 'SELECT id FROM episodes WHERE session_id = ?', id],
        ['reflection', 'SELECT id FROM reflections WHERE session_id = ?', id],
        ['fact', 'SELECT id FROM facts WHERE source = ?', id],
      ] as const) {
        for (const row of this.db.prepare(sql).all(col) as any[]) {
          evict.run(`ev_${row.id}`, kind, row.id, 'session_purged', `session ${id}`, now)
        }
      }
      this.db.prepare('DELETE FROM episodes WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM reflections WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM facts WHERE source = ?').run(id)
      this.db.prepare('DELETE FROM lineage_outbox WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
    })()

    // Lineage graph: drop the nodes this session produced and every edge touching them.
    // Without this the graph and /lineage/stats kept counting deleted sessions forever.
    const nodeIds = [
      ...callIds.map((c) => `LlmCall:${c}`),
      ...claimIds.map((c) => `Claim:${c}`),
      ...toolCallIds.map((c) => `ToolCall:${c}`),
    ]
    if (nodeIds.length) {
      const marks = nodeIds.map(() => '?').join(',')
      this.lineage.prepare(`DELETE FROM edges WHERE from_id IN (${marks}) OR to_id IN (${marks})`).run(...nodeIds, ...nodeIds)
      this.lineage.prepare(`DELETE FROM nodes WHERE id IN (${marks})`).run(...nodeIds)
    }
    this.lineage.prepare('DELETE FROM claims WHERE session_id = ?').run(id)
    this.lineage.prepare('DELETE FROM calls WHERE session_id = ?').run(id)
    this.purged.add(id)
    return { recordings: recordings.length }
  }

  archiveSession(id: string, archived = true) {
    this.db.prepare('UPDATE sessions SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id)
    return this.getSession(id)
  }

  /**
   * Write only the fields the caller actually changed.
   *
   * The previous version read the whole row, merged the patch over it in memory and wrote
   * every column back. Two writers that touched different fields therefore clobbered each
   * other: a background run bumping `cost` could resurrect a `state` snapshot taken before
   * the candidate answered — the caller had to hand-merge counters with deltas to avoid it.
   * Building the SET clause from the provided keys makes that class of race impossible.
   *
   * `expectedVersion` becomes a real compare-and-set (`WHERE version = ?`) instead of a
   * read-then-check, so the check cannot go stale between the read and the write.
   */
  updateSession(id: string, patch: {
    state?: SessionState
    status?: string
    phase?: Phase
    score?: number
    report?: SessionReport
    endedAt?: string
    cost?: number
    tokens?: number
    /** Refuse the write when the row changed since this version was read (optimistic lock). */
    expectedVersion?: number
  }) {
    const sets: string[] = []
    const params: unknown[] = []
    const put = (column: string, value: unknown) => {
      sets.push(`${column} = ?`)
      params.push(value)
    }
    if (patch.state !== undefined) {
      const stateJson = JSON.stringify(patch.state)
      put('state', stateJson)
      // `cost` / `tokens` are a denormalised copy of state.counters (the UI sorts and sums on
      // them). Deriving them from the same JSON in the same statement means they can never
      // disagree with the state they mirror, and no caller has to compute a delta.
      if (patch.cost === undefined) {
        sets.push("cost = COALESCE(json_extract(?, '$.counters.costUsd'), cost)")
        params.push(stateJson)
      }
      if (patch.tokens === undefined) {
        sets.push("tokens = COALESCE(json_extract(?, '$.counters.tokens'), tokens)")
        params.push(stateJson)
      }
    }
    if (patch.status !== undefined) put('status', patch.status)
    if (patch.phase !== undefined) put('phase', patch.phase)
    else if (patch.state !== undefined) put('phase', patch.state.phase)
    if (patch.score !== undefined) put('score', patch.score)
    if (patch.report !== undefined) put('report', JSON.stringify(patch.report))
    if (patch.endedAt !== undefined) put('ended_at', patch.endedAt)
    if (patch.cost !== undefined) put('cost', patch.cost)
    if (patch.tokens !== undefined) put('tokens', patch.tokens)
    if (!sets.length) return this.getSession(id) !== undefined
    put('updated_at', nowIso())
    sets.push('version = version + 1')
    const where = patch.expectedVersion === undefined ? 'id = ?' : 'id = ? AND version = ?'
    if (patch.expectedVersion !== undefined) params.push(id, patch.expectedVersion)
    else params.push(id)
    const result = this.db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE ${where}`).run(...(params as any[]))
    if (result.changes === 0) {
      // Either the row is gone (purged mid-flight) or the version moved under us.
      if (!this.getSession(id)) return false
      throw Object.assign(new Error('这场面试的状态已被另一处修改，请刷新后重试'), { status: 409, code: 'state_conflict' })
    }
    return true
  }

  setSessionState(id: string, state: SessionState, expectedVersion?: number) {
    return this.updateSession(id, { state, expectedVersion })
  }

  /**
   * Add to the session's usage counters in one statement. No read, no lost update: the
   * arithmetic happens inside SQLite, so concurrent runs cannot overwrite each other.
   */
  bumpSessionUsage(id: string, delta: { costUsd?: number; tokens?: number }) {
    if (delta.costUsd === undefined && delta.tokens === undefined) return
    this.db
      .prepare('UPDATE sessions SET cost = cost + ?, tokens = tokens + ?, updated_at = ? WHERE id = ?')
      .run(Number(delta.costUsd ?? 0), Math.round(Number(delta.tokens ?? 0)), nowIso(), id)
  }

  /* ---------------- runs ---------------- */

  createRun(input: { id?: string; sessionId: string; parentRunId?: string; agent: string; input?: unknown }): string {
    const id = input.id ?? shortId('run')
    this.db
      .prepare(
        `INSERT INTO runs(id,session_id,parent_run_id,agent,status,started_at,input,steps)
         VALUES (?,?,?,?,'running',?,?,0)`,
      )
      .run(id, input.sessionId, input.parentRunId ?? null, input.agent, nowIso(), JSON.stringify(input.input ?? {}))
    return id
  }

  finishRun(id: string, patch: { status: 'finished' | 'failed' | 'interrupted'; output?: unknown; error?: string; steps?: number }) {
    this.db
      .prepare('UPDATE runs SET status = ?, ended_at = ?, output = ?, error = ?, steps = COALESCE(?, steps) WHERE id = ?')
      .run(patch.status, nowIso(), JSON.stringify(patch.output ?? {}), patch.error ?? null, patch.steps ?? null, id)
  }

  getRun(id: string) {
    return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as any
  }

  listRuns(sessionId?: string, limit = 50) {
    if (sessionId) {
      return this.db.prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY started_at DESC LIMIT ?').all(sessionId, limit) as any[]
    }
    return this.db.prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?').all(limit) as any[]
  }

  /* ---------------- checkpoints / interrupts ---------------- */

  saveCheckpoint(runId: string, seq: number, state: unknown) {
    this.db
      .prepare(
        `INSERT INTO checkpoints(run_id,seq,state,created_at) VALUES (?,?,?,?)
         ON CONFLICT(run_id) DO UPDATE SET seq=excluded.seq, state=excluded.state, created_at=excluded.created_at`,
      )
      .run(runId, seq, JSON.stringify(state), nowIso())
  }

  getCheckpoint(runId: string): Checkpoint | undefined {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE run_id = ?').get(runId) as any
    if (!row) return undefined
    return { seq: row.seq, state: json(row.state, {}), createdAt: row.created_at }
  }

  createInterrupt(input: { runId: string; sessionId: string; kind: InterruptRecord['kind']; payload?: unknown }): InterruptRecord {
    const id = shortId('int')
    this.db
      .prepare('INSERT INTO interrupts(id,run_id,session_id,kind,payload,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, input.runId, input.sessionId, input.kind, JSON.stringify(input.payload ?? {}), nowIso())
    return { id, runId: input.runId, sessionId: input.sessionId, kind: input.kind, payload: input.payload }
  }

  resolveInterrupt(id: string, resolution: unknown) {
    this.db
      .prepare('UPDATE interrupts SET resolved_at = ?, resolution = ? WHERE id = ?')
      .run(nowIso(), JSON.stringify(resolution), id)
  }

  pendingInterrupts(sessionId?: string) {
    if (sessionId) {
      return this.db
        .prepare('SELECT * FROM interrupts WHERE resolved_at IS NULL AND session_id = ? ORDER BY created_at DESC')
        .all(sessionId) as any[]
    }
    return this.db.prepare('SELECT * FROM interrupts WHERE resolved_at IS NULL ORDER BY created_at DESC').all() as any[]
  }

  /* ---------------- tools / usage ---------------- */

  recordToolCall(call: { callId: string; runId: string; name: string; args: unknown; result: unknown; ok: boolean; durationMs: number }) {
    this.db
      .prepare(
        `INSERT INTO tool_calls(call_id,run_id,name,args,result,ok,duration_ms,created_at)
         VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(call_id) DO NOTHING`,
      )
      .run(call.callId, call.runId, call.name, JSON.stringify(call.args), JSON.stringify(call.result), call.ok ? 1 : 0, call.durationMs, nowIso())
  }

  findToolCall(callId: string, runId?: string) {
    // Model-generated ids are only unique within a run (`call_0` appears in every run), so the
    // idempotency cache must be keyed by run + id or it returns another run's result.
    if (runId) return this.db.prepare('SELECT * FROM tool_calls WHERE call_id = ? AND run_id = ?').get(callId, runId) as any
    return this.db.prepare('SELECT * FROM tool_calls WHERE call_id = ?').get(callId) as any
  }

  recordUsage(row: {
    sessionId?: string
    runId?: string
    agent?: string
    engine: string
    model: string
    inputTokens: number
    outputTokens: number
    cost: number
    cacheHit?: number
    cacheMiss?: number
  }) {
    this.db
      .prepare(
        'INSERT INTO usage(id,session_id,run_id,agent,engine,model,input_tokens,output_tokens,cost,cache_hit,cache_miss,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        shortId('use'),
        row.sessionId ?? null,
        row.runId ?? null,
        row.agent ?? null,
        row.engine,
        row.model,
        row.inputTokens,
        row.outputTokens,
        row.cost,
        row.cacheHit ?? 0,
        row.cacheMiss ?? 0,
        nowIso(),
      )
  }

  recordEgress(row: { sessionId?: string; destination: string; dataClass: string; bytes?: number }) {
    this.db
      .prepare('INSERT INTO egress(id,session_id,destination,data_class,bytes,at) VALUES (?,?,?,?,?,?)')
      .run(shortId('eg'), row.sessionId ?? null, row.destination, row.dataClass, row.bytes ?? 0, nowIso())
  }

  usageSummary() {
    return this.db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(cost),0) AS cost FROM usage').get() as any
  }

  /* ---------------- lineage outbox ---------------- */

  enqueueLineage(sessionId: string, op: string, payload: unknown) {
    this.db
      .prepare('INSERT INTO lineage_outbox(session_id,op,payload,created_at) VALUES (?,?,?,?)')
      .run(sessionId, op, JSON.stringify(payload), nowIso())
  }

  pendingLineage(limit = 200) {
    return this.db
      .prepare('SELECT * FROM lineage_outbox WHERE projected_at IS NULL ORDER BY id ASC LIMIT ?')
      .all(limit) as any[]
  }

  markLineageProjected(ids: number[]) {
    if (!ids.length) return
    // The outbox is a work queue, not a log: once projected into lineage.db the row is
    // dead weight (measured: 22k stale rows / 13 MB after a handful of sessions).
    const stmt = this.db.prepare('DELETE FROM lineage_outbox WHERE id = ?')
    for (const id of ids) stmt.run(id)
  }

  /** Drop any residual projected rows (older builds marked instead of deleting). */
  pruneLineageOutbox() {
    return this.db.prepare('DELETE FROM lineage_outbox WHERE projected_at IS NOT NULL').run().changes
  }

  /* ---------------- report helpers ---------------- */

  scoresFromState(state: SessionState): QuestionScore[] {
    return state.scores
  }


  /* ---------------- tool approvals ---------------- */

  createApproval(input: { id: string; sessionId?: string; runId?: string; serverId: string; tool: string; args: unknown }) {
    const at = nowIso()
    this.db
      .prepare('INSERT INTO tool_approvals(id,session_id,run_id,server_id,tool,args,status,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(input.id, input.sessionId ?? null, input.runId ?? null, input.serverId, input.tool, JSON.stringify(input.args ?? {}), 'pending', at)
    return this.getApproval(input.id)
  }

  getApproval(id: string) {
    return this.db.prepare('SELECT * FROM tool_approvals WHERE id = ?').get(id) as any
  }

  listApprovals(sessionId?: string) {
    if (sessionId) return this.db.prepare('SELECT * FROM tool_approvals WHERE session_id = ? ORDER BY created_at DESC').all(sessionId)
    return this.db.prepare('SELECT * FROM tool_approvals ORDER BY created_at DESC LIMIT 100').all()
  }

  resolveApproval(id: string, status: 'approved' | 'rejected', note?: string) {
    this.db.prepare('UPDATE tool_approvals SET status = ?, note = ?, resolved_at = ? WHERE id = ?').run(status, note ?? null, nowIso(), id)
    return this.getApproval(id)
  }

  close() {
    this.db.close()
    this.lineage.close()
  }
}
