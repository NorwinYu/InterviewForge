import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import Database from 'better-sqlite3'
import { profileDir, nowIso } from '../config'
import { APP_MIGRATIONS } from '../db'
import type { SystemStore } from '../store/system-store'

/** Metadata embedded in a profile export bundle so `ifg import` can fully restore identity + PIN. */
export interface ProfileBundleMeta {
  id: string
  name: string
  title: string
  role: string
  pinSalt: string | null
  pinHash: string | null
  createdAt: string
  exportedAt: string
  version: 1
}

const SAFE_ID = /^[a-z0-9_+-]+$/i

/**
 * A bundle may not contain symlinks: copyFileSync dereferences them, so a link like
 * data/leak -> ~/.ssh/id_rsa would pull arbitrary host files into the Profile (readable
 * again through KB import/export). Directory symlinks would survive cpSync the same way.
 */
function assertNoSymlinks(root: string) {
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()!
    for (const entry of fs.readdirSync(dir)) {
      const p = path.join(dir, entry)
      const st = fs.lstatSync(p)
      if (st.isSymbolicLink()) {
        throw Object.assign(new Error(`bundle contains a symlink: ${path.relative(root, p)}`), { status: 400, code: 'unsafe_bundle' })
      }
      if (st.isDirectory()) stack.push(p)
    }
  }
}

/**
 * Export a profile's data files (app.db, lineage.db, inbox/) plus its system.db
 * registration row into a self-contained .tar.gz. The databases are snapshotted with
 * VACUUM INTO: consistent without a WAL checkpoint, and compacted on the way out.
 */
export function exportProfile(system: SystemStore, profileId: string, destTgz: string): { file: string; bytes: number; meta: ProfileBundleMeta } {
  const prof = system.getProfile(profileId)
  if (!prof) throw new Error(`profile not found: ${profileId}`)
  const dir = profileDir(profileId)
  if (!fs.existsSync(path.join(dir, 'app.db'))) throw new Error(`profile data missing: ${profileId}`)

  const meta: ProfileBundleMeta = {
    id: profileId,
    name: prof.name,
    title: prof.title ?? '',
    role: prof.role,
    pinSalt: (prof as any).pin_salt ?? null,
    pinHash: (prof as any).pin_hash ?? null,
    createdAt: prof.created_at ?? nowIso(),
    exportedAt: nowIso(),
    version: 1,
  }

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-export-'))
  try {
    fs.writeFileSync(path.join(stage, 'profile.json'), JSON.stringify(meta, null, 2))
    const dataDir = path.join(stage, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    for (const entry of fs.readdirSync(dir)) {
      // Skip WAL/SHM: VACUUM INTO already folds their contents into the snapshot.
      if (entry.endsWith('-wal') || entry.endsWith('-shm')) continue
      const src = path.join(dir, entry)
      const dst = path.join(dataDir, entry)
      // Never follow or preserve symlinks out of the Profile (e.g. an inbox link to ~/.ssh).
      if (fs.lstatSync(src).isSymbolicLink()) continue
      if (fs.lstatSync(src).isDirectory()) {
        fs.cpSync(src, dst, { recursive: true, filter: (s) => !fs.lstatSync(s).isSymbolicLink() })
      } else if (entry === 'app.db' || entry === 'lineage.db') {
        const db = new Database(src, { readonly: true, fileMustExist: true })
        try {
          db.exec(`VACUUM INTO '${dst.replace(/'/g, "''")}'`)
        } finally {
          db.close()
        }
      } else {
        fs.copyFileSync(src, dst)
      }
    }
    const res = spawnSync('tar', ['-czf', destTgz, '-C', stage, '.'])
    if (res.status !== 0) throw new Error(`tar failed: ${String(res.stderr ?? '').slice(0, 200)}`)
    return { file: destTgz, bytes: fs.statSync(destTgz).size, meta }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

/**
 * Validate staged databases before they may replace live data: a bundle from a newer build
 * would silently lose columns this build cannot recreate, and a corrupt file would brick the
 * profile on next open. Older bundles are fine — migrations run when the profile is opened.
 */
function assertBundleDbs(dataDir: string) {
  const latest = APP_MIGRATIONS[APP_MIGRATIONS.length - 1].version
  for (const name of ['app.db', 'lineage.db']) {
    const file = path.join(dataDir, name)
    if (!fs.existsSync(file)) continue
    let db: Database.Database | null = null
    try {
      db = new Database(file, { readonly: true })
      const version = Number(db.pragma('user_version', { simple: true }) ?? 0)
      if (name === 'app.db' && version > latest) {
        throw Object.assign(
          new Error(`备份包的 Schema 版本 v${version} 高于当前程序 v${latest}，请先升级 InterviewForge 再恢复`),
          { status: 400, code: 'bundle_newer' },
        )
      }
      if (db.pragma('quick_check', { simple: true }) !== 'ok') {
        throw Object.assign(new Error(`备份包里的 ${name} 未通过完整性检查`), { status: 400, code: 'bundle_corrupt' })
      }
    } catch (err: any) {
      if (err?.code === 'bundle_newer' || err?.code === 'bundle_corrupt') throw err
      // better-sqlite3 opens lazily: "file is not a database" surfaces at the first pragma.
      throw Object.assign(new Error(`备份包里的 ${name} 不是可读的 SQLite 数据库`), { status: 400, code: 'bundle_corrupt' })
    } finally {
      try { db?.close() } catch { /* handle was never usable */ }
    }
  }
}

/**
 * Restore a profile from an export bundle. Registers (or refreshes) the system.db
 * row and writes data files. Returns whether an existing profile was overwritten.
 */
export function importProfile(
  system: SystemStore,
  tgz: string,
  opts: {
    force?: boolean
    /** Reject the bundle before touching any file when its id differs from this one. */
    expectId?: string
    /**
     * Overwriting an existing Profile must not change who it is: a bundle can otherwise turn a
     * member into an admin or install a PIN its owner never chose.
     */
    keepCredentials?: boolean
  } = {},
): { id: string; overwritten: boolean; meta: ProfileBundleMeta } {
  if (!fs.existsSync(tgz)) throw new Error(`file not found: ${tgz}`)
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-import-'))
  try {
    const res = spawnSync('tar', ['-xzf', tgz, '-C', stage, '--no-same-owner', '--no-same-permissions'])
    if (res.status !== 0) throw new Error(`tar failed: ${String(res.stderr ?? '').slice(0, 200)}`)
    assertNoSymlinks(stage)
    const metaRaw = fs.readFileSync(path.join(stage, 'profile.json'), 'utf8')
    const meta = JSON.parse(metaRaw) as ProfileBundleMeta
    const id = String(meta.id ?? '')
    if (!SAFE_ID.test(id) || id.includes('..') || path.isAbsolute(id)) throw new Error(`invalid profile id in bundle: "${id}"`)
    const dataDir = path.join(stage, 'data')
    if (!fs.existsSync(path.join(dataDir, 'app.db'))) throw new Error('bundle is missing data/app.db')

    if (opts.expectId && opts.expectId !== id) {
      throw Object.assign(new Error(`备份包属于 Profile ${id}，与目标 ${opts.expectId} 不符`), { status: 400, code: 'bundle_mismatch' })
    }

    const existing = system.getProfile(id)
    if (existing && !opts.force) {
      throw new Error(`profile "${id}" already exists — pass --force to overwrite its data and refresh its registration`)
    }

    assertBundleDbs(dataDir)
    // Opening the databases may have left WAL sidecars in the stage; only bundle files may move.
    for (const entry of fs.readdirSync(dataDir)) {
      if (entry.endsWith('-wal') || entry.endsWith('-shm')) fs.rmSync(path.join(dataDir, entry), { force: true })
    }

    const target = profileDir(id)
    const parent = path.dirname(target)
    fs.mkdirSync(parent, { recursive: true })
    // Whole-directory swap instead of per-entry rm+copy: a mid-copy failure used to leave the
    // profile half-old/half-new (and stale -wal files next to a replaced db corrupt it). The
    // copy lands NEXT TO the target so both renames are same-filesystem and atomic; the old
    // directory is kept until the swap succeeds, then removed.
    const incoming = path.join(parent, `.ifg-restore-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    fs.cpSync(dataDir, incoming, { recursive: true })
    const hadTarget = fs.existsSync(target)
    const backup = `${target}.old-${Date.now()}`
    if (hadTarget) fs.renameSync(target, backup)
    try {
      fs.renameSync(incoming, target)
    } catch (err) {
      if (hadTarget) fs.renameSync(backup, target)
      fs.rmSync(incoming, { recursive: true, force: true })
      throw err
    }
    if (hadTarget) fs.rmSync(backup, { recursive: true, force: true })

    if (existing) {
      if (opts.keepCredentials) {
        // Only cosmetic fields move; role and PIN stay exactly as the owner left them.
        system.db
          .prepare('UPDATE profiles SET name=?, title=?, disabled=0, token_version=token_version+1 WHERE id=?')
          .run(meta.name, meta.title, id)
      } else {
        system.db
          .prepare('UPDATE profiles SET name=?, title=?, role=?, pin_salt=?, pin_hash=?, disabled=0, token_version=token_version+1 WHERE id=?')
          .run(meta.name, meta.title, meta.role ?? 'member', meta.pinSalt, meta.pinHash, id)
      }
    } else {
      system.db
        .prepare('INSERT INTO profiles(id,name,role,title,pin_salt,pin_hash,avatar,created_at,last_used,token_version,disabled) VALUES (?,?,?,?,?,?,?,?,?,0,0)')
        .run(id, meta.name, meta.role ?? 'member', meta.title, meta.pinSalt, meta.pinHash, '#d3a066', meta.createdAt ?? nowIso(), nowIso())
    }
    system.audit('admin', 'profile.import', id, meta.name)
    return { id, overwritten: Boolean(existing), meta }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}