import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ProfileStore } from '../store/profile-store'
import type { SourceRef } from '../kernel/types'
import { nowIso, profileDir, shortId } from '../config'
import { LocalOnnxEmbedder } from './local-embed'
import { AsyncOnnxEmbedder } from './async-embed'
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
let asyncEmbedder: AsyncOnnxEmbedder | null = null

/** Synchronous batch embed, when the ONNX embedder is active (the topic hierarchy uses it). */
export function embedBatch(texts: string[]): Float32Array[] {
  if (!syncEmbedder) return texts.map((t) => embed(t))
  try {
    return syncEmbedder.embed(texts)
  } catch {
    return texts.map((t) => embed(t))
  }
}

/**
 * Non-blocking batch embed for background work (reindex). Runs ONNX in a worker thread and
 * awaits its reply, so the event loop stays free. LocalOnnxEmbedder's `await session.run()`
 * still executes the graph on the main thread, and the Atomics bridge blocks it outright.
 */
export async function embedBatchAsync(texts: string[]): Promise<Float32Array[]> {
  if (!texts.length) return []
  if (asyncEmbedder) {
    try {
      const out = await asyncEmbedder.embed(texts)
      if (out[0]) localDims = out[0].length
      return out
    } catch {
      localFallbacks += 1
    }
  }
  return texts.map((t) => embed(t))
}
let localDims = 0
let localFallbacks = 0
/** Why the last `IFG_EMBED_CMD` invocation did not produce a vector. Empty when it worked. */
export let lastEmbedCommandError = ''

/** Point the KB at a local ONNX embedding model directory (bge-m3 compatible). */
export function activateLocalEmbedding(dir: string) {
  localEmbedder = dir ? new LocalOnnxEmbedder(dir) : null
  syncEmbedder?.close()
  syncEmbedder = dir ? new SyncOnnxEmbedder(dir) : null
  asyncEmbedder?.close()
  asyncEmbedder = dir ? new AsyncOnnxEmbedder(dir) : null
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
export function embeddingIdentity(): { kind: string; dims: number; detail: string; pooling?: string } {
  if (localEmbedder) {
    const info = localEmbedder.info() as any
    // `localDims` is only known after the first embed; the model file knows its own width.
    return {
      kind: 'onnx',
      dims: localDims || Number(info?.dimensions ?? 0) || 0,
      detail: info.modelFile,
      pooling: info?.pooling,
    }
  }
  if (process.env.IFG_EMBED_CMD) return { kind: 'command', dims: 0, detail: process.env.IFG_EMBED_CMD }
  return { kind: 'hashed', dims: 256, detail: 'hashed-256' }
}

/**
 * Fingerprint of the vectors actually stored in the index.
 *
 * Width alone is not enough: switching a model's pooling keeps the width and changes every
 * vector, and a dims-only check would happily call that index fresh.
 */
export function recordEmbeddingIndex(store: ProfileStore) {
  const id = embeddingIdentity()
  const fingerprint = JSON.stringify({ kind: id.kind, dims: indexEmbeddingDims(store), pooling: id.pooling ?? null })
  store.db
    .prepare("INSERT INTO settings(key,value) VALUES('embedding.index',?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(fingerprint)
}

export function indexedEmbeddingFingerprint(store: ProfileStore): { kind?: string; dims?: number; pooling?: string | null } | null {
  const row = store.db.prepare("SELECT value FROM settings WHERE key = 'embedding.index'").get() as any
  if (!row?.value) return null
  try {
    return JSON.parse(String(row.value))
  } catch {
    return null
  }
}

/** True when the active embedder would produce vectors the index does not contain. */
export function indexIsStale(store: ProfileStore): boolean {
  const indexed = indexedEmbeddingFingerprint(store)
  const current = embeddingIdentity()
  const dims = indexEmbeddingDims(store)
  if (!dims) return false
  if (current.dims && dims !== current.dims) return true
  if (!indexed) return false
  if (indexed.kind && current.kind && indexed.kind !== current.kind) return true
  if ((indexed.pooling ?? null) !== (current.pooling ?? null)) return true
  return false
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

/**
 * bge 系列推荐的检索指令前缀：**只加在查询侧**，文档侧保持原文。
 * 官方模型卡把它列为检索任务的必需输入，漏掉会稳定损失召回（实测见 scripts/kb-sweep.mjs）。
 */
const BGE_QUERY_PREFIX = '为这个句子生成表示以用于检索相关文章：'
// 实测：加了官方推荐前缀反而把改写题召回从 22% 打到 11%（这个量化导出可能没按指令微调过），
// 所以默认关闭，只保留开关供换模型时复测。
const queryPrefixOn = () => String(process.env.IFG_KB_QUERY_PREFIX ?? '0') !== '0'

/** 查询向量：与文档向量走同一个编码器，但按 bge 的约定加指令前缀。 */
export function embedQuery(text: string): Float32Array {
  const q = queryPrefixOn() && embeddingIdentity().kind !== 'hashed' ? `${BGE_QUERY_PREFIX}${text}` : text
  if (!syncEmbedder) return embed(q)
  try {
    const [vec] = syncEmbedder.embed([q])
    return vec
  } catch {
    return embed(q)
  }
}

export function embed(text: string, dims = 256): Float32Array {
  // An explicitly configured command is an override, and it wins over a registered ONNX model.
  // It used to be checked after the model, so a session that had activated a local embedder —
  // or one whose model file was missing and returned hashed vectors internally — silently
  // ignored IFG_EMBED_CMD. That is why three embedding tests failed only on CI.
  const command = process.env.IFG_EMBED_CMD
  if (command) {
    lastEmbedCommandError = ''
    try {
      const out = spawnSync('sh', ['-c', command], { input: text, encoding: 'utf8', timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })
      // A command that never reads stdin (it embeds a fixed vector, say) makes our write fail
      // with EPIPE once it exits. That is not a failure when the command succeeded and printed
      // output — the same race the TTS command hit on Linux, and it fails every run there.
      const epipe = (out.error as NodeJS.ErrnoException | undefined)?.code === 'EPIPE'
      const usable = out.status === 0 && Boolean(String(out.stdout ?? '').trim())
      if (out.error && !(epipe && usable)) {
        lastEmbedCommandError = `spawn ${String(out.error.message)}`
      } else if (out.status !== 0) {
        lastEmbedCommandError = `exited ${out.status}: ${String(out.stderr ?? '').slice(0, 120)}`
      }
      if ((!out.error || epipe) && out.status === 0) {
        const raw = String(out.stdout ?? '').trim()
        let values: number[] = []
        try {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed)) values = parsed.map(Number)
        } catch {
          values = raw.split(/[\s,]+/).filter(Boolean).map(Number)
        }
        const clean = values.filter((x) => Number.isFinite(x))
        if (clean.length < 8) lastEmbedCommandError = `parsed ${clean.length} values, need >= 8 (output: ${raw.slice(0, 80)})`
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
  // 参数来自在三个评测集上的网格搜索（scripts/kb-sweep.mjs）：
  //   k=60 + 0.01 精确匹配加成    → recall 81.3% / MRR 0.698
  //   k=20 + 无加成               → recall 82.8% / MRR 0.702
  // 加成之所以有害，是因为它的量级（0.01）与 RRF 的 top-1 贡献（0.6/60）相当，等于把词法腿
  // 直接抬成唯一排序依据；k=20 让头部名次更值钱，正是 RRF 想要的形状。
  const tune = (name: string, fallback: number) => Number(process.env[name] ?? fallback)
  const wFts = Math.max(0.5, Math.min(0.95, tune('IFG_KB_FTS_WEIGHT', 0.6)))
  const wVec = 1 - wFts
  const rrfK = Math.max(1, tune('IFG_KB_RRF_K', 20))
  const bonus = Math.max(0, tune('IFG_KB_MIX_BONUS', 0))
  byFts.forEach((x, i) => rrf.set(x.id, (rrf.get(x.id) ?? 0) + wFts / (rrfK + i)))
  byVec.forEach((x, i) => rrf.set(x.id, (rrf.get(x.id) ?? 0) + wVec / (rrfK + i)))
  // An exact term match is strong evidence; give it a thumb on the scale so a lexical hit
  // always outranks a merely-similar vector hit.
  for (const x of byFts) if (x.bm25 >= 0.5) rrf.set(x.id, (rrf.get(x.id) ?? 0) + bonus)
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


/**
 * 片段嵌入的文本：标题 + 正文。
 *
 * 分块只有几十个 token 时，摘要性的标题往往比正文更能表达主题。检索时「线上换数据库怎么不停机」
 * 这类改写问法与正文可能零字面重叠，但与「不停机迁移」的标题是对得上的。
 */
export function chunkEmbedText(heading: string, text: string): string {
  const h = String(heading ?? '').trim()
  const body = String(text ?? '').trim()
  if (!h) return body
  return `${h}\n${body}`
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
      .run(id, docId, input.collectionId, i, headingPath, sec.text, tokens(sec.text).length, Buffer.from(embed(chunkEmbedText(headingPath, sec.text)).buffer))
    store.db
      .prepare('INSERT INTO kb_fts(chunk_id,heading,text) VALUES (?,?,?)')
      .run(id, searchText(headingPath), searchText(sec.text))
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

/**
 * All embeddings in one contiguous buffer.
 *
 * Fourteen thousand separate Float32Arrays each carry their own object header and point at
 * scattered Buffer slices, so a scan chases pointers instead of streaming memory. Flattening
 * costs one copy on the first vector search and makes every later scan a linear walk.
 */
interface VectorMatrix {
  data: Float32Array
  dims: number
  /** Row index for each chunk, in the same order as `chunks`. */
  rows: Map<string, number>
}
// Search is a hot path (every agent kb.search call): loading every chunk's text and
// embedding from SQLite per query dominates once the KB grows. Cache the matrix per
// Profile and validate it against kb_meta.version, which triggers bump on ANY write.
// WeakMap so an unloaded Profile's cache is garbage-collected with its store.
const chunkCache = new WeakMap<ProfileStore, { version: number; chunks: CachedChunk[]; matrix?: VectorMatrix }>()

function kbVersion(store: ProfileStore): number {
  const row = store.db.prepare('SELECT version FROM kb_meta WHERE id = 1').get() as { version: number } | undefined
  return row?.version ?? 0
}

/** Stores whose kb_fts has already been checked/rebuilt in this process. */
const ftsChecked = new WeakSet<ProfileStore>()

/**
 * Rebuild kb_fts rows when the table is empty but chunks exist. Migration 8 changes the FTS
 * shape and leaves rows to be rebuilt here — the tokenizer lives in this module, so the
 * migration itself must not duplicate it. Costs one pass over kb_chunks, once.
 */
function ensureFtsShape(store: ProfileStore) {
  if (ftsChecked.has(store)) return
  ftsChecked.add(store)
  const ftsCount = Number((store.db.prepare('SELECT COUNT(*) AS n FROM kb_fts').get() as any)?.n ?? 0)
  const chunkCount = Number((store.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get() as any)?.n ?? 0)
  if (ftsCount > 0 || chunkCount === 0) return
  const insert = store.db.prepare('INSERT INTO kb_fts(chunk_id,heading,text) VALUES (?,?,?)')
  const rows = store.db.prepare('SELECT id, heading, text FROM kb_chunks').all() as any[]
  const tx = store.db.transaction(() => {
    for (const r of rows) insert.run(r.id, searchText(r.heading ?? ''), searchText(r.text))
  })
  tx()
  console.log(`[kb] rebuilt kb_fts for ${store.profileId}: ${rows.length} rows (schema upgrade)`)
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
  ensureFtsShape(store)
  const topK = opts.topK ?? 6
  const expanded = expandQuery(query)

  // Which legs run. The hashed-ngram fallback is a lexical signal in disguise: measured on
  // the golden sets (scripts/kb-golden.mjs), adding it to the FTS leg dropped heading-query
  // recall@5 from 81.4% to 52.5% while scoring 0 on paraphrase queries it was meant to solve.
  // A real embedder (onnx/command) earns the hybrid fusion; the hashed fallback does not.
  // `vectorOnly` is the eval harness asking for the raw vector leg, so it always runs.
  const identity = embeddingIdentity()
  // A stale index holds vectors from a different model: comparing them against fresh query
  // vectors is noise, so the vector leg stands down until the KB is reindexed.
  const vectorOn = opts.vectorOnly || (identity.kind !== 'hashed' && !indexIsStale(store))

  const pool = allChunks(store, opts.collectionIds)
  const byId = new Map(pool.map((c) => [c.id, c]))
  if (opts.vectorOnly) {
    const qVec = embedQuery(expanded)
    // Compact scan: score every row once, keep a bounded top list, hydrate only the winners.
    return topVectors(store, pool, qVec, topK).map((c) => ({ ...c, bm25: 0, vector: c.vector, score: c.vector }))
  }

  // Lexical leg: top-80 with the heading column weighted 10x the body.
  const qTokens = tokens(expanded)
  const ftsQuery = [...new Set(qTokens)].slice(0, 24).map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
  const fts = new Map<string, number>()
  if (ftsQuery) {
    try {
      const rows = store.db
        .prepare(
          // bm25 weights follow the declared column order (chunk_id, heading, text): a hit in
          // the heading counts 10x a body hit, so "find the section titled X" is not
          // out-ranked by a body that merely repeats one of X's tokens often.
          `SELECT chunk_id, bm25(kb_fts, 0.0, 10.0, 1.0) AS rank FROM kb_fts WHERE kb_fts MATCH ? ORDER BY rank LIMIT 80`,
        )
        .all(ftsQuery) as { chunk_id: string; rank: number }[]
      for (const r of rows) fts.set(r.chunk_id, Math.max(0, -r.rank))
    } catch {
      /* fallback below */
    }
  }

  // Lexical confidence: how much of the query actually appears in the best lexical hit.
  // Measured on the golden sets (scripts/kb-golden.mjs): heading queries cover 0.69–1.00 of
  // their tokens, paraphrase queries 0.23–0.69. The threshold sits just above the heading
  // floor, so an exact-title query never loses its lexical rank, while anything looser gets
  // the semantic rescue. A co-equal RRF fusion instead let the vector leg's noise destroy
  // exact-title precision (81.4% → 32.2%): the vector leg is a rescue signal, not a vote.
  let lexicalConfident = false
  if (fts.size > 0) {
    const best = byId.get([...fts.keys()][0])
    if (best) {
      const qSet = new Set(qTokens)
      const cSet = new Set(tokens(`${best.heading ?? ''} ${best.text ?? ''}`))
      let hit = 0
      for (const t of qSet) if (cSet.has(t)) hit += 1
      lexicalConfident = qSet.size > 0 && hit / qSet.size >= 0.7
    }
  }

  // Vector leg: only when a real embedder is active AND the lexical leg is not confident.
  const vecTop = vectorOn && !lexicalConfident ? topVectors(store, pool, embedQuery(expanded), 200) : []

  // Union of the two legs, hydrated: at most 80 + 200 candidates instead of the whole corpus.
  const candidates: CachedChunk[] = []
  const seenIds = new Set<string>()
  for (const id of fts.keys()) {
    const c = byId.get(id)
    if (c && !seenIds.has(id)) {
      seenIds.add(id)
      candidates.push(c)
    }
  }
  for (const c of vecTop) {
    if (!seenIds.has(c.id)) {
      seenIds.add(c.id)
      candidates.push(c)
    }
  }
  const bmNorm = (id: string) => {
    const bm = fts.get(id) ?? 0
    return bm > 0 ? Math.min(1, bm / (bm + 1)) : 0
  }
  // Map lookup instead of a linear find per candidate: 280 candidates × 200 vector hits is
  // 56k string comparisons for data that is already keyed by id.
  const vectorById = new Map(vecTop.map((v) => [v.id, v.vector]))
  const scored = candidates.map((c) => ({
    ...c,
    bm25: bmNorm(c.id),
    vector: vectorById.get(c.id) ?? 0,
    score: 0,
  }))
  const fused = fuseHybrid(scored, topK, (x) => x.documentId)
  if (fused.length > 1 && process.env.IFG_RERANK === '1') {
    const byId2 = new Map(fused.map((h) => [h.id, h]))
    const { candidates: reranked } = rerank(query, fused.map((h) => ({ id: h.id, text: h.text, score: h.score })))
    return reranked.map((c) => byId2.get(c.id)).filter(Boolean) as typeof fused
  }
  return fused
}

/**
 * Score every cached chunk against `qVec` and return the best `limit` without sorting the
 * whole corpus: a bounded buffer updated only when a row beats its current minimum.
 */
function matrixFor(store: ProfileStore, chunks: CachedChunk[]): VectorMatrix {
  const version = kbVersion(store)
  const cached = chunkCache.get(store)
  if (cached?.matrix && cached.version === version) return cached.matrix
  const dims = chunks[0]?.embedding.length ?? 0
  const data = new Float32Array(chunks.length * dims)
  const rows = new Map<string, number>()
  chunks.forEach((c, i) => {
    rows.set(c.id, i)
    // Copy row by row: chunk vectors can differ in length for a stale row, and writing past
    // the row boundary would silently corrupt a neighbour.
    const n = Math.min(dims, c.embedding.length)
    data.set(c.embedding.subarray(0, n), i * dims)
  })
  const matrix: VectorMatrix = { data, dims, rows }
  chunkCache.set(store, { version, chunks, matrix })
  return matrix
}

function topVectors(
  store: ProfileStore,
  pool: CachedChunk[],
  qVec: Float32Array,
  limit: number,
): (CachedChunk & { vector: number })[] {
  const matrix = matrixFor(store, allChunks(store))
  const { data, dims, rows } = matrix
  const buffer: { chunk: CachedChunk; vector: number }[] = []
  let worstIndex = -1
  let worst = 0
  /** Index of the smallest score in the buffer — replaced when a better row arrives. */
  const recomputeWorst = () => {
    worst = Infinity
    for (let i = 0; i < buffer.length; i += 1) {
      if (buffer[i].vector < worst) {
        worst = buffer[i].vector
        worstIndex = i
      }
    }
  }
  for (const c of pool) {
    const row = rows.get(c.id)
    if (row === undefined) continue
    // Hot loop over a contiguous row: dot product only, because stored vectors are normalised
    // (see `embed`), which makes the dot product the cosine.
    const base = row * dims
    let dot = 0
    for (let i = 0; i < dims; i += 1) dot += qVec[i] * data[base + i]
    const v = dot > 0 ? dot : 0
    if (buffer.length < limit) {
      buffer.push({ chunk: c, vector: v })
      // Recompute only when the buffer fills: the first `limit` rows are cheap to track.
      if (buffer.length === limit) recomputeWorst()
      continue
    }
    if (v <= worst) continue
    // Replace the current minimum in place. Sorting on every insert (the previous version)
    // made this O(n · limit log limit): 14k rows paying a 200-element sort each time.
    buffer[worstIndex] = { chunk: c, vector: v }
    recomputeWorst()
  }
  buffer.sort((a, b) => b.vector - a.vector)
  return buffer.map((b) => ({ ...b.chunk, vector: b.vector }))
}

/** Rebuild FTS and local embeddings for every private chunk in this Profile. */
export function reindexKb(store: ProfileStore) {
  const chunks = store.db.prepare('SELECT * FROM kb_chunks').all() as any[]
  const update = store.db.prepare('UPDATE kb_chunks SET embedding = ? WHERE id = ?')
  const insertFts = store.db.prepare('INSERT INTO kb_fts(chunk_id,heading,text) VALUES (?,?,?)')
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
      insertFts.run(c.id, searchText(c.heading ?? ''), searchText(c.text))
    }
  })
  tx()
  recordEmbeddingIndex(store)
  return { chunks: chunks.length, collections: new Set(chunks.map((c) => c.collection_id)).size }
}

/**
 * Background rebuild: embeds every chunk through the non-blocking ONNX runtime, then swaps
 * FTS + vectors in one short transaction. The long embedding phase leaves the event loop free
 * (SSE, live interviews and other requests keep working) and the old index stays searchable
 * until the final atomic swap. The synchronous reindexKb above is kept for the CLI and tests.
 */
export async function reindexKbAsync(
  store: ProfileStore,
  onProgress?: (done: number) => void,
): Promise<{ chunks: number; collections: number }> {
  const chunks = store.db.prepare('SELECT * FROM kb_chunks').all() as any[]
  const update = store.db.prepare('UPDATE kb_chunks SET embedding = ? WHERE id = ?')
  const insertFts = store.db.prepare('INSERT INTO kb_fts(chunk_id,heading,text) VALUES (?,?,?)')
  const vectors = new Map<string, Float32Array>()
  let done = 0
  if (asyncEmbedder) {
    try {
      const ordered = [...chunks].sort((a, b) => String(a.text).length - String(b.text).length)
      const batchSize = 32
      for (let i = 0; i < ordered.length; i += batchSize) {
        const slice = ordered.slice(i, i + batchSize)
        const out = await embedBatchAsync(slice.map((c) => `${c.heading ?? ''} ${c.text}`))
        slice.forEach((c, j) => out[j] && vectors.set(c.id, out[j]))
        done += slice.length
        onProgress?.(done)
      }
    } catch {
      localFallbacks += 1
      vectors.clear()
    }
  } else {
    for (const c of chunks) vectors.set(c.id, embed(`${c.heading ?? ''} ${c.text}`))
    done = chunks.length
    onProgress?.(done)
  }
  const tx = store.db.transaction(() => {
    store.db.prepare('DELETE FROM kb_fts').run()
    for (const c of chunks) {
      const vec = vectors.get(c.id) ?? embed(`${c.heading ?? ''} ${c.text}`)
      update.run(Buffer.from(vec.buffer), c.id)
      insertFts.run(c.id, searchText(c.heading ?? ''), searchText(c.text))
    }
  })
  tx()
  recordEmbeddingIndex(store)
  return { chunks: chunks.length, collections: new Set(chunks.map((c) => c.collection_id)).size }
}

/** Progress of an on-demand reindex, polled by the UI the same way model downloads are. */
export interface ReindexJob {
  status: 'running' | 'success' | 'failed'
  done: number
  total: number
  chunks?: number
  collections?: number
  error?: string
  startedAt: string
  finishedAt?: string
}

const reindexJobs = new Map<string, ReindexJob>()

/** Start (or join) the private-KB rebuild for this Profile; returns immediately. */
export function startReindexJob(store: ProfileStore): ReindexJob {
  const existing = reindexJobs.get(store.profileId)
  if (existing?.status === 'running') return existing
  const row = store.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get() as any
  const job: ReindexJob = { status: 'running', done: 0, total: Number(row?.n ?? 0), startedAt: nowIso() }
  reindexJobs.set(store.profileId, job)
  reindexKbAsync(store, (done) => {
    job.done = done
  })
    .then((out) => {
      job.status = 'success'
      job.done = job.total
      job.chunks = out.chunks
      job.collections = out.collections
      job.finishedAt = nowIso()
    })
    .catch((err) => {
      job.status = 'failed'
      job.error = String((err as Error)?.message ?? err).slice(0, 300)
      job.finishedAt = nowIso()
    })
  return job
}

export function reindexJobStatus(profileId: string): ReindexJob | null {
  return reindexJobs.get(profileId) ?? null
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
