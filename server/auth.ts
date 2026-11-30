import crypto from 'node:crypto'
import type { SystemStore } from './store/system-store'

interface TokenPayload {
  sub: string
  iat: number
  exp: number
  jti: string
  ver: number
}

const SETTING = 'auth.profile_token_secret'

function b64url(input: Buffer | string) {
  return Buffer.from(input).toString('base64url')
}

/**
 * Local, stateless Profile tokens: base64url(payload).HMAC-SHA256.
 * The secret lives encrypted in system.db; tokens are scoped to one Profile and expire.
 */
export class ProfileAuth {
  private secret: Buffer

  constructor(private system: SystemStore, private ttlSeconds = 12 * 3600) {
    const stored = system.settings()[SETTING] as string | undefined
    const decrypted = stored ? system.secrets.decrypt(stored) : null
    if (decrypted) {
      this.secret = Buffer.from(decrypted, 'hex')
    } else {
      // No secret yet, or it belongs to another machine's key file (e.g. a Profile restored
      // from a backup bundle). Mint a fresh one instead of refusing to boot: existing device
      // tokens become invalid and the user simply unlocks again — data is untouched.
      if (stored) {
        console.warn('[auth] stored Profile token secret cannot be decrypted with this machine key; issuing a new one (existing device tokens are invalidated)')
        system.db.prepare('DELETE FROM profile_tokens').run()
      }
      this.secret = crypto.randomBytes(32)
      system.setSetting(SETTING, system.secrets.encrypt(this.secret.toString('hex')))
    }
  }

  issue(profileId: string, meta: { userAgent?: string; ip?: string } = {}): { token: string; expiresAt: string; jti: string } {
    if (!this.system.getProfile(profileId)) throw new Error('unknown profile')
    const iat = Math.floor(Date.now() / 1000)
    const payload: TokenPayload = { sub: profileId, iat, exp: iat + this.ttlSeconds, jti: crypto.randomBytes(12).toString('hex'), ver: this.system.profileVersion(profileId) }
    const expiresAt = new Date(payload.exp * 1000).toISOString()
    this.system.db
      .prepare('INSERT INTO profile_tokens(jti,profile_id,issued_at,expires_at,user_agent,ip,last_seen_at) VALUES (?,?,?,?,?,?,?)')
      .run(payload.jti, profileId, new Date(iat * 1000).toISOString(), expiresAt, meta.userAgent?.slice(0, 240) ?? null, meta.ip ?? null, new Date(iat * 1000).toISOString())
    const body = b64url(JSON.stringify(payload))
    const sig = crypto.createHmac('sha256', this.secret).update(body).digest('base64url')
    return { token: `${body}.${sig}`, expiresAt, jti: payload.jti }
  }

  rotate(profileId: string, meta: { userAgent?: string; ip?: string } = {}): { token: string; expiresAt: string } {
    this.system.bumpProfileVersion(profileId)
    this.system.db.prepare('UPDATE profile_tokens SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL').run(new Date().toISOString(), profileId)
    return this.issue(profileId, meta)
  }

  revoke(profileId: string): number {
    this.system.bumpProfileVersion(profileId)
    this.system.db.prepare('UPDATE profile_tokens SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL').run(new Date().toISOString(), profileId)
    return this.system.profileVersion(profileId)
  }

  listTokens(profileId: string, opts: { limit?: number; offset?: number } = {}) {
    const sql = 'SELECT jti, profile_id, issued_at, expires_at, revoked_at, user_agent, ip, last_seen_at FROM profile_tokens WHERE profile_id = ? ORDER BY issued_at DESC'
    const limit = Math.min(200, Math.max(0, Math.floor(Number(opts.limit ?? 0))))
    const offset = Math.max(0, Math.floor(Number(opts.offset ?? 0)))
    // The settings page paginates; a profile with hundreds of device tokens must not ship them all.
    if (limit > 0) return this.system.db.prepare(`${sql} LIMIT ? OFFSET ?`).all(profileId, limit, offset) as any[]
    return this.system.db.prepare(sql).all(profileId) as any[]
  }

  countTokens(profileId: string) {
    return (this.system.db.prepare('SELECT COUNT(*) AS n FROM profile_tokens WHERE profile_id = ?').get(profileId) as any).n as number
  }

  revokeDevice(profileId: string, jti: string) {
    const row = this.system.db.prepare('SELECT * FROM profile_tokens WHERE jti = ? AND profile_id = ?').get(jti, profileId) as any
    if (!row) throw Object.assign(new Error('token not found'), { status: 404 })
    if (row.revoked_at) return this.listTokens(profileId)
    this.system.db.prepare('UPDATE profile_tokens SET revoked_at = ? WHERE jti = ?').run(new Date().toISOString(), jti)
    return this.listTokens(profileId)
  }

  verify(token: string): TokenPayload | null {
    const [body, sig] = token.split('.')
    if (!body || !sig) return null
    const expected = crypto.createHmac('sha256', this.secret).update(body).digest('base64url')
    const a = Buffer.from(sig)
    const b = Buffer.from(expected)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload
      if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null
      if (!this.system.getProfile(payload.sub)) return null
      if ((payload.ver ?? 0) !== this.system.profileVersion(payload.sub)) return null
      const row = this.system.db.prepare('SELECT revoked_at FROM profile_tokens WHERE jti = ?').get(payload.jti) as any
      if (row?.revoked_at) return null
      // `last_seen_at` was written once at issue time and never updated, so the device list
      // always showed the unlock moment. Refresh it lazily (at most once a minute).
      try {
        this.system.db
          .prepare(
            "UPDATE profile_tokens SET last_seen_at = ? WHERE jti = ? AND (last_seen_at IS NULL OR last_seen_at < ?)",
          )
          .run(new Date().toISOString(), payload.jti, new Date(Date.now() - 60_000).toISOString())
      } catch {
        /* best effort: never fail a request over bookkeeping */
      }
      return payload
    } catch {
      return null
    }
  }
}
