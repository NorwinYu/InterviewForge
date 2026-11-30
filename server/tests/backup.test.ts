/**
 * Restore regressions: schema/integrity validation before any file is touched, and a
 * whole-directory swap so a failed or partial import can never half-overwrite a profile.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import Database from 'better-sqlite3'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-backup-test-'))
process.env.IFG_DATA_DIR = dir
process.env.IFG_MOCK = '1'
process.env.IFG_SEED_DEMO = '1'
process.env.IFG_PORT = '0'

const { Runtime } = await import('../runtime')
const { APP_MIGRATIONS } = await import('../db')
const { exportProfile, importProfile } = await import('../capabilities/backup')
const { profileDir } = await import('../config')
const rt = new Runtime()

test.after(() => {
  rt.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function makeBundle(id: string, writeAppDb: (file: string) => void): string {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-bundle-'))
  const now = new Date().toISOString()
  fs.writeFileSync(path.join(stage, 'profile.json'), JSON.stringify({
    id, name: id, title: '', role: 'member', pinSalt: null, pinHash: null,
    createdAt: now, exportedAt: now, version: 1,
  }))
  const data = path.join(stage, 'data')
  fs.mkdirSync(data)
  writeAppDb(path.join(data, 'app.db'))
  const out = path.join(os.tmpdir(), `ifg-bundle-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tar.gz`)
  const res = spawnSync('tar', ['-czf', out, '-C', stage, '.'])
  assert.equal(res.status, 0)
  fs.rmSync(stage, { recursive: true, force: true })
  return out
}

test('import refuses a bundle whose schema is newer than this build', () => {
  const latest = APP_MIGRATIONS[APP_MIGRATIONS.length - 1].version
  const bundle = makeBundle('future', (file) => {
    const db = new Database(file)
    db.exec('CREATE TABLE t(x)')
    db.pragma(`user_version = ${latest + 1}`)
    db.close()
  })
  assert.throws(
    () => importProfile(rt.system, bundle),
    (err: any) => err.code === 'bundle_newer' && err.status === 400,
  )
  assert.equal(fs.existsSync(profileDir('future')), false, 'nothing may be written before validation passes')
  fs.rmSync(bundle, { force: true })
})

test('import refuses a corrupt database instead of bricking the profile', () => {
  const bundle = makeBundle('corrupt', (file) => fs.writeFileSync(file, 'this is not sqlite'))
  assert.throws(
    () => importProfile(rt.system, bundle),
    (err: any) => err.code === 'bundle_corrupt' && err.status === 400,
  )
  assert.equal(fs.existsSync(profileDir('corrupt')), false)
  fs.rmSync(bundle, { force: true })
})

test('overwrite swaps the whole directory and keeps the existing identity', () => {
  const p = rt.get('lin')
  p.store.db.pragma('wal_checkpoint(TRUNCATE)')
  p.store.lineage.pragma('wal_checkpoint(TRUNCATE)')
  const bundle = exportProfile(rt.system, 'lin', path.join(dir, 'lin.tar.gz')).file
  rt.closeProfile('lin')

  // Change identity AFTER export, and plant files the bundle does not contain.
  rt.system.db.prepare("UPDATE profiles SET role='admin', pin_salt='keep-salt', pin_hash='keep-hash' WHERE id='lin'").run()
  const target = profileDir('lin')
  fs.writeFileSync(path.join(target, 'stray.txt'), 'leftover')
  fs.writeFileSync(path.join(target, 'app.db-wal'), 'stale wal that would corrupt the replaced db')

  const out = importProfile(rt.system, bundle, { force: true, keepCredentials: true })
  assert.equal(out.overwritten, true)
  assert.equal(fs.existsSync(path.join(target, 'stray.txt')), false, 'files absent from the bundle must not survive')
  assert.equal(fs.existsSync(path.join(target, 'app.db-wal')), false, 'a stale WAL must not sit next to the replaced db')
  const row = rt.system.db.prepare('SELECT role, pin_salt, pin_hash FROM profiles WHERE id=?').get('lin') as any
  assert.equal(row.role, 'admin')
  assert.equal(row.pin_salt, 'keep-salt')
  assert.equal(row.pin_hash, 'keep-hash')
  const reopened = rt.get('lin')
  assert.equal(reopened.store.db.pragma('user_version', { simple: true }), APP_MIGRATIONS.length)
  fs.rmSync(bundle, { force: true })
})

test('a mismatched expectId is refused before any file is touched', () => {
  const p = rt.get('lin')
  p.store.db.pragma('wal_checkpoint(TRUNCATE)')
  const bundle = exportProfile(rt.system, 'lin', path.join(dir, 'lin2.tar.gz')).file
  const target = profileDir('lin')
  const marker = path.join(target, 'marker.txt')
  fs.writeFileSync(marker, 'untouched')
  assert.throws(
    () => importProfile(rt.system, bundle, { force: true, expectId: 'someone-else' }),
    (err: any) => err.code === 'bundle_mismatch',
  )
  assert.equal(fs.readFileSync(marker, 'utf8'), 'untouched')
  fs.rmSync(bundle, { force: true })
})

test('export folds WAL-resident writes into the snapshot without a checkpoint', () => {
  const p = rt.get('lin')
  p.store.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('wal_probe','present')").run()
  // Deliberately no wal_checkpoint: the row may still live only in app.db-wal.
  const bundle = exportProfile(rt.system, 'lin', path.join(dir, 'lin-wal.tar.gz')).file
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-wal-'))
  const res = spawnSync('tar', ['-xzf', bundle, '-C', stage])
  assert.equal(res.status, 0)
  assert.equal(fs.existsSync(path.join(stage, 'data', 'app.db-wal')), false, 'the snapshot must be self-contained')
  const db = new Database(path.join(stage, 'data', 'app.db'), { readonly: true })
  const row = db.prepare("SELECT value FROM settings WHERE key='wal_probe'").get() as any
  db.close()
  assert.equal(row?.value, 'present')
  fs.rmSync(stage, { recursive: true, force: true })
  fs.rmSync(bundle, { force: true })
  p.store.db.prepare("DELETE FROM settings WHERE key='wal_probe'").run()
})