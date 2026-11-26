#!/usr/bin/env node
/**
 * Keep the READMEs honest about counts that are easy to drift: screens, agents, tools and
 * the test total. Every claim here is derived from the source, not hand-maintained.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8')

// Screens = routed pages in App.tsx plus the two handled before the switch.
const app = read('src/App.tsx')
const routed = new Set([...app.matchAll(/case '([a-z-]+)':/g)].map((m) => m[1]))
for (const special of ['live', 'profiles']) if (app.includes(`route === '${special}'`)) routed.add(special)
const screens = routed.size

const agents = read('server/kernel/agents.ts')
const agentIds = [...agents.matchAll(/^ {2}'?([a-z-]+)'?: \{/gm)].map((m) => m[1])
const tools = read('server/kernel/tools.ts')
const toolNames = [...new Set([...tools.matchAll(/name: '([a-z]+\.[a-z]+)'/g)].map((m) => m[1]))]

// Test total from the last coverage run is not available here; count `test(` declarations.
const testFiles = readdirSync(path.join(ROOT, 'server/tests')).filter((f) => f.endsWith('.test.ts'))
const testCount = testFiles.reduce((n, f) => n + [...read(path.join('server/tests', f)).matchAll(/^test\(/gm)].length, 0)

const findings = []
const check = (file, pattern, actual, label) => {
  const text = read(file)
  const m = text.match(pattern)
  if (!m) {
    findings.push(`${file}: no ${label} claim found`)
    return
  }
  const claimed = Number(m[1])
  if (claimed !== actual) findings.push(`${file}: claims ${claimed} ${label}, source has ${actual}`)
}

for (const file of ['README.md', 'README.zh-CN.md']) {
  check(file, /(\d+) (?:screens|个页面)/, screens, 'screens')
  check(file, /(\d+) (?:zod-validated tools|个带 zod 校验的工具)/, toolNames.length, 'tools')
}
check('README.md', /(\d+) agents/, agentIds.length, 'agents')
// Test totals in prose drifted (122 / 147 / 217 while the suite had 221). Compare them.
check('README.md', /(\d+) backend tests/, testCount, 'backend tests')
check('docs/ARCHITECTURE.md', /(\d+) 项测试覆盖/, testCount, 'tests')
check('docs/TESTING.md', /\| (\d+) 项，/, testCount, 'tests')

// The architecture doc quotes line counts for the server modules; they drift every round.
const arch = read('docs/ARCHITECTURE.md')
for (const [file, label] of [
  ['server/api.ts', 'api.ts'],
  ['server/http.ts', 'http.ts'],
  ['server/routes/sessions.ts', 'sessions.ts'],
  ['server/routes/knowledge.ts', 'knowledge.ts'],
  ['server/routes/runs.ts', 'runs.ts'],
  ['server/routes/providers.ts', 'providers.ts'],
  ['server/routes/provenance.ts', 'provenance.ts'],
  ['server/routes/memory.ts', 'memory.ts'],
]) {
  const actual = read(file).split('\n').length
  const m = arch.match(new RegExp(`${label.replace('.', '\\.')}\\s+(\\d+) 行`))
  if (!m) continue
  // Allow ±5 lines: comments get edited without the doc being re-read.
  if (Math.abs(Number(m[1]) - actual) > 5) findings.push(`docs/ARCHITECTURE.md: ${label} claims ${m[1]} lines, file has ${actual}`)
}

// The version is claimed in package.json only; /health and host.json read it from there.
console.log(`source: ${screens} screens · ${agentIds.length} agents · ${toolNames.length} tools · ${testCount} tests`)
if (findings.length) {
  console.log(`stale claims: ${findings.length}`)
  for (const f of findings) console.log('  ' + f)
} else {
  console.log('stale claims: 0')
}
if (process.argv.includes('--strict') && findings.length) process.exit(1)
