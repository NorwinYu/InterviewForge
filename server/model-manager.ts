import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { SystemStore } from './store/system-store'
import { assertFetchableUrl } from './capabilities/web'
import { config, nowIso, shortId } from './config'

/** Resumable HTTP model downloader with persisted progress. */
export class ModelManager {
  private controllers = new Map<string, AbortController>()
  private paused = new Set<string>()
  private attempts = new Map<string, number>()
  readonly dir = path.join(config.dataDir, 'models')

  constructor(private system: SystemStore) {
    fs.mkdirSync(this.dir, { recursive: true })
    this.system.db.prepare("UPDATE models SET status = 'paused', error = 'host restart' WHERE status = 'downloading'").run()
  }

  /** Directory and file that can back a runtime (ONNX model / tokenizer). */
  runtimeDir(id: string) {
    const row = this.get(id)
    if (!row) return null
    return { dir: path.join(this.dir, id), file: path.join(this.dir, id, row.file_name || `${id}.bin`), capability: row.capability, name: row.name }
  }

  list() {
    return this.system.db.prepare('SELECT * FROM models ORDER BY created_at ASC').all() as any[]
  }

  get(id: string) {
    return this.system.db.prepare('SELECT * FROM models WHERE id = ?').get(id) as any
  }

  add(input: { name: string; capability: string; url: string; sha256?: string }) {
    const url = new URL(input.url)
    if (!['http:', 'https:'].includes(url.protocol)) throw Object.assign(new Error('model URL must be http(s)'), { status: 400 })
    const id = shortId('model')
    const fileName = path.basename(url.pathname) || `${id}.bin`
    this.system.db
      .prepare('INSERT INTO models(id,name,capability,source_url,file_name,status,sha256,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, input.name, input.capability, input.url, fileName, 'not_installed', input.sha256 ?? null, nowIso())
    return this.get(id)
  }

  remove(id: string) {
    // Resolve through the DB first: a raw id like '../../..' must never reach rmSync.
    const row = this.get(id)
    if (!row) throw Object.assign(new Error('model not found'), { status: 404 })
    this.controllers.get(id)?.abort()
    this.controllers.delete(id)
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true })
    this.system.db.prepare('DELETE FROM models WHERE id = ?').run(id)
  }

  pause(id: string) {
    const row = this.get(id)
    if (!row || row.status !== 'downloading') return row
    this.paused.add(id)
    this.controllers.get(id)?.abort()
    this.system.db.prepare("UPDATE models SET status = 'paused' WHERE id = ?").run(id)
    return this.get(id)
  }

  async download(id: string): Promise<any> {
    this.attempts.set(id, this.attempts.get(id) ?? 0)
    const row = this.get(id)
    if (!row) throw Object.assign(new Error('model not found'), { status: 404 })
    if (row.status === 'installed') return row
    this.paused.delete(id)
    const controller = new AbortController()
    this.controllers.set(id, controller)
    const dir = path.join(this.dir, id)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, row.file_name || `${id}.bin`)
    const existing = fs.existsSync(file) ? fs.statSync(file).size : 0
    this.system.db.prepare("UPDATE models SET status = 'downloading', error = NULL, downloaded_bytes = ? WHERE id = ?").run(existing, id)

    try {
      await assertFetchableUrl(row.source_url)
      const res = await fetch(row.source_url, {
        headers:
          existing > 0
            ? { Range: `bytes=${existing}-`, ...(row.etag ? { 'If-Range': row.etag } : {}) }
            : {},
        signal: controller.signal,
      })
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
      if (!res.body) throw new Error('empty response body')
      const length = Number(res.headers.get('content-length') ?? 0)
      const range = res.headers.get('content-range')
      // A server that ignores Range replies 200 and starts from byte 0. In that case the
      // total is just `length` — adding `existing` here made finished downloads read as ~60%.
      const resuming = existing > 0 && res.status === 206
      const total = range ? Number(range.split('/')[1]) : length ? (resuming ? existing + length : length) : row.size_bytes || 0
      if (total > 0) this.system.db.prepare('UPDATE models SET size_bytes = ? WHERE id = ?').run(total, id)
      // Remember a validator so a later resume can ask the server (via If-Range) whether
      // the partial bytes still belong to the same object version.
      const validator = res.headers.get('etag') ?? res.headers.get('last-modified')
      if (validator) this.system.db.prepare('UPDATE models SET etag = ? WHERE id = ?').run(validator, id)
      const out = fs.createWriteStream(file, { flags: resuming ? 'a' : 'w' })
      const reader = res.body.getReader()
      let written = resuming ? existing : 0
      let last = Date.now()
      let stalled = false
      let watchdog: NodeJS.Timeout | undefined
      const arm = () => {
        if (watchdog) clearTimeout(watchdog)
        watchdog = setTimeout(() => {
          stalled = true
          controller.abort()
        }, 45_000)
      }
      arm()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          written += value.byteLength
          arm()
          if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r))
          if (Date.now() - last > 250) {
            this.system.db.prepare('UPDATE models SET downloaded_bytes = ? WHERE id = ?').run(written, id)
            last = Date.now()
          }
        }
      } finally {
        if (watchdog) clearTimeout(watchdog)
        this.system.db.prepare('UPDATE models SET downloaded_bytes = ? WHERE id = ?').run(written, id)
      }
      if (stalled) throw new Error('download stalled (no data for 45s)')
      await new Promise<void>((resolve, reject) => {
        out.on('error', reject)
        out.end(() => resolve())
      })
      const extras = row.extra_files ? (JSON.parse(row.extra_files) as { url: string; name: string }[]) : []
      for (const extra of extras) {
        // extra.name comes from user/catalog input; keep it a plain file name inside dir.
        if (!extra.name || extra.name !== path.basename(extra.name) || extra.name === '.' || extra.name === '..') {
          throw new Error(`invalid extra file name: ${extra.name}`)
        }
        await assertFetchableUrl(extra.url)
        const dest = path.join(dir, extra.name)
        const res2 = await fetch(extra.url, { signal: controller.signal })
        if (!res2.ok || !res2.body) throw new Error(`extra file ${extra.name}: HTTP ${res2.status}`)
        const buf = Buffer.from(await res2.arrayBuffer())
        fs.writeFileSync(dest, buf)
      }
      if (row.sha256) {
        const digest = await new Promise<string>((resolve, reject) => {
          const h = crypto.createHash('sha256')
          fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject)
        })
        if (digest !== row.sha256) {
          // The bytes on disk are corrupt; resuming from them can never pass the hash.
          // Drop the file so the retry starts from byte 0.
          fs.rmSync(file, { force: true })
          this.system.db.prepare('UPDATE models SET downloaded_bytes = 0, etag = NULL WHERE id = ?').run(id)
          throw new Error('sha256 mismatch')
        }
      }
      this.system.db.prepare('UPDATE models SET downloaded_bytes = ?, size_bytes = ?, installed_at = ? WHERE id = ?').run(written, written, nowIso(), id)
      this.attempts.delete(id)
      this.system.db.prepare("UPDATE models SET status = 'installed', error = NULL WHERE id = ?").run(id)
      return this.get(id)
    } catch (err: any) {
      const paused = this.paused.has(id)
      const message = String(err?.message ?? err)
      // HuggingFace is often unreachable from mainland networks; retry once via the mirror.
      if (!paused && this.attempts.get(id)! < 3) {
        // Transient network failures: back off briefly and resume from the existing bytes.
        this.attempts.set(id, this.attempts.get(id)! + 1)
        await new Promise((r) => setTimeout(r, 800 * this.attempts.get(id)!))
        return this.download(id)
      }
      if (!paused && /huggingface\.co/.test(String(row.source_url)) && !/^mirror-retry$/.test(message)) {
        const mirrored = String(row.source_url).replace('huggingface.co', 'hf-mirror.com')
        const extras = row.extra_files ? String(row.extra_files).replaceAll('huggingface.co', 'hf-mirror.com') : null
        this.system.db
          .prepare('UPDATE models SET source_url = ?, extra_files = COALESCE(?, extra_files), error = ? WHERE id = ?')
          .run(mirrored, extras, 'mirror-retry', id)
        return this.download(id)
      }

      this.system.db
        .prepare('UPDATE models SET status = ?, error = ? WHERE id = ?')
        .run(paused ? 'paused' : 'failed', paused ? null : String(err?.message ?? err).slice(0, 300), id)
      if (!paused) throw err
      return this.get(id)
    } finally {
      this.controllers.delete(id)
    }
  }
}
