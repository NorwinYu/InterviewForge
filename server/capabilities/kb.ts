import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ProfileStore } from '../store/profile-store'
import type { SourceRef } from '../kernel/types'
import { nowIso, profileDir, shortId } from '../config'
import { LocalOnnxEmbedder } from './local-embed'
import { rerank } from './rerank'
import { SyncOnnxEmbedder } from './sync-embed'

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'is', 'are', 'for', 'with', 'on', '如何', '什么', '为什么'])

/** Tokenizer suitable for Chinese + English without native jieba. CJK is indexed as characters + bigrams. */
export function tokens(text: string): string[] {
  const out: string[] = []
  const normalized = text.toLowerCase().replace(/[\u3000-\u303f\uff00-\uffef]/g, ' ')
  for (const m of normalized.matchAll(/[a-z0-9_+#./-]{2,}|[\u4e00-\u9fff]+/g)) {
    const chunk = m[0]
    if (/^[a-z0-9]/.test(chunk)) {
      if (!STOP.has(chunk)) out.push(chunk)
      continue
    }
    for (const ch of chunk) out.push(ch)
    for (let i = 0; i < chunk.length - 1; i += 1) out.push(chunk.slice(i, i + 2))
  }
  return out
}

const SYNONYMS: Record<string, string[]> = {
  aof: ['appendonly', 'rewrite', '重写', '持久化'],
  mvcc: ['多版本', '事务', '快照'],
  redis: ['缓存', 'cache'],
  kafka: ['消息队列', 'mq'],
  cap: ['一致性', '可用性', '分区'],
  线程池: ['threadpool', 'executor'],
  三次握手: ['tcp', 'syn'],
  垃圾回收: ['gc', 'collector'],
  索引: ['index', 'b+树'],
  隔离级别: ['isolation', '事务'],
}

/** Deterministic bilingual query expansion used by private KB search. */
export function expandQuery(text: string): string {
  if (process.env.IFG_QUERY_EXPANSION === '0') return text
  const lower = text.toLowerCase()
  const extras: string[] = []
  for (const [key, values] of Object.entries(SYNONYMS)) {
    if (lower.includes(key)) extras.push(...values)
  }
  return extras.length ? `${text} ${[...new Set(extras)].join(' ')}` : text
}

export function searchText(text: string): string {
  return tokens(text).join(' ')
}

let localEmbedder: LocalOnnxEmbedder | null = null
let syncEmbedder: SyncOnnxEmbedder | null = null
let localDims = 0
let localFallbacks = 0

/** Point the KB at a local ONNX embedding model directory (bge-m3 compatible). */
export function activateLocalEmbedding(dir: string) {
  localEmbedder = dir ? new LocalOnnxEmbedder(dir) : null
  syncEmbedder?.close()
  syncEmbedder = dir ? new SyncOnnxEmbedder(dir) : null
  return localEmbedder?.info() ?? null
}

export function localEmbeddingInfo() {
  return localEmbedder?.info() ?? null
}

export function localEmbeddingDims() {
  return localDims
}

export function localEmbeddingFallbacks() {
  return localFallbacks
}

/** Identity of the vectors currently produced, used to detect stale indexes. */
export function embeddingIdentity(): { kind: string; dims: number; detail: string } {
  if (localEmbedder) {
    const info = localEmbedder.info() as any
    // `localDims` is only known after the first embed; the model file knows its own width.
    return { kind: 'onnx', dims: localDims || Number(info?.dimensions ?? 0) || 0, detail: info.modelFile }
  }
  if (process.env.IFG_EMBED_CMD) return { kind: 'command', dims: 0, detail: process.env.IFG_EMBED_CMD }
  return { kind: 'hashed', dims: 256, detail: 'hashed-256' }
}

/** Dimensions recorded in the index (0 when the KB is empty). */
export function indexEmbeddingDims(store: ProfileStore): number {
  const row = store.db.prepare('SELECT embedding FROM kb_chunks WHERE embedding IS NOT NULL LIMIT 1').get() as any
  if (!row?.embedding) return 0
  return Math.floor(Buffer.from(row.embedding).length / 4)
}

/** Synchronous hook used by pipelines that already loaded embeddings; returns null when no local model is configured. */
export function embedWithLocalModel(texts: string[]): Promise<Float32Array[]> | null {
  if (!localEmbedder) return null
  return localEmbedder.embed(texts).then((out) => {
    if (out[0]) localDims = out[0].length
    return out
  })
}

export function embed(text: string, dims = 256): Float32Array {
  if (syncEmbedder) {
    try {
      const [vec] = syncEmbedder.embed([text])
      if (vec?.length) {
        localDims = vec.length
        return vec
      }
    } catch {
      localFallbacks += 1
      /* fall through to command/hash */
    }
  }
  const command = process.env.IFG_EMBED_CMD
  if (command) {
    try {
      const out = spawnSync('sh', ['-c', command], { input: text, encoding: 'utf8', timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })
      if (!out.error && out.status === 0) {
        const raw = String(out.stdout ?? '').trim()
        let values: number[] = []
        try {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed)) values = parsed.map(Number)
        } catch {
          values = raw.split(/[\s,]+/).filter(Boolean).map(Number)
        }
        const clean = values.filter((x) => Number.isFinite(x))
        if (clean.length >= 8) {
          const vec = new Float32Array(clean.length)
          let norm = 0
          for (let i = 0; i < clean.length; i += 1) {
            vec[i] = clean[i]
            norm += clean[i] * clean[i]
          }
          norm = Math.sqrt(norm) || 1
          for (let i = 0; i < vec.length; i += 1) vec[i] /= norm
          return vec
        }
      }
    } catch {
      /* fall through to hashing */
    }
  }
  const vec = new Float32Array(dims)
  const toks = tokens(text)
  for (const tok of toks) {
    let h = 2166136261
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    const idx = Math.abs(h) % dims
    const sign = h & 1 ? 1 : -1
    vec[idx] += sign
  }
  let norm = 0
  for (const v of vec) norm += v * v
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < dims; i += 1) vec[i] /= norm
  return vec
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i += 1) dot += a[i] * b[i]
  return dot
}

export interface KbChunk {
  id: string
  documentId: string
  collectionId: string
  path: string
  heading: string
  text: string
  ordinal: number
}

export function fuseHybrid<T extends { id: string; bm25: number; vector: number; score: number }>(
  items: T[],
  topK: number,
  docOf: (item: T) => string,
): T[] {
  // Only real lexical matches may enter the FTS ranking. Ranking every chunk (including the
  // thousands with bm25 = 0) gave arbitrary chunks an "FTS rank" that could beat an exact
  // keyword hit — importing a document and searching its unique token did not find it.
  const byFts = items.filter((x) => x.bm25 > 0).sort((a, b) => b.bm25 - a.bm25)
  const byVec = [...items].sort((a, b) => b.vector - a.vector)
  const rrf = new Map<string, number>()
  byFts.forEach((x, i) => rrf.set(x.id, (rrf.get(x.id) ?? 0) + 0.6 / (60 + i)))
  byVec.forEach((x, i) => rrf.set(x.id, (rrf.get(x.id) ?? 0) + 0.4 / (60 + i)))
  // An exact term match is strong evidence; give it a thumb on the scale so a lexical hit
  // always outranks a merely-similar vector hit.
  for (const x of byFts) if (x.bm25 >= 0.5) rrf.set(x.id, (rrf.get(x.id) ?? 0) + 0.01)
  const seen = new Map<string, number>()
  return items
    .map((x) => ({ ...x, score: rrf.get(x.id) ?? 0 }))
    .sort((a, b) => b.score - a.score)
    .map((x) => {
      const doc = docOf(x)
      const count = seen.get(doc) ?? 0
      seen.set(doc, count + 1)
      return { ...x, score: x.score * Math.pow(0.88, count) }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((x, _i, arr) => ({ ...x, score: arr[0].score > 0 ? x.score / arr[0].score : 0 }))
}

export interface KbHit extends KbChunk {
  score: number
  bm25: number
  vector: number
}

export function splitMarkdown(content: string): { heading: string; text: string }[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const sections: { heading: string; text: string }[] = []
  let heading = ''
  let buf: string[] = []
  const flush = () => {
    const text = buf.join('\n').trim()
    if (text) sections.push({ heading, text })
    buf = []
  }
  for (const line of lines) {
    const m = /^(#{1,4})\s+(.*)$/.exec(line)
    if (m) {
      flush()
      heading = m[2].trim()
      continue
    }
    buf.push(line)
  }
  flush()
  if (!sections.length && content.trim()) sections.push({ heading: '', text: content.trim() })
  return sections
}

/**
 * Chunk ids must never be reused.
 *
 * Taking `MAX(rowid)+1` meant deleting the newest chunk freed its id, so a report that
 * cited `K16` would silently start pointing at whatever was imported next — the opposite
 * of traceable. The counter is persisted and only ever moves forward.
 */
function nextChunkId(store: ProfileStore) {
  const row = store.db.prepare("SELECT MAX(CAST(SUBSTR(id, 2) AS INTEGER)) AS m FROM kb_chunks WHERE id LIKE 'K%'").get() as any
  const stored = Number(
    (store.db.prepare("SELECT value FROM settings WHERE key = 'kb.chunkSeq'").get() as any)?.value ?? 0,
  )
  const next = Math.max(Number(row?.m ?? 0), Number.isFinite(stored) ? stored : 0) + 1
  store.db
    .prepare("INSERT INTO settings(key,value) VALUES('kb.chunkSeq',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(next))
  return `K${next}`
}

export function importDocument(
  store: ProfileStore,
  input: { collectionId: string; path: string; title: string; content: string },
): { documentId: string; chunks: KbChunk[] } {
  const docId = shortId('doc')
  // Ensure the collection row exists so the UI can list/filter it.
  store.db
    .prepare('INSERT OR IGNORE INTO kb_collections(id,name,description,shared,owner,created_at) VALUES (?,?,?,?,?,?)')
    .run(input.collectionId, input.collectionId, '外部导入', 0, store.profileId, nowIso())
  const hash = crypto.createHash('sha256').update(input.content).digest('hex')
  const existing = store.db
    .prepare('SELECT id FROM kb_documents WHERE collection_id = ? AND path = ?')
    .get(input.collectionId, input.path) as { id: string } | undefined
  if (existing) {
    const chunks = store.db.prepare('SELECT id FROM kb_chunks WHERE document_id = ?').all(existing.id) as { id: string }[]
    for (const c of chunks) {
      store.db.prepare('DELETE FROM kb_fts WHERE chunk_id = ?').run(c.id)
    }
    store.db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(existing.id)
    store.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(existing.id)
  }
  store.db
    .prepare('INSERT INTO kb_documents(id,collection_id,path,title,hash,imported_at) VALUES (?,?,?,?,?,?)')
    .run(docId, input.collectionId, input.path, input.title, hash, nowIso())
  const sections = splitMarkdown(input.content)
  const chunks: KbChunk[] = []
  sections.forEach((sec, i) => {
    const id = nextChunkId(store)
    const headingPath = [input.title, sec.heading].filter(Boolean).join(' › ')
    const chunk: KbChunk = {
      id,
      documentId: docId,
      collectionId: input.collectionId,
      path: headingPath,
      heading: sec.heading,
      text: sec.text,
      ordinal: i,
    }
    chunks.push(chunk)
    store.db
      .prepare('INSERT INTO kb_chunks(id,document_id,collection_id,ordinal,heading,text,tokens,embedding) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, docId, input.collectionId, i, headingPath, sec.text, tokens(sec.text).length, Buffer.from(embed(sec.text).buffer))
    store.db.prepare('INSERT INTO kb_fts(chunk_id,search_text) VALUES (?,?)').run(id, searchText(`${headingPath} ${sec.text}`))
  })
  store.enqueueLineage('', 'node', {
    id: docId,
    type: 'Document',
    label: input.title,
    meta: { path: input.path, hash, collection: input.collectionId, chunks: chunks.map((c) => c.id) },
  })
  return { documentId: docId, chunks }
}

export function listCollections(store: ProfileStore) {
  return store.db.prepare('SELECT * FROM kb_collections ORDER BY created_at ASC').all() as any[]
}

export function listDocuments(store: ProfileStore, collectionId?: string, limit?: number) {
  const cap = limit && limit > 0 ? ` LIMIT ${Math.floor(limit)}` : ''
  if (collectionId) return store.db.prepare(`SELECT * FROM kb_documents WHERE collection_id = ? ORDER BY imported_at DESC${cap}`).all(collectionId) as any[]
  return store.db.prepare(`SELECT * FROM kb_documents ORDER BY imported_at DESC${cap}`).all() as any[]
}

export function deleteDocument(store: ProfileStore, id: string) {
  const doc = store.db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(id) as any
  if (!doc) return undefined
  const tx = store.db.transaction(() => {
    store.db.prepare('DELETE FROM kb_fts WHERE chunk_id IN (SELECT id FROM kb_chunks WHERE document_id = ?)').run(id)
    store.db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(id)
    store.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(id)
  })
  tx()
  return doc
}

export function listDocumentChunks(store: ProfileStore, documentId: string) {
  return store.db
    .prepare('SELECT id,document_id,collection_id,ordinal,heading,text FROM kb_chunks WHERE document_id = ? ORDER BY ordinal ASC')
    .all(documentId) as any[]
}

export function getChunk(store: ProfileStore, id: string): KbChunk | undefined {
  const row = store.db
    .prepare(
      `SELECT c.*, d.path AS doc_path FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id WHERE c.id = ?`,
    )
    .get(id) as any
  if (!row) return undefined
  return {
    id: row.id,
    documentId: row.document_id,
    collectionId: row.collection_id,
    path: row.heading,
    heading: row.heading,
    text: row.text,
    ordinal: row.ordinal,
  }
}

type CachedChunk = KbChunk & { embedding: Float32Array }
// Search is a hot path (every agent kb.search call): loading every chunk's text and
// embedding from SQLite per query dominates once the KB grows. Cache the matrix per
// Profile and validate it against kb_meta.version, which triggers bump on ANY write.
// WeakMap so an unloaded Profile's cache is garbage-collected with its store.
const chunkCache = new WeakMap<ProfileStore, { version: number; chunks: CachedChunk[] }>()

function kbVersion(store: ProfileStore): number {
  const row = store.db.prepare('SELECT version FROM kb_meta WHERE id = 1').get() as { version: number } | undefined
  return row?.version ?? 0
}

function allChunks(store: ProfileStore, collectionIds?: string[]): CachedChunk[] {
  const version = kbVersion(store)
  let entry = chunkCache.get(store)
  if (!entry || entry.version !== version) {
    const rows = store.db.prepare('SELECT * FROM kb_chunks').all() as any[]
    const chunks: CachedChunk[] = rows.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      collectionId: r.collection_id,
      path: r.heading,
      heading: r.heading,
      text: r.text,
      ordinal: r.ordinal,
      embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4),
    }))
    entry = { version, chunks }
    chunkCache.set(store, entry)
  }
  if (!collectionIds?.length) return entry.chunks
  const allow = new Set(collectionIds)
  return entry.chunks.filter((c) => allow.has(c.collectionId))
}

export function searchKb(
  store: ProfileStore,
  query: string,
  opts: { topK?: number; collectionIds?: string[]; vectorOnly?: boolean } = {},
): KbHit[] {
  const topK = opts.topK ?? 6
  const expanded = expandQuery(query)
  if (opts.vectorOnly) {
    const qVec = embed(expanded)
    return allChunks(store, opts.collectionIds)
      .map((c) => {
        const v = Math.max(0, cosine(qVec, c.embedding))
        return { ...c, bm25: 0, vector: v, score: v }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, opts.topK ?? 6)
  }
  const qTokens = tokens(expanded)
  const ftsQuery = [...new Set(qTokens)].slice(0, 24).map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
  const fts = new Map<string, number>()
  if (ftsQuery) {
    try {
      const rows = store.db
        .prepare(
          `SELECT chunk_id, bm25(kb_fts) AS rank FROM kb_fts WHERE kb_fts MATCH ? ORDER BY rank LIMIT 80`,
        )
        .all(ftsQuery) as { chunk_id: string; rank: number }[]
      for (const r of rows) fts.set(r.chunk_id, Math.max(0, -r.rank))
    } catch {
      /* fallback below */
    }
  }
  const qVec = embed(expanded)
  const scored = allChunks(store, opts.collectionIds).map((c) => {
    const vec = Math.max(0, cosine(qVec, c.embedding))
    const bm = fts.get(c.id) ?? 0
    const bmNorm = bm > 0 ? Math.min(1, bm / (bm + 1)) : 0
    return { ...c, bm25: bmNorm, vector: vec, score: 0.55 * bmNorm + 0.45 * vec }
  })
  const fused = fuseHybrid(scored, topK, (x) => x.documentId)
  if (fused.length > 1 && process.env.IFG_RERANK === '1') {
    const byId = new Map(fused.map((h) => [h.id, h]))
    const { candidates } = rerank(query, fused.map((h) => ({ id: h.id, text: h.text, score: h.score })))
    return candidates.map((c) => byId.get(c.id)).filter(Boolean) as typeof fused
  }
  return fused
}


/** Rebuild FTS and local embeddings for every private chunk in this Profile. */
export function reindexKb(store: ProfileStore) {
  const chunks = store.db.prepare('SELECT * FROM kb_chunks').all() as any[]
  const update = store.db.prepare('UPDATE kb_chunks SET embedding = ? WHERE id = ?')
  const insertFts = store.db.prepare('INSERT INTO kb_fts(chunk_id,search_text) VALUES (?,?)')
  // Encode in batches: the ONNX worker accepts an array, which is ~10x faster than one call per chunk.
  const batchSize = syncEmbedder ? 32 : 1
  const vectors = new Map<string, Float32Array>()
  if (syncEmbedder) {
    try {
      // Sort by length so each batch pads to a similar width (less wasted compute).
      const ordered = [...chunks].sort((a, b) => String(a.text).length - String(b.text).length)
      for (let i = 0; i < ordered.length; i += batchSize) {
        const slice = ordered.slice(i, i + batchSize)
        const out = syncEmbedder.embed(slice.map((c) => `${c.heading ?? ''} ${c.text}`))
        slice.forEach((c, j) => out[j] && vectors.set(c.id, out[j]))
      }
      if (vectors.size) localDims = vectors.values().next().value!.length
    } catch {
      localFallbacks += 1
      vectors.clear()
    }
  }
  const tx = store.db.transaction(() => {
    store.db.prepare('DELETE FROM kb_fts').run()
    for (const c of chunks) {
      const vec = vectors.get(c.id) ?? embed(`${c.heading ?? ''} ${c.text}`)
      update.run(Buffer.from(vec.buffer), c.id)
      insertFts.run(c.id, searchText(`${c.heading ?? ''} ${c.text}`))
    }
  })
  tx()
  return { chunks: chunks.length, collections: new Set(chunks.map((c) => c.collection_id)).size }
}


/** Incrementally import Markdown/TXT files dropped into the Profile inbox directory. */
export function inboxDirFor(store: ProfileStore) {
  const row = store.db.prepare("SELECT value FROM settings WHERE key = 'inbox.path'").get() as any
  return row?.value || path.join(profileDir(store.profileId), 'inbox')
}

// Comma-separated glob patterns ignored by inbox sync (e.g. draft-*.md, .DS_Store).
export function inboxExcludes(store: ProfileStore) {
  const row = store.db.prepare("SELECT value FROM settings WHERE key = 'inbox.exclude'").get() as any
  return String(row?.value ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}

export function inboxIncludes(store: ProfileStore) {
  const row = store.db.prepare("SELECT value FROM settings WHERE key = 'inbox.include'").get() as any
  return String(row?.value ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}

export function matchesGlob(file: string, pattern: string) {
  const normalized = file.split(path.sep).join('/')
  // Collapse star runs and repeated `**/` first: `**/**/**/x` would otherwise compile to
  // nested overlapping `.*` groups and backtrack catastrophically on a non-matching path.
  const globToRegex = (glob: string) =>
    glob
      .slice(0, 256)
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*{2,}/g, '**')
      .replace(/(\*\*\/)+/g, '\u0001')
      .replace(/\*\*/g, '\u0002')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/\u0001/g, '(?:.*/)?')
      .replace(/\u0002/g, '.*')
  const regex = new RegExp(`^${globToRegex(pattern)}$`)
  if (pattern.includes('/')) return regex.test(normalized)
  return regex.test(normalized.split('/').pop() ?? normalized)
}


export function syncKbInbox(store: ProfileStore, collectionId = 'inbox', directory?: string) {
  const dir = directory || inboxDirFor(store)
  const excludes = inboxExcludes(store)
  const includes = inboxIncludes(store)
  fs.mkdirSync(dir, { recursive: true })
  store.db
    .prepare('INSERT OR IGNORE INTO kb_collections(id,name,description,shared,owner,created_at) VALUES (?,?,?,?,?,?)')
    .run(collectionId, '本地收件箱', '从 Profile inbox 目录增量导入的资料', 0, store.profileId, nowIso())
  const files: string[] = []
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (/\.(md|markdown|txt)$/i.test(ent.name)) {
        const rel = path.relative(dir, full).split(path.sep).join('/')
        if (excludes.some((pattern) => matchesGlob(rel, pattern) || matchesGlob(full, pattern))) continue
        if (includes.length && !includes.some((pattern) => matchesGlob(rel, pattern) || matchesGlob(full, pattern))) continue
        files.push(full)
      }
    }
  }
  walk(dir)
  let imported = 0
  let skipped = 0
  const changed: string[] = []
  for (const full of files) {
    const rel = path.relative(dir, full)
    const logPath = `inbox/${rel.replace(/\\/g, '/')}`
    const content = fs.readFileSync(full, 'utf8')
    if (!content.trim()) continue
    const hash = crypto.createHash('sha256').update(content).digest('hex')
    const existing = store.db.prepare('SELECT hash FROM kb_documents WHERE collection_id = ? AND path = ?').get(collectionId, logPath) as any
    if (existing?.hash === hash) {
      skipped += 1
      continue
    }
    const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.basename(rel, path.extname(rel))
    importDocument(store, { collectionId, path: logPath, title, content })
    imported += 1
    changed.push(logPath)
  }
  store.appendEvent({ sessionId: '', audience: 'debug', type: 'kb.sync', data: { collectionId, scanned: files.length, imported, skipped, changed } })
  return { scanned: files.length, imported, skipped, changed }
}

export function kbRef(hit: KbHit): SourceRef {
  return { id: hit.id, kind: 'kb', label: hit.path, detail: hit.text.slice(0, 160) }
}

export function stats(store: ProfileStore) {
  const docs = store.db.prepare('SELECT COUNT(*) AS n FROM kb_documents').get() as any
  const chunks = store.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get() as any
  return { documents: docs.n, chunks: chunks.n }
}
