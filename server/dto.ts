/**
 * Response shapes shared by several routes.
 *
 * These used to live in `http.ts`, whose module body creates the runtime singleton — and the
 * runtime starts a projector interval. Anything that only needed a DTO therefore booted a
 * second runtime, which kept the process alive after a test finished. DTO shaping has no
 * business owning a runtime, so it lives here now.
 */
import { json } from './db'
import type { SessionState } from './kernel/types'

export function maskHiddenTests(state: any) {
  for (const q of state?.questions ?? []) {
    if (!q?.coding?.tests) continue
    q.coding.tests = q.coding.tests.map((t: any) => (t.hidden ? { id: t.id, hidden: true } : t))
  }
  return state
}

export function sessionDto(store: any, row: any) {
  if (!row) return null
  const state = maskHiddenTests(json<SessionState>(row.state, {} as SessionState))
  return {
    id: row.id,
    title: row.title,
    retryOf: row.retry_of ?? null,
    role: row.role,
    type: row.type,
    status: row.status,
    phase: row.phase,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    score: row.score,
    costUsd: row.cost,
    tokens: row.tokens,
    config: json(row.config, {}),
    state,
    // Wall-clock span minus paused windows: the only duration the UI should display.
    durationSec: (() => {
      if (!row.started_at) return 0
      const state = json<any>(row.state, {})
      const end = row.ended_at ? Date.parse(row.ended_at) : Date.now()
      const paused = Number(state?.pausedMs ?? 0)
      // While the session is paused the clock must stand still, so include the open window.
      const openPause = state?.pausedAt ? Math.max(0, end - Date.parse(state.pausedAt)) : 0
      return Math.max(0, Math.floor((end - Date.parse(row.started_at) - paused - openPause) / 1000))
    })(),
    report: row.report ? json(row.report, null) : null,
    events: store.lastEventSeq(row.id),
  }
}

/**
 * The list shape. A list needs "which session, how did it go, how long" — not the full state
 * and report. The detail DTO is ~50 KB per session on a real corpus, so fifty of them made
 * `GET /sessions` a 2.5 MB response that the list views never read.
 *
 * `state` is parsed once here (the detail DTO used to parse it twice: once for the payload and
 * once inside durationSec).
 */
export function sessionSummary(store: any, row: any) {
  if (!row) return null
  const state = json<SessionState>(row.state, {} as SessionState)
  const report = row.report ? json<any>(row.report, null) : null
  const started = row.started_at ? Date.parse(row.started_at) : 0
  const end = row.ended_at ? Date.parse(row.ended_at) : Date.now()
  const pausedMs = Number((state as any)?.pausedMs ?? 0)
  const pausedAt = (state as any)?.pausedAt ? Date.parse((state as any).pausedAt) : 0
  const openPause = pausedAt ? Math.max(0, end - pausedAt) : 0
  return {
    id: row.id,
    title: row.title,
    retryOf: row.retry_of ?? null,
    role: row.role,
    type: row.type,
    status: row.status,
    phase: row.phase,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    score: row.score,
    costUsd: row.cost,
    tokens: row.tokens,
    config: json(row.config, {}),
    durationSec: started ? Math.max(0, Math.floor((end - started - pausedMs - openPause) / 1000)) : 0,
    events: store.lastEventSeq(row.id),
    /** What the lists actually display, so they never have to parse a full state themselves. */
    questionCount: Array.isArray((state as any)?.questions) ? (state as any).questions.length : 0,
    answeredCount: Array.isArray((state as any)?.answers) ? (state as any).answers.length : 0,
    verdict: typeof report?.verdict === 'string' ? report.verdict : null,
    prepareDone: Number((state as any)?.prepare?.done ?? 0),
    prepareTotal: Number((state as any)?.prepare?.total ?? 0),
    locked: Number((row as any).locked ?? 0) === 1,
  }
}
