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
// Tool names are mostly dotted (kb.search), but not all of them (delegate, present).
const toolNames = [...new Set([...tools.matchAll(/name: '([a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)?)'/g)].map((m) => m[1]))]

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

// Route count: the API layer's size used to be a hand-written number (175 while the code had
// 170). Derive it the same way docs-check counts endpoints.
// Routers live in server/routes/*.ts, but api.ts registers its own (health, profiles, MCP), so
// the honest total is both — counting one of them is how the doc ended up at 175.
const routeFiles = readdirSync(path.join(ROOT, 'server/routes')).filter((f) => f.endsWith('.ts'))
let routes = [...read('server/api.ts').matchAll(/app\.(?:get|post|put|patch|delete)\(/g)].length
for (const f of routeFiles) {
  routes += [...read(path.join('server/routes', f)).matchAll(/app\.(?:get|post|put|patch|delete)\(/g)].length
}
const archText = read('docs/ARCHITECTURE.md')
const routeClaim = archText.match(/(\d+) 条 \/api\/v1 路由/)
if (routeClaim && Number(routeClaim[1]) !== routes) {
  findings.push(`docs/ARCHITECTURE.md: claims ${routeClaim[1]} routes, code has ${routes}`)
}
const agentToolClaim = archText.match(/(\d+) Agent · (\d+) 工具/)
if (agentToolClaim) {
  if (Number(agentToolClaim[1]) !== agentIds.length) findings.push(`docs/ARCHITECTURE.md: claims ${agentToolClaim[1]} agents, source has ${agentIds.length}`)
  if (Number(agentToolClaim[2]) !== toolNames.length) findings.push(`docs/ARCHITECTURE.md: claims ${agentToolClaim[2]} tools, source has ${toolNames.length}`)
}

// End-to-end check count: the TESTING doc lists them one by one, so the number must match.
const e2eChecks = [...read('scripts/e2e.mjs').matchAll(/\n {2}pass\(/g)].length
const e2eClaim = read('docs/TESTING.md').match(/共 \*\*(\d+) 项\*\*/)
if (e2eClaim && Number(e2eClaim[1]) !== e2eChecks) {
  findings.push(`docs/TESTING.md: claims ${e2eClaim[1]} e2e checks, scripts/e2e.mjs has ${e2eChecks}`)
}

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
  ['server/interview/engine.ts', 'engine.ts'],
  ['server/interview/report-builder.ts', 'report-builder.ts'],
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
