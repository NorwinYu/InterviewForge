#!/usr/bin/env node
/**
 * Personal-data gate.
 *
 * The repository is the thing that gets copied, pushed and shared; the data directory is not.
 * This gate scans the files git tracks (never ignored ones — a local screenshot folder or a
 * .env is not part of the repo) for the shapes personal data takes, so a stray résumé path or
 * phone number fails `pnpm verify` instead of travelling with the code.
 *
 * Name-based matching cannot be guessed generically, so the gate also reads an optional
 * `.privacy-denylist` (gitignored) of extra literal strings to reject, one per line:
 *
 *   echo '<your legal name>'      >> .privacy-denylist
 *   echo '<you>@example.com'     >> .privacy-denylist
 *
 * Detection only suggests; the files are reported with line numbers and the caller decides.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Addresses that are obviously placeholders and belong in documentation. */
const EMAIL_ALLOW = [
  /^dev@localhost$/i,
  /@example\.(com|org|net)$/i,
  /@.*\.invalid$/i,
  /^noreply@/i,
  /@users\.noreply\.github\.com$/i,
  /^git@github\.com$/i,
  /@anthropic\.com$/i,
  /@deepseek\.com$/i,
  /@openai\.com$/i,
]

const CHECKS = [
  {
    name: 'email address',
    // A real address ends in an alphabetic TLD; `package@1.2.3` (a lockfile entry) does not.
    re: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,24}\b/gi,
    allow: (match) => EMAIL_ALLOW.some((re) => re.test(match)),
  },
  { name: 'CN mobile number', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g, allow: () => false },
  {
    name: 'absolute home path',
    // `/Users/you/...` is documentation; a specific account name is not.
    re: /\/(?:Users|home)\/([a-z0-9._-]+)/gi,
    allow: (match) => /\/(?:Users|home)\/(?:you|me|user|username|example|name|alice|bob)$/i.test(match.trim()),
  },
]

/** Dependency manifests are published data about other people's packages, not this project's data. */
const SKIP_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'])

const EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.css', '.html', '.yml', '.yaml', '.txt', '.sql', '.sh'])
const BINARY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.woff', '.woff2', '.zip', '.gz'])

function tracked() {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
      .toString()
      .split('\0')
      .filter(Boolean)
  } catch {
    console.error('privacy: not a git repository (or git is unavailable)')
    process.exit(2)
  }
}

const denylistFile = path.join(root, '.privacy-denylist')
const denylist = fs.existsSync(denylistFile)
  ? fs
      .readFileSync(denylistFile, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  : []

const findings = []
for (const rel of tracked()) {
  if (SKIP_FILES.has(path.basename(rel))) continue
  const ext = path.extname(rel).toLowerCase()
  if (BINARY.has(ext) || !EXT.has(ext)) continue
  let text
  try {
    text = fs.readFileSync(path.join(root, rel), 'utf8')
  } catch {
    continue
  }
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    for (const check of CHECKS) {
      for (const match of line.matchAll(check.re)) {
        const value = match[0]
        if (check.allow(value)) continue
        findings.push({ file: rel, line: index + 1, kind: check.name, value })
      }
    }
    for (const term of denylist) {
      if (line.toLowerCase().includes(term.toLowerCase())) {
        findings.push({ file: rel, line: index + 1, kind: 'denylisted term', value: term })
      }
    }
  }
}

/**
 * Screenshots are the one artefact this gate cannot read (they are pixels, not text). The rule
 * that keeps them clean is enforced at the source instead: every screenshot script must boot its
 * own throwaway Host, never talk to whatever happens to be running on the developer's machine.
 */
const shotScripts = tracked().filter((f) => /^scripts\/shots[^/]*\.mjs$/.test(f))
for (const rel of shotScripts) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8')
  if (/127\.0\.0\.1:(5178|8787)/.test(text) || /\b5178\b/.test(text)) {
    findings.push({ file: rel, line: 1, kind: 'screenshot script talks to a live dev server', value: 'use scripts/shot-host.mjs' })
  }
}

if (!findings.length) {
  console.log('privacy: clean')
  console.log(`  ${tracked().length} tracked files · 0 email / phone / home path${denylist.length ? ` · ${denylist.length} denylisted term(s) not found` : ''}`)
  process.exit(0)
}

console.error(`privacy: ${findings.length} potential personal-data ${findings.length === 1 ? 'match' : 'matches'} in tracked files`)
for (const f of findings.slice(0, 30)) console.error(`  ${f.file}:${f.line}  ${f.kind}  ${f.value}`)
if (findings.length > 30) console.error(`  … and ${findings.length - 30} more`)
console.error('')
console.error('Replace the value with a placeholder, or — if it is a false positive — add the')
console.error('literal to .privacy-denylist exclusions by narrowing the check in this script.')
process.exit(1)
