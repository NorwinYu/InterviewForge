/**
 * Providers routes, extracted from the monolithic api.ts. Behaviour unchanged.
 */
import { adminProfile, profileOf, readJson, rt } from '../http'
import { budgetState } from '../capabilities/budget'
import { calibrateJudge } from '../capabilities/judge-calibration'
import { config, nowIso, shortId } from '../config'
import { json } from '../db'
import { cleanupRetention, getRetention, retentionStats, setRetention } from '../retention'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { z } from 'zod'
import type { Hono } from 'hono'
import { csvDocument } from '../csv'

/**
 * Provider configuration is machine-wide state: a member may rotate the key of a *private*
 * provider, but must never repoint a base URL, flip enablement or rewrite the global model
 * routes — that would let them send the admin's key to their own server.
 */
function requireAdmin(c: any): boolean {
  const p = profileOf(c)
  return rt.system.getProfile(p.store.profileId)?.role === 'admin'
}

function forbidden(c: any) {
  return c.json({ code: 'forbidden', message: '需要管理员权限', retryable: false }, 403)
}

export function registerProviders(app: Hono) {
/* ---------------- providers / settings / ports ---------------- */

app.get('/api/v1/providers', (c) => {
  // Never trust x-ifg-profile here: it is client-controlled, and a member could claim the
  // admin's id to see private providers. profileOf() binds to the verified token.
  const own = profileOf(c)
  const role = rt.system.getProfile(own.store.profileId)?.role
  const isAdmin = role === 'admin'
  return c.json({
    providers: rt.system.providers().map((p) => {
      const scope = p.scope ?? 'private'
      const blocked = !isAdmin && scope === 'private'
      const hasKey = !blocked && Boolean(rt.system.providerKey(p.id))
      return {
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        baseUrl: blocked ? null : p.base_url,
        keyMasked: blocked ? null : p.key_ref ? 'sk-••••••••' : null,
        capabilities: json(p.capabilities, []),
        default_model: p.default_model ?? null,
        scope,
        enabled: Boolean(p.enabled),
        hasKey,
        available: hasKey,
      }
    }),
    routes: rt.system.routes(),
  })
})

app.post('/api/v1/providers', async (c) => {
  const p = profileOf(c)
  const profile = rt.system.getProfile(p.store.profileId)
  if (profile?.role !== 'admin') return c.json({ code: 'forbidden', message: 'admin permission required', retryable: false }, 403)
  const input = await readJson(
    c,
    z.object({ name: z.string().min(1), protocol: z.string().min(1), baseUrl: z.string().optional(), key: z.string().optional(), capabilities: z.array(z.string()).optional(), scope: z.string().optional() }),
  )
  const provider = rt.system.createProvider(input)
  return c.json({ ok: true, provider })
})

app.put('/api/v1/providers/:id', async (c) => {
  const id = c.req.param('id')
  const provider = rt.system.getProvider(id)
  if (!provider) return c.json({ code: 'not_found', message: 'provider not found', retryable: false }, 404)
  const input = await readJson(c, z.object({ key: z.string().optional(), baseUrl: z.string().optional(), enabled: z.boolean().optional() }))
  const isAdmin = requireAdmin(c)
  if (!isAdmin && (input.baseUrl !== undefined || input.enabled !== undefined)) return forbidden(c)
  if (!isAdmin && provider.scope !== 'private') return forbidden(c)
  if (input.key) {
    rt.system.setProviderKey(id, input.key, profileOf(c).store.profileId)
    rt.gateway.invalidate(id)
  }
  if (input.baseUrl !== undefined || input.enabled !== undefined) {
    rt.gateway.invalidate(id)
    const current = rt.system.getProvider(id)!
    rt.system.db
      .prepare('UPDATE providers SET base_url = ?, enabled = ? WHERE id = ?')
      .run(input.baseUrl ?? current.base_url, input.enabled === undefined ? current.enabled : input.enabled ? 1 : 0, id)
  }
  return c.json({ ok: true })
})

app.get('/api/v1/providers/:id/key-history', (c) => {
  const p = profileOf(c)
  const profile = rt.system.getProfile(p.store.profileId)
  if (profile?.role !== 'admin') return c.json({ code: 'forbidden', message: 'admin permission required', retryable: false }, 403)
  return c.json({ history: rt.system.providerKeyHistory(c.req.param('id')) })
})

app.delete('/api/v1/providers/:id', (c) => {
  const p = profileOf(c)
  const profile = rt.system.getProfile(p.store.profileId)
  if (profile?.role !== 'admin') return c.json({ code: 'forbidden', message: 'admin permission required', retryable: false }, 403)
  rt.system.deleteProvider(c.req.param('id'))
  rt.gateway.invalidate(c.req.param('id'))
  return c.json({ ok: true })
})

app.post('/api/v1/providers/:id/probe', async (c) => {
  // A probe sends the stored key to the configured base URL, so only an admin may trigger it.
  if (!requireAdmin(c)) return forbidden(c)
  const out = await rt.gateway.probe(c.req.param('id'))
  return c.json(out)
})

app.put('/api/v1/capability-routes/:key', async (c) => {
  if (!requireAdmin(c)) return forbidden(c)
  const input = await readJson(c, z.object({ providerId: z.string(), engine: z.string(), model: z.string(), locality: z.string().optional() }))
  rt.system.setRoute(c.req.param('key'), input.providerId, input.engine, input.model, input.locality ?? 'cloud')
  return c.json({ ok: true, routes: rt.system.routes() })
})

app.post('/api/v1/eval/judge', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ labels: z.array(z.object({ sessionId: z.string(), questionId: z.string(), score: z.number(), note: z.string().optional() })).min(1).max(1000) }))
  return c.json({ calibration: calibrateJudge(p.store, input.labels) })
})

app.get('/api/v1/usage', (c) => {
  const p = profileOf(c)
  const since = c.req.query('since') ?? new Date(Date.now() - 30 * 86400000).toISOString()
  const rows = p.store.db
    .prepare('SELECT agent, engine, model, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cache_hit) AS cache_hit, SUM(cache_miss) AS cache_miss, SUM(cost) AS cost FROM usage WHERE at >= ? GROUP BY agent, engine, model ORDER BY calls DESC')
    .all(since)
  const byAgent = p.store.db
    .prepare('SELECT agent, COUNT(*) AS calls, SUM(input_tokens + output_tokens) AS tokens, SUM(cost) AS cost FROM usage WHERE at >= ? GROUP BY agent ORDER BY tokens DESC')
    .all(since)
  const byDay = p.store.db
    .prepare("SELECT substr(at,1,10) AS day, COUNT(*) AS calls, SUM(input_tokens + output_tokens) AS tokens, SUM(cost) AS cost FROM usage WHERE at >= ? GROUP BY day ORDER BY day ASC")
    .all(since)
  const bySession = p.store.db
    .prepare('SELECT session_id, COUNT(*) AS calls, SUM(input_tokens + output_tokens) AS tokens, SUM(cost) AS cost FROM usage WHERE at >= ? AND session_id IS NOT NULL GROUP BY session_id ORDER BY tokens DESC LIMIT 10')
    .all(since)
  const profileBudgetRow = (p.store.db.prepare("SELECT value FROM settings WHERE key = 'budget.usd'").get() as any)?.value
  const systemBudget = Number(rt.system.settings().costBudgetUsd ?? 5)
  const cache = p.store.db
    .prepare('SELECT COALESCE(SUM(cache_hit),0) AS hit, COALESCE(SUM(cache_miss),0) AS miss FROM usage WHERE at >= ?')
    .get(since) as any
  const cacheHit = Number(cache?.hit ?? 0)
  const cacheMiss = Number(cache?.miss ?? 0)
  const _budget = Math.max(0.01, Number(profileBudgetRow ?? systemBudget))
  const _totalCost = (p.store.db.prepare("SELECT COALESCE(SUM(cost),0) AS c FROM usage WHERE at >= ?").get(since) as any).c
  const lifetime = budgetState(p.store, rt.system)
  return c.json({
    summary: p.store.usageSummary(),
    since,
    budgetUsd: lifetime.limit,
    budgetUsedPct: lifetime.usedPct,
    budget: { limit: lifetime.limit, spent: lifetime.spent, remaining: lifetime.remaining, usedPct: lifetime.usedPct, exceeded: lifetime.exceeded, source: lifetime.source },
    cache: { hit: cacheHit, miss: cacheMiss, hitRate: cacheHit + cacheMiss ? cacheHit / (cacheHit + cacheMiss) : 0 },
    rows,
    byAgent,
    byDay,
    bySession,
    egress: p.store.db.prepare('SELECT * FROM egress ORDER BY at DESC LIMIT 100').all(),
  })
})

app.get('/api/v1/egress', (c) => {
  const p = profileOf(c)
  return c.json({ egress: p.store.db.prepare('SELECT * FROM egress ORDER BY at DESC LIMIT 200').all() })
})


app.get('/api/v1/settings/retention', (c) => {
  const p = profileOf(c)
  return c.json({ policy: getRetention(p.store), stats: retentionStats(p.store) })
})

app.put('/api/v1/settings/retention', async (c) => {
  const p = profileOf(c)
  const input = await readJson(
    c,
    z.object({
      payload: z.number().int().min(0).max(3650).nullable().optional(),
      debug: z.number().int().min(0).max(3650).nullable().optional(),
      snapshot: z.number().int().min(0).max(3650).nullable().optional(),
      web: z.number().int().min(0).max(3650).nullable().optional(),
      recording: z.number().int().min(0).max(3650).nullable().optional(),
      export: z.number().int().min(0).max(3650).nullable().optional(),
    }),
  )
  const policy = setRetention(p.store, input)
  return c.json({ ok: true, policy, stats: retentionStats(p.store) })
})

app.post('/api/v1/admin/retention/run', (c) => {
  // Retention deletes data across the Profile; keep it admin-only like the other jobs.
  const p = adminProfile(c)
  const out = cleanupRetention(p.store)
  return c.json({ ok: true, ...out, stats: retentionStats(p.store) })
})

app.get('/api/v1/admin/jobs', (c) => {
  adminProfile(c)
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20)))
  const job = c.req.query('job')
  const history = rt.jobs.history(limit).filter((j: any) => !job || j.job === job)
  return c.json({ ...rt.jobs.status(), history })
})

app.post('/api/v1/admin/jobs/:id/retry', async (c) => {
  adminProfile(c)
  const row = rt.systemDb.prepare('SELECT * FROM job_runs WHERE id = ?').get(c.req.param('id')) as any
  if (!row) return c.json({ code: 'not_found', message: 'job run not found', retryable: false }, 404)
  if (row.job === 'retention.daily') {
    const out = await rt.jobs.runNow()
    return c.json({ ok: true, job: row.job, out, status: rt.jobs.status() })
  }
  if (row.job === 'inbox.sync') {
    const out = await rt.jobs.runInboxNow()
    return c.json({ ok: true, job: row.job, out, status: rt.jobs.status() })
  }
  if (row.job === 'audit.export') {
    let detail: any = {}
    try {
      detail = JSON.parse(row.detail ?? '{}')
    } catch {
      detail = {}
    }
    const dir = path.join(config.dataDir, 'exports')
    fs.mkdirSync(dir, { recursive: true })
    const audit = rt.system.audits(100_000, 0, {})
    const name = `audit-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`
    const csv = csvDocument(['at', 'actor', 'action', 'target', 'detail'], (audit.rows as any[]).map((r) => [r.at, r.actor, r.action, r.target, r.detail]))
    fs.writeFileSync(path.join(dir, name), csv)
    return c.json({ ok: true, job: row.job, file: name, rows: audit.rows.length, previous: detail })
  }
  return c.json({ code: 'bad_request', message: `cannot retry job ${row.job}`, retryable: false }, 400)
})

app.post('/api/v1/admin/jobs/inbox', async (c) => {
  adminProfile(c)
  const out = await rt.jobs.runInboxNow()
  return c.json({ ...out, ok: true, status: rt.jobs.status() })
})

app.post('/api/v1/admin/jobs/run', async (c) => {
  adminProfile(c)
  const out = await rt.jobs.runNow()
  return c.json({ ...out, ok: true, status: rt.jobs.status() })
})

app.post('/api/v1/admin/audit/export-job', async (c) => {
  adminProfile(c)
  const input = await readJson(c, z.object({ q: z.string().optional(), from: z.string().optional(), to: z.string().optional() }).optional())
  const id = shortId('job')
  const started = nowIso()
  rt.systemDb.prepare('INSERT INTO job_runs(id,job,started_at,status) VALUES (?,?,?,?)').run(id, 'audit.export', started, 'running')
  try {
    const out = rt.system.audits(100_000, 0, { q: input?.q, from: input?.from, to: input?.to })
    const dir = path.join(config.dataDir, 'exports')
    fs.mkdirSync(dir, { recursive: true })
    const name = `audit-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`
    const file = path.join(dir, name)
    const csv = csvDocument(['at', 'actor', 'action', 'target', 'detail'], (out.rows as any[]).map((r) => [r.at, r.actor, r.action, r.target, r.detail]))
    fs.writeFileSync(file, csv)
    const bytes = fs.statSync(file).size
    rt.systemDb
      .prepare('UPDATE job_runs SET finished_at = ?, status = ?, detail = ? WHERE id = ?')
      .run(nowIso(), 'success', JSON.stringify({ rows: out.rows.length, bytes, file: name }), id)
    return c.json({ ok: true, job: id, file: name, rows: out.rows.length, bytes })
  } catch (err: any) {
    rt.systemDb.prepare('UPDATE job_runs SET finished_at = ?, status = ?, detail = ? WHERE id = ?').run(nowIso(), 'failed', String(err?.message ?? err).slice(0, 300), id)
    return c.json({ code: 'export_failed', message: String(err?.message ?? err).slice(0, 200), retryable: true }, 500)
  }
})

app.get('/api/v1/admin/exports', (c) => {
  adminProfile(c)
  const dir = path.join(config.dataDir, 'exports')
  if (!fs.existsSync(dir)) return c.json({ exports: [] })
  const files = fs.readdirSync(dir).filter((f) => !f.startsWith('.'))
  const exports = files.map((name) => {
    const stat = fs.statSync(path.join(dir, name))
    return { name, bytes: stat.size, createdAt: stat.mtime.toISOString() }
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return c.json({ exports })
})

app.get('/api/v1/admin/exports/:name', (c) => {
  adminProfile(c)
  const name = path.basename(c.req.param('name'))
  const dir = path.join(config.dataDir, 'exports')
  const file = path.join(dir, name)
  // `..` survives basename() and then points at a directory; require a real file inside
  // the exports directory so neither traversal nor EISDIR can reach the error handler.
  if (!name || name === '.' || name === '..' || !file.startsWith(dir + path.sep)) {
    return c.json({ code: 'bad_request', message: 'invalid export name', retryable: false }, 400)
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch {
    return c.json({ code: 'not_found', message: 'export not found', retryable: false }, 404)
  }
  if (!stat.isFile()) return c.json({ code: 'not_found', message: 'export not found', retryable: false }, 404)
  c.header('content-type', name.endsWith('.tar.gz') ? 'application/gzip' : 'text/csv; charset=utf-8')
  c.header('content-length', String(stat.size))
  c.header('content-disposition', `attachment; filename="${name}"`)
  return c.body(Readable.toWeb(fs.createReadStream(file)) as any)
})

app.get('/api/v1/admin/audit/export', (c) => {
  adminProfile(c)
  const out = rt.system.audits(10_000, 0, { q: c.req.query('q') || undefined, from: c.req.query('from') || undefined, to: c.req.query('to') || undefined })
  const csv = csvDocument(['at', 'actor', 'action', 'target', 'detail'], (out.rows as any[]).map((r) => [r.at, r.actor, r.action, r.target, r.detail]))
  c.header('content-type', 'text/csv; charset=utf-8')
  c.header('content-disposition', `attachment; filename="InterviewForge_audit_${new Date().toISOString().slice(0, 10)}.csv"`)
  return c.body(csv)
})

app.get('/api/v1/admin/audit', (c) => {
  adminProfile(c)
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 100)))
  const offset = Math.max(0, Number(c.req.query('offset') ?? 0))
  const out = rt.system.audits(limit, offset, { q: c.req.query('q') || undefined, from: c.req.query('from') || undefined, to: c.req.query('to') || undefined })
  return c.json({ audit: out.rows, total: out.total, limit, offset })
})

}
