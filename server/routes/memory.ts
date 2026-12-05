/**
 * Memory routes, extracted from the monolithic api.ts. Behaviour unchanged.
 */
import { profileOf, readJson, rt, deepseekOcrFor } from '../http'
import { completeReview, coreBlocks, heatmap, listEvictions, memoryQuality, memorySearch, promotionCandidates, reviewCoreBlocks } from '../capabilities/memory'
import { activateResume, createResumeVersion, forkResumeVersion, getResume, listResumes, updateResume } from '../capabilities/resume'
import { extractResumeText } from '../capabilities/resume-file'
import { structureResume } from '../capabilities/resume-structure'
import { assertBudget } from '../capabilities/budget'
import { nowIso, shortId } from '../config'
import { json } from '../db'
import { z } from 'zod'
import type { Hono } from 'hono'

export function registerMemory(app: Hono) {
/* ---------------- resume / memory / heatmap ---------------- */

app.get('/api/v1/resumes', (c) => {
  const p = profileOf(c)
  // The resumes table has no name column — the human-readable name lives inside the
  // structured doc. Ship it, or every dropdown falls back to showing "R6".
  const resumes = listResumes(p.store).map((r: any) => {
    const doc = json<any>(r.structured, {})
    const name =
      String(r.source_name ?? '').trim() || String(doc?.name ?? '').trim() || String(doc?.headline ?? '').trim() || r.id
    return { ...r, name }
  })
  return c.json({ resumes, current: getResume(p.store)?.version?.id ?? null })
})

app.post('/api/v1/resumes', async (c) => {
  const p = profileOf(c)
  const input = await readJson(
    c,
    z.object({ text: z.string().min(10), name: z.string().optional(), track: z.string().optional(), sourceName: z.string().optional() }),
  )
  const doc = createResumeVersion(p.store, input)
  const row = getResume(p.store)
  return c.json({ ok: true, doc, version: row?.version ?? null })
})

app.post('/api/v1/resumes/import', async (c) => {
  const p = profileOf(c)
  // Cloud OCR and model structuring both spend money; the deterministic parse alone is free.
  assertBudget(p.store, rt.system)
  const body = await c.req.parseBody()
  const file = body.file instanceof File ? body.file : null
  if (!file) return c.json({ code: 'bad_request', message: 'file is required', retryable: false }, 400)
  if (file.size > 20 * 1024 * 1024) return c.json({ code: 'file_too_large', message: 'file must be under 20 MB', retryable: false }, 413)
  const wantCloudOcr = body.useCloudOcr === 'true' || body.useCloudOcr === '1'
  const extracted = await extractResumeText(file, wantCloudOcr ? { ocr: deepseekOcrFor(p) } : {})
  let doc = createResumeVersion(p.store, { text: extracted.text, track: typeof body.track === 'string' ? body.track : 'backend', sourceName: extracted.sourceName })
  // A PDF has no markdown section headings, so the deterministic parser puts everything in
  // `summary`. Ask the configured model to split skills / projects / experiences; when there
  // is no provider or the call fails the résumé keeps exactly what the parser found.
  let structured: { skills: number; projects: number; experiences: number } | null = null
  const route = rt.system.routes()['chat.fast']
  const hasKey = Boolean(route && route.providerId !== 'mock' && rt.system.providerKey(route.providerId))
  const empty = !(doc.skills?.length || doc.projects?.length || doc.experiences?.length)
  if (hasKey && empty) {
    structured = await structureResume({ gateway: rt.gateway }, p.store, {
      text: extracted.text,
      resumeId: doc.id,
      profileId: p.store.profileId,
    })
    if (structured) doc = getResume(p.store, doc.id)?.doc ?? doc
  }
  return c.json({
    ok: true,
    doc,
    format: extracted.format,
    version: getResume(p.store)?.version ?? null,
    chars: extracted.text.length,
    structured,
  })
})

app.post('/api/v1/resumes/:id/versions', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ structured: z.any() }))
  const out = forkResumeVersion(p.store, c.req.param('id'), input.structured)
  if (!out) return c.json({ code: 'not_found', message: 'resume not found', retryable: false }, 404)
  return c.json({ ok: true, id: out.id, doc: out.doc, current: getResume(p.store)?.version ?? null })
})

app.patch('/api/v1/resumes/:id', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ structured: z.any().optional(), confirmed: z.boolean().optional() }))
  const row = updateResume(p.store, c.req.param('id'), input)
  if (!row) return c.json({ code: 'not_found', message: 'resume not found', retryable: false }, 404)
  return c.json({ ok: true, version: row })
})

app.post('/api/v1/resumes/:id/activate', (c) => {
  const p = profileOf(c)
  if (!activateResume(p.store, c.req.param('id'))) return c.json({ code: 'not_found', message: 'resume not found', retryable: false }, 404)
  return c.json({ ok: true, current: getResume(p.store)?.version ?? null })
})

app.get('/api/v1/resumes/current', (c) => {
  const p = profileOf(c)
  const r = getResume(p.store)
  if (!r) return c.json({ code: 'not_found', message: 'no resume', retryable: false }, 404)
  return c.json(r)
})

app.get('/api/v1/resumes/compare', (c) => {
  const p = profileOf(c)
  const a = getResume(p.store, c.req.query('from'))
  const b = getResume(p.store, c.req.query('to'))
  if (!a || !b) return c.json({ code: 'not_found', message: 'resume version not found', retryable: false }, 404)
  const changes: { field: string; from: unknown; to: unknown }[] = []
  for (const key of ['name', 'headline', 'summary'] as const) {
    if (String(a.doc[key] ?? '') !== String(b.doc[key] ?? '')) changes.push({ field: key, from: a.doc[key], to: b.doc[key] })
  }
  const ask = new Set(a.doc.skills ?? [])
  const bsk = new Set(b.doc.skills ?? [])
  const addedSkills = [...bsk].filter((x) => !ask.has(x))
  const removedSkills = [...ask].filter((x) => !bsk.has(x))
  if (addedSkills.length || removedSkills.length) changes.push({ field: 'skills', from: removedSkills, to: addedSkills })
  const ap = new Map((a.doc.projects ?? []).map((x) => [x.name, x]))
  const bp = new Map((b.doc.projects ?? []).map((x) => [x.name, x]))
  changes.push({ field: 'projects', from: [...ap.keys()].filter((x) => !bp.has(x)), to: [...bp.keys()].filter((x) => !ap.has(x)) })
  const ae = new Map((a.doc.experiences ?? []).map((x) => [`${x.org}/${x.period ?? ''}`, x]))
  const be = new Map((b.doc.experiences ?? []).map((x) => [`${x.org}/${x.period ?? ''}`, x]))
  changes.push({ field: 'experiences', from: [...ae.keys()].filter((x) => !be.has(x)), to: [...be.keys()].filter((x) => !ae.has(x)) })
  return c.json({ from: { id: a.version.id, version: a.version.version, name: a.doc.name }, to: { id: b.version.id, version: b.version.version, name: b.doc.name }, changes })
})

app.get('/api/v1/resumes/:id', (c) => {
  const p = profileOf(c)
  const r = getResume(p.store, c.req.param('id'))
  if (!r) return c.json({ code: 'not_found', message: 'resume not found', retryable: false }, 404)
  return c.json(r)
})

app.get('/api/v1/memory', (c) => {
  const p = profileOf(c)
  const sessionId = c.req.query('sessionId')
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)))
  const offset = Math.max(0, Number(c.req.query('offset') ?? 0))
  const review = sessionId
    ? p.store.db.prepare('SELECT * FROM review_queue WHERE session_id = ? ORDER BY due_at ASC LIMIT 200').all(sessionId)
    : null
  return c.json({
    blocks: coreBlocks(p.store),
    facts: p.store.db.prepare('SELECT * FROM facts ORDER BY created_at DESC LIMIT 500').all(),
    episodes: p.store.db.prepare('SELECT * FROM episodes ORDER BY created_at DESC LIMIT 50').all(),
    reflections: p.store.db.prepare('SELECT * FROM reflections ORDER BY created_at DESC LIMIT 50').all(),
    review: sessionId ? review : (p.store.db.prepare('SELECT * FROM review_queue ORDER BY due_at ASC LIMIT ? OFFSET ?').all(limit, offset) as any[]),
    reviewTotal: (p.store.db.prepare('SELECT COUNT(*) AS n FROM review_queue').get() as any).n,
    learner: p.store.db.prepare('SELECT * FROM learner_kp ORDER BY importance DESC LIMIT 500').all(),
    reviewLog: p.store.db.prepare('SELECT * FROM review_log ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset),
    reviewLogTotal: (p.store.db.prepare('SELECT COUNT(*) AS n FROM review_log').get() as any).n,
    reviewStats: (() => {
      const rows = p.store.db.prepare('SELECT rating, COUNT(*) AS n FROM review_log GROUP BY rating').all() as any[]
      const total = rows.reduce((a, b) => a + Number(b.n), 0)
      const avgInterval = (p.store.db.prepare('SELECT AVG(stability) AS s FROM review_queue').get() as any).s
      return { total, byRating: Object.fromEntries(rows.map((r) => [r.rating, Number(r.n)])), avgStability: avgInterval == null ? null : Number(avgInterval) }
    })(),
  })
})

app.patch('/api/v1/memory/blocks/:id', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ body: z.string().min(1).optional(), pinned: z.boolean().optional() }))
  const row = p.store.db.prepare('SELECT * FROM memory_blocks WHERE id = ?').get(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'memory block not found', retryable: false }, 404)
  p.store.db
    .prepare('UPDATE memory_blocks SET body = COALESCE(?, body), pinned = COALESCE(?, pinned), updated_at = ? WHERE id = ?')
    .run(input.body ?? null, input.pinned === undefined ? null : input.pinned ? 1 : 0, nowIso(), c.req.param('id'))
  return c.json({ ok: true, block: p.store.db.prepare('SELECT * FROM memory_blocks WHERE id = ?').get(c.req.param('id')) })
})

app.delete('/api/v1/memory/blocks/:id', (c) => {
  const p = profileOf(c)
  const row = p.store.db.prepare('SELECT * FROM memory_blocks WHERE id = ?').get(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'memory block not found', retryable: false }, 404)
  p.store.db.prepare('DELETE FROM memory_blocks WHERE id = ?').run(c.req.param('id'))
  rt.system.audit(p.store.profileId, 'memory.block.delete', c.req.param('id'), String((row as any).title ?? ''))
  return c.json({ ok: true })
})

app.post('/api/v1/memory/reflections', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ text: z.string().min(1), tags: z.array(z.string()).optional() }))
  const id = shortId('refl')
  p.store.db
    .prepare('INSERT INTO reflections(id,text,session_id,tags,created_at) VALUES (?,?,?,?,?)')
    .run(id, input.text, 'manual', JSON.stringify(input.tags ?? ['手动']), nowIso())
  return c.json({ id, text: input.text, session_id: 'manual', tags: JSON.stringify(input.tags ?? ['手动']), created_at: nowIso() })
})

app.post('/api/v1/memory/review/:id', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ rating: z.enum(['again', 'hard', 'good', 'easy']) }))
  const out = completeReview(p.store, c.req.param('id'), input.rating)
  if (!out) return c.json({ code: 'not_found', message: 'review item not found', retryable: false }, 404)
  return c.json({ ok: true, review: out })
})

/**
 * Why is a memory gone?
 *
 * Lists what was removed and why — currently session purges, later supersession and manual
 * deletion.
 */
/**
 * Memory maintenance: what is stale, what deserves promotion, and what the store looks like.
 *
 * Read-only on purpose — retiring a core block changes every prompt, so the user decides.
 */
app.get('/api/v1/memory/quality', (c) => {
  const p = profileOf(c)
  return c.json({ quality: memoryQuality(p.store), blocks: reviewCoreBlocks(p.store), candidates: promotionCandidates(p.store) })
})

app.get('/api/v1/memory/evictions', (c) => {
  const p = profileOf(c)
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)))
  const rows = listEvictions(p.store, limit)
  return c.json({ evictions: rows, count: rows.length })
})

app.get('/api/v1/memory/search', (c) => {
  const p = profileOf(c)
  return c.json({ hits: memorySearch(p.store, c.req.query('q') ?? '') })
})

app.get('/api/v1/heatmap', (c) => {
  const p = profileOf(c)
  return c.json(heatmap(p.store))
})

}
