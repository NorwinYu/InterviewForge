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

