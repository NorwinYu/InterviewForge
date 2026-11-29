/**
 * Shared HTTP plumbing: one runtime, one token issuer, and the helpers every route module
 * needs. Kept separate from the route modules so they can import it without cycles.
 */
import { z } from 'zod'
import { config } from './config'
import { json } from './db'
import { runtime } from './runtime'
import { ProfileAuth } from './auth'
import { ocrDeepSeek, ocrPagesToText } from './capabilities/ocr'
import type { SessionState } from './kernel/types'

/**
 * In-flight request counter. `server.close()` from @hono/node-server resolves without
 * waiting for handlers, so shutdown uses this to let responses actually flush.
 */
let inFlight = 0
export function trackRequest() {
  inFlight += 1
  return () => {
    inFlight -= 1
  }
}
export function inFlightRequests() {
  return inFlight
}
/** Resolve when no request is being served, or after `timeoutMs`. */
export async function waitForIdle(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (inFlight > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
  }
  return inFlight
}

export const rt = runtime()
export const auth = new ProfileAuth(rt.system, Math.max(1, config.profileTokenTtlHours) * 3600)

/** Resolve the Profile bound to the verified token (never trust `x-ifg-profile` alone). */
export function profileOf(c: any) {
  const bound = (c as any).get('ifgProfile') as string | undefined
  const requested = c.req.header('x-ifg-profile') ?? c.req.query('profile')
  if (bound) {
    if (requested && requested !== bound) {
      throw Object.assign(new Error('Profile token does not match requested Profile'), { status: 403 })
    }
    return rt.get(bound)
  }
  // No Profile named: use the one this machine actually has, not a seeded demo id.
  const id = requested ?? rt.system.profiles()[0]?.id ?? config.defaultProfile
  // Dev mode (IFG_REQUIRE_PROFILE_TOKEN=0) lets scripts pick a member Profile by header,
  // but naming an admin Profile must never grant admin without a verified token.
  if (requested && rt.system.getProfile(id)?.role === 'admin') {
    throw Object.assign(new Error('Admin Profile requires an unlocked Profile token'), { status: 403, code: 'forbidden' })
  }
  return rt.get(id)
}

/** Admin-only guard. */
export function adminProfile(c: any) {
  const p = profileOf(c)
  const role = rt.system.getProfile(p.store.profileId)?.role
  if (role !== 'admin') throw Object.assign(new Error('需要管理员权限'), { status: 403, code: 'forbidden' })
  return p
}

/** Hide hidden test-case expected values from the candidate-facing payload. */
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

export async function readJson<T>(c: any, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 })
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw Object.assign(
      new Error(parsed.error.issues.map((i: any) => `${i.path.join('.')}: ${i.message}`).join('; ')),
      { status: 400 },
    )
  }
  return parsed.data as T
}

/** Build a DeepSeek OCR callback for a Profile that has a key configured. */
export function deepseekOcrFor(
  p: ReturnType<typeof profileOf>,
): ((buffer: Buffer, filename: string) => Promise<{ text: string; engine: string }>) | undefined {
  const key = rt.system.providerKeyFor('deepseek', p.store.profileId)
  if (!key) return undefined
  const provider = rt.system.getProvider('deepseek')
  return async (buffer, filename) => {
    const out = await ocrDeepSeek(buffer, filename, { apiKey: key, baseUrl: provider?.base_url ?? undefined })
    p.store.recordEgress({ destination: 'api.deepseek.com/ocr', dataClass: 'document', bytes: buffer.length })
    return { text: ocrPagesToText(out), engine: 'deepseek-ocr' }
  }
}

/**
 * Turn `basis: ["K7"]` into labelled refs. The judge emits bare ids, and the report UI
 * has nothing to print for them — the citation chips rendered empty.
 */
export function resolveCitations(store: any, report: any) {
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
  try {
    const stmt = store.lineage.prepare('SELECT id, type, label, meta FROM nodes WHERE id = ?')
    for (const id of list) {
      const row: any = stmt.get(id)
      if (!row) continue
      const meta = row.meta ? JSON.parse(row.meta) : {}
      if (!row.label) continue
      labels.set(id, { id, kind: meta.kind ?? (row.type === 'Source' ? 'kb' : 'llm'), label: row.label })
    }
  } catch {
    /* lineage is best-effort here */
  }
  const missing = [...ids].filter((id) => !labels.has(id))
  if (missing.length) {
    try {
      const stmt = store.db.prepare(
        'SELECT c.id, c.heading, d.title FROM kb_chunks c LEFT JOIN kb_documents d ON d.id = c.document_id WHERE c.id = ?',
      )
      for (const id of missing) {
        const row: any = stmt.get(id)
        if (!row) continue
        labels.set(id, { id, kind: 'kb', label: row.heading || row.title || id })
      }
    } catch {
      /* KB shapes differ across versions; keep the id fallback */
    }
  }
  for (const id of ids) {
    if (labels.has(id)) continue
    labels.set(id, { id, kind: /^(L\d+|llm|model)$/i.test(id) ? 'llm' : 'kb', label: id })
  }
  const resolve = (b: any) => {
    const id = typeof b === 'string' ? b : b?.id
    if (!id) return b
    return labels.get(String(id)) ?? { id: String(id), kind: /^(L\d+|llm|model)$/i.test(String(id)) ? 'llm' : 'kb', label: String(id) }
  }
  const out: any = { ...report }
  out.questions = (report.questions ?? []).map((q: any) => ({
    ...q,
    sources: (q.sources ?? []).map(resolve),
    ...(q.referenceAnswer
      ? { referenceAnswer: { ...q.referenceAnswer, sources: (q.referenceAnswer.sources ?? []).map(resolve) } }
      : {}),
    keyPoints: (q.keyPoints ?? []).map((kp: any) => ({ ...kp, basis: (kp.basis ?? []).map(resolve) })),
  }))
  if (out.sources) out.sources = out.sources.map(resolve)
  out.citations = Object.fromEntries([...labels.entries()])
  return out
}
