#!/usr/bin/env node
/**
 * Prose review: catch documentation that describes a system the code no longer is.
 *
 * `docs:check` proves every endpoint a doc mentions exists, and `docs:claims` proves the counts
 * match. Neither can see a sentence like "the frontend is a prototype with demo data" or a table
 * row that says a command is unimplemented after it shipped — which is exactly how the last two
 * rounds of doc rot happened.
 *
 * This script only makes claims it can prove:
 *   1. a "not implemented" row that names a CLI command the CLI dispatches;
 *   2. a "not implemented" row that names an endpoint the server registers;
 *   3. phrases that contradicted reality before ("UI prototype with demo data", "演示数据");
 *   4. the gate count in prose vs the real `verify` chain.
 * Anything it cannot verify is left alone — guessing produces noise, and noisy gates get ignored.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const docs = ['README.md', 'README.zh-CN.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)]

const findings = []
const report = (file, line, message) => findings.push(`${file}:${line}  ${message}`)

// What the code actually provides.
const cli = read('server/cli.ts')
const cliCommands = new Set([...cli.matchAll(/if \(cmd === '([a-z-]+)'/g)].map((m) => m[1]))
const routeFiles = fs.readdirSync(path.join(root, 'server/routes')).filter((f) => f.endsWith('.ts'))
const endpoints = new Set()
for (const file of [...routeFiles.map((f) => `server/routes/${f}`), 'server/api.ts']) {
  for (const m of read(file).matchAll(/app\.(?:get|post|put|patch|delete)\('(\/api\/v1\/[^']+)'/g)) endpoints.add(m[1])
}

// Phrases that were literally false at some point in this project's life.
const FORBIDDEN = [
  { re: /prototype with demo data/i, why: 'the UI reads every business value from the local host' },
  { re: /高保真原型[^\n]{0,8}演示数据/, why: '前端不再包含演示数据' },
  { re: /前端.{0,6}演示数据/, why: '前端不再包含演示数据' },
]

for (const file of docs) {
  if (!fs.existsSync(path.join(root, file))) continue
  const lines = read(file).split('\n')
  lines.forEach((line, index) => {
    const at = index + 1
    for (const rule of FORBIDDEN) {
      if (rule.re.test(line)) report(file, at, `stale claim — ${rule.why}`)
    }
    // "…| ❌ 未实现 |" rows: only meaningful when the same line names a command or endpoint.
    if (!/未实现|not implemented|TODO/i.test(line)) return
    for (const cmd of cliCommands) {
      if (new RegExp(`\\bifg ${cmd}\\b`).test(line)) report(file, at, `says \`ifg ${cmd}\` is unimplemented, but server/cli.ts dispatches it`)
    }
    for (const endpoint of endpoints) {
      if (line.includes(endpoint)) report(file, at, `says ${endpoint} is unimplemented, but the server registers it`)
    }
  })
}

// Gate count: the verify chain is the only source of truth.
const verify = JSON.parse(read('package.json')).scripts.verify
const gateCount = verify.split('&&').length
for (const file of docs) {
  if (!fs.existsSync(path.join(root, file))) continue
  read(file)
    .split('\n')
    .forEach((line, index) => {
      // Chinese and English phrasing both drift; match either.
      const m = line.match(/(\d+) 道门禁/) ?? line.match(/(\d+) gates?\b/)
      if (m && Number(m[1]) !== gateCount) {
        report(file, index + 1, `claims ${m[1]} gates, package.json verify chains ${gateCount}`)
      }
    })
}

console.log(`prose review: ${docs.length} docs · ${cliCommands.size} CLI commands · ${endpoints.size} endpoints · ${gateCount} gates`)
if (findings.length) {
  console.log(`suspect statements: ${findings.length}`)
  for (const f of findings) console.log('  ' + f)
} else {
  console.log('suspect statements: 0')
}
if (process.argv.includes('--strict') && findings.length) process.exit(1)

// Keep `execFileSync` typed for the unused-import lint; the import documents intent for future
// checks that need git history.
void execFileSync
