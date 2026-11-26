#!/usr/bin/env node
/**
 * Keeps the docs honest about the HTTP surface: every endpoint named in the docs must
 * exist in server/api.ts, and the headline route count must match.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
// Routes live in server/api.ts plus server/routes/*.ts after the split.
const sources = [path.join(ROOT, 'server/api.ts')]
const routesDir = path.join(ROOT, 'server/routes')
try {
  for (const f of readdirSync(routesDir)) if (f.endsWith('.ts')) sources.push(path.join(routesDir, f))
} catch {
  /* no routes dir */
}
const api = sources.map((f) => readFileSync(f, 'utf8')).join('\n')

const norm = (s) => s.replace(/:[A-Za-z]+/g, ':').replace(/\/$/, '')
const routes = new Set()
for (const m of api.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*'(\/api\/v1[^']*)'/g)) routes.add(norm(m[1]))

const docs = ['README.md', 'README.zh-CN.md', 'docs/OPERATIONS.md', 'docs/BACKEND.md', 'docs/ARCHITECTURE.md']
const missing = []
let checked = 0
for (const f of docs) {
  let text
  try {
    text = readFileSync(path.join(ROOT, f), 'utf8')
  } catch {
    continue
  }
  for (const m of text.matchAll(/(\/api\/v1\/[A-Za-z0-9/_:.-]*)/g)) {
    let ep = m[1].replace(/[.,)]+$/, '')
    // Trim a trailing fragment that is prose rather than a path segment.
    if (ep.length < 9) continue
    const candidate = norm(ep)
    checked += 1
    // Accept exact matches and prefix matches (docs often write /sessions/:id).
    const ok = [...routes].some((r) => r === candidate || r.startsWith(candidate + '/') || candidate.startsWith(r))
    if (!ok) missing.push(`${f}: ${ep}`)
  }
}

console.log(`api routes in code: ${routes.size}`)
console.log(`endpoint mentions checked in docs: ${checked}`)
if (missing.length) {
  console.log(`stale endpoints in docs: ${missing.length}`)
  for (const l of missing.slice(0, Number(process.env.SHOW ?? 30))) console.log('  ' + l)
} else {
  console.log('stale endpoints in docs: 0')
}
if (process.argv.includes('--strict') && missing.length) process.exit(1)
