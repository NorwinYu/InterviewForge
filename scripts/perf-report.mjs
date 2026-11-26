#!/usr/bin/env node
/**
 * Load-time baseline for the built app.
 *
 *   pnpm build && pnpm server        # serve dist on :8787
 *   node scripts/perf-report.mjs     # prints a table you can paste into docs/PERFORMANCE.md
 *
 * Measures what a user actually gets (the built bundle, gzip on), not the dev server.
 */
import { launchUi } from './ui-browser.mjs'

const BASE = process.env.IFG_PERF_BASE ?? 'http://127.0.0.1:8787'
const PROFILE = process.env.IFG_PERF_PROFILE ?? 'lin'
const PIN = process.env.IFG_PERF_PIN ?? '1234'
const ROUTES = ['dashboard', 'new', 'knowledge', 'heatmap', 'lineage', 'profile', 'review', 'settings', 'assistant']

const unlock = await (await fetch(`${BASE}/api/v1/profiles/${PROFILE}/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ pin: PIN }),
})).json()
if (!unlock.token) throw new Error(`unlock failed; is the host running at ${BASE}?`)

const browser = await launchUi()
const rows = []
for (const route of ROUTES) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  await ctx.addInitScript(({ token, profile }) => {
    localStorage.setItem('ifg-profile-token', token)
    localStorage.setItem('ifg-profile', profile)
    localStorage.setItem('ifg-theme', 'light')
    localStorage.setItem('ifg-lang', 'zh')
  }, { token: unlock.token, profile: PROFILE })
  const page = await ctx.newPage()
  const started = Date.now()
  await page.goto(`${BASE}/#/${route}`, { waitUntil: 'domcontentloaded' })
  const dcl = Date.now() - started
  await page.waitForTimeout(2500)
  const m = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]
    return {
      ttfb: Math.round(nav?.responseStart ?? 0),
      fcp: Math.round(fcp?.startTime ?? 0),
      kb: Math.round(performance.getEntriesByType('resource').reduce((n, r) => n + (r.transferSize || 0), 0) / 1024),
    }
  })
  rows.push({ route, dcl, ...m })
  await ctx.close()
}
await browser.close()
console.log('| route | DCL (ms) | TTFB (ms) | FCP (ms) | transferred |')
console.log('| --- | --- | --- | --- | --- |')
for (const r of rows) console.log(`| ${r.route} | ${r.dcl} | ${r.ttfb} | ${r.fcp} | ${r.kb} KB |`)
