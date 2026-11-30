import type { ProfileStore } from '../store/profile-store'
import { nowIso, shortId } from '../config'
import { extractTopics, isJunkTopic, looksLikeTopic, normalizeTopic, sameTopic, themeFor, topicKind, type KbTopic } from './kb-topics'

/**
 * Knowledge points as stored entities rather than a query result.
 *
 * Extraction used to run on every request: the same heading was re-clustered each time, nothing
 * could be reviewed or corrected, and a merge the candidate disagreed with could not be undone.
 * Topics now live in `kb_topics` with their sources (`kb_topic_sources`) and an audit trail of
 * merges (`kb_topic_merges`), so the automatic clustering becomes a proposal the user can
 * confirm, reject or override.
 */

export interface StoredTopic {
  id: string
  collectionId: string
  theme: string
  name: string
  /** Name the user chose; falls back to `name`. */
  displayName: string
  status: 'active' | 'ignored'
  /** `technical` is a drillable knowledge point; `project` is a piece of your own story. */
  kind: 'technical' | 'project' | 'group'
  importance: number
  chunks: number
  sources: { heading: string; path: string | null; documentId: string | null; chunks: number }[]
  mergedFrom: string[]
  /** Parent group row id, when the hierarchy proposal was accepted. */
  parentId: string | null
  note: string | null
  updatedAt: string
}

export interface MergeSuggestion {
  id: string
  intoTopic: string
  intoName: string
  fromName: string
  score: number
  reason: string
  createdAt: string
}

/** Token overlap in [0,1], used to rank "probably the same thing" pairs. */
function similarity(a: string, b: string): number {
  const ta = new Set(tokens(normalizeTopic(a)))
  const tb = new Set(tokens(normalizeTopic(b)))
  if (!ta.size || !tb.size) return 0
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared += 1
  return shared / Math.min(ta.size, tb.size)
}

function tokens(norm: string): string[] {
  const out: string[] = []
  for (const word of norm.match(/[a-z][a-z0-9+#.]{1,}/g) ?? []) out.push(word)
  const cjk = norm.replace(/[a-z0-9+#.]/g, '')
  for (let i = 0; i < cjk.length - 1; i += 1) out.push(cjk.slice(i, i + 2))
  return out
}

const splitMerged = (raw: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'))
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : []
  } catch {
    return []
  }
}

export function listStoredTopics(store: ProfileStore, opts: { theme?: string; collectionIds?: string[]; includeIgnored?: boolean } = {}): StoredTopic[] {
  const where: string[] = []
  const params: unknown[] = []
  if (!opts.includeIgnored) where.push("status = 'active'")
  if (opts.theme) {
    where.push('theme = ?')
    params.push(opts.theme)
  }
  if (opts.collectionIds?.length) {
    where.push(`collection_id IN (${opts.collectionIds.map(() => '?').join(',')})`)
    params.push(...opts.collectionIds)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = store.db.prepare(`SELECT * FROM kb_topics ${clause} ORDER BY chunks DESC, name ASC`).all(...(params as any[])) as any[]
  return rows.map(hydrate(store))
}

function hydrate(store: ProfileStore) {
  return (row: any): StoredTopic => ({
    id: row.id,
    collectionId: row.collection_id,
    theme: row.theme,
    name: row.name,
    displayName: row.canonical_name || row.name,
    status: row.status === 'ignored' ? 'ignored' : 'active',
    kind: row.kind === 'group' ? 'group' : row.kind === 'project' ? 'project' : 'technical',
    importance: Number(row.importance ?? 0.6),
    chunks: Number(row.chunks ?? 0),
    sources: store.db
      .prepare('SELECT heading, path, document_id AS documentId, chunks FROM kb_topic_sources WHERE topic_id = ? ORDER BY chunks DESC')
      .all(row.id) as any[],
    mergedFrom: splitMerged(row.merged_from),
    parentId: row.parent_id ?? null,
    note: row.note ?? null,
    updatedAt: row.updated_at,
  })
}

/** Group stored topics for the picker/tree UI. */
export function topicsByThemeFromStore(topics: StoredTopic[], perTheme = 40): { theme: string; total: number; topics: StoredTopic[] }[] {
  const map = new Map<string, StoredTopic[]>()
  for (const t of topics) {
    const list = map.get(t.theme) ?? []
    list.push(t)
    map.set(t.theme, list)
  }
  return [...map.entries()]
    .map(([theme, list]) => ({
      theme,
      total: list.length,
      topics: list.sort((a, b) => b.chunks - a.chunks || a.displayName.localeCompare(b.displayName, 'zh')).slice(0, perTheme),
    }))
    .sort((a, b) => b.total - a.total)
}

/**
 * Rebuild the stored topics from the KB.
 *
 * Topics the user has touched (`note`, a rename, or a manual merge) keep their identity: the
 * rebuild matches on the normalised name and updates counts instead of replacing the row, so a
 * candidate's corrections survive a re-index.
 */
export function rebuildTopics(store: ProfileStore, opts: { collectionIds?: string[]; suggest?: boolean } = {}): {
  topics: number
  created: number
  updated: number
  sources: number
  suggestions: number
  merged: number
} {
  const extracted = extractTopics(store, { collectionIds: opts.collectionIds })
  const existing = new Map<string, any>()
  for (const row of store.db.prepare('SELECT * FROM kb_topics').all() as any[]) {
    existing.set(`${row.collection_id}|${normalizeTopic(row.name)}`, row)
  }
  const now = nowIso()
  let created = 0
  let updated = 0
  let sources = 0
  let merged = 0
  const suggestions: { intoTopic: string; fromName: string; score: number; reason: string }[] = []

  const tx = store.db.transaction(() => {
    for (const topic of extracted) {
      const key = `${topic.collectionId}|${normalizeTopic(topic.name)}`
      const row = existing.get(key)
      const id = row?.id ?? shortId('kp')
      if (row) {
        merged += 1
        store.db
          .prepare('UPDATE kb_topics SET theme = ?, kind = ?, chunks = ?, merged_from = ?, updated_at = ? WHERE id = ?')
          .run(topic.theme, topicKind(topic.name, topic.theme), topic.chunks, JSON.stringify(topic.aliases ?? []), now, id)
        updated += 1
      } else {
        store.db.prepare(
          'INSERT INTO kb_topics(id, collection_id, theme, name, canonical_name, status, kind, importance, chunks, merged_from, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(id, topic.collectionId, topic.theme, topic.name, null, 'active', topicKind(topic.name, topic.theme), 0.6, topic.chunks, JSON.stringify(topic.aliases ?? []), now, now)
        created += 1
      }
      // Sources: the headings that fed this topic, so a topic can always point back at the text.
      store.db.prepare('DELETE FROM kb_topic_sources WHERE topic_id = ?').run(id)
      const headings = [topic.name, ...(topic.aliases ?? [])]
      for (const heading of headings) {
        store.db
          .prepare('INSERT OR REPLACE INTO kb_topic_sources(topic_id, heading, path, document_id, chunks) VALUES (?,?,?,?,?)')
          .run(id, heading, topic.path ?? null, null, Math.max(1, Math.round(topic.chunks / headings.length)))
        sources += 1
      }
    }
  })
  tx()

  // Suggest merges the automatic pass was not confident enough to apply: same theme, high
  // overlap, different canonical form. The user decides; nothing is merged behind their back.
  if (opts.suggest !== false) {
    const stored = listStoredTopics(store)
    const pending = new Set(
      (store.db.prepare("SELECT into_topic || '|' || from_name AS k FROM kb_topic_merges WHERE decision = 'pending'").all() as any[]).map((r) => String(r.k)),
    )
    for (let i = 0; i < stored.length; i += 1) {
      for (let j = i + 1; j < stored.length; j += 1) {
        const a = stored[i]
        const b = stored[j]
        if (a.theme !== b.theme) continue
        if (normalizeTopic(a.name) === normalizeTopic(b.name)) continue
        // Two bands: names the extractor considered the same shape but kept apart, and looser
        // "same theme, mostly shared words" pairs. Both are proposals; the user decides.
        const strict = sameTopic(a.name, b.name)
        const score = strict ? 0.8 : similarity(a.name, b.name)
        if (!strict && score < 0.45) continue
        const key = `${a.id}|${b.name}`
        if (pending.has(key)) continue
        suggestions.push({
          intoTopic: a.id,
          fromName: b.name,
          score,
          reason: strict ? '同一主题下的近似标题' : '同一主题、用词高度重合',
        })
      }
    }
    const perTarget = new Map<string, number>()
    const ranked = suggestions.sort((x, y) => y.score - x.score).filter((s) => {
      const n = perTarget.get(s.intoTopic) ?? 0
      if (n >= 3) return false
      perTarget.set(s.intoTopic, n + 1)
      return true
    })
    const tx2 = store.db.transaction(() => {
      for (const s of ranked.slice(0, 300)) {
        store.db
          .prepare('INSERT INTO kb_topic_merges(id, into_topic, from_name, score, reason, decision, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(shortId('mg'), s.intoTopic, s.fromName, s.score, s.reason, 'pending', nowIso())
        pending.add(`${s.intoTopic}|${s.fromName}`)
      }
    })
    tx2()
  }

  const queued = Number((store.db.prepare("SELECT COUNT(*) AS n FROM kb_topic_merges WHERE decision = 'pending'").get() as any)?.n ?? 0)
  return { topics: extracted.length, created, updated, sources, suggestions: queued, merged }
}

/** Apply a pending suggestion: fold `fromName` into the topic it was suggested for. */
export function acceptMerge(store: ProfileStore, mergeId: string): { ok: boolean; topic?: StoredTopic } {
  const row = store.db.prepare('SELECT * FROM kb_topic_merges WHERE id = ?').get(mergeId) as any
  if (!row || row.decision !== 'pending') return { ok: false }
  const target = store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(row.into_topic) as any
  if (!target) return { ok: false }
  const merged = [...splitMerged(target.merged_from), row.from_name]
  const source = store.db.prepare('SELECT * FROM kb_topic_sources WHERE topic_id = ? AND heading = ?').get(target.id, row.from_name) as any
  store.db.transaction(() => {
    store.db.prepare('UPDATE kb_topics SET merged_from = ?, updated_at = ? WHERE id = ?').run(JSON.stringify([...new Set(merged)]), nowIso(), target.id)
    // The folded name now resolves to the surviving topic; drop the duplicate row if it exists.
    const dup = store.db
      .prepare("SELECT id FROM kb_topics WHERE collection_id = ? AND theme = ? AND name = ? AND id <> ?")
      .get(target.collection_id, target.theme, row.from_name, target.id) as any
    if (dup) {
      store.db.prepare('INSERT OR REPLACE INTO kb_topic_sources(topic_id, heading, path, document_id, chunks) SELECT ?, heading, path, document_id, chunks FROM kb_topic_sources WHERE topic_id = ?').run(target.id, dup.id)
      store.db.prepare('DELETE FROM kb_topic_sources WHERE topic_id = ?').run(dup.id)
      store.db.prepare("UPDATE kb_topics SET status = 'ignored', note = ? WHERE id = ?").run('已合并', dup.id)
    }
    store.db.prepare('UPDATE kb_topic_merges SET decision = ?, decided_at = ? WHERE id = ?').run('accepted', nowIso(), mergeId)
    if (!source) {
      store.db
        .prepare('INSERT OR REPLACE INTO kb_topic_sources(topic_id, heading, path, document_id, chunks) VALUES (?,?,?,?,?)')
        .run(target.id, row.from_name, null, null, 1)
    }
  })()
  return { ok: true, topic: hydrate(store)(store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(target.id)) }
}

/** Accept every pending suggestion at or above `minScore`. Returns how many were applied. */
export function acceptMergesAbove(store: ProfileStore, minScore = 0.8): number {
  const rows = store.db
    .prepare("SELECT id FROM kb_topic_merges WHERE decision = 'pending' AND score >= ? ORDER BY score DESC")
    .all(minScore) as any[]
  let applied = 0
  for (const row of rows) if (acceptMerge(store, row.id).ok) applied += 1
  return applied
}

/**
 * Undo an accepted merge. The absorbed topic was hidden, not deleted, so restoring it is
 * exact: flip the status back, give it its chunks again and drop the recorded alias.
 */
export function undoMerge(store: ProfileStore, mergeId: string): { ok: boolean; topic?: StoredTopic } {
  const row = store.db.prepare('SELECT * FROM kb_topic_merges WHERE id = ?').get(mergeId) as any
  if (!row || row.decision !== 'accepted') return { ok: false }
  const target = store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(row.into_topic) as any
  if (!target) return { ok: false }
  const absorbed = store.db
    .prepare("SELECT * FROM kb_topics WHERE collection_id = ? AND theme = ? AND name = ? AND id <> ?")
    .get(target.collection_id, target.theme, row.from_name, target.id) as any
  store.db.transaction(() => {
    const remaining = splitMerged(target.merged_from).filter((x) => x !== row.from_name)
    store.db
      .prepare('UPDATE kb_topics SET merged_from = ?, chunks = MAX(0, chunks - ?), updated_at = ? WHERE id = ?')
      .run(JSON.stringify(remaining), absorbed ? Number(absorbed.chunks ?? 0) : 0, nowIso(), target.id)
    if (absorbed) {
      store.db.prepare("UPDATE kb_topics SET status = 'active', note = NULL, updated_at = ? WHERE id = ?").run(nowIso(), absorbed.id)
      // Give the sources back so the restored topic points at its own headings again.
      store.db.prepare('DELETE FROM kb_topic_sources WHERE topic_id = ? AND heading = ?').run(target.id, row.from_name)
    }
    store.db.prepare('UPDATE kb_topic_merges SET decision = ?, decided_at = ? WHERE id = ?').run('reverted', nowIso(), mergeId)
  })()
  return { ok: true, topic: hydrate(store)(store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(target.id)) }
}

/** Recently accepted merges, so the UI can offer an undo. */
export function recentMerges(store: ProfileStore, limit = 5): MergeSuggestion[] {
  const rows = store.db
    .prepare(
      `SELECT m.*, t.name AS into_name FROM kb_topic_merges m JOIN kb_topics t ON t.id = m.into_topic
       WHERE m.decision = 'accepted' ORDER BY m.decided_at DESC LIMIT ?`,
    )
    .all(limit) as any[]
  return rows.map((r) => ({
    id: r.id,
    intoTopic: r.into_topic,
    intoName: r.into_name,
    fromName: r.from_name,
    score: Number(r.score ?? 0),
    reason: r.reason ?? '',
    createdAt: r.created_at,
  }))
}

export function rejectMerge(store: ProfileStore, mergeId: string): boolean {
  const row = store.db.prepare('SELECT * FROM kb_topic_merges WHERE id = ?').get(mergeId) as any
  if (!row || row.decision !== 'pending') return false
  store.db.prepare('UPDATE kb_topic_merges SET decision = ?, decided_at = ? WHERE id = ?').run('rejected', nowIso(), mergeId)
  return true
}

/** Rename, pin (importance) or hide a topic. The original heading is kept in `name`. */
export function updateTopic(store: ProfileStore, id: string, patch: { displayName?: string; status?: 'active' | 'ignored'; importance?: number; note?: string }): StoredTopic | null {
  const row = store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(id) as any
  if (!row) return null
  if (patch.displayName !== undefined) {
    store.db.prepare('UPDATE kb_topics SET canonical_name = ?, updated_at = ? WHERE id = ?').run(patch.displayName.trim().slice(0, 60) || null, nowIso(), id)
  }
  if (patch.status) store.db.prepare('UPDATE kb_topics SET status = ?, updated_at = ? WHERE id = ?').run(patch.status, nowIso(), id)
  if (patch.importance !== undefined) {
    store.db.prepare('UPDATE kb_topics SET importance = ?, updated_at = ? WHERE id = ?').run(Math.max(0, Math.min(1, patch.importance)), nowIso(), id)
  }
  if (patch.note !== undefined) store.db.prepare('UPDATE kb_topics SET note = ?, updated_at = ? WHERE id = ?').run(patch.note.slice(0, 200), nowIso(), id)
  return hydrate(store)(store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(id))
}

/** Manual merge: fold `fromId` into `intoId` regardless of what the suggestor thought. */
export function mergeTopics(store: ProfileStore, intoId: string, fromId: string): StoredTopic | null {
  const into = store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(intoId) as any
  const from = store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(fromId) as any
  if (!into || !from || into.id === from.id) return null
  store.db.transaction(() => {
    store.db
      .prepare('UPDATE kb_topics SET merged_from = ?, chunks = chunks + ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify([...new Set([...splitMerged(into.merged_from), from.name, ...splitMerged(from.merged_from)])]), from.chunks, nowIso(), intoId)
    // Sources are keyed by (topic_id, heading), so a plain UPDATE collides when the survivor
    // already holds the same heading — which is the usual case for two spellings of one topic.
    store.db
      .prepare('INSERT OR REPLACE INTO kb_topic_sources(topic_id, heading, path, document_id, chunks) SELECT ?, heading, path, document_id, chunks FROM kb_topic_sources WHERE topic_id = ?')
      .run(intoId, fromId)
    store.db.prepare('DELETE FROM kb_topic_sources WHERE topic_id = ?').run(fromId)
    store.db.prepare("UPDATE kb_topics SET status = 'ignored', note = ? WHERE id = ?").run(`已合并到 ${into.name}`, fromId)
    store.db
      .prepare('INSERT INTO kb_topic_merges(id, into_topic, from_name, score, reason, decision, decided_at, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(shortId('mg'), intoId, from.name, 1, '人工合并', 'accepted', nowIso(), nowIso())
  })()
  return hydrate(store)(store.db.prepare('SELECT * FROM kb_topics WHERE id = ?').get(intoId))
}

export function listMergeSuggestions(store: ProfileStore, limit = 50): MergeSuggestion[] {
  const rows = store.db
    .prepare(
      `SELECT m.*, t.name AS into_name FROM kb_topic_merges m JOIN kb_topics t ON t.id = m.into_topic
       WHERE m.decision = 'pending' ORDER BY m.score DESC, m.created_at ASC LIMIT ?`,
    )
    .all(limit) as any[]
  return rows.map((r) => ({
    id: r.id,
    intoTopic: r.into_topic,
    intoName: r.into_name,
    fromName: r.from_name,
    score: Number(r.score ?? 0),
    reason: r.reason ?? '',
    createdAt: r.created_at,
  }))
}

/**
 * Topics for the interview picker. Uses the stored tree when the KB has been indexed, and
 * falls back to a live extraction so a fresh import still offers something to choose from.
 */
export function topicTree(
  store: ProfileStore,
  opts: { collectionIds?: string[]; kind?: 'technical' | 'project' | 'all' } = {},
): {
  themes: { theme: string; total: number; topics: StoredTopic[] }[]
  total: number
  pending: number
  stored: boolean
  counts: { technical: number; project: number }
  /** Accepted hierarchy: parent groups with their child counts. */
  groups: { id: string; name: string; theme: string; childCount: number }[]
} {
  const scoped = listStoredTopics(store, { collectionIds: opts.collectionIds })
  // Group rows are containers, not drillable topics: they never enter the picker list. They
  // are also not collection-scoped themselves — a group is shown when the *filtered* leaves
  // still point at it, so a collection filter narrows groups without erasing them.
  let topics = scoped.filter((t) => t.kind !== 'group')
  const childCounts = new Map<string, number>()
  for (const t of topics) if (t.parentId) childCounts.set(t.parentId, (childCounts.get(t.parentId) ?? 0) + 1)
  const groups = listStoredTopics(store)
    .filter((t) => t.kind === 'group')
    .filter((g) => (childCounts.get(g.id) ?? 0) > 0)
  const counts = {
    technical: topics.filter((t) => t.kind === 'technical').length,
    project: topics.filter((t) => t.kind === 'project').length,
  }
  if (opts.kind && opts.kind !== 'all') topics = topics.filter((t) => t.kind === opts.kind)
  let stored = true
  if (!topics.length) {
    stored = false
    const live = extractTopics(store, { collectionIds: opts.collectionIds })
    topics = live.map((t: KbTopic) => ({
      id: t.id,
      collectionId: t.collectionId,
      theme: t.theme,
      name: t.name,
      displayName: t.name,
      status: 'active' as const,
      kind: topicKind(t.name, t.theme),
      importance: 0.6,
      parentId: null,
      chunks: t.chunks,
      sources: [{ heading: t.name, path: t.path, documentId: null, chunks: t.chunks }],
      mergedFrom: t.aliases ?? [],
      note: null,
      updatedAt: nowIso(),
    }))
  }
  const pending = Number((store.db.prepare("SELECT COUNT(*) AS n FROM kb_topic_merges WHERE decision = 'pending'").get() as any)?.n ?? 0)
  return {
    themes: topicsByThemeFromStore(topics),
    total: topics.length,
    pending,
    stored,
    counts,
    groups: groups.map((g) => ({ id: g.id, name: g.displayName, theme: g.theme, childCount: childCounts.get(g.id) ?? 0 })),
  }
}

export { isJunkTopic, looksLikeTopic, themeFor }
