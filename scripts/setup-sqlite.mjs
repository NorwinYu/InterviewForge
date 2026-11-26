/* Ensure the native SQLite binding is usable. pnpm may block dependency build
   scripts; in that case we compile better-sqlite3 here with LTO disabled,
   which is required on current Apple command-line tools. */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
try {
  const Database = require('better-sqlite3')
  const db = new Database(':memory:')
  db.exec('create virtual table t using fts5(a)')
  db.close()
  console.log('[setup] better-sqlite3 + FTS5 ready')
  process.exit(0)
} catch (err) {
  console.log('[setup] better-sqlite3 is not usable yet:', String(err?.message ?? err).split('\n')[0])
}

let pkgDir
try {
  pkgDir = path.dirname(require.resolve('better-sqlite3/package.json'))
} catch {
  console.error('[setup] better-sqlite3 is not installed. Run pnpm install first.')
  process.exit(1)
}

const gyp = path.join(process.cwd(), 'node_modules', 'node-gyp', 'bin', 'node-gyp.js')
if (!fs.existsSync(gyp)) {
  console.error('[setup] node-gyp not found. Install dev dependencies and retry.')
  process.exit(1)
}

console.log('[setup] compiling better-sqlite3 (this can take a minute)…')
const result = spawnSync(process.execPath, [gyp, 'rebuild', '--release'], {
  cwd: pkgDir,
  stdio: 'inherit',
  env: { ...process.env, CFLAGS: `${process.env.CFLAGS ?? ''} -fno-lto`, CXXFLAGS: `${process.env.CXXFLAGS ?? ''} -fno-lto`, LDFLAGS: `${process.env.LDFLAGS ?? ''} -fno-lto` },
})
if (result.status !== 0) {
  console.error('[setup] native build failed. Install Xcode Command Line Tools and run: pnpm run setup:sqlite')
  process.exit(1)
}
console.log('[setup] better-sqlite3 compiled')
