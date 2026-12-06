#!/usr/bin/env node
/**
 * Replay the coverage threshold against recorded rounds.
 *
 * The round policy closes a question at `coverage >= 0.62` (or when the follow-up cap is hit).
 * That number was chosen by hand. Every round decision is already in the event log with its
 * observed coverage, so the question "what would a different threshold have done" is answerable
 * without touching the product: it changes how many follow-ups each question would have taken.
 *
 * This does NOT invent a counterfactual score — the answers that would have been asked never
 * existed. It reports what a threshold costs (follow-ups) and how close it sits to the decisions
 * that were actually taken, which is what a calibration needs before anyone changes the constant.
 *
 *   node scripts/calibrate-coverage.mjs [profileId]
 *   IFG_DATA_DIR=/path/to/data node scripts/calibrate-coverage.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')

const dataDir = process.env.IFG_DATA_DIR ?? path.join(os.homedir(), '.interviewforge')
const profilesDir = path.join(dataDir, 'profiles')
if (!fs.existsSync(profilesDir)) {
  console.error(`no profiles under ${dataDir}`)
  process.exit(1)
}

const wanted = process.argv[2]
const profileDirs = fs
  .readdirSync(profilesDir)
  .filter((id) => !wanted || id === wanted)
  .map((id) => ({ id, db: path.join(profilesDir, id, 'app.db') }))
  .filter((p) => fs.existsSync(p.db))

const rows = []
for (const p of profileDirs) {
  const db = new Database(p.db, { readonly: true, fileMustExist: true })
  const events = db.prepare("SELECT type, payload FROM events WHERE type IN ('RoundClosed','RoundDecision')").all()
  for (const e of events) {
    let data = {}
    try {
      const parsed = JSON.parse(e.payload)
      // Events store the payload object directly; older rows nested it under `data`.
      data = parsed?.data ?? parsed ?? {}
    } catch {
      continue
    }
    const coverage = Number(data.coverage)
    if (!Number.isFinite(coverage)) continue
    rows.push({ profile: p.id, closed: e.type === 'RoundClosed', coverage })
  }
  db.close()
}

if (!rows.length) {
  console.log('no round decisions with coverage recorded yet — run an interview first')
  process.exit(0)
}

const current = 0.62
const thresholds = [0.5, 0.55, 0.6, 0.62, 0.65, 0.7, 0.75, 0.8]
const closed = rows.filter((r) => r.closed).map((r) => r.coverage)
const atCurrent = closed.filter((c) => c < current).length
console.log(`rounds with coverage: ${rows.length} · closed: ${closed.length}`)
console.log(`closed by coverage (>= ${current}): ${closed.length - atCurrent} · closed by the follow-up cap: ${atCurrent}\n`)
console.log('threshold | extra follow-ups vs now | rounds that would close on coverage')
console.log('--------- | ----------------------- | ---------------------------------')
for (const t of thresholds) {
  const below = closed.filter((c) => c < t).length
  const extra = below - atCurrent
  const byCoverage = closed.length - below
  const mark = t === current ? '  ← current' : ''
  console.log(`${t.toFixed(2).padStart(9)} | ${String(extra >= 0 ? `+${extra}` : extra).padStart(23)} | ${String(byCoverage).padStart(33)}${mark}`)
}
const observed = rows.map((r) => r.coverage).sort((a, b) => a - b)
const at = (q) => observed[Math.min(observed.length - 1, Math.floor(q * observed.length))].toFixed(2)
console.log(`\nobserved coverage: p10 ${at(0.1)} · p50 ${at(0.5)} · p90 ${at(0.9)} · max ${observed.at(-1).toFixed(2)}`)
if (observed.at(-1) < current) {
  console.log(`\n⚠ no round ever reached ${current}: every question closed on the follow-up cap.`)
  console.log('  With the mock provider that is expected (the analyst is deterministic and terse);')
  console.log('  calibrating against mock data would tune the constant to a fake distribution.')
  console.log('  Re-run this after real-provider sessions.')
} else {
  // The useful question is not "what is the mean" but "does the threshold sit somewhere stable".
  // If no observation lands near it, small changes cannot change behaviour — that is a good place
  // for a constant, and it is worth saying so instead of implying precision.
  const near = observed.filter((c) => Math.abs(c - current) <= 0.05).length
  const below = observed.filter((c) => c < current).length
  const above = observed.filter((c) => c >= current).length
  console.log(`\nthreshold sits between ${below} round(s) below and ${above} at/above it; ${near} observed within ±0.05`)
  if (near === 0) {
    console.log(`no round was ever observed near ${current}: the decision boundary falls in an empty band,`)
    console.log('so ±0.05 changes would not have altered any decision on this data.')
  }
}
console.log('\nchanging the constant without replaying this is guessing; changing it without new interviews is still guessing.')
