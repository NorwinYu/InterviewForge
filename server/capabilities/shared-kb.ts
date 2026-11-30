import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DB } from '../db'
import { config, nowIso, shortId } from '../config'
import { lineDiff } from './diff'
import { cosine, embed, embedBatchAsync, expandQuery, fuseHybrid, matchesGlob, searchText, splitMarkdown, type KbHit, type ReindexJob } from './kb'

export type SharedPermission = 'use' | 'edit' | 'admin'

interface SharedCollection {
  id: string
  name: string
  description: string
  owner: string
  created_at: string
  permission: SharedPermission
  documents: number
  chunks: number
}

const SHARED_DOCS = [
  {
    collection: 'team-interview',
    path: 'team/distributed-consistency.md',
    title: '团队复盘 · 分布式一致性',
    content: `# 团队复盘：分布式一致性

## 本地消息表与事务消息
跨库双写优先使用本地消息表：业务写与消息记录在同一本地事务提交，投递器异步发送，失败重试并进入死信。事务消息适合已有消息中间件的场景，但必须处理半消息回查与幂等消费。

## Saga 与补偿
Saga 把长事务拆成一组本地事务，每一步提供补偿动作。补偿必须幂等，并且要区分可补偿与不可补偿步骤；对账任务负责发现悬挂事务，人工兜底处理无法自动收敛的差异。

## 幂等与去重
服务端以业务唯一键 + 状态机实现幂等，消费端维护去重表并设置合理 TTL。重试预算、退避与熔断要按业务影响分级。`,
  },
  {
    collection: 'team-interview',
    path: 'team/redis-cluster.md',
    title: '团队题库 · Redis 集群',
    content: `# Redis 集群与持久化

## AOF 重写
AOF 重写由 fork 子进程完成，主线程把增量写命令放入重写缓冲区，子进程结束后合并。fork 依赖写时复制，实例内存越大，页表复制和 COW 带来的停顿越明显；重写缓冲区溢出会导致重写失败并重试。

## 集群与分片
Redis Cluster 使用 16384 个槽位，客户端按 MOVED/ASK 重定向。跨槽命令需要用 hash tag 或拆分；扩容时迁移槽位期间要处理 ASK 与多键命令限制。

## 缓存治理
缓存穿透用布隆过滤器或空值缓存；雪崩用随机过期与限流；热点 key 用本地缓存、读副本与请求合并。`,
  },
]

export class SharedKbService {
  constructor(readonly db: DB) {
    this.seed()
  }

  private seed() {
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM shared_collections').get() as any).n
    if (count) return
    const at = nowIso()
    this.db
      .prepare('INSERT INTO shared_collections(id,name,description,owner,created_at) VALUES (?,?,?,?,?)')
      .run('team-interview', '团队共享题库', '由团队维护的分布式一致性与 Redis 面试资料，成员可检索使用。', 'lin', at)
    this.db.prepare('INSERT INTO shared_acl(collection_id,profile_id,permission,created_at) VALUES (?,?,?,?)').run('team-interview', 'lin', 'admin', at)
    this.db.prepare('INSERT INTO shared_acl(collection_id,profile_id,permission,created_at) VALUES (?,?,?,?)').run('team-interview', 'chen', 'use', at)
    for (const doc of SHARED_DOCS) this.import('lin', { collectionId: doc.collection, path: doc.path, title: doc.title, content: doc.content })
  }



  private reindexScope(actor: string, collectionId?: string): string[] {
    if (collectionId && this.permission(actor, collectionId) !== 'admin')
      throw Object.assign(new Error('admin permission required'), { status: 403 })
    const allowed = collectionId ? [collectionId] : this.listFor(actor).filter((c) => c.permission === 'admin').map((c) => c.id)
    if (!allowed.length) throw Object.assign(new Error('no shared collections to reindex'), { status: 403 })
    return allowed
  }

  reindex(actor: string, collectionId?: string) {
    const allowed = this.reindexScope(actor, collectionId)
    const placeholders = allowed.map(() => '?').join(',')
    const chunks = this.db.prepare(`SELECT * FROM shared_chunks WHERE collection_id IN (${placeholders})`).all(...allowed) as any[]
    const update = this.db.prepare('UPDATE shared_chunks SET embedding = ? WHERE id = ?')
    const insertFts = this.db.prepare('INSERT INTO shared_fts(chunk_id,heading,text) VALUES (?,?,?)')
    const tx = this.db.transaction(() => {
      for (const c of chunks) {
        this.db.prepare('DELETE FROM shared_fts WHERE chunk_id = ?').run(c.id)
        update.run(Buffer.from(embed(`${c.heading ?? ''} ${c.text}`).buffer), c.id)
        insertFts.run(c.id, searchText(c.heading ?? ''), searchText(c.text))
      }
    })
    tx()
    this.audit(actor, 'reindex', collectionId ?? 'all', `${chunks.length} chunks`, 'FTS + embeddings rebuilt')
    return { chunks: chunks.length, collections: allowed }
  }

  /** Background rebuild via the non-blocking ONNX runtime; old index stays searchable until the swap. */
  async reindexAsync(actor: string, collectionId?: string, onProgress?: (done: number) => void) {
    const allowed = this.reindexScope(actor, collectionId)
    const placeholders = allowed.map(() => '?').join(',')
    const chunks = this.db.prepare(`SELECT * FROM shared_chunks WHERE collection_id IN (${placeholders})`).all(...allowed) as any[]
    const update = this.db.prepare('UPDATE shared_chunks SET embedding = ? WHERE id = ?')
    const insertFts = this.db.prepare('INSERT INTO shared_fts(chunk_id,heading,text) VALUES (?,?,?)')
    const vectors = new Map<string, Float32Array>()
    const ordered = [...chunks].sort((a, b) => String(a.text).length - String(b.text).length)
    const batchSize = 32
    let done = 0
    for (let i = 0; i < ordered.length; i += batchSize) {
      const slice = ordered.slice(i, i + batchSize)
      const out = await embedBatchAsync(slice.map((c) => `${c.heading ?? ''} ${c.text}`))
      slice.forEach((c, j) => out[j] && vectors.set(c.id, out[j]))
      done += slice.length
      onProgress?.(done)
    }
    const tx = this.db.transaction(() => {
      for (const c of chunks) {
        this.db.prepare('DELETE FROM shared_fts WHERE chunk_id = ?').run(c.id)
        const vec = vectors.get(c.id) ?? embed(`${c.heading ?? ''} ${c.text}`)
        update.run(Buffer.from(vec.buffer), c.id)
        insertFts.run(c.id, searchText(c.heading ?? ''), searchText(c.text))
      }
    })
    tx()
    this.audit(actor, 'reindex', collectionId ?? 'all', `${chunks.length} chunks`, 'FTS + embeddings rebuilt (background)')
    return { chunks: chunks.length, collections: allowed }
  }

  private reindexJob: ReindexJob | null = null

  /** Start (or join) the shared-KB rebuild; permission is checked synchronously, work runs in background. */
  startReindex(actor: string, collectionId?: string): ReindexJob {
    const allowed = this.reindexScope(actor, collectionId)
    if (this.reindexJob?.status === 'running') return this.reindexJob
    const placeholders = allowed.map(() => '?').join(',')
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM shared_chunks WHERE collection_id IN (${placeholders})`).get(...allowed) as any
    const job: ReindexJob = { status: 'running', done: 0, total: Number(row?.n ?? 0), startedAt: nowIso() }
    this.reindexJob = job
    this.reindexAsync(actor, collectionId, (done) => {
      job.done = done
    })
      .then((out) => {
        job.status = 'success'
        job.done = job.total
        job.chunks = out.chunks
        job.collections = out.collections.length
        job.finishedAt = nowIso()
      })
      .catch((err) => {
        job.status = 'failed'
        job.error = String((err as Error)?.message ?? err).slice(0, 300)
        job.finishedAt = nowIso()
      })
    return job
  }

  reindexStatus(): ReindexJob | null {
    return this.reindexJob
  }


  syncInbox(actor: string, collectionId = 'team-interview', excludes: string[] = []) {
    if (this.permission(actor, collectionId) !== 'admin') throw Object.assign(new Error('admin permission required'), { status: 403 })
    const dir = path.join(config.dataDir, 'shared-inbox')
    fs.mkdirSync(dir, { recursive: true })
    const files: string[] = []
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name)
        if (ent.isDirectory()) walk(full)
        else if (/\.(md|markdown|txt)$/i.test(ent.name)) {
          const rel = path.relative(dir, full).split(path.sep).join('/')
          if (excludes.some((pattern) => matchesGlob(rel, pattern) || matchesGlob(full, pattern))) continue
          files.push(full)
        }
      }
    }
    walk(dir)
    let imported = 0
    let skipped = 0
    const changed: string[] = []
    for (const full of files) {
      const rel = path.relative(dir, full).replace(/\\/g, '/')
      const logPath = `shared-inbox/${rel}`
      const content = fs.readFileSync(full, 'utf8')
      if (!content.trim()) continue
      const hash = crypto.createHash('sha256').update(content).digest('hex')
      const existing = this.db.prepare('SELECT hash FROM shared_documents WHERE collection_id = ? AND path = ?').get(collectionId, logPath) as any
      if (existing?.hash === hash) {
        skipped += 1
        continue
      }
      const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.basename(rel, path.extname(rel))
      this.import(actor, { collectionId, path: logPath, title, content })
      imported += 1
      changed.push(logPath)
    }
    this.audit(actor, 'sync', collectionId, `${files.length} scanned`, `imported ${imported}, skipped ${skipped}`)
    return { scanned: files.length, imported, skipped, changed }
  }

  aclFor(collectionId: string) {
    return this.db
      .prepare('SELECT profile_id, permission, created_at FROM shared_acl WHERE collection_id = ? ORDER BY created_at ASC')
      .all(collectionId) as any[]
  }

  setPermission(actor: string, collectionId: string, target: string, permission: SharedPermission) {
    const actorPermission = this.permission(actor, collectionId)
    if (actorPermission !== 'admin') throw Object.assign(new Error('admin permission required'), { status: 403 })
    const collection = this.db.prepare('SELECT owner FROM shared_collections WHERE id = ?').get(collectionId) as any
    if (!collection) throw Object.assign(new Error('shared collection not found'), { status: 404 })
    if (target === collection.owner && permission !== 'admin') {
      throw Object.assign(new Error('owner must retain admin permission'), { status: 400 })
    }
    this.db
      .prepare(
        `INSERT INTO shared_acl(collection_id,profile_id,permission,created_at) VALUES (?,?,?,?)
         ON CONFLICT(collection_id,profile_id) DO UPDATE SET permission = excluded.permission`,
      )
      .run(collectionId, target, permission, nowIso())
    this.audit(actor, 'acl.update', collectionId, target, permission)
    return this.aclFor(collectionId)
  }

  /** Transfer ownership to another Profile; the caller must be the current owner or an admin. */
  transferOwnership(actor: string, collectionId: string, target: string) {
    const collection = this.db.prepare('SELECT owner FROM shared_collections WHERE id = ?').get(collectionId) as any
    if (!collection) throw Object.assign(new Error('shared collection not found'), { status: 404 })
    if (actor !== collection.owner && this.permission(actor, collectionId) !== 'admin') {
      throw Object.assign(new Error('only the owner or an admin can transfer ownership'), { status: 403 })
    }
    if (target === collection.owner) throw Object.assign(new Error('target already owns the collection'), { status: 400 })
    this.db.prepare('UPDATE shared_collections SET owner = ? WHERE id = ?').run(target, collectionId)
    this.db
      .prepare(
        `INSERT INTO shared_acl(collection_id,profile_id,permission,created_at) VALUES (?,?,?,?)
         ON CONFLICT(collection_id,profile_id) DO UPDATE SET permission = 'admin'`,
      )
      .run(collectionId, target, 'admin', nowIso())
    if (collection.owner !== target) {
      this.db
        .prepare(
          `INSERT INTO shared_acl(collection_id,profile_id,permission,created_at) VALUES (?,?,?,?)
           ON CONFLICT(collection_id,profile_id) DO UPDATE SET permission = 'admin'`,
        )
        .run(collectionId, collection.owner, 'admin', nowIso())
    }
    this.audit(actor, 'acl.transfer', collectionId, target, `from ${collection.owner}`)
    return { owner: target, acl: this.aclFor(collectionId) }
  }

  removePermission(actor: string, collectionId: string, target: string) {
    if (this.permission(actor, collectionId) !== 'admin') throw Object.assign(new Error('admin permission required'), { status: 403 })
    const collection = this.db.prepare('SELECT owner FROM shared_collections WHERE id = ?').get(collectionId) as any
    if (!collection) throw Object.assign(new Error('shared collection not found'), { status: 404 })
    if (target === collection.owner) throw Object.assign(new Error('cannot remove the collection owner'), { status: 400 })
    this.db.prepare('DELETE FROM shared_acl WHERE collection_id = ? AND profile_id = ?').run(collectionId, target)
    this.audit(actor, 'acl.remove', collectionId, target, 'removed')
    return this.aclFor(collectionId)
  }

  private audit(actor: string, action: string, collectionId: string, target: string, detail: string) {
    this.db
      .prepare('INSERT INTO shared_audit(id,at,actor,action,collection_id,target,detail) VALUES (?,?,?,?,?,?,?)')
      .run(shortId('saudit'), nowIso(), actor, action, collectionId, target, detail)
  }

  listAudit(profileId: string, collectionId?: string, limit = 100) {
    const visible = this.listFor(profileId).map((c) => c.id)
    if (!visible.length) return []
    const placeholders = visible.map(() => '?').join(',')
    if (collectionId) {
      if (!visible.includes(collectionId)) return []
      return this.db
        .prepare('SELECT * FROM shared_audit WHERE collection_id = ? ORDER BY at DESC LIMIT ?')
        .all(collectionId, limit) as any[]
    }
    return this.db
      .prepare(`SELECT * FROM shared_audit WHERE collection_id IN (${placeholders}) ORDER BY at DESC LIMIT ?`)
      .all(...visible, limit) as any[]
  }

  listFor(profileId: string): SharedCollection[] {
    const rows = this.db
      .prepare(
        `SELECT c.*, a.permission,
           (SELECT COUNT(*) FROM shared_documents d WHERE d.collection_id = c.id) AS documents,
           (SELECT COUNT(*) FROM shared_chunks ch WHERE ch.collection_id = c.id) AS chunks,
           (SELECT MAX(imported_at) FROM shared_documents d WHERE d.collection_id = c.id) AS updated_at
         FROM shared_collections c JOIN shared_acl a ON a.collection_id = c.id
         WHERE a.profile_id = ? ORDER BY c.created_at ASC`,
      )
      .all(profileId) as any[]
    return rows
  }

  permission(profileId: string, collectionId: string): SharedPermission | null {
    const row = this.db
      .prepare('SELECT permission FROM shared_acl WHERE collection_id = ? AND profile_id = ?')
      .get(collectionId, profileId) as any
    return (row?.permission as SharedPermission) ?? null
  }

  documentsFor(profileId: string) {
    return this.db
      .prepare(
        `SELECT d.*, c.name AS collection_name, a.permission,
           (SELECT COUNT(*) FROM shared_chunks ch WHERE ch.document_id = d.id) AS chunks,
           (SELECT COALESCE(SUM(LENGTH(ch.text)),0) FROM shared_chunks ch WHERE ch.document_id = d.id) AS bytes
         FROM shared_documents d
         JOIN shared_collections c ON c.id = d.collection_id
         JOIN shared_acl a ON a.collection_id = c.id AND a.profile_id = ?
         ORDER BY d.imported_at DESC`,
      )
      .all(profileId) as any[]
  }

  listVersions(profileId: string, documentId: string) {
    const doc = this.db.prepare('SELECT * FROM shared_documents WHERE id = ?').get(documentId) as any
    if (doc) {
      if (!this.permission(profileId, doc.collection_id)) return null
      return this.db
        .prepare('SELECT id,document_id,collection_id,path,title,created_at FROM shared_doc_versions WHERE collection_id = ? AND path = ? ORDER BY created_at DESC LIMIT 50')
        .all(doc.collection_id, doc.path) as any[]
    }
    const sample = this.db.prepare('SELECT * FROM shared_doc_versions WHERE document_id = ? LIMIT 1').get(documentId) as any
    if (!sample) return null
    if (!this.permission(profileId, sample.collection_id)) return null
    return this.db.prepare('SELECT id,document_id,collection_id,path,title,created_at FROM shared_doc_versions WHERE document_id = ? ORDER BY created_at DESC LIMIT 50').all(documentId) as any[]
  }

  listCollectionVersions(profileId: string, collectionId: string) {
    if (!this.permission(profileId, collectionId)) return null
    return this.db
      .prepare('SELECT id,document_id,collection_id,path,title,created_at FROM shared_doc_versions WHERE collection_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(collectionId) as any[]
  }

  versionDiff(profileId: string, versionId: string) {
    const version = this.db.prepare('SELECT * FROM shared_doc_versions WHERE id = ?').get(versionId) as any
    if (!version) return null
    if (!this.permission(profileId, version.collection_id)) return null
    const current = this.db.prepare('SELECT * FROM shared_documents WHERE collection_id = ? AND path = ?').get(version.collection_id, version.path) as any
    const chunks = current ? (this.db.prepare('SELECT heading,text FROM shared_chunks WHERE document_id = ? ORDER BY ordinal ASC').all(current.id) as any[]) : []
    const currentContent = chunks.length ? chunks.map((c) => `## ${c.heading || '片段'}\n\n${c.text}`).join('\n\n') : ''
    const diff = lineDiff(version.content ?? '', currentContent)
    return {
      version: { id: version.id, title: version.title, path: version.path, created_at: version.created_at },
      current: current ? { id: current.id, title: current.title } : null,
      diff,
      added: diff.filter((d) => d.type === 'add').length,
      removed: diff.filter((d) => d.type === 'del').length,
    }
  }

  restoreVersion(actor: string, versionId: string) {
    const version = this.db.prepare('SELECT * FROM shared_doc_versions WHERE id = ?').get(versionId) as any
    if (!version) return null
    if (this.permission(actor, version.collection_id) === 'use') throw Object.assign(new Error('admin or edit required'), { status: 403 })
    this.import(actor, { collectionId: version.collection_id, path: version.path, title: version.title, content: version.content })
    this.audit(actor, 'restore', version.collection_id, version.title, `restored ${version.id}`)
    return this.db.prepare('SELECT * FROM shared_documents WHERE collection_id = ? AND path = ?').get(version.collection_id, version.path)
  }

  removeDocument(actor: string, id: string) {
    const doc = this.db.prepare('SELECT * FROM shared_documents WHERE id = ?').get(id) as any
    if (!doc) return undefined
    if (this.permission(actor, doc.collection_id) !== 'admin') throw Object.assign(new Error('admin permission required'), { status: 403 })
    this.archiveDocument(doc, actor)
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM shared_fts WHERE chunk_id IN (SELECT id FROM shared_chunks WHERE document_id = ?)').run(id)
      this.db.prepare('DELETE FROM shared_chunks WHERE document_id = ?').run(id)
      this.db.prepare('DELETE FROM shared_documents WHERE id = ?').run(id)
    })
    tx()
    this.audit(actor, 'delete', doc.collection_id, doc.title, 'document removed')
    return doc
  }

  search(profileId: string, query: string, opts: { topK?: number; collectionIds?: string[] } = {}): KbHit[] {
    const allowed = this.listFor(profileId)
      .filter((c) => !opts.collectionIds?.length || opts.collectionIds.includes(c.id))
      .map((c) => c.id)
    if (!allowed.length || !query.trim()) return []
    const placeholders = allowed.map(() => '?').join(',')
    const fts = new Map<string, number>()
    const expanded = expandQuery(query)
    const ftsQuery = [...new Set(searchText(expanded).split(' '))].slice(0, 24).map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
    if (ftsQuery) {
      try {
        const rows = this.db
          .prepare(
            `SELECT f.chunk_id, bm25(shared_fts) AS rank FROM shared_fts f
             JOIN shared_chunks c ON c.id = f.chunk_id
             WHERE shared_fts MATCH ? AND c.collection_id IN (${placeholders})
             ORDER BY rank LIMIT 80`,
          )
          .all(ftsQuery, ...allowed) as any[]
        for (const r of rows) fts.set(r.chunk_id, Math.max(0, -r.rank))
      } catch {
        /* fallback vector-only */
      }
    }
    const qVec = embed(expanded)
    const chunks = this.db
      .prepare(`SELECT * FROM shared_chunks WHERE collection_id IN (${placeholders})`)
      .all(...allowed) as any[]
    const scored = chunks.map((c) => {
      const vec = Math.max(0, cosine(qVec, new Float32Array(c.embedding.buffer, c.embedding.byteOffset, c.embedding.byteLength / 4)))
      const bm = fts.get(c.id) ?? 0
      const bmNorm = bm > 0 ? Math.min(1, bm / (bm + 1)) : 0
      return {
        id: c.id,
        documentId: c.document_id,
        collectionId: c.collection_id,
        path: c.heading || c.id,
        heading: c.heading,
        text: c.text,
        ordinal: c.ordinal,
        bm25: bmNorm,
        vector: vec,
        score: 0.55 * bmNorm + 0.45 * vec,
      } as KbHit
    })
    return fuseHybrid(scored, opts.topK ?? 6, (x) => x.documentId)
  }

  listDocumentChunks(profileId: string, documentId: string) {
    const doc = this.db.prepare('SELECT * FROM shared_documents WHERE id = ?').get(documentId) as any
    if (!doc) return null
    if (!this.permission(profileId, doc.collection_id)) return null
    return this.db
      .prepare('SELECT id,document_id,collection_id,ordinal,heading,text FROM shared_chunks WHERE document_id = ? ORDER BY ordinal ASC')
      .all(documentId) as any[]
  }

  getChunk(profileId: string, id: string): KbHit | null {
    const row = this.db
      .prepare(
        `SELECT c.* FROM shared_chunks c
         JOIN shared_acl a ON a.collection_id = c.collection_id AND a.profile_id = ?
         WHERE c.id = ?`,
      )
      .get(profileId, id) as any
    if (!row) return null
    return {
      id: row.id,
      documentId: row.document_id,
      collectionId: row.collection_id,
      path: row.heading || row.id,
      heading: row.heading,
      text: row.text,
      ordinal: row.ordinal,
      bm25: 1,
      vector: 1,
      score: 1,
    }
  }

  private archiveDocument(doc: any, actor: string) {
    const chunks = this.db.prepare('SELECT heading,text,ordinal FROM shared_chunks WHERE document_id = ? ORDER BY ordinal ASC').all(doc.id) as any[]
    if (!chunks.length) return
    const content = chunks.map((c) => `## ${c.heading || '片段'}\n\n${c.text}`).join('\n\n')
    this.db
      .prepare('INSERT INTO shared_doc_versions(id,document_id,collection_id,path,title,content,archived_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(shortId('sdv'), doc.id, doc.collection_id, doc.path, doc.title, content, actor, nowIso())
  }

  import(profileId: string, input: { collectionId: string; path: string; title: string; content: string }) {
    const permission = this.permission(profileId, input.collectionId)
    if (!permission) throw Object.assign(new Error('shared collection not found or not visible'), { status: 404 })
    if (permission === 'use') throw Object.assign(new Error('shared collection is read-only for this Profile'), { status: 403 })
    const sections = splitMarkdown(input.content)
    if (!sections.length) throw new Error('empty document')
    const docId = shortId('sdoc')
    const hash = crypto.createHash('sha256').update(input.content).digest('hex')
    const at = nowIso()
    const insertChunk = this.db.prepare('INSERT INTO shared_chunks(id,collection_id,document_id,ordinal,heading,text,embedding) VALUES (?,?,?,?,?,?,?)')
    const insertFts = this.db.prepare('INSERT INTO shared_fts(chunk_id,heading,text) VALUES (?,?,?)')
    const chunks: { id: string }[] = []
    const tx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM shared_documents WHERE collection_id = ? AND path = ?').get(input.collectionId, input.path) as any
      if (existing) {
        this.archiveDocument(existing, profileId)
        this.db.prepare('DELETE FROM shared_fts WHERE chunk_id IN (SELECT id FROM shared_chunks WHERE document_id = ?)').run(existing.id)
        this.db.prepare('DELETE FROM shared_chunks WHERE document_id = ?').run(existing.id)
        this.db.prepare('DELETE FROM shared_documents WHERE id = ?').run(existing.id)
      }
      this.db.prepare('INSERT INTO shared_documents(id,collection_id,path,title,hash,imported_at) VALUES (?,?,?,?,?,?)').run(docId, input.collectionId, input.path, input.title, hash, at)
      sections.forEach((section, index) => {
        const id = `S${crypto.randomBytes(5).toString('hex')}`
        insertChunk.run(id, input.collectionId, docId, index, section.heading, section.text, Buffer.from(embed(`${section.heading} ${section.text}`).buffer))
        insertFts.run(id, searchText(section.heading), searchText(section.text))
        chunks.push({ id })
      })
    })
    tx()
    this.audit(profileId, 'import', input.collectionId, input.path, `${input.title} · ${chunks.length} chunks`)
    return { documentId: docId, chunks, collectionId: input.collectionId, shared: true }
  }
}
