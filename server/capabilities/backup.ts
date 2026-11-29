import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { profileDir, nowIso } from '../config'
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
 * registration row into a self-contained .tar.gz. Caller must checkpoint WAL first.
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
      // Skip WAL/SHM: after a TRUNCATE checkpoint the main db is self-consistent.
      if (entry.endsWith('-wal') || entry.endsWith('-shm')) continue
      const src = path.join(dir, entry)
      const dst = path.join(dataDir, entry)
      // Never follow or preserve symlinks out of the Profile (e.g. an inbox link to ~/.ssh).
      if (fs.lstatSync(src).isSymbolicLink()) continue
      if (fs.lstatSync(src).isDirectory()) fs.cpSync(src, dst, { recursive: true, filter: (s) => !fs.lstatSync(s).isSymbolicLink() })
      else fs.copyFileSync(src, dst)
    }
    const res = spawnSync('tar', ['-czf', destTgz, '-C', stage, '.'])
    if (res.status !== 0) throw new Error(`tar failed: ${String(res.stderr ?? '').slice(0, 200)}`)
    return { file: destTgz, bytes: fs.statSync(destTgz).size, meta }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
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

    const target = profileDir(id)
    fs.mkdirSync(target, { recursive: true })
    for (const entry of fs.readdirSync(dataDir)) {
      const src = path.join(dataDir, entry)
      const dst = path.join(target, entry)
      fs.rmSync(dst, { recursive: true, force: true })
      if (fs.lstatSync(src).isDirectory()) fs.cpSync(src, dst, { recursive: true })
      else fs.copyFileSync(src, dst)
    }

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