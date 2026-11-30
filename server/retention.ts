import fs from 'node:fs'
import { softError } from './log'
import path from 'node:path'
import type { ProfileStore } from './store/profile-store'
import { config, nowIso, profileDir } from './config'
import { applySessionCleanup, planSessionCleanup } from './capabilities/session-retention'

export type RetentionCategory = 'payload' | 'debug' | 'snapshot' | 'web' | 'recording' | 'export' | 'session'
export type RetentionPolicy = Record<RetentionCategory, number | null>

export const RETENTION_DEFAULTS: RetentionPolicy = {
  payload: 90,
  debug: 90,
  snapshot: null,
  web: null,
  recording: 30,
  export: 30,
  // Off by default: deleting an interview is not something a policy should start doing on its
  // own. Locked sessions are exempt even when this is set.
  session: null,
}

export function getRetention(store: ProfileStore): RetentionPolicy {
  const rows = store.db.prepare('SELECT category, days FROM retention_overrides').all() as any[]
  const out: RetentionPolicy = { ...RETENTION_DEFAULTS }
  for (const r of rows) if (r.category in out) out[r.category as RetentionCategory] = r.days === null ? null : Number(r.days)
  return out
}

export function setRetention(store: ProfileStore, overrides: Partial<RetentionPolicy>) {
  const stmt = store.db.prepare('INSERT INTO retention_overrides(category,days) VALUES (?,?) ON CONFLICT(category) DO UPDATE SET days=excluded.days')
  for (const [category, days] of Object.entries(overrides)) {
    if (!(category in RETENTION_DEFAULTS)) continue
    stmt.run(category, days === null || days === undefined ? null : Math.max(0, Math.floor(Number(days))))
  }
  return getRetention(store)
}

function cutoff(days: number) {
  return new Date(Date.now() - days * 86400_000).toISOString()
}

export function retentionStats(store: ProfileStore) {
  const payload = store.lineage.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)),0) AS bytes FROM payloads').get() as any
  const debug = store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE audience = 'debug'").get() as any
  const snapshots = store.db.prepare('SELECT COUNT(*) AS n FROM kp_snapshots').get() as any
  const web = store.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(text)),0) AS bytes FROM web_snapshots').get() as any
  const recordings = store.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS bytes FROM recordings').get() as any
  const exportDir = path.join(config.dataDir, 'exports')
  let exportRows = 0
  let exportBytes = 0
  if (fs.existsSync(exportDir)) {
    for (const f of fs.readdirSync(exportDir)) {
      try {
        const st = fs.statSync(path.join(exportDir, f))
        if (st.isFile()) {
          exportRows += 1
          exportBytes += st.size
        }
      } catch (err) {
        softError('retention.exportSize', err)
      }
    }
  }
  const sessionRows = store.db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(state) + LENGTH(config) + COALESCE(LENGTH(report),0)),0) AS bytes FROM sessions")
    .get() as any
  const sessionLocked = Number((store.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE COALESCE(locked,0) = 1').get() as any)?.n ?? 0)
  return {
    session: { rows: sessionRows.n, bytes: sessionRows.bytes, locked: sessionLocked },
    payload: { rows: payload.n, bytes: payload.bytes },
    debug: { rows: debug.n, bytes: debug.n * 420 },
    snapshot: { rows: snapshots.n, bytes: snapshots.n * 2_400 },
    web: { rows: web.n, bytes: web.bytes },
    recording: { rows: recordings.n, bytes: recordings.bytes },
    export: { rows: exportRows, bytes: exportBytes },
  }
}

export function cleanupRetention(store: ProfileStore) {
  const policy = getRetention(store)
  const result: Record<string, number> = { payload: 0, debug: 0, snapshot: 0, web: 0, recording: 0, export: 0, orphan: 0, session: 0 }
  // Events whose session no longer exists: left behind by a purge that raced a running job
  // (or by an older build). They can never be read again, so sweep them unconditionally.
  result.orphan = store.db
    .prepare("DELETE FROM events WHERE session_id IS NOT NULL AND session_id != '' AND session_id NOT IN (SELECT id FROM sessions)")
    .run().changes
  store.db
    .prepare("DELETE FROM runs WHERE session_id IS NOT NULL AND session_id != '' AND session_id NOT IN (SELECT id FROM sessions)")
    .run()
  result.orphan += store.pruneLineageOutbox()
  if (policy.session !== null) {
    // Only completed, unlocked sessions past the cutoff. A running interview is never a
    // candidate, and bulk cleanup reuses purgeSession so every table stays consistent.
    const plan = planSessionCleanup(store, { days: policy.session, limit: 200 })
    const applied = applySessionCleanup(store, plan.candidates.map((c) => c.id))
    result.session = applied.purged
    result.recording += applied.recordings
  }
  if (policy.payload !== null) {
    result.payload = store.lineage.prepare('DELETE FROM payloads WHERE created_at < ?').run(cutoff(policy.payload)).changes
  }
  if (policy.debug !== null) {
    const at = cutoff(policy.debug)
    result.debug = store.db.prepare("DELETE FROM events WHERE audience = 'debug' AND at < ?").run(at).changes
    store.db.prepare("DELETE FROM checkpoints WHERE created_at < ? AND run_id IN (SELECT id FROM runs WHERE status != 'running')").run(at)
  }
  if (policy.snapshot !== null) {
    result.snapshot = store.db.prepare('DELETE FROM kp_snapshots WHERE created_at < ?').run(cutoff(policy.snapshot)).changes
  }
  if (policy.web !== null) {
    result.web = store.db.prepare('DELETE FROM web_snapshots WHERE fetched_at < ?').run(cutoff(policy.web)).changes
  }
  if (policy.recording !== null) {
    const rows = store.db.prepare('SELECT id,path FROM recordings WHERE created_at < ?').all(cutoff(policy.recording)) as any[]
    for (const r of rows) {
      fs.rmSync(path.join(profileDir(store.profileId), r.path), { force: true })
      store.db.prepare('DELETE FROM recordings WHERE id = ?').run(r.id)
    }
    result.recording = rows.length
  }
  if (policy.export !== null) {
    const dir = path.join(config.dataDir, 'exports')
    if (fs.existsSync(dir)) {
      let removed = 0
      for (const f of fs.readdirSync(dir)) {
        const full = path.join(dir, f)
        try {
          if (fs.statSync(full).mtimeMs < Date.now() - policy.export * 86400000) {
            fs.rmSync(full, { force: true })
            removed += 1
          }
        } catch (err) {
          // A file that will not delete keeps the retention promise unfulfilled: say so.
          softError('retention.deleteExport', err)
        }
      }
      result.export = removed
    }
  }
  store.appendEvent({ sessionId: '', audience: 'debug', type: 'retention.cleanup', data: { at: nowIso(), policy, result } })
  return { policy, result }
}
