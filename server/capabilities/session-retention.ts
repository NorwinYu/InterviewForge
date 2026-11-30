import type { ProfileStore } from '../store/profile-store'

/**
 * Age-based cleanup of finished interviews.
 *
 * Two rules make this safe enough to ship:
 *
 *  1. **Preview first.** `planSessionCleanup` reports exactly what would go (titles, dates,
 *     scores, estimated bytes) and changes nothing. The API and CLI both require the caller to
 *     confirm after seeing it.
 *  2. **Never touch work in progress or pinned history.** Only `completed` sessions that ended
 *     before the cutoff are candidates, and a locked session is never one of them — the
 *     retention tab has promised "locked sessions are exempt" for a while, so the column and
 *     the rule behind it exist now.
 *
 * The delete itself reuses `purgeSession`, which already knows every table a session touches
 * (events, runs, usage, lineage nodes, recordings). Bulk cleanup must not grow a second,
 * slightly different notion of "delete a session".
 */

export interface CleanupCandidate {
  id: string
  title: string
  startedAt: string | null
  endedAt: string | null
  score: number | null
  /** Rough on-disk share: the row bytes plus its events and usage rows. */
  bytes: number
}

export interface CleanupPlan {
  days: number
  cutoff: string
  candidates: CleanupCandidate[]
  /** Candidates excluded because they are locked. Reported so "exempt" is visible. */
  locked: number
  totalBytes: number
  /** Sessions that are still running and therefore never proposed. */
  running: number
}

export function planSessionCleanup(store: ProfileStore, opts: { days: number; limit?: number }): CleanupPlan {
  const days = Math.max(1, Math.floor(opts.days))
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString()
  const rows = store.db
    .prepare(
      `SELECT id, title, started_at, ended_at, score, locked,
              LENGTH(state) + LENGTH(config) + COALESCE(LENGTH(report), 0) AS row_bytes,
              (SELECT COUNT(*) FROM events WHERE session_id = sessions.id) AS events,
              (SELECT COUNT(*) FROM runs WHERE session_id = sessions.id) AS runs
       FROM sessions
       WHERE COALESCE(locked, 0) = 0
         AND status = 'completed'
         AND COALESCE(ended_at, started_at, updated_at) < ?
       ORDER BY COALESCE(ended_at, started_at) ASC
       LIMIT ?`,
    )
    .all(cutoff, Math.max(1, Math.min(opts.limit ?? 5000, 5000))) as any[]

  const locked = Number(
    (
      store.db
        .prepare(
          `SELECT COUNT(*) AS n FROM sessions
           WHERE COALESCE(locked, 0) = 1 AND status = 'completed'
             AND COALESCE(ended_at, started_at, updated_at) < ?`,
        )
        .get(cutoff) as any
    )?.n ?? 0,
  )
  const running = Number(
    (store.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE status != 'completed'").get() as any)?.n ?? 0,
  )

  const candidates: CleanupCandidate[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    score: r.score,
    // Events and runs dominate a session's footprint, not the row itself.
    bytes: Number(r.row_bytes ?? 0) + Number(r.events ?? 0) * 700 + Number(r.runs ?? 0) * 2000,
  }))
  return { days, cutoff, candidates, locked, running, totalBytes: candidates.reduce((a, c) => a + c.bytes, 0) }
}

/** Archive then purge the sessions the caller confirmed. Ids are explicit; nothing is implied. */
export function applySessionCleanup(store: ProfileStore, ids: string[]): { purged: number; skipped: number; recordings: number } {
  let purged = 0
  let skipped = 0
  let recordings = 0
  for (const id of ids) {
    const row = store.getSession(id)
    // Re-check at delete time: the plan may be minutes old, and a session could have been
    // resumed, locked, or already removed in between.
    if (!row || row.status !== 'completed' || Number((row as any).locked ?? 0) === 1) {
      skipped += 1
      continue
    }
    try {
      if (!row.archived) store.archiveSession(id, true)
      const out = store.purgeSession(id)
      if (out) {
        purged += 1
        recordings += Number((out as any).recordings ?? 0)
      } else {
        skipped += 1
      }
    } catch {
      skipped += 1
    }
  }
  return { purged, skipped, recordings }
}

/** Set the lock flag. Locked sessions are excluded from every cleanup path. */
export function setSessionLock(store: ProfileStore, id: string, locked: boolean): boolean {
  const row = store.getSession(id)
  if (!row) return false
  store.db.prepare('UPDATE sessions SET locked = ?, updated_at = ? WHERE id = ?').run(locked ? 1 : 0, new Date().toISOString(), id)
  return true
}
