#!/usr/bin/env node
/** Run both localisation scanners: JS string literals and build-time-wrapped JSX text. */
import { spawnSync } from 'node:child_process'

let failed = 0
for (const script of ['scripts/i18n-check.mjs', 'scripts/i18n-jsx.mjs']) {
  // Forward flags (--strict): without this the "strict" gate ran the baseline-free report
  // mode and always exited 0, so missing translations never blocked verify.
  const r = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: 'inherit' })
  if (r.status !== 0) failed += 1
}
process.exit(failed ? 1 : 0)
