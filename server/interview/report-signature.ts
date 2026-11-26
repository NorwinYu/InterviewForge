import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config'

let key: Buffer | null = null

function signingKey() {
  if (key) return key
  const dir = path.join(config.dataDir, 'keys')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'report-signing.key')
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600 })
  key = fs.readFileSync(file)
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    /* ignore */
  }
  return key
}

export function signReportHash(hash: string): string {
  return crypto.createHmac('sha256', signingKey()).update(hash).digest('hex')
}

export function verifyReportSignature(hash: string, signature?: string | null): boolean {
  if (!signature) return false
  const expected = signReportHash(hash)
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))
  } catch {
    return false
  }
}
