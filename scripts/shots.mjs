#!/usr/bin/env node
/**
 * Per-screen documentation shots.
 *
 *   node scripts/shots.mjs                 # zh, light, default route set
 *   node scripts/shots.mjs en             # English UI
 *   node scripts/shots.mjs zh dark        # dark theme
 *   node scripts/shots.mjs zh light dashboard,new
 *
 * The Host is booted by scripts/shot-host.mjs in a temp data dir with the demo seed and the mock
 * provider — never the developer's own database. Requires `pnpm build` (the Host serves dist/).
 */
import { launchUi } from './ui-browser.mjs'
import { startShotHost, seedDemoRuns } from './shot-host.mjs'
import fs from 'node:fs'

const lang = process.argv[2] === 'en' ? 'en' : 'zh'
const theme = process.argv[3] === 'dark' ? 'dark' : 'light'
const routes = process.argv[4]
  ? process.argv[4].split(',')
  : ['dashboard', 'new', 'review', 'heatmap', 'interview', 'lineage', 'knowledge', 'profile']

fs.mkdirSync('docs/screenshots', { recursive: true })
const host = await startShotHost()
const token = await host.unlock()
// Finished mock interviews, so screens are populated rather than empty. Synthetic and offline.
await seedDemoRuns(host, token, { count: 2 })
const browser = await launchUi()
const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })
await context.addInitScript(({ lang, theme, token }) => {
  localStorage.setItem('ifg-lang', lang)
  localStorage.setItem('ifg-theme', theme)
  localStorage.setItem('ifg-profile', 'lin')
  localStorage.setItem('ifg-profile-token', token)
}, { lang, theme, token })
const page = await context.newPage()
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message))

try {
  for (const route of routes) {
    await page.goto(`${host.base}/#/${route}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(route === 'interview' ? 2500 : 1000)
    const name = route.replace(/\//g, '-')
    await page.screenshot({ path: `docs/screenshots/${name}-${theme}-${lang}.png` })
    console.log('shot', name, theme, lang)
  }
  if (errors.length) console.log('ERRORS\n' + [...new Set(errors)].join('\n'))
} finally {
  await browser.close()
  host.stop()
  // Chromium teardown can keep the loop alive; the shots are written, so stop here.
  process.exit(0)
}
