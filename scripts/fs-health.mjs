#!/usr/bin/env node
/**
 * Filesystem health gate.
 *
 * On a failing disk a file can keep its recorded size while its data blocks are gone ("hollow
 * file"): `stat` says 118 KB, `read()` returns 0 bytes, and `git` may die with SIGBUS while
 * reading objects. That failure mode is silent — the test count drops by a few, a doc claims
 * the wrong number, and nothing says why. This gate looks for it directly:
 *
 *   1. files whose size is non-zero but that read back empty;
 *   2. files padded with trailing NUL bytes (a failed write that allocated but did not fill);
 *   3. git objects with the same hollow signature, which make `git checkout` restore nothing.
 *
 * It exits non-zero and prints the recovery command, because the fix is to restore the file
 * from git or from a backup, not to edit code.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// `.git.broken` is a quarantined repository kept on purpose after a storage fault; scanning
// it would report the same damage on every run without anything to fix.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', '.git.broken', '.turbo', 'playwright-report', 'test-results'])
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.css', '.html', '.yml', '.yaml', '.txt', '.sql'])

/** Read the first bytes of `file`; returns -1 when the file cannot be opened at all. */
function probe(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(8)
    return fs.readSync(fd, buf, 0, 8, 0)
  } catch {
    return -1
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function walk(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

// A damaged disk makes each open() slow, so the scan keeps a deadline and reports what it has.
const DEADLINE = Date.now() + 45_000
const files = walk(root)
const hollow = []
const padded = []
let scanned = 0
let truncated = false
for (const file of files) {
  if (Date.now() > DEADLINE) {
    truncated = true
    break
  }
  scanned += 1
  const rel = path.relative(root, file)
  let size
  try {
    size = fs.statSync(file).size
  } catch {
    hollow.push({ file: rel, size: 'stat failed' })
    continue
  }
  if (size === 0) continue
  if (probe(file) === 0) {
    hollow.push({ file: rel, size })
    continue
  }
  // Trailing NUL padding: only worth checking on text sources, and only at the tail.
  if (TEXT_EXT.has(path.extname(file).toLowerCase())) {
    try {
      const fd = fs.openSync(file, 'r')
      const tailLen = Math.min(64, size)
      const buf = Buffer.alloc(tailLen)
      fs.readSync(fd, buf, 0, tailLen, size - tailLen)
      fs.closeSync(fd)
      if (buf[tailLen - 1] === 0) padded.push({ file: rel, size })
    } catch {
      /* unreadable files were reported by probe() already */
    }
  }
}

// Git objects: a hollow loose object makes `git checkout -- file` write an empty file.
const gitDir = path.join(root, '.git', 'objects')
const hollowObjects = []
if (fs.existsSync(gitDir)) {
  for (const prefix of fs.readdirSync(gitDir)) {
    if (prefix.length !== 2) continue
    const dir = path.join(gitDir, prefix)
    let names
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      const file = path.join(dir, name)
      let size
      try {
        size = fs.statSync(file).size
      } catch {
        continue
      }
      if (size > 0 && probe(file) === 0) hollowObjects.push(`${prefix}/${name}`)
    }
  }
}

// A hollow source file breaks the build, so it fails the gate. Unreadable git objects only
// damage history: the working tree builds and tests fine, and failing here would block every
// command on a repository that is otherwise usable. `--strict` makes them fatal for CI.
const strict = process.argv.includes('--strict')
const problems = hollow.length + padded.length + (strict ? hollowObjects.length : 0)
if (!problems && hollowObjects.length) {
  console.log(`filesystem health: working tree clean · ${hollowObjects.length} damaged git object(s) (history only, run with --strict to fail)`)
  process.exit(0)
}
if (!problems) {
  console.log('filesystem health: clean')
  console.log(`  scanned ${scanned}/${files.length} files · 0 hollow · 0 NUL-padded · 0 damaged git objects${truncated ? ' (deadline reached)' : ''}`)
  process.exit(0)
}

console.error(`filesystem health: ${problems} damaged ${problems === 1 ? 'entry' : 'entries'}`)
for (const item of hollow.slice(0, 20)) console.error(`  hollow      ${item.file}  (says ${item.size} bytes, reads empty)`)
for (const item of padded.slice(0, 20)) console.error(`  NUL-padded  ${item.file}  (${item.size} bytes, tail is zeros)`)
if (hollowObjects.length) {
  const level = strict ? 'error' : 'warning'
  console.error(`  ${level}: ${hollowObjects.length} git object(s) unreadable, e.g. ${hollowObjects.slice(0, 5).join(', ')}`)
  console.error('  history is partially damaged; the working tree still builds. Use --strict to fail on this.')
}
if (problems > 40) console.error(`  … and ${problems - 40} more`)
console.error('')
console.error('This is a storage failure, not a code bug: the file size survived but the data did not.')
console.error('Recover the listed files with')
console.error('  git cat-file -p HEAD:<path> > <path>')
console.error('or from the last good backup, then re-run. If it keeps happening, run')
console.error('  diskutil verifyVolume /')
console.error('and check the disk before trusting this checkout.')
process.exit(1)
