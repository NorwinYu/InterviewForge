import fs from 'node:fs'
import { softError } from './log'
import path from 'node:path'
import type { Runtime } from './runtime'
import { cleanupRetention } from './retention'
import { inboxDirFor, inboxExcludes, syncKbInbox } from './capabilities/kb'
import { config, nowIso, shortId, envNum } from './config'

/** Periodic maintenance: daily retention + incremental inbox sync. */
export class JobScheduler {
  private timer?: NodeJS.Timeout
  private inboxTimer?: NodeJS.Timeout
  private startup?: NodeJS.Timeout
  private running = false
  private inboxRunning = false
  private watchers: fs.FSWatcher[] = []
  private watchTimer?: NodeJS.Timeout
  private watchedDirs: string[] = []
  readonly intervalMs: number
  readonly inboxIntervalMs: number

  constructor(
    private runtime: Runtime,
    intervalHours = envNum('IFG_JOB_INTERVAL_HOURS', 24),
    inboxMinutes = envNum('IFG_INBOX_INTERVAL_MINUTES', 5),
  ) {
    this.intervalMs = Math.max(1, intervalHours) * 3600_000
    this.inboxIntervalMs = Math.max(1, inboxMinutes) * 60_000
  }

  start() {
    if (process.env.IFG_JOBS === '0') return
    this.timer = setInterval(() => this.runNow().catch(() => {}), this.intervalMs)
    this.timer.unref?.()
    this.inboxTimer = setInterval(() => this.runInboxNow().catch(() => {}), this.inboxIntervalMs)
    this.inboxTimer.unref?.()
    // Give the host a moment to finish booting, then run one maintenance pass.
    this.startup = setTimeout(() => {
      this.runNow().catch(() => {})
      this.runInboxNow().catch(() => {})
    }, 30_000)
    this.startup.unref?.()
    this.startWatchers()
  }

  private startWatchers() {
    if (process.env.IFG_WATCH === '0') return
    const dirs = [
      ...this.runtime.system.profiles().map((p) => inboxDirFor(this.runtime.get(p.id).store)),
      path.join(config.dataDir, 'shared-inbox'),
    ]
    for (const dir of dirs) {
      try {
        fs.mkdirSync(dir, { recursive: true })
        const watcher = fs.watch(dir, { recursive: true }, () => this.scheduleInbox())
        watcher.on('error', () => {})
        this.watchers.push(watcher)
        this.watchedDirs.push(dir)
      } catch (err) {
        // Without a watcher the inbox silently stops syncing; it must show up in the log.
        softError('jobs.watchInbox', err)
      }
    }
  }

  refreshWatchers() {
    for (const w of this.watchers) w.close()
    this.watchers = []
    this.watchedDirs = []
    this.startWatchers()
    return this.watchedDirs
  }

  private scheduleInbox() {
    if (this.watchTimer) clearTimeout(this.watchTimer)
    this.watchTimer = setTimeout(() => {
      this.runInboxNow().catch(() => {})
    }, 1500)
    this.watchTimer.unref?.()
  }

  close() {
    if (this.timer) clearInterval(this.timer)
    if (this.inboxTimer) clearInterval(this.inboxTimer)
    if (this.startup) clearTimeout(this.startup)
    if (this.watchTimer) clearTimeout(this.watchTimer)
    for (const w of this.watchers) w.close()
    this.watchers = []
  }

  nextRun() {
    return new Date(Date.now() + this.intervalMs).toISOString()
  }

  inboxNextRun() {
    return new Date(Date.now() + this.inboxIntervalMs).toISOString()
  }

  status() {
    const last = this.runtime.systemDb.prepare('SELECT * FROM job_runs ORDER BY started_at DESC LIMIT 1').get() as any
    const inboxLast = this.runtime.systemDb.prepare("SELECT * FROM job_runs WHERE job = 'inbox.sync' ORDER BY started_at DESC LIMIT 1").get() as any
    return {
      running: this.running,
      last: last ?? null,
      nextRun: this.nextRun(),
      intervalHours: this.intervalMs / 3600_000,
      inboxRunning: this.inboxRunning,
      inboxLast: inboxLast ?? null,
      inboxNextRun: this.inboxNextRun(),
      inboxIntervalMinutes: this.inboxIntervalMs / 60_000,
      watchedDirs: this.watchedDirs,
    }
  }

  history(limit = 20) {
    return this.runtime.systemDb.prepare('SELECT * FROM job_runs ORDER BY started_at DESC LIMIT ?').all(limit) as any[]
  }

  private record(job: string, started: string) {
    const id = shortId('job')
    this.runtime.systemDb.prepare('INSERT INTO job_runs(id,job,started_at,status) VALUES (?,?,?,?)').run(id, job, started, 'running')
    return id
  }

  private finish(id: string, status: 'success' | 'failed', detail: unknown) {
    this.runtime.systemDb
      .prepare('UPDATE job_runs SET finished_at = ?, status = ?, detail = ? WHERE id = ?')
      .run(nowIso(), status, JSON.stringify(detail), id)
  }

  async runNow() {
    if (this.running) return { ok: false, message: 'job already running' }
    this.running = true
    const started = nowIso()
    const id = this.record('retention.daily', started)
    try {
      const results: Record<string, any> = {}
      for (const profile of this.runtime.system.profiles()) {
        // One broken profile (locked db, corrupt row) must not skip retention for the rest.
        try {
          const rt = this.runtime.get(profile.id)
          results[profile.id] = cleanupRetention(rt.store)
        } catch (err: any) {
          results[profile.id] = { error: String(err?.message ?? err).slice(0, 200) }
        }
      }
      this.finish(id, 'success', results)
      this.runtime.system.audit('system', 'job.retention', id, 'daily retention cleanup')
      return { ok: true, results }
    } catch (err: any) {
      this.finish(id, 'failed', String(err?.message ?? err).slice(0, 500))
      throw err
    } finally {
      this.running = false
    }
  }

  async runInboxNow() {
    if (this.inboxRunning) return { ok: false, message: 'inbox job already running' }
    this.inboxRunning = true
    const started = nowIso()
    const id = this.record('inbox.sync', started)
    try {
      const results: Record<string, any> = {}
      for (const profile of this.runtime.system.profiles()) {
        try {
          // Opening the profile is inside the try: one corrupt database must not abort
          // every other profile's inbox sync.
          const rt = this.runtime.get(profile.id)
          results[profile.id] = syncKbInbox(rt.store)
        } catch (err: any) {
          results[profile.id] = { error: String(err?.message ?? err).slice(0, 200) }
        }
      }
      const admin = this.runtime.system.profiles().find((p) => p.role === 'admin')
      if (admin) {
        try {
          results.shared = this.runtime.sharedKb.syncInbox(admin.id, 'team-interview', inboxExcludes(this.runtime.get(admin.id).store))
        } catch (err: any) {
          results.shared = { error: String(err?.message ?? err).slice(0, 200) }
        }
      }
      this.finish(id, 'success', results)
      this.runtime.system.audit('system', 'job.inbox', id, 'incremental inbox sync')
      return { ok: true, results }
    } catch (err: any) {
      this.finish(id, 'failed', String(err?.message ?? err).slice(0, 500))
      throw err
    } finally {
      this.inboxRunning = false
    }
  }
}
