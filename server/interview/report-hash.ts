import crypto from 'node:crypto'
export function reportHash(report: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(report)).digest('hex')
}
