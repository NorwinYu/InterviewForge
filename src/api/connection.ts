/**
 * Tracks whether the local Agent Host is reachable.
 *
 * Without this, a dead host looks like "you have no data": every list renders its
 * empty state, which is misleading — the data is still on disk, just unreachable.
 */
type Listener = (online: boolean) => void

let online = true
const listeners = new Set<Listener>()

function emit() {
  for (const fn of listeners) fn(online)
}

export function connectionState() {
  return online
}

export function subscribeConnection(fn: Listener): () => void {
  listeners.add(fn)
  fn(online)
  return () => {
    listeners.delete(fn)
  }
}

/** Called by the API client on every response / transport failure. */
export function noteReachable(ok: boolean) {
  if (ok === online) return
  online = ok
  emit()
}

/** A 401 means the host answered, but the profile token is stale. */
export function isTransportError(err: any) {
  if (!err) return false
  if (typeof err.status === 'number') return false
  return true
}
