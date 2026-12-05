/**
 * Trim a tool result to a byte budget *without* breaking it.
 *
 * The kernel used to send `JSON.stringify(...).slice(0, 9000)`, which cuts mid-token. The model
 * then sees invalid JSON, and worse: `refs` sat at the end of the object, so every citation id was
 * lost exactly when the payload was large — the provenance chain broke silently, with no error,
 * surfacing later as "citation verification failed".
 *
 * Rules, in order:
 *   1. `summary` and `refs` are structural: they always survive, and `refs` stays at the top level.
 *   2. Bulky content (`data`) is dropped element by element until the payload fits — arrays are
 *      trimmed from the end, nested or not (`data.chunks` is the usual shape).
 *   3. Whatever was removed is reported (`truncated`, `dropped`), so the model knows the material
 *      was cut rather than assuming it saw everything.
 */
export const TOOL_PAYLOAD_BUDGET = 9000

export interface ToolPayload {
  summary?: unknown
  data?: unknown
  refs?: unknown
  ok?: boolean
  error?: unknown
  [key: string]: unknown
}

/** Longest array anywhere in `value`, as a path, so trimming always hits the biggest offender. */
function longestArray(value: unknown, path: (string | number)[] = []): { path: (string | number)[]; length: number } | null {
  if (Array.isArray(value)) return { path, length: value.length }
  if (value && typeof value === 'object') {
    let best: { path: (string | number)[]; length: number } | null = null
    for (const [key, child] of Object.entries(value)) {
      const found = longestArray(child, [...path, key])
      if (found && (!best || found.length > best.length)) best = found
    }
    return best
  }
  return null
}

function withoutLast(value: unknown, path: (string | number)[]): unknown {
  if (!path.length) return Array.isArray(value) ? value.slice(0, -1) : value
  const [head, ...rest] = path
  if (Array.isArray(value)) {
    const copy = [...value]
    const index = Number(head)
    copy[index] = withoutLast(copy[index], rest)
    return copy
  }
  if (value && typeof value === 'object') {
    return { ...(value as Record<string, unknown>), [head]: withoutLast((value as Record<string, unknown>)[head as string], rest) }
  }
  return value
}

/** Serialise `payload` so that it parses as JSON and is at most `budget` characters. */
export function trimToolPayload(payload: ToolPayload, budget = TOOL_PAYLOAD_BUDGET): string {
  const full = JSON.stringify(payload)
  if (full.length <= budget) return full

  const head: ToolPayload = {}
  for (const key of ['ok', 'error', 'summary', 'refs']) {
    if (key in payload) head[key] = payload[key]
  }

  let data: unknown = payload.data
  let dropped = 0
  // Drop from the end of the biggest array until it fits. A prefix of results is still useful,
  // and `refs` (the provenance root) is never part of this trimming.
  for (let guard = 0; guard < 10_000; guard += 1) {
    const candidate = JSON.stringify({ ...head, data, truncated: true, dropped })
    if (candidate.length <= budget) return candidate
    const target = longestArray(data)
    if (!target || target.length === 0) break
    data = withoutLast(data, target.path)
    dropped += 1
  }

  // Nothing left to trim structurally: keep the shape, say the body is gone.
  return JSON.stringify({ ...head, data: null, truncated: true, dropped, note: `原始 data 约 ${full.length} 字符，已省略` })
}
