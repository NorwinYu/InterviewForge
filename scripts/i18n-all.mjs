#!/usr/bin/env node
/** Run both localisation scanners: JS string literals and build-time-wrapped JSX text. */
import { spawnSync } from 'node:child_process'

let failed = 0
for (const script of ['scripts/i18n-check.mjs', 'scripts/i18n-jsx.mjs']) {
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit' })
  if (r.status !== 0) failed += 1
}
process.exit(failed ? 1 : 0)
