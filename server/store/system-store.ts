import crypto from 'node:crypto'
import type { DB } from '../db'
import { nowIso, shortId } from '../config'
import type { SecretStore } from './secrets'

export interface SystemProfile {
  id: string
  name: string
  role: 'admin' | 'member'
  title?: string
  avatar?: string
  last_used?: string
  created_at?: string
}

export interface ProviderRow {
  id: string
  name: string
  protocol: string
  base_url: string | null
  key_ref: string | null
  capabilities: string
  default_model?: string | null
  scope: string
  enabled: number
}

export class SystemStore {
  constructor(
    readonly db: DB,
    readonly secrets: SecretStore,
  ) {}

  profiles(): SystemProfile[] {
    return this.db.prepare('SELECT * FROM profiles ORDER BY created_at ASC').all() as SystemProfile[]
  }

  getProfile(id: string) {
    return this.db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as (SystemProfile & { pin_salt?: string; pin_hash?: string }) | undefined
  }

  createProfile(input: { name: string; title?: string; role?: 'admin' | 'member'; pin?: string }) {
    const name = input.name.trim()
    if (!name) throw Object.assign(new Error('profile name is required'), { status: 400 })
    const id = shortId('p')
    const salt = crypto.randomBytes(16).toString('hex')
    const hash = input.pin ? crypto.scryptSync(input.pin, salt, 32).toString('hex') : null
    const accent = ['#d3a066', '#7ea3d6', '#7db493', '#b98bbd'][Math.floor(Math.random() * 4)]
    this.db
      .prepare('INSERT INTO profiles(id,name,role,title,pin_salt,pin_hash,avatar,created_at,last_used) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, name, input.role ?? 'member', input.title ?? '', salt, hash, accent, nowIso(), nowIso())
    this.audit('admin', 'profile.create', id, name)
    return this.getProfile(id)
  }

  updateProfile(id: string, patch: { name?: string; title?: string; role?: 'admin' | 'member' }) {
    const profile = this.getProfile(id)
    if (!profile) throw Object.assign(new Error('profile not found'), { status: 404 })
    if (patch.role && patch.role !== 'admin' && profile.role === 'admin') {
      const admins = (this.db.prepare("SELECT COUNT(*) AS n FROM profiles WHERE role = 'admin'").get() as any).n
      if (admins <= 1) throw Object.assign(new Error('cannot demote the last admin'), { status: 400 })
    }
    this.db
      .prepare('UPDATE profiles SET name = COALESCE(?, name), title = COALESCE(?, title), role = COALESCE(?, role) WHERE id = ?')
      .run(patch.name?.trim() || null, patch.title ?? null, patch.role ?? null, id)
    this.audit('admin', 'profile.update', id, JSON.stringify(patch))
    return this.getProfile(id)
  }

  resetPin(id: string, pin: string) {
    if (!/^\d{4,8}$/.test(pin)) throw Object.assign(new Error('PIN must be 4-8 digits'), { status: 400 })
    if (!this.getProfile(id)) throw Object.assign(new Error('profile not found'), { status: 404 })
    const salt = crypto.randomBytes(16).toString('hex')
    const hash = crypto.scryptSync(pin, salt, 32).toString('hex')
    this.db.prepare('UPDATE profiles SET pin_salt = ?, pin_hash = ?, token_version = token_version + 1 WHERE id = ?').run(salt, hash, id)
    this.db.prepare('DELETE FROM profile_tokens WHERE profile_id = ?').run(id)
    this.audit('admin', 'profile.reset_pin', id, 'PIN reset; device tokens revoked')
  }

  deleteProfile(id: string, opts: { allowLastAdmin?: boolean } = {}) {
    const profile = this.getProfile(id)
    if (!profile) throw Object.assign(new Error('profile not found'), { status: 404 })
    // Deleting yourself with your own PIN is allowed even for the last admin: the app simply
    // returns to the first-run screen. Deleting *another* admin still has to leave one behind.
    if (profile.role === 'admin' && !opts.allowLastAdmin) {
      const admins = (this.db.prepare("SELECT COUNT(*) AS n FROM profiles WHERE role = 'admin'").get() as any).n
      if (admins <= 1) throw Object.assign(new Error('cannot delete the last admin'), { status: 400 })
    }
    this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
    this.audit('admin', 'profile.delete', id, profile.name)
  }

  verifyPin(id: string, pin: string): boolean {
    const p = this.getProfile(id)
    if (!p) return false
    if (!p.pin_hash) return true
    const hash = crypto.scryptSync(pin, p.pin_salt ?? '', 32).toString('hex')
    return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(p.pin_hash))
  }

  profileVersion(id: string): number {
    const row = this.db.prepare('SELECT token_version FROM profiles WHERE id = ?').get(id) as any
    return Number(row?.token_version ?? 0)
  }

  bumpProfileVersion(id: string): number {
    this.db.prepare('UPDATE profiles SET token_version = token_version + 1 WHERE id = ?').run(id)
    return this.profileVersion(id)
  }

  touchProfile(id: string) {
    this.db.prepare('UPDATE profiles SET last_used = ? WHERE id = ?').run(nowIso(), id)
  }

  createProvider(input: { id?: string; name: string; protocol: string; baseUrl?: string; capabilities?: string[]; scope?: string; key?: string }) {
    const id = input.id ?? shortId('prov')
    this.db
      .prepare('INSERT INTO providers(id,name,protocol,base_url,key_ref,capabilities,scope,enabled,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, input.name, input.protocol, input.baseUrl ?? null, input.key ? this.secrets.encrypt(input.key) : null, JSON.stringify(input.capabilities ?? ['chat']), input.scope ?? 'private', 1, nowIso())
    this.audit('admin', 'provider.create', id, input.name)
    return this.getProvider(id)
  }

  deleteProvider(id: string) {
    if (id === 'mock') throw Object.assign(new Error('cannot delete the mock provider'), { status: 400 })
    const row = this.getProvider(id)
    if (!row) throw Object.assign(new Error('provider not found'), { status: 404 })
    this.db.prepare('DELETE FROM providers WHERE id = ?').run(id)
    this.db.prepare("UPDATE capability_routes SET provider_id='mock', engine='mock', model='mock-fast', locality='local' WHERE provider_id = ?").run(id)
    this.audit('admin', 'provider.delete', id, row.name)
  }

  providers(): ProviderRow[] {
    return this.db.prepare('SELECT * FROM providers ORDER BY created_at ASC').all() as ProviderRow[]
  }

  getProvider(id: string) {
    return this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined
  }

  setProviderKey(id: string, key: string, actor = 'system') {
    const current = this.getProvider(id)
    if (!current) throw Object.assign(new Error('provider not found'), { status: 404 })
    if (current.key_ref) {
      this.db
        .prepare('INSERT INTO provider_key_history(id,provider_id,key_masked,key_ref,actor,created_at) VALUES (?,?,?,?,?,?)')
        .run(shortId('pkh'), id, '••••••••', current.key_ref, actor, nowIso())
    }
    this.db.prepare('UPDATE providers SET key_ref = ? WHERE id = ?').run(this.secrets.encrypt(key), id)
    this.audit(actor, 'provider.key.update', id, 'Key rotated; encrypted at rest')
  }

  providerKeyHistory(id: string) {
    return this.db.prepare('SELECT id,key_masked,actor,created_at FROM provider_key_history WHERE provider_id = ? ORDER BY created_at DESC LIMIT 50').all(id) as any[]
  }

  providerKey(id: string): string | undefined {
    const envKey =
      id === 'deepseek' ? process.env.DEEPSEEK_API_KEY : id === 'openai' ? process.env.OPENAI_API_KEY : id === 'anthropic' ? process.env.ANTHROPIC_API_KEY : undefined
    if (envKey) return envKey
    const row = this.getProvider(id)
    if (!row?.key_ref) return undefined
    return this.secrets.decrypt(row.key_ref)
  }

  /** Provider key gated by scope: `private` providers only resolve for admin profiles. */
  providerKeyFor(id: string, profileId?: string): string | undefined {
    const key = this.providerKey(id)
    if (!key) return undefined
    const prov = this.getProvider(id)
    const scope = prov?.scope ?? 'private'
    if (scope === 'shared') return key
    if (scope !== 'private') return key
    const prof = profileId ? this.getProfile(profileId) : undefined
    if (prof && prof.role !== 'admin') return undefined
    return key
  }

  routes(): Record<string, { providerId: string; engine: string; model: string; locality: string }> {
    const rows = this.db.prepare('SELECT * FROM capability_routes').all() as any[]
    return Object.fromEntries(
      rows.map((r) => [r.key, { providerId: r.provider_id, engine: r.engine, model: r.model, locality: r.locality }]),
    )
  }

  setRoute(key: string, providerId: string, engine: string, model: string, locality: string) {
    this.db
      .prepare(
        `INSERT INTO capability_routes(key,provider_id,engine,model,locality,updated_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(key) DO UPDATE SET provider_id=excluded.provider_id,engine=excluded.engine,model=excluded.model,locality=excluded.locality,updated_at=excluded.updated_at`,
      )
      .run(key, providerId, engine, model, locality, nowIso())
  }

  settings(): Record<string, string> {
    const rows = this.db.prepare('SELECT * FROM admin_settings').all() as any[]
    return Object.fromEntries(rows.map((r) => [r.key, r.value]))
  }

  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO admin_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
  }

  audit(actor: string, action: string, target: string, detail: string) {
    this.db.prepare('INSERT INTO audit(at,actor,action,target,detail) VALUES (?,?,?,?,?)').run(nowIso(), actor, action, target, detail)
  }

  audits(limit = 50, offset = 0, opts: { q?: string; from?: string; to?: string } = {}) {
    const where: string[] = []
    const params: any[] = []
    if (opts.q) {
      where.push('(action LIKE ? OR target LIKE ? OR actor LIKE ? OR detail LIKE ?)')
      const q = `%${opts.q}%`
      params.push(q, q, q, q)
    }
    if (opts.from) {
      where.push('at >= ?')
      params.push(opts.from)
    }
    if (opts.to) {
      where.push('at <= ?')
      params.push(opts.to)
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM audit ${clause}`).get(...params) as any).n
    const rows = this.db.prepare(`SELECT * FROM audit ${clause} ORDER BY at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset)
    return { rows, total }
  }
}
