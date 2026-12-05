#!/usr/bin/env node
/**
 * Production dependency audit with an explicit, narrow exception list.
 *
 * `pnpm audit --prod --audit-level high` fails on `tar`, which arrives through
 * onnxruntime-node. That copy is used **only by onnxruntime's install script** (it lists the
 * downloaded archive), never by the running application, and the advisory has no patched version
 * on the 7.x line that onnxruntime allows. Failing every push on it trains people to ignore the
 * gate, which is worse than a documented exception.
 *
 * Everything else at high or above still fails.
 *
 *   node scripts/audit-prod.mjs
 */
import { execFileSync } from 'node:child_process'

/** Install-time only: reached through onnxruntime-node's postinstall, not the runtime graph. */
const INSTALL_TIME_ONLY = [/onnxruntime-node>tar$/]

const run = () => {
  try {
    return execFileSync('pnpm', ['audit', '--prod', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (err) {
    // pnpm exits non-zero when it finds something; the JSON is still on stdout.
    if (err?.stdout) return String(err.stdout)
    throw err
  }
}

let parsed
try {
  parsed = JSON.parse(run())
} catch {
  // A gate that passes when it cannot run is not a gate. Say what is wrong and fail.
  console.error('audit: could not read `pnpm audit --prod --json` output (is pnpm on PATH?)')
  process.exit(1)
}

const advisories = Object.values(parsed.advisories ?? {})
const blocking = []
const excused = []
for (const a of advisories) {
  const severity = String(a.severity ?? '').toLowerCase()
  if (severity !== 'high' && severity !== 'critical') continue
  const paths = (a.findings ?? []).flatMap((f) => f.paths ?? [])
  const onlyExcused = paths.length > 0 && paths.every((p) => INSTALL_TIME_ONLY.some((re) => re.test(p)))
  const entry = { module: a.module_name, severity, title: a.title, paths: paths.slice(0, 2) }
  ;(onlyExcused ? excused : blocking).push(entry)
}

if (excused.length) {
  console.log(`audit: ${excused.length} advisory item(s) excused (install-time only):`)
  for (const e of excused.slice(0, 3)) console.log(`  ${e.severity} ${e.module} — ${e.title}`)
}
if (!blocking.length) {
  console.log('audit: no blocking production vulnerabilities')
  process.exit(0)
}
console.error(`audit: ${blocking.length} blocking production vulnerabilit${blocking.length === 1 ? 'y' : 'ies'}`)
for (const e of blocking.slice(0, 10)) console.error(`  ${e.severity} ${e.module} — ${e.title}\n    ${e.paths.join(', ')}`)
process.exit(1)
