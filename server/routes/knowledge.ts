/**
 * Knowledge routes, extracted from the monolithic api.ts. Behaviour unchanged.
 */
import { profileOf, readJson, rt, deepseekOcrFor } from '../http'
import { extractTopicStats } from '../capabilities/kb-topics'
import { acceptMerge, acceptMergesAbove, listMergeSuggestions, listStoredTopics, mergeTopics, rebuildTopics, recentMerges, rejectMerge, topicTree, undoMerge, updateTopic } from '../capabilities/kb-topics-store'
import { acceptProposal, curatePreview, dropProposal, listProposals, proposeCuration } from '../capabilities/kb-topic-curation'
import { embedTopicNames, hierarchyPreview, proposeHierarchy } from '../capabilities/kb-topic-hierarchy'
import { glossaryTerms } from '../capabilities/asr-glossary'
import { assertBudget } from '../capabilities/budget'
import { coachQuestionReply } from '../capabilities/coach-chat'
import { deleteDocument, embedBatch, embeddingIdentity, getChunk, importDocument, inboxDirFor, inboxExcludes, indexEmbeddingDims, indexIsStale, listCollections, listDocumentChunks, listDocuments, reindexJobStatus, searchKb, startReindexJob, syncKbInbox } from '../capabilities/kb'
import { deleteEvalSet, evaluateRetrieval, getEvalSet, listEvalRuns, listEvalSets, runEvalSet, saveEvalSet } from '../capabilities/kb-eval'
import { buildHeadingGoldenSet } from '../capabilities/kb-eval-golden'
import { extractResumeText } from '../capabilities/resume-file'
import { webFetch } from '../capabilities/web'
import { config, profileDir } from '../config'
import { json } from '../db'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { Hono } from 'hono'
import { csvDocument } from '../csv'

export function registerKnowledge(app: Hono) {
/* ---------------- knowledge ---------------- */

app.get('/api/v1/kb/collections', (c) => {
  const p = profileOf(c)
  // One pass over the tables instead of two queries per collection: with a few thousand
  // documents the per-collection version made this endpoint take 20+ seconds.
  const perCollection = new Map<string, { documents: number; chunks: number }>()
  for (const row of p.store.db
    .prepare(
      `SELECT d.collection_id AS id, COUNT(DISTINCT d.id) AS documents, COUNT(c.id) AS chunks
       FROM kb_documents d LEFT JOIN kb_chunks c ON c.document_id = d.id
       GROUP BY d.collection_id`,
    )
    .all() as any[]) {
    perCollection.set(String(row.id), { documents: Number(row.documents ?? 0), chunks: Number(row.chunks ?? 0) })
  }
  const privateCollections = listCollections(p.store).map((col: any) => {
    const agg = perCollection.get(String(col.id)) ?? { documents: 0, chunks: 0 }
    return { ...col, documents: agg.documents, chunks: agg.chunks, shared: 0, permission: 'owner' }
  })
  const sharedCollections = rt.sharedKb.listFor(p.store.profileId).map((col: any) => ({
    ...col,
    shared: 1,
    source: 'shared',
    acl: col.permission === 'use' ? '只读共享' : col.permission === 'edit' ? '可编辑共享' : '管理员共享',
  }))
  const collections = [...privateCollections, ...sharedCollections]
  // Same N+1 here: one aggregate for every document instead of one query per document.
  const perDocument = new Map<string, { chunks: number; bytes: number }>()
  for (const row of p.store.db
    .prepare('SELECT document_id AS id, COUNT(*) AS chunks, COALESCE(SUM(LENGTH(text)),0) AS bytes FROM kb_chunks GROUP BY document_id')
    .all() as any[]) {
    perDocument.set(String(row.id), { chunks: Number(row.chunks ?? 0), bytes: Number(row.bytes ?? 0) })
  }
  // The page only needs the newest few hundred rows; shipping all 2k documents made the
  // response 600 KB and dominated the load time.
  const docLimit = Math.max(1, Math.min(2000, Number(c.req.query('documents') ?? 500)))
  const privateDocuments = listDocuments(p.store, undefined, docLimit).map((doc: any) => {
    const agg = perDocument.get(String(doc.id)) ?? { chunks: 0, bytes: 0 }
    return { ...doc, chunks: agg.chunks, bytes: agg.bytes, shared: 0 }
  })
  const sharedDocuments = rt.sharedKb.documentsFor(p.store.profileId).map((doc: any) => ({
    ...doc,
    shared: 1,
    collection_id: doc.collection_id,
  }))
  const documents = [...privateDocuments, ...sharedDocuments]
  // Totals come from the aggregates, not from the (capped) document page the UI renders.
  const totals = { documents: 0, chunks: 0 }
  for (const agg of perCollection.values()) {
    totals.documents += agg.documents
    totals.chunks += agg.chunks
  }
  // Shared collections keep their documents in shared.db; they are part of what the user sees.
  totals.documents += sharedDocuments.length
  totals.chunks += sharedDocuments.reduce((a: number, d: any) => a + Number(d.chunks ?? 0), 0)
  const chunks = totals.chunks
  // Real vectorisation numbers: the page used to print a hardcoded 99.2% / "88 pending".
  const bytes = documents.reduce((a: number, d: any) => a + (d.bytes ?? 0), 0)
  const indexed = Number(
    (p.store.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE embedding IS NOT NULL AND LENGTH(embedding) > 0').get() as any)?.n ?? 0,
  )
  const identity = embeddingIdentity()
  const indexDims = indexEmbeddingDims(p.store)
  return c.json({
    collections,
    stats: {
      documents: totals.documents,
      chunks,
      indexed,
      pending: Math.max(0, chunks - indexed),
      avgChars: chunks ? Math.round(bytes / chunks) : 0,
    },
    embed: { identity, indexDims, mismatch: indexIsStale(p.store) },
    documents,
  })
})


app.get('/api/v1/kb/topics', (c) => {
  const p = profileOf(c)
  const collections = c.req.query('collections')?.split(',').filter(Boolean)
  // Stored topics (with merge state and user corrections) when the KB has been indexed.
  const kindParam = c.req.query('kind')
  const kind = kindParam === 'technical' || kindParam === 'project' || kindParam === 'all' ? kindParam : 'all'
  const tree = topicTree(p.store, { collectionIds: collections, kind })
  const { raw, merged } = extractTopicStats(p.store, { collectionIds: collections })
  return c.json({
    topics: tree.themes.flatMap((g) => g.topics),
    // `groups` is what the interview picker reads; `themes` is the same list for the KB page.
    groups: tree.themes,
    themes: tree.themes,
    total: tree.total,
    pending: tree.pending,
    stored: tree.stored,
    counts: tree.counts,
    groups2: tree.groups,
    kind,
    raw,
    merged,
  })
})

/** Rebuild the knowledge points from the current KB. Idempotent; keeps user corrections. */
app.post('/api/v1/kb/topics/rebuild', async (c) => {
  const p = profileOf(c)
  const body = await readJson(c, z.object({ collections: z.array(z.string()).optional() }))
  const out = rebuildTopics(p.store, { collectionIds: body.collections })
  return c.json({ ok: true, ...out })
})

/** Pending merge suggestions, so the automatic clustering is reviewable, not silent. */
/** What a curation run would send: the exact topics, the provider and model. Shown before it runs. */
app.get('/api/v1/kb/topics/curate/preview', (c) => {
  const p = profileOf(c)
  const collections = c.req.query('collections')?.split(',').filter(Boolean)
  const preview = curatePreview(p.store, { collectionIds: collections, theme: c.req.query('theme') || undefined })
  const route = rt.system.routes()['chat.fast']
  const providerId = route?.providerId && route.providerId !== 'mock' && rt.system.providerKey(route.providerId) ? route.providerId : null
  return c.json({
    ...preview,
    providerId,
    model: providerId ? route.model : null,
    usesModel: Boolean(providerId),
    // The UI must be able to say this out loud before the user clicks.
    leavesMachine: Boolean(providerId),
  })
})

/** What a hierarchy run would cluster, per theme. No model call, nothing leaves the machine. */
app.get('/api/v1/kb/topics/hierarchy/preview', (c) => {
  const p = profileOf(c)
  const topics = listStoredTopics(p.store).filter((t) => t.kind !== 'group')
  const embeddings = embedTopicNames(topics, (texts) => embedBatch(texts))
  const route = rt.system.routes()['chat.fast']
  const providerId = route?.providerId && route.providerId !== 'mock' && rt.system.providerKey(route.providerId) ? route.providerId : null
  const preview = hierarchyPreview(p.store, embeddings)
  return c.json({ ...preview, providerId, model: providerId ? route.model : null, leavesMachine: Boolean(providerId) })
})

/** Cluster topic names deterministically, ask the model to name the clusters, store a proposal. */
app.post('/api/v1/kb/topics/hierarchy', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const topics = listStoredTopics(p.store).filter((t) => t.kind !== 'group')
  const embeddings = embedTopicNames(topics, (texts) => embedBatch(texts))
  const out = await proposeHierarchy({ gateway: rt.gateway }, p.store, { profileId: p.store.profileId, embeddings })
  // The dialog renders the same preview after the run, so it carries the same provider
  // fields — otherwise the disclosure banner flips to "no model" the moment it completes.
  const route = rt.system.routes()['chat.fast']
  const providerId = route?.providerId && route.providerId !== 'mock' && rt.system.providerKey(route.providerId) ? route.providerId : null
  const preview = out.preview ? { ...out.preview, providerId, model: providerId ? route.model : null, leavesMachine: Boolean(providerId) } : null
  if (!out.ok) return c.json({ ok: false, error: out.error, preview, parents: null }, 200)
  return c.json({ ok: true, error: null, preview, parents: out.parents })
})

/** Ask the model to merge / rename / drop topics. It only stores a proposal. */
app.post('/api/v1/kb/topics/curate', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const body = await readJson(
    c,
    z.object({ collections: z.array(z.string()).optional(), theme: z.string().optional(), limit: z.number().int().min(2).max(90).optional() }),
  )
  const out = await proposeCuration({ gateway: rt.gateway }, p.store, {
    profileId: p.store.profileId,
    collectionIds: body.collections,
    theme: body.theme,
    limit: body.limit,
  })
  if (out.error) return c.json({ ok: false, error: out.error, preview: out.preview, proposal: null }, 200)
  return c.json({ ok: true, proposal: out.proposal, preview: out.preview })
})

app.get('/api/v1/kb/topics/proposals', (c) => {
  const p = profileOf(c)
  return c.json({ proposals: listProposals(p.store, Math.max(1, Math.min(20, Number(c.req.query('limit') ?? 5)))) })
})

app.post('/api/v1/kb/topics/proposals/:id/decision', async (c) => {
  const p = profileOf(c)
  const body = await readJson(c, z.object({ accept: z.boolean() }))
  if (!body.accept) {
    if (!dropProposal(p.store, c.req.param('id'))) return c.json({ code: 'not_found', message: 'proposal not found', retryable: false }, 404)
    return c.json({ ok: true })
  }
  const applied = acceptProposal(p.store, c.req.param('id'))
  if (!applied) return c.json({ code: 'not_found', message: 'proposal not found', retryable: false }, 404)
  return c.json({ ok: true, ...applied })
})

app.get('/api/v1/kb/topics/merges', (c) => {
  const p = profileOf(c)
  const limit = Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 50)))
  return c.json({ suggestions: listMergeSuggestions(p.store, limit) })
})

app.post('/api/v1/kb/topics/merges/batch', async (c) => {
  const p = profileOf(c)
  const body = await readJson(c, z.object({ minScore: z.number().min(0).max(1).optional() }))
  const applied = acceptMergesAbove(p.store, body.minScore ?? 0.8)
  return c.json({ ok: true, applied, pending: Number((p.store.db.prepare("SELECT COUNT(*) AS n FROM kb_topic_merges WHERE decision = 'pending'").get() as any)?.n ?? 0) })
})

/** Undo an accepted merge; the absorbed topic still exists, so this is exact. */
app.post('/api/v1/kb/topics/merges/:id/undo', (c) => {
  const p = profileOf(c)
  const out = undoMerge(p.store, c.req.param('id'))
  if (!out.ok) return c.json({ code: 'not_found', message: 'merge not found or not applied', retryable: false }, 404)
  return c.json({ ok: true, topic: out.topic })
})

app.get('/api/v1/kb/topics/merges/recent', (c) => {
  const p = profileOf(c)
  return c.json({ merges: recentMerges(p.store, Math.max(1, Math.min(20, Number(c.req.query('limit') ?? 5)))) })
})

app.post('/api/v1/kb/topics/merges/:id/decision', async (c) => {
  const p = profileOf(c)
  const body = await readJson(c, z.object({ accept: z.boolean() }))
  if (body.accept) {
    const out = acceptMerge(p.store, c.req.param('id'))
    if (!out.ok) return c.json({ code: 'not_found', message: 'suggestion not found or already decided', retryable: false }, 404)
    return c.json({ ok: true, topic: out.topic })
  }
  if (!rejectMerge(p.store, c.req.param('id'))) {
    return c.json({ code: 'not_found', message: 'suggestion not found or already decided', retryable: false }, 404)
  }
  return c.json({ ok: true })
})

/** Merge two topics by hand. */
app.post('/api/v1/kb/topics/merge', async (c) => {
  const p = profileOf(c)
  const body = await readJson(c, z.object({ intoId: z.string().min(1), fromId: z.string().min(1) }))
  const topic = mergeTopics(p.store, body.intoId, body.fromId)
  if (!topic) return c.json({ code: 'bad_request', message: 'topic not found', retryable: false }, 400)
  return c.json({ ok: true, topic })
})

app.patch('/api/v1/kb/topics/:id', async (c) => {
  const p = profileOf(c)
  const body = await readJson(
    c,
    z.object({
      displayName: z.string().max(60).optional(),
      status: z.enum(['active', 'ignored']).optional(),
      importance: z.number().min(0).max(1).optional(),
      note: z.string().max(200).optional(),
    }),
  )
  const topic = updateTopic(p.store, c.req.param('id'), body)
  if (!topic) return c.json({ code: 'not_found', message: 'topic not found', retryable: false }, 404)
  return c.json({ ok: true, topic })
})

app.get('/api/v1/kb/eval/sets', (c) => {
  const p = profileOf(c)
  return c.json({ sets: listEvalSets(p.store), runs: listEvalRuns(p.store, 20) })
})

app.post('/api/v1/kb/eval/sets', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ name: z.string().min(1).max(80), collectionId: z.string().optional(), golden: z.array(z.object({ query: z.string().min(1), relevant: z.array(z.string()) })).min(1) }))
  return c.json({ ok: true, set: saveEvalSet(p.store, input) })
})

/** Rebuild the auto golden set from the local corpus: no network, no fixture in the repo. */
app.post('/api/v1/kb/eval/golden', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ limit: z.number().int().min(10).max(300).optional() }))
  const out = buildHeadingGoldenSet(p.store, { limit: input.limit ?? 60 })
  if (!out.golden.length) {
    return c.json({ ok: false, error: '当前语料里没有足够的唯一标题可作基准（先导入更多资料）。', set: null, build: out.result }, 200)
  }
  const set = saveEvalSet(p.store, { name: out.result.name, golden: out.golden })
  const run = runEvalSet(p.store, set.id, 5)
  return c.json({ ok: true, error: null, set, build: out.result, run })
})

app.get('/api/v1/kb/eval/sets/:id', (c) => {
  const p = profileOf(c)
  const set = getEvalSet(p.store, c.req.param('id'))
  if (!set) return c.json({ code: 'not_found', message: 'eval set not found', retryable: false }, 404)
  return c.json({ set })
})

app.delete('/api/v1/kb/eval/sets/:id', (c) => {
  const p = profileOf(c)
  if (!deleteEvalSet(p.store, c.req.param('id'))) return c.json({ code: 'not_found', message: 'eval set not found', retryable: false }, 404)
  return c.json({ ok: true })
})

app.post('/api/v1/kb/eval/sets/:id/run', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ topK: z.number().int().min(1).max(20).optional() }))
  const out = runEvalSet(p.store, c.req.param('id'), input.topK ?? 5)
  if (!out) return c.json({ code: 'not_found', message: 'eval set not found', retryable: false }, 404)
  return c.json({ ok: true, ...out })
})

app.post('/api/v1/kb/eval', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ golden: z.array(z.object({ query: z.string().min(1), relevant: z.array(z.string()) })).min(1).max(500), topK: z.number().int().min(1).max(20).optional(), collection: z.string().optional() }))
  return c.json({ eval: evaluateRetrieval(p.store, input.golden, input.topK ?? 5, input.collection) })
})

app.get('/api/v1/kb/audit/export', (c) => {
  const p = profileOf(c)
  const rows = rt.sharedKb.listAudit(p.store.profileId, c.req.query('collection') ?? undefined, 5000)
  const csv = csvDocument(
    ['at', 'actor', 'actor_name', 'action', 'collection', 'target', 'detail'],
    (rows as any[]).map((r) => [r.at, r.actor, rt.system.getProfile(r.actor)?.name ?? r.actor, r.action, r.collection_id, r.target, r.detail]),
  )
  c.header('content-type', 'text/csv; charset=utf-8')
  c.header('content-disposition', `attachment; filename="InterviewForge_kb_audit_${new Date().toISOString().slice(0, 10)}.csv"`)
  return c.body(csv)
})

app.get('/api/v1/kb/audit', (c) => {
  const p = profileOf(c)
  const rows = rt.sharedKb.listAudit(p.store.profileId, c.req.query('collection') ?? undefined, Math.min(200, Number(c.req.query('limit') ?? 100)))
  return c.json({
    audit: rows.map((r: any) => ({
      ...r,
      actor_name: rt.system.getProfile(r.actor)?.name ?? r.actor,
      collection_name: rt.sharedKb.listFor(p.store.profileId).find((x: any) => x.id === r.collection_id)?.name ?? r.collection_id,
    })),
  })
})

app.get('/api/v1/settings/asr-glossary', (c) => {
  const p = profileOf(c)
  const row = p.store.db.prepare("SELECT value FROM settings WHERE key = 'asr.glossary'").get() as any
  return c.json({ glossary: String(row?.value ?? ''), terms: glossaryTerms(p.store) })
})

app.put('/api/v1/settings/asr-glossary', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ glossary: z.string().max(4000) }))
  p.store.db
    .prepare("INSERT INTO settings(key,value) VALUES ('asr.glossary',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(input.glossary)
  return c.json({ ok: true, glossary: input.glossary })
})

app.post('/api/v1/sessions/:id/questions/:qid/coach', async (c) => {
  const p = profileOf(c)
  assertBudget(p.store, rt.system)
  const input = await readJson(c, z.object({ message: z.string().min(1).max(1000) }))
  const out = coachQuestionReply(p.store, c.req.param('id'), c.req.param('qid'), input.message)
  if (!out) return c.json({ code: 'not_found', message: 'question not found in this report', retryable: false }, 404)
  p.store.appendEvent({
    sessionId: c.req.param('id'),
    audience: 'debug',
    type: 'coach.question_chat',
    data: { questionId: c.req.param('qid'), message: input.message, chars: out.reply.length },
  })
  return c.json({ ok: true, reply: out.reply, missing: out.missing })
})

app.get('/api/v1/review/wrong-book', (c) => {
  const p = profileOf(c)
  const threshold = Math.min(100, Math.max(1, Number(c.req.query('threshold') ?? 70)))
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)))
  const rows = p.store.db
    .prepare("SELECT id, title, type, score, report, ended_at FROM sessions WHERE report IS NOT NULL AND status IN ('completed','ended') ORDER BY ended_at DESC")
    .all() as any[]
  const items: any[] = []
  for (const row of rows) {
    const report = json<any>(row.report, {})
    for (const q of report.questions ?? []) {
      if (Number(q.score) >= threshold) continue
      items.push({
        sessionId: row.id,
        sessionTitle: row.title,
        type: row.type,
        endedAt: row.ended_at,
        questionId: q.questionId,
        topic: q.topic,
        stem: q.stem,
        score: q.score,
        answer: q.answer ?? '',
        referenceAnswer: q.referenceAnswer?.text ?? '',
        missing: (q.keyPoints ?? []).filter((k: any) => k.verdict !== 'hit').map((k: any) => k.point),
      })
    }
  }
  items.sort((a, b) => a.score - b.score)
  return c.json({ threshold, total: items.length, items: items.slice(0, limit) })
})

app.get('/api/v1/settings/budget', (c) => {
  const p = profileOf(c)
  const own = (p.store.db.prepare("SELECT value FROM settings WHERE key = 'budget.usd'").get() as any)?.value
  return c.json({
    usd: own == null ? null : Number(own),
    effective: Number(own ?? rt.system.settings().costBudgetUsd ?? 5),
    systemDefault: Number(rt.system.settings().costBudgetUsd ?? 5),
  })
})

app.put('/api/v1/settings/budget', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ usd: z.number().min(0.01).max(10000).nullable() }))
  if (input.usd === null) p.store.db.prepare("DELETE FROM settings WHERE key = 'budget.usd'").run()
  else
    p.store.db
      .prepare("INSERT INTO settings(key,value) VALUES ('budget.usd',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(String(input.usd))
  return c.json({ ok: true, usd: input.usd })
})

app.get('/api/v1/settings/inbox', (c) => {
  const p = profileOf(c)
  const current = inboxDirFor(p.store)
  return c.json({
    path: current,
    defaultPath: path.join(profileDir(p.store.profileId), 'inbox'),
    exists: fs.existsSync(current),
    watchedDirs: rt.jobs.status().watchedDirs ?? [],
    exclude: String((p.store.db.prepare("SELECT value FROM settings WHERE key = 'inbox.exclude'").get() as any)?.value ?? ''),
    include: String((p.store.db.prepare("SELECT value FROM settings WHERE key = 'inbox.include'").get() as any)?.value ?? ''),
  })
})

app.put('/api/v1/settings/inbox', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ path: z.string().min(1).optional(), exclude: z.string().max(2000).optional(), include: z.string().max(2000).optional() }))
  if (input.exclude !== undefined) {
    p.store.db
      .prepare("INSERT INTO settings(key,value) VALUES ('inbox.exclude',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(input.exclude)
  }
  if (input.include !== undefined) {
    p.store.db
      .prepare("INSERT INTO settings(key,value) VALUES ('inbox.include',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(input.include)
  }
  if (!input.path) return c.json({ ok: true, exclude: input.exclude ?? '', include: input.include ?? '', watchedDirs: rt.jobs.refreshWatchers() })
  const target = path.resolve(input.path)
  if (!path.isAbsolute(target) || target === path.parse(target).root) return c.json({ code: 'bad_request', message: 'invalid inbox path', retryable: false }, 400)
  // Without this a member could point the inbox at another Profile's directory (or ~/Documents)
  // and silently import whatever it contains into their own knowledge base.
  const profileRoot = path.resolve(config.dataDir, 'profiles', p.store.profileId)
  const inboxRoot = path.resolve(config.dataDir, 'shared-inbox')
  const inside = (base: string) => target === base || target.startsWith(base + path.sep)
  if (!inside(profileRoot) && !inside(inboxRoot)) {
    return c.json({ code: 'bad_request', message: '收件箱目录必须在当前 Profile 的数据目录内', retryable: false }, 400)
  }
  try {
    fs.mkdirSync(target, { recursive: true })
    if (!fs.statSync(target).isDirectory()) throw new Error('not a directory')
  } catch (err: any) {
    return c.json({ code: 'bad_request', message: String(err?.message ?? err).slice(0, 160), retryable: false }, 400)
  }
  p.store.db.prepare("INSERT INTO settings(key,value) VALUES ('inbox.path',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(target)
  const watched = rt.jobs.refreshWatchers()
  return c.json({ ok: true, path: target, watchedDirs: watched })
})

app.post('/api/v1/kb/sync', (c) => {
  const p = profileOf(c)
  const out = syncKbInbox(p.store)
  p.ledger.flush()
  return c.json({ ok: true, ...out })
})

app.get('/api/v1/kb/shared/documents', (c) => {
  const p = profileOf(c)
  const collection = c.req.query('collection')
  const rows = rt.sharedKb.documentsFor(p.store.profileId).filter((d: any) => !collection || d.collection_id === collection)
  return c.json({ documents: rows })
})

app.post('/api/v1/kb/shared/documents', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ collectionId: z.string(), path: z.string().min(1), title: z.string().min(1), content: z.string().min(1) }))
  const out = rt.sharedKb.import(p.store.profileId, input)
  rt.system.audit(p.store.profileId, 'kb.shared.import', `${input.collectionId}:${input.path}`, input.title)
  return c.json({ ok: true, ...out })
})

app.get('/api/v1/kb/shared/documents/:id/chunks', (c) => {
  const p = profileOf(c)
  const chunks = rt.sharedKb.listDocumentChunks(p.store.profileId, c.req.param('id'))
  if (!chunks) return c.json({ code: 'not_found', message: 'document not found', retryable: false }, 404)
  return c.json({ chunks })
})

app.get('/api/v1/kb/shared/versions', (c) => {
  const p = profileOf(c)
  const collection = c.req.query('collection') ?? 'team-interview'
  const versions = rt.sharedKb.listCollectionVersions(p.store.profileId, collection)
  if (!versions) return c.json({ code: 'not_found', message: 'collection not found', retryable: false }, 404)
  return c.json({ versions })
})

app.get('/api/v1/kb/shared/documents/:id/history', (c) => {
  const p = profileOf(c)
  const versions = rt.sharedKb.listVersions(p.store.profileId, c.req.param('id'))
  if (!versions) return c.json({ code: 'not_found', message: 'document not found', retryable: false }, 404)
  return c.json({ versions })
})

app.get('/api/v1/kb/shared/versions/:id/diff', (c) => {
  const p = profileOf(c)
  const out = rt.sharedKb.versionDiff(p.store.profileId, c.req.param('id'))
  if (!out) return c.json({ code: 'not_found', message: 'version not found', retryable: false }, 404)
  return c.json(out)
})

app.post('/api/v1/kb/shared/versions/:id/restore', (c) => {
  const p = profileOf(c)
  const doc = rt.sharedKb.restoreVersion(p.store.profileId, c.req.param('id'))
  if (!doc) return c.json({ code: 'not_found', message: 'version not found', retryable: false }, 404)
  return c.json({ ok: true, document: doc })
})

app.post('/api/v1/kb/shared/import-file', async (c) => {
  const p = profileOf(c)
  const form = await c.req.parseBody()
  const file = form.file instanceof File ? form.file : null
  if (!file) return c.json({ code: 'bad_request', message: 'file is required', retryable: false }, 400)
  if (file.size > 20 * 1024 * 1024) return c.json({ code: 'file_too_large', message: 'file must be under 20 MB', retryable: false }, 413)
  const collectionId = typeof form.collectionId === 'string' ? form.collectionId : 'team-interview'
  const wantCloudOcr = form.useCloudOcr === 'true' || form.useCloudOcr === '1'
  const parsed = await extractResumeText(file, wantCloudOcr ? { ocr: deepseekOcrFor(p) } : {})
  const title = String(form.title || parsed.sourceName.replace(/\.[^.]+$/, '')).slice(0, 120)
  const safeName = parsed.sourceName.replace(/[^\w.\-\u4e00-\u9fff]+/g, '-')
  const out = rt.sharedKb.import(p.store.profileId, { collectionId, path: `${collectionId}/${safeName}`, title, content: parsed.text })
  rt.system.audit(p.store.profileId, 'kb.shared.import', `${collectionId}:${safeName}`, title)
  return c.json({ ok: true, ...out, format: parsed.format, sourceName: parsed.sourceName })
})

app.delete('/api/v1/kb/shared/documents/:id', (c) => {
  const p = profileOf(c)
  const doc = rt.sharedKb.removeDocument(p.store.profileId, c.req.param('id'))
  if (!doc) return c.json({ code: 'not_found', message: 'document not found', retryable: false }, 404)
  return c.json({ ok: true })
})

app.post('/api/v1/kb/shared/sync', (c) => {
  const p = profileOf(c)
  const out = rt.sharedKb.syncInbox(p.store.profileId, 'team-interview', inboxExcludes(p.store))
  rt.system.audit(p.store.profileId, 'kb.shared.sync', 'team-interview', `${out.imported} imported`)
  return c.json({ ok: true, ...out })
})

app.post('/api/v1/kb/reindex', (c) => {
  const p = profileOf(c)
  return c.json({ ok: true, job: startReindexJob(p.store) })
})

app.get('/api/v1/kb/reindex/status', (c) => {
  const p = profileOf(c)
  return c.json({ ok: true, job: reindexJobStatus(p.store.profileId) })
})

app.post('/api/v1/kb/shared/reindex', (c) => {
  const p = profileOf(c)
  const collectionId = c.req.query('collection')
  const job = rt.sharedKb.startReindex(p.store.profileId, collectionId || undefined)
  rt.system.audit(p.store.profileId, 'kb.shared.reindex', collectionId ?? 'all', 'started')
  return c.json({ ok: true, job })
})

app.get('/api/v1/kb/shared/reindex/status', (c) => {
  profileOf(c)
  return c.json({ ok: true, job: rt.sharedKb.reindexStatus() })
})

app.get('/api/v1/kb/collections/:id/acl', (c) => {
  const p = profileOf(c)
  const collectionId = c.req.param('id')
  const permission = rt.sharedKb.permission(p.store.profileId, collectionId)
  if (!permission) return c.json({ code: 'not_found', message: 'shared collection not found', retryable: false }, 404)
  if (permission !== 'admin') return c.json({ code: 'forbidden', message: 'admin permission required', retryable: false }, 403)
  const rows = rt.sharedKb.aclFor(collectionId).map((r: any) => {
    const profile = rt.system.getProfile(r.profile_id)
    return { ...r, name: profile?.name ?? r.profile_id, title: profile?.title ?? '' }
  })
  return c.json({ collectionId, acl: rows })
})

app.put('/api/v1/kb/collections/:id/acl/:profileId', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ permission: z.enum(['use', 'edit', 'admin']) }))
  const collectionId = c.req.param('id')
  const target = c.req.param('profileId')
  if (!rt.system.getProfile(target)) return c.json({ code: 'not_found', message: 'profile not found', retryable: false }, 404)
  const acl = rt.sharedKb.setPermission(p.store.profileId, collectionId, target, input.permission)
  rt.system.audit(p.store.profileId, 'kb.acl.update', `${collectionId}:${target}`, input.permission)
  return c.json({ ok: true, acl })
})

app.post('/api/v1/kb/collections/:id/transfer', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ profileId: z.string().min(1) }))
  try {
    const out = rt.sharedKb.transferOwnership(p.store.profileId, c.req.param('id'), input.profileId)
    rt.system.audit(p.store.profileId, 'kb.transfer', `${c.req.param('id')}:${input.profileId}`, 'transferred')
    return c.json({ ok: true, ...out })
  } catch (err: any) {
    const status = err?.status ?? 400
    return c.json({ code: status === 403 ? 'forbidden' : 'bad_request', message: String(err?.message ?? err), retryable: false }, status)
  }
})

app.delete('/api/v1/kb/collections/:id/acl/:profileId', (c) => {
  const p = profileOf(c)
  const collectionId = c.req.param('id')
  const target = c.req.param('profileId')
  const acl = rt.sharedKb.removePermission(p.store.profileId, collectionId, target)
  rt.system.audit(p.store.profileId, 'kb.acl.remove', `${collectionId}:${target}`, 'removed')
  return c.json({ ok: true, acl })
})

app.get('/api/v1/kb/search', (c) => {
  const p = profileOf(c)
  const q = c.req.query('q') ?? ''
  const topK = Math.min(20, Number(c.req.query('topK') ?? 6))
  const _vectorOnly = c.req.query('vectorOnly') === '1'
  const collection = c.req.query('collection')
  const isShared = collection ? Boolean(rt.sharedKb.permission(p.store.profileId, collection)) : false
  const privateHits = collection && isShared ? [] : searchKb(p.store, q, { topK, collectionIds: collection ? [collection] : undefined })
  const sharedHits = collection && !isShared ? [] : rt.sharedKb.search(p.store.profileId, q, { topK, collectionIds: collection ? [collection] : undefined })
  const hits = [...privateHits, ...sharedHits].sort((a, b) => b.score - a.score).slice(0, topK)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- embedding is dropped from the payload on purpose
  return c.json({ query: q, hits: hits.map(({ embedding, ...h }: any) => h), shared: sharedHits.length })
})

app.get('/api/v1/kb/refs/:id', (c) => {
  const p = profileOf(c)
  const chunk = getChunk(p.store, c.req.param('id')) ?? rt.sharedKb.getChunk(p.store.profileId, c.req.param('id'))
  if (!chunk) return c.json({ code: 'not_found', message: 'chunk not found', retryable: false }, 404)
  const { ...safe } = chunk as any
  return c.json({ chunk: safe })
})

app.get('/api/v1/kb/documents/:id/chunks', (c) => {
  const p = profileOf(c)
  const doc = p.store.db.prepare('SELECT id,title FROM kb_documents WHERE id = ?').get(c.req.param('id')) as any
  if (!doc) return c.json({ code: 'not_found', message: 'document not found', retryable: false }, 404)
  return c.json({ document: doc, chunks: listDocumentChunks(p.store, doc.id) })
})

app.delete('/api/v1/kb/documents/:id', (c) => {
  const p = profileOf(c)
  const doc = deleteDocument(p.store, c.req.param('id'))
  if (!doc) return c.json({ code: 'not_found', message: 'document not found', retryable: false }, 404)
  p.store.appendEvent({ sessionId: '', audience: 'debug', type: 'kb.delete', data: { id: doc.id, title: doc.title } })
  return c.json({ ok: true })
})

app.post('/api/v1/kb/import-url', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ url: z.string().url(), collectionId: z.string().default('backend'), title: z.string().optional() }))
  try {
    const snap = await webFetch(p.store, input.url)
    const title = input.title ?? snap.title ?? input.url
    const out = importDocument(p.store, { collectionId: input.collectionId, path: `web/${snap.id}.md`, title, content: `# ${title}\n\n${snap.text}` })
    return c.json({ ok: true, snapshot: snap.id, documentId: out.documentId, chunks: out.chunks.length })
  } catch (err: any) {
    return c.json({ code: 'fetch_failed', message: String(err?.message ?? err).slice(0, 200), retryable: true }, 502)
  }
})

app.post('/api/v1/kb/import-file', async (c) => {
  const p = profileOf(c)
  const body = await c.req.parseBody()
  const file = body.file instanceof File ? body.file : null
  if (!file) return c.json({ code: 'bad_request', message: 'file is required', retryable: false }, 400)
  if (file.size > 20 * 1024 * 1024) return c.json({ code: 'file_too_large', message: 'file must be under 20 MB', retryable: false }, 413)
  const collectionId = typeof body.collectionId === 'string' ? body.collectionId : 'backend'
  const wantCloudOcr = body.useCloudOcr === 'true' || body.useCloudOcr === '1'
  const parsed = await extractResumeText(file, wantCloudOcr ? { ocr: deepseekOcrFor(p) } : {})
  const title = String(body.title || parsed.sourceName.replace(/\.[^.]+$/, '')).slice(0, 120)
  const safeName = parsed.sourceName.replace(/[^\w.\-\u4e00-\u9fff]+/g, '-')
  const pathName = `${collectionId}/${safeName}`
  const out = importDocument(p.store, { collectionId, path: pathName, title, content: parsed.text })
  return c.json({ ok: true, ...out, format: parsed.format, sourceName: parsed.sourceName })
})

app.post('/api/v1/kb/import', async (c) => {
  const p = profileOf(c)
  const input = await readJson(
    c,
    z.object({ collectionId: z.string(), path: z.string(), title: z.string(), content: z.string().min(1) }),
  )
  if (rt.sharedKb.permission(p.store.profileId, input.collectionId)) {
    const out = rt.sharedKb.import(p.store.profileId, input)
    p.ledger.flush()
    return c.json({ documentId: out.documentId, chunks: out.chunks.map((x) => x.id), shared: true })
  }
  const out = importDocument(p.store, input)
  p.ledger.flush()
  return c.json({ documentId: out.documentId, chunks: out.chunks.map((x) => x.id), shared: false })
})

}
