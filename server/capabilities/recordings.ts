import fs from 'node:fs'
import path from 'node:path'
import type { ProfileStore } from '../store/profile-store'
import { nowIso, profileDir, shortId } from '../config'

const EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
}

export function saveRecording(store: ProfileStore, sessionId: string, buffer: Buffer, mime = 'audio/webm', questionId?: string) {
  if (!/^[\w+-]+$/.test(sessionId)) throw Object.assign(new Error('invalid session id'), { status: 400 })
  const id = shortId('rec')
  const ext = EXT[mime.split(';')[0]] ?? 'webm'
  const dir = path.join(profileDir(store.profileId), 'recordings', sessionId)
  fs.mkdirSync(dir, { recursive: true })
  const rel = path.join('recordings', sessionId, `${id}.${ext}`)
  fs.writeFileSync(path.join(profileDir(store.profileId), rel), buffer)
  store.db
    .prepare('INSERT INTO recordings(id,session_id,question_id,path,mime,bytes,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, sessionId, questionId ?? null, rel, mime, buffer.length, nowIso())
  return { id, path: rel, bytes: buffer.length, mime }
}

export function listRecordings(store: ProfileStore, sessionId: string) {
  return store.db.prepare('SELECT id,session_id,question_id,path,mime,bytes,created_at FROM recordings WHERE session_id = ? ORDER BY created_at ASC').all(sessionId) as any[]
}

export function recordingFile(store: ProfileStore, id: string) {
  const row = store.db.prepare('SELECT * FROM recordings WHERE id = ?').get(id) as any
  if (!row) return undefined
  const base = profileDir(store.profileId)
  const root = path.join(base, 'recordings')
  const full = path.resolve(base, row.path)
  // row.path comes from the DB; a restored bundle could carry '../../' rows pointing at
  // arbitrary host files, so the resolved path must stay inside recordings/.
  if (!full.startsWith(root + path.sep)) return undefined
  if (!fs.existsSync(full)) return undefined
  return { row, buffer: fs.readFileSync(full) }
}
