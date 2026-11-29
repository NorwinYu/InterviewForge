import type { ProfileStore } from '../store/profile-store'
import { nowIso } from '../config'

/**
 * Request-level idempotency for the expensive POSTs.
 *
 * The failure this prevents is concrete: scoring an answer takes seconds to minutes, a client
 * times out, the user hits retry — and before this the answer was appended a second time and a
 * second judge run was billed. Provider calls are billed per call, so "just retry" is not free.
 *
 * The key comes from the caller (`Idempotency-Key` header). Two rules matter:
 *
 *  - A replay returns the *stored response*, so the client sees exactly what the original
 *    produced instead of a different-but-similar result.
 *  - Concurrent requests with the same key must not both run. SQLite alone cannot express
 *    "wait for the first one", so an in-process map holds the pending promise; the database row
 *    covers the cross-restart case.
 */

const pending = new Map<string, Promise<unknown>>()

export function idempotencyKeyFrom(headers: Record<string, string | undefined>, scope: string): string | null {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key']
  const key = String(raw ?? '').trim()
  if (!key) return null
  // Bound the key so a client cannot grow the table with a 1 MB header.
  if (key.length > 200) return null
  return `${scope}:${key}`
}

export function readIdempotent<T>(store: ProfileStore, key: string): T | null {
  const row = store.db.prepare('SELECT response FROM idempotency_keys WHERE key = ?').get(key) as { response: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.response) as T
  } catch {
    return null
  }
}

export function writeIdempotent(store: ProfileStore, key: string, response: unknown) {
  store.db
    .prepare('INSERT OR REPLACE INTO idempotency_keys(key, route, response, created_at) VALUES (?,?,?,?)')
    .run(key, key.split(':')[0], JSON.stringify(response), nowIso())
  // Keep the table bounded: a year of retries is not worth unbounded growth.
  store.db.prepare("DELETE FROM idempotency_keys WHERE created_at < datetime('now', '-30 days')").run()
}

/**
 * Run `fn` once per key. A repeat returns the first result; a concurrent repeat waits for it.
 * Without a key the work runs normally — idempotency is opt-in, so a missing header never
 * changes behaviour.
 */
export async function withIdempotency<T>(
  store: ProfileStore,
  key: string | null,
  fn: () => Promise<T>,
): Promise<{ value: T; replayed: boolean }> {
  if (!key) return { value: await fn(), replayed: false }
  const stored = readIdempotent<T>(store, key)
  if (stored !== null) return { value: stored, replayed: true }
  const inFlight = pending.get(key) as Promise<T> | undefined
  if (inFlight) return { value: await inFlight, replayed: true }
  const run = (async () => {
    const value = await fn()
    writeIdempotent(store, key, value)
    return value
  })()
  pending.set(key, run)
  try {
    return { value: await run, replayed: false }
  } finally {
    pending.delete(key)
  }
}
