/**
 * In-process notification for session events.
 *
 * Both SSE endpoints polled the `events` table every 140 ms: a subscriber waiting for the next
 * token asked the database 7 times a second, and every idle tab did the same. With a handful of
 * tabs that is constant read amplification for a stream that is idle most of the time, and the
 * 140 ms is also the latency floor between an event being written and being seen.
 *
 * The database stays the source of truth — the stream still reads `eventsSince(cursor)` so it
 * cannot miss anything — but a write now wakes the waiters for that session immediately.
 */

type Waiter = () => void

const waiters = new Map<string, Set<Waiter>>()

const keyOf = (profileId: string, sessionId: string) => `${profileId}:${sessionId}`

/** Wake everyone waiting on this session. Called from `ProfileStore.appendEvent`. */
export function notifySessionEvent(profileId: string, sessionId: string): void {
  const set = waiters.get(keyOf(profileId, sessionId))
  if (!set?.size) return
  // Copy first: a waiter removes itself while being resolved.
  for (const resolve of [...set]) resolve()
}

/**
 * Resolve on the next event for this session, or after `timeoutMs`.
 *
 * The timeout is a safety net, not the mechanism: it bounds how long a stream can sit without
 * re-checking the table (a missed notification, or an event written by something that bypasses
 * the store) while making an idle stream cost nothing.
 */
export function waitForSessionEvent(profileId: string, sessionId: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const key = keyOf(profileId, sessionId)
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      waiters.get(key)?.delete(finish)
      if (waiters.get(key)?.size === 0) waiters.delete(key)
      resolve()
    }
    const timer = setTimeout(finish, Math.max(10, timeoutMs))
    timer.unref?.()
    const set = waiters.get(key) ?? new Set<Waiter>()
    set.add(finish)
    waiters.set(key, set)
  })
}

/** Number of live waiters, for tests and diagnostics. */
export function waiterCount(profileId: string, sessionId: string): number {
  return waiters.get(keyOf(profileId, sessionId))?.size ?? 0
}
