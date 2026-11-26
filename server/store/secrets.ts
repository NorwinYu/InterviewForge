import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config'

/** Local fallback for the macOS Keychain: AES-256-GCM with a 0600 key file. */
export class SecretStore {
  private key: Buffer
  constructor(private dataDir = config.dataDir) {
    const dir = path.join(dataDir, 'keys')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'master.key')
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600 })
    }
    this.key = fs.readFileSync(file)
    try {
      fs.chmodSync(file, 0o600)
    } catch {
      /* ignore */
    }
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`
  }

  decrypt(payload: string): string | undefined {
    try {
      const [v, ivb, tagb, encb] = payload.split('.')
      if (v !== 'v1') return undefined
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivb, 'base64url'))
      decipher.setAuthTag(Buffer.from(tagb, 'base64url'))
      return Buffer.concat([decipher.update(Buffer.from(encb, 'base64url')), decipher.final()]).toString('utf8')
    } catch {
      return undefined
    }
  }
}
