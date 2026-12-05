import type { ProfileStore } from '../store/profile-store'
import type { Question, QuestionScore, SessionReport } from '../kernel/types'
import { nowIso, shortId } from '../config'
import { tokens } from './kb'

export interface MemoryHit {
  kind: 'episode' | 'fact' | 'reflection' | 'core'
  id: string
  text: string
  score: number
  source: string
  at?: string
  /** Facts only: the normalised topic they are about, so conflicting rows can be compared. */
  subject?: string
}

/**
 * Record that a reflection was actually put in front of the model.
 *
 * The weight of an insight is earned by being used and surviving (R6); without this counter every
 * reflection would keep its starting weight forever, and a wrong one would stay authoritative.
 */
/**
 * Leave a trace when a memory row disappears.
 *
 * Without this, "why don't I remember that?" had three indistinguishable answers — never
 * recorded, deleted with its session, or superseded. A memory system that forgets silently is
 * impossible to debug and impossible to trust.
 */
export function recordEviction(
  store: ProfileStore,
  kind: 'episode' | 'fact' | 'reflection',
  refId: string,
  reason: 'session_purged' | 'superseded' | 'manual',
  detail?: string,
): void {
  store.db
    .prepare('INSERT INTO memory_evictions(id, kind, ref_id, reason, detail, at) VALUES (?,?,?,?,?,?)')
    .run(shortId('ev'), kind, refId, reason, detail ?? null, nowIso())
}

export function listEvictions(store: ProfileStore, limit = 50) {
  return store.db
    .prepare('SELECT * FROM memory_evictions ORDER BY at DESC LIMIT ?')
    .all(Math.max(1, Math.min(500, limit))) as any[]
}

export function markReflectionsUsed(store: ProfileStore, ids: string[]): void {
  if (!ids.length) return
  const stmt = store.db.prepare('UPDATE reflections SET hits = COALESCE(hits, 0) + 1, last_used_at = ? WHERE id = ?')
  const now = new Date().toISOString()
  for (const id of ids) stmt.run(now, id)
}

/**
 * Core blocks are the always-in-prompt memory: they are seeded, and nothing ever revisited them.
 * A block whose supporting facts are all gone keeps occupying the prompt forever, and a fact that
 * earned high importance never gets promoted into one.
 *
 * This reports both directions. It does not mutate anything: retiring memory the model always
 * sees is a decision for the user, not a background job.
 */
export interface CoreBlockReview {
  id: string
  title: string
  tokens: number
  pinned: boolean
  /** Facts that mention this block's subject and are still valid. */
  supporting: number
  /** True when no valid fact backs the block any more. */
  stale: boolean
  reason: string
}

export function reviewCoreBlocks(store: ProfileStore): CoreBlockReview[] {
  const blocks = coreBlocks(store)
  const facts = store.db.prepare('SELECT id, text, subject, importance, valid_to FROM facts').all() as any[]
  const tokensOf = (text: string) => tokens(text)
  return blocks.map((block) => {
    // Matching on the body is too loose: the segmenter emits CJK bigrams, so two unrelated
    // sentences that both say "候选人" share two tokens and would look like support. The title is
    // short and topical, so a shared *title* token is the real signal.
    const titleTokens = new Set(tokensOf(block.title))
    const supporting = facts.filter((f) => {
      if (f.valid_to) return false
      const factTokens = new Set(tokensOf(String(f.text)))
      if (f.subject && titleTokens.has(String(f.subject))) return true
      for (const t of titleTokens) if (t.length >= 2 && factTokens.has(t)) return true
      return false
    }).length
    const stale = supporting === 0
    return {
      id: block.id,
      title: block.title,
      tokens: Number(block.tokens ?? 0),
      pinned: Boolean(block.pinned),
      supporting,
      stale,
      reason: stale ? '没有任何仍然有效的事实支撑这一块' : `${supporting} 条事实支撑`,
    }
  })
}

/** Facts that earned high importance but are not reflected in any core block. */
export function promotionCandidates(store: ProfileStore, limit = 5) {
  const blocks = coreBlocks(store)
  const blockTokens = new Set(blocks.flatMap((b) => tokens(`${b.title} ${b.body}`)))
  return (
    store.db
      .prepare('SELECT * FROM facts WHERE valid_to IS NULL AND importance >= 0.8 ORDER BY importance DESC, created_at DESC LIMIT 50')
      .all() as any[]
  )
    .filter((f) => tokens(String(f.text)).filter((t) => blockTokens.has(t)).length < 2)
    .slice(0, limit)
    .map((f) => ({ id: f.id, text: f.text, subject: f.subject ?? null, importance: f.importance }))
}

export interface MemoryQuality {
  counts: { facts: number; episodes: number; reflections: number; coreBlocks: number; evictions: number }
  /** Reflections that were actually retrieved and used at least once. */
  reflectionsUsed: number
  /** Mean importance across valid facts, or null when there are none. */
  averageFactImportance: number | null
  /** Valid facts that share a subject with another valid fact (possible conflicts). */
  conflictingSubjects: number
  staleCoreBlocks: number
}

export function memoryQuality(store: ProfileStore): MemoryQuality {
  const one = (sql: string) => Number((store.db.prepare(sql).get() as any)?.n ?? 0)
  const avg = store.db.prepare('SELECT AVG(importance) AS a FROM facts WHERE valid_to IS NULL').get() as any
  const conflicts = store.db
    .prepare('SELECT COUNT(*) AS n FROM (SELECT subject FROM facts WHERE valid_to IS NULL AND subject IS NOT NULL GROUP BY subject HAVING COUNT(*) > 1)')
    .get() as any
  return {
    counts: {
      facts: one('SELECT COUNT(*) AS n FROM facts WHERE valid_to IS NULL'),
      episodes: one('SELECT COUNT(*) AS n FROM episodes'),
      reflections: one('SELECT COUNT(*) AS n FROM reflections'),
      coreBlocks: one('SELECT COUNT(*) AS n FROM memory_blocks'),
      evictions: one('SELECT COUNT(*) AS n FROM memory_evictions'),
    },
    reflectionsUsed: one('SELECT COUNT(*) AS n FROM reflections WHERE COALESCE(hits, 0) > 0'),
    averageFactImportance: avg?.a == null ? null : Math.round(Number(avg.a) * 100) / 100,
    conflictingSubjects: Number(conflicts?.n ?? 0),
    staleCoreBlocks: reviewCoreBlocks(store).filter((b) => b.stale).length,
  }
}

export function coreBlocks(store: ProfileStore) {
  return store.db.prepare('SELECT * FROM memory_blocks ORDER BY pinned DESC, updated_at DESC').all() as any[]
}

/**
 * Memory FTS: same segmenter as the knowledge base.
 *
 * A Chinese query without spaces used to be a single token, so `"缓存击穿怎么处理"` matched nothing
 * unless the stored text contained that exact substring. Storing the pre-segmented tokens (chars +
 * bigrams) and querying with the same segmenter makes short Chinese queries work.
 */
function memoryFtsReady(store: ProfileStore): boolean {
  try {
    store.db.prepare('SELECT 1 FROM memory_fts LIMIT 1').get()
    return true
  } catch {
    return false
  }
}

export function indexMemoryRow(store: ProfileStore, kind: 'episode' | 'fact' | 'reflection', id: string, text: string): void {
  if (!memoryFtsReady(store)) return
  store.db.prepare('DELETE FROM memory_fts WHERE ref_id = ?').run(id)
  store.db.prepare('INSERT INTO memory_fts(ref_id, kind, text) VALUES (?,?,?)').run(id, kind, tokens(text).join(' '))
}

/** Rebuild the index from the source tables; used on first search and after bulk writes. */
export function reindexMemory(store: ProfileStore): number {
  if (!memoryFtsReady(store)) return 0
  const rows: { id: string; kind: 'episode' | 'fact' | 'reflection'; text: string }[] = []
  for (const e of store.db.prepare('SELECT id, summary FROM episodes').all() as any[]) {
    rows.push({ id: e.id, kind: 'episode', text: e.summary })
  }
  for (const f of store.db.prepare('SELECT id, text FROM facts WHERE valid_to IS NULL').all() as any[]) {
    rows.push({ id: f.id, kind: 'fact', text: f.text })
  }
  for (const r of store.db.prepare('SELECT id, text FROM reflections').all() as any[]) {
    rows.push({ id: r.id, kind: 'reflection', text: r.text })
  }
  store.db.exec('DELETE FROM memory_fts')
  const insert = store.db.prepare('INSERT INTO memory_fts(ref_id, kind, text) VALUES (?,?,?)')
  for (const row of rows) insert.run(row.id, row.kind, tokens(row.text).join(' '))
  return rows.length
}

/** Fraction of the query's tokens the row contains — the lexical relevance used by the ranking. */
function ftsMatchScores(store: ProfileStore, query: string): Map<string, number> {
  const out = new Map<string, number>()
  if (!memoryFtsReady(store)) return out
  const q = tokens(query)
  if (!q.length) return out
  const count = (store.db.prepare('SELECT COUNT(*) AS n FROM memory_fts').get() as any)?.n ?? 0
  if (!count) reindexMemory(store)
  const match = q.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
  try {
    const rows = store.db
      .prepare('SELECT ref_id, bm25(memory_fts) AS rank FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT 200')
      .all(match) as any[]
    // bm25 is negative and unbounded; the rank order is what matters, so normalise by position.
    const best = rows.length ? Math.abs(Number(rows[0].rank)) || 1 : 1
    rows.forEach((row, i) => {
      const raw = Math.abs(Number(row.rank)) || 0
      const byRank = 1 - i / Math.max(1, rows.length)
      out.set(String(row.ref_id), Math.max(byRank, raw / best))
    })
  } catch {
    /* a malformed MATCH must not break retrieval: fall back to substring scoring */
  }
  return out
}

/**
 * How fast each memory kind goes stale.
 *
 * Episodes are tied to one session, so they age quickly; facts describe the candidate and stay
 * useful for a long time; reflections sit in between. These are starting values, not measured
 * ones — the replay tooling for memory does not exist yet.
 */
export const MEMORY_HALF_LIFE_DAYS = { episode: 45, fact: 180, reflection: 90 } as const

export interface MemorySearchOptions {
  /**
   * Core blocks are already injected into the system prompt by the context engine; a tool call
   * that returns them again puts the same text in the context twice, and the model reads it as a
   * new lead. Tools pass `false`; the context engine keeps the default.
   */
  includeCore?: boolean
  /** Candidates pulled per layer before value ranking. Wide enough that importance can win. */
  window?: number
}

/**
 * Rank memory by relevance, importance and recency.
 *
 * Episodes and reflections used to be cut to the newest N rows *before* scoring, so the 41st
 * episode was unreachable no matter how important it was — a session where the candidate solved
 * something hard could be pushed out by forty routine ones, silently. The window now keeps every
 * high-importance row regardless of age, and the ranking decides what survives.
 */
export function memorySearch(store: ProfileStore, query: string, limit = 6, opts: MemorySearchOptions = {}): MemoryHit[] {
  const words = new Set(query.toLowerCase().split(/[\s,，。；;]+/).filter((x) => x.length > 1))
  const hits: MemoryHit[] = []
  const window = opts.window ?? 200
  // High-importance rows stay in the candidate set even when they are old.
  const PROTECTED_IMPORTANCE = 0.8
  const fts = ftsMatchScores(store, query)
  const scoreText = (text: string, importance: number, at?: string, id?: string, halfLifeDays?: number) => {
    const lower = text.toLowerCase()
    let rel = 0
    for (const w of words) if (lower.includes(w)) rel += 1
    rel = rel / Math.max(1, words.size)
    // The FTS leg is what makes a space-less Chinese query work; take the better of the two.
    if (id && fts.has(id)) rel = Math.max(rel, fts.get(id)!)
    const ageDays = at ? Math.max(0, (Date.now() - Date.parse(at)) / 86400000) : 30
    // One half-life for everything was wrong in both directions: a two-week-old episode about a
    // specific session is stale, while a fact about the candidate ("prefers backend") is not —
    // and a reflection should outlive an episode but not a fact. Decay per kind, not globally.
    const halfLife = halfLifeDays ?? 45
    const recency = Math.exp(-ageDays / halfLife)
    return 0.55 * rel + 0.25 * importance + 0.2 * recency
  }
  if (opts.includeCore !== false) {
    for (const b of coreBlocks(store)) {
      hits.push({ kind: 'core', id: b.id, text: `${b.title}：${b.body}`, score: 0.75, source: 'core memory' })
    }
  }
  // Read-side conflict handling: two statements about the same subject may contradict each other,
  // and a write-time overwrite would lose the older one's detail. Both are returned (newest
  // first, tagged with the subject) so the reader decides with full context.
  const facts = store.db
    .prepare('SELECT * FROM facts WHERE valid_to IS NULL ORDER BY created_at DESC')
    .all() as any[]
  for (const f of facts) {
    const hit: MemoryHit = {
      kind: 'fact',
      id: f.id,
      text: f.text,
      score: scoreText(f.text, f.importance ?? f.confidence ?? 0.6, f.created_at, f.id, MEMORY_HALF_LIFE_DAYS.fact),
      source: f.source ?? 'fact',
      at: f.created_at,
    }
    if (f.subject) hit.subject = String(f.subject)
    hits.push(hit)
  }
  const episodes = store.db
    .prepare('SELECT * FROM episodes WHERE importance >= ? OR created_at >= ? ORDER BY created_at DESC LIMIT ?')
    .all(PROTECTED_IMPORTANCE, new Date(Date.now() - 365 * 86400_000).toISOString(), window) as any[]
  for (const e of episodes) {
    hits.push({ kind: 'episode', id: e.id, text: e.summary, score: scoreText(e.summary, e.importance ?? 0.5, e.created_at, e.id, MEMORY_HALF_LIFE_DAYS.episode), source: e.session_id ?? 'episode', at: e.created_at })
  }
  const reflections = store.db
    .prepare('SELECT * FROM reflections WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?')
    .all(new Date(Date.now() - 3 * 365 * 86400_000).toISOString(), window) as any[]
  for (const r of reflections) {
    // Earned weight: 0.45 for a fresh insight, +0.1 per successful use, capped at 0.95.
    const earned = Math.min(0.95, 0.45 + 0.1 * Number(r.hits ?? 0))
    const importance = Math.max(Number(r.importance ?? 0.45), earned)
    hits.push({ kind: 'reflection', id: r.id, text: r.text, score: scoreText(r.text, importance, r.created_at, r.id, MEMORY_HALF_LIFE_DAYS.reflection), source: r.session_id ?? 'reflection', at: r.created_at })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}

/**
 * Retrieval chunk ids (`K13579`) sometimes arrive as knowledgePointIds: the generator quotes the
 * citation ids it was given. Resolve them back to the heading they cite, so the learner model
 * stores a label a human recognises instead of an internal id.
 */
export function resolveKpLabel(store: ProfileStore, kpId: string): { name: string; theme?: string } | null {
  if (!/^K\d+$/.test(String(kpId ?? ''))) return null
  const chunk = store.db.prepare('SELECT heading, document_id FROM kb_chunks WHERE id = ?').get(kpId) as any
  if (!chunk) return null
  const title = String((store.db.prepare('SELECT title FROM kb_documents WHERE id = ?').get(chunk.document_id) as any)?.title ?? '').trim()
  // Chunk headings are stored as a "title › section" path; topics key on the section alone.
  // A heading without the separator is either the section (rare, untitled doc) or the title
  // itself (code imports), and only the former is a label.
  const path = String(chunk.heading ?? '').trim()
  let name = path.includes(' › ') ? path.slice(path.lastIndexOf(' › ') + 3).trim() : path && path !== title ? path : ''
  if (!name) {
    // "pool.js" reads better than "java-interview-3d/src/chapters/pool.js".
    const base = title.split('/').pop() ?? title
    name = base.replace(/\.[A-Za-z0-9]+$/, '') || title
  }
  if (!name) return null
  const topic = store.db
    .prepare('SELECT t.theme FROM kb_topic_sources s JOIN kb_topics t ON t.id = s.topic_id WHERE s.heading = ? LIMIT 1')
    .get(name) as any
  return { name, theme: topic?.theme ? String(topic.theme) : undefined }
}

export function updateLearnerModel(store: ProfileStore, sessionId: string, question: Question, score: QuestionScore) {
  const hits = score.keyPoints.filter((k) => k.verdict === 'hit').length
  const partials = score.keyPoints.filter((k) => k.verdict === 'partial').length
  const total = Math.max(1, score.keyPoints.length)
  const observed = Math.min(1, (hits + partials * 0.5) / total)
  const at = nowIso()
  for (const kpId of question.knowledgePointIds ?? []) {
    const row = store.db.prepare('SELECT * FROM learner_kp WHERE kp_id = ?').get(kpId) as any
    if (!row) {
      const label = resolveKpLabel(store, kpId)
      const name = label?.name ?? (kpId.includes('·') ? kpId.split('·').pop()!.trim() : kpId)
      const theme = label?.theme ?? (kpId.includes('·') ? kpId.split('·')[0].trim() : '其他')
      store.db
        .prepare('INSERT INTO learner_kp(kp_id,theme,name,importance,mastery,confidence,attempts,last_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(kpId, theme, name, 0.6, 0.5, 0.3, 0, at)
    }
    const current = store.db.prepare('SELECT * FROM learner_kp WHERE kp_id = ?').get(kpId) as any
    // Bayesian knowledge tracing inspired update: prior, observation, learning rate.
    const prior = current.mastery as number
    const learn = 0.12
    const slip = 0.1
    const guess = 0.2
    const pCorrect = prior * (1 - slip) + (1 - prior) * guess
    const posterior = (prior * (1 - slip) * (observed >= 0.5 ? 1 : 0) + prior * slip * (observed < 0.5 ? 1 : 0)) / Math.max(0.001, pCorrect * (observed >= 0.5 ? 1 : 0) + (1 - pCorrect) * (observed < 0.5 ? 1 : 0))
    const mastery = Math.max(0.05, Math.min(0.98, (Number.isFinite(posterior) ? posterior : prior) * (1 - learn) + observed * learn))
    const confidence = Math.min(0.95, (current.confidence ?? 0.3) + 0.08)
    store.db
      .prepare('UPDATE learner_kp SET mastery = ?, confidence = ?, attempts = attempts + 1, last_at = ? WHERE kp_id = ?')
      .run(mastery, confidence, at, kpId)
    store.db
      .prepare('INSERT OR REPLACE INTO kp_snapshots(session_id,kp_id,mastery,exams,created_at) VALUES (?,?,?,?,?)')
      .run(sessionId, kpId, mastery, (current.attempts ?? 0) + 1, at)
  }
}

export function consolidateSession(store: ProfileStore, sessionId: string, report: SessionReport, jdGaps: string[] = []) {
  const at = nowIso()
  const worst = [...report.questions].sort((a, b) => a.score - b.score)[0]
  if (worst) {
    // Rescoring the same session used to enqueue the same knowledge point again, so the
    // review list filled up with identical rows for one topic.
    const pending = store.db
      .prepare('SELECT id FROM review_queue WHERE kp_id = ? AND due_at > ?')
      .get(worst.topic, at) as any
    if (!pending) {
      store.db
        .prepare('INSERT INTO review_queue(id,session_id,kp_id,due_at,reason,stability,difficulty,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(shortId('rq'), sessionId, worst.topic, new Date(Date.now() + 86400000).toISOString(), `本场 ${worst.score} 分，安排复习`, 1.2, 6, at)
    }
    if (worst.topic) {
      const row = store.db.prepare('SELECT * FROM learner_kp WHERE name = ? OR kp_id LIKE ? LIMIT 1').get(worst.topic, `%${worst.topic}%`) as any
      if (row) {
        store.db
          .prepare('UPDATE learner_kp SET mastery = MAX(0.05, mastery - 0.03), last_at = ? WHERE kp_id = ?')
          .run(at, row.kp_id)
      }
    }
  }
  for (const gap of jdGaps.slice(0, 2)) {
    const kp = `JD · ${gap}`
    const existing = store.db.prepare('SELECT id FROM review_queue WHERE kp_id = ?').get(kp) as any
    if (!existing) {
      store.db
        .prepare('INSERT INTO review_queue(id,session_id,kp_id,due_at,reason,stability,difficulty,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(shortId('rq'), sessionId, kp, new Date(Date.now() + 2 * 86400000).toISOString(), `JD 缺口：${gap}`, 1, 5, at)
    }
  }
  return { ok: true }
}

export function completeReview(store: ProfileStore, id: string, rating: 'again' | 'hard' | 'good' | 'easy') {
  const row = store.db.prepare('SELECT * FROM review_queue WHERE id = ?').get(id) as any
  if (!row) return undefined
  const factors = { again: 0.3, hard: 1.2, good: 2.2, easy: 3.2 }
  const stability = Math.max(0.4, Number(row.stability ?? 1.2) * factors[rating])
  const difficulty = Math.min(10, Math.max(1, Number(row.difficulty ?? 6) + (rating === 'again' ? 0.6 : rating === 'hard' ? 0.2 : rating === 'easy' ? -0.4 : 0)))
  const days = rating === 'again' ? 0.2 : Math.max(1, Math.round(stability))
  const due = new Date(Date.now() + days * 86400_000).toISOString()
  store.db.prepare('UPDATE review_queue SET due_at = ?, stability = ?, difficulty = ? WHERE id = ?').run(due, stability, difficulty, id)
  store.db
    .prepare('INSERT INTO review_log(id,review_id,kp_id,rating,stability,difficulty,due_at,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(shortId('rl'), id, row.kp_id, rating, stability, difficulty, due, nowIso())

  // A completed review is a fresh observation about the same knowledge point. The UI
  // already told the user this updates mastery, so it has to actually happen.
  const kp = store.db.prepare('SELECT * FROM learner_kp WHERE kp_id = ?').get(row.kp_id) as any
  let mastery: number | null = null
  if (kp) {
    const observed = rating === 'again' ? 0.15 : rating === 'hard' ? 0.45 : rating === 'good' ? 0.8 : 0.95
    const learn = 0.12
    mastery = Math.max(0.05, Math.min(0.98, Number(kp.mastery ?? 0.5) * (1 - learn) + observed * learn))
    const confidence = Math.min(0.95, Number(kp.confidence ?? 0.3) + 0.05)
    store.db
      .prepare('UPDATE learner_kp SET mastery = ?, confidence = ?, attempts = attempts + 1, last_at = ? WHERE kp_id = ?')
      .run(mastery, confidence, nowIso(), row.kp_id)
  }
  return { id, kpId: row.kp_id, rating, stability, difficulty, dueAt: due, intervalDays: days, mastery }
}

export function snapshotLearner(store: ProfileStore, sessionId: string, at = nowIso()) {
  const rows = store.db.prepare('SELECT kp_id, mastery, attempts FROM learner_kp').all() as any[]
  const stmt = store.db.prepare(
    'INSERT OR REPLACE INTO kp_snapshots(session_id,kp_id,mastery,exams,created_at) VALUES (?,?,?,?,?)',
  )
  const tx = store.db.transaction(() => {
    for (const r of rows) stmt.run(sessionId, r.kp_id, r.mastery, r.attempts ?? 0, at)
  })
  tx()
  return rows.length
}

export function heatmap(store: ProfileStore) {
  const rows = store.db.prepare('SELECT * FROM learner_kp ORDER BY theme, importance DESC').all() as any[]
  const themes = new Map<string, any[]>()
  for (const r of rows) {
    if (!themes.has(r.theme)) themes.set(r.theme, [])
    themes.get(r.theme)!.push({
      id: r.kp_id,
      name: r.name,
      theme: r.theme,
      mastery: r.mastery,
      confidence: r.confidence,
      attempts: r.attempts,
      importance: r.importance,
      outside: Boolean(r.outside),
      lastAt: r.last_at,
    })
  }
  const all = rows.length
  const practised = rows.filter((r) => r.attempts > 0)
  const covered = practised.length
  const weighted = (list: any[], field: string) => {
    if (!list.length) return null
    const denom = list.reduce((a, b) => a + (b.importance ?? 0.6), 0)
    return denom ? list.reduce((a, b) => a + (b[field] ?? 0) * (b.importance ?? 0.6), 0) / denom : null
  }
  const mastery = weighted(practised, 'mastery')
  const snapshotSessions = store.db
    .prepare('SELECT session_id, MIN(created_at) AS at FROM kp_snapshots GROUP BY session_id ORDER BY at ASC')
    .all() as any[]
  const priorLit = new Set<string>()
  const snapshots = snapshotSessions.map((sess, idx) => {
    const pts = store.db
      .prepare(
        `SELECT s.kp_id, s.mastery, s.exams, k.theme, k.name, k.importance, k.outside
         FROM kp_snapshots s JOIN learner_kp k ON k.kp_id = s.kp_id WHERE s.session_id = ?`,
      )
      .all(sess.session_id) as any[]
    const lit = pts.filter((x) => (x.exams ?? 0) > 0)
    const totalW = pts.reduce((a, b) => a + (b.importance ?? 1), 0)
    const litW = lit.reduce((a, b) => a + (b.importance ?? 1), 0)
    const newLit = lit.filter((x) => !priorLit.has(x.kp_id)).length
    for (const x of lit) priorLit.add(x.kp_id)
    return {
      session: idx + 1,
      sessionId: sess.session_id,
      at: sess.at,
      metrics: {
        coverage: totalW ? litW / totalW : 0,
        mastery: litW ? lit.reduce((a, b) => a + (b.mastery ?? 0) * (b.importance ?? 1), 0) / litW : 0,
        breadth: new Set(lit.map((x) => x.theme)).size,
        newLit,
      },
      points: pts.map((x) => ({
        id: x.kp_id,
        theme: x.theme,
        name: x.name,
        mastery: x.mastery,
        exams: x.exams ?? 0,
        importance: x.importance ?? 3,
        outside: Boolean(x.outside),
      })),
    }
  })
  return {
    themes: [...themes.entries()].map(([name, points]) => ({ name, points })),
    metrics: {
      coverage: all ? covered / all : 0,
      // null means "not measured yet" — the UI can say so instead of printing 0 %.
      mastery,
      breadth: new Set(practised.map((r) => r.theme)).size,
      practised: covered,
      total: all,
      highConfidence: practised.filter((r) => Number(r.confidence ?? 0) >= 0.7).length,
    },
    snapshots,
  }
}
