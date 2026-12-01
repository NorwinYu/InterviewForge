#!/usr/bin/env node
/**
 * Regenerate the README screenshots against the running dev UI.
 *   pnpm server   (Agent Host on :8787)
 *   pnpm build    (the Host serves dist/; no dev server needed)
 *   node scripts/shots-readme.mjs
 * A temporary coding session is created for the live-room shot and purged afterwards.
 */
import { chromium } from 'playwright-core'
import { launchUi } from './ui-browser.mjs'
import { startShotHost, seedDemoRuns } from './shot-host.mjs'
import fs from 'node:fs'
import path from 'node:path'

const OUT = path.join(process.cwd(), 'docs', 'screenshots')
fs.mkdirSync(OUT, { recursive: true })

// Isolated, seeded Host: the screenshots must never contain the developer's own data.
const host = await startShotHost()
const API = host.api
const UI = host.base
const token = await host.unlock()
// A fresh seed has no history; generate two finished mock interviews so the shots show the
// product working instead of an empty state. Deterministic, offline, and synthetic.
const demoIds = await seedDemoRuns(host, token, { count: 2 })
console.log('seeded demo sessions', demoIds.join(', '))
const unlock = { token }
const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

const sessions = (await (await fetch(`${API}/sessions`, { headers: auth })).json()).sessions ?? []
const reportSession = sessions.find((s) => s.status === 'completed' && s.score > 0) ?? sessions[0]

const temp = await (await fetch(`${API}/sessions`, {
  method: 'POST',
  headers: auth,
  body: JSON.stringify({ config: { type: 'coding', counts: { fundamentals: 0, project: 0, coding: 2 }, resumeId: 'R3', durationMin: 20 } }),
})).json()
const liveId = temp.sessionId

const browser = await launchUi()
const shoot = async (route, file, { lang = 'zh', wait = 1500, code = false, theme = 'light' } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(({ token, l, t }) => {
    localStorage.setItem('ifg-profile-token', token)
    localStorage.setItem('ifg-profile', 'lin')
    localStorage.setItem('ifg-theme', t)
    localStorage.setItem('ifg-lang', l)
  }, { token: unlock.token, l: lang, t: theme })
  const page = await ctx.newPage()
  await page.goto(`${UI}/#/${route}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(wait)
  if (code) {
    const tab = page.getByRole('button', { name: /编码/ }).first()
    if (await tab.count()) { await tab.click(); await page.waitForTimeout(700) }
  }
  await page.screenshot({ path: path.join(OUT, file) })
  await ctx.close()
  console.log('captured', file)
}

const pages = [
  ['new', 'new'],
  ['knowledge', 'knowledge'],
  ['heatmap', 'heatmap'],
  ['lineage', 'lineage'],
  ['profile', 'profile'],
  ['review', 'review'],
]
for (const lang of ['zh', 'en']) {
  for (const [route, name] of pages) {
    await shoot(route, `${name}-light-${lang}.png`, { lang })
  }
  await shoot(`live/${liveId}`, `live-room-light-${lang}.png`, { lang, code: true, wait: 2500 })
  if (reportSession) await shoot(`live-report/${reportSession.id}`, `live-report-light-${lang}.png`, { lang, wait: 2200 })
}
await shoot('kernel', 'kernel-light-zh.png', { wait: 2000 })

const darkCtx = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 })
await darkCtx.addInitScript(({ token }) => {
  localStorage.setItem('ifg-profile-token', token)
  localStorage.setItem('ifg-profile', 'lin')
  localStorage.setItem('ifg-theme', 'dark')
  localStorage.setItem('ifg-lang', 'zh')
}, { token: unlock.token })
const darkPage = await darkCtx.newPage()
await darkPage.goto(`${UI}/#/dashboard`, { waitUntil: 'domcontentloaded' })
await darkPage.waitForTimeout(1600)
await darkPage.screenshot({ path: path.join(OUT, 'dashboard-dark-zh.png') })
console.log('captured dashboard-dark-zh.png')
await darkCtx.close()

// Clean up the temporary session *before* the dashboard shots: otherwise the README shows
// an "In progress" strip for a session that never really existed.
await fetch(`${API}/sessions/${liveId}/archive`, { method: 'POST', headers: auth, body: JSON.stringify({ archived: true }) })
await fetch(`${API}/sessions/${liveId}/purge`, { method: 'DELETE', headers: auth })
console.log('purged temp session', liveId)

for (const lang of ['zh', 'en']) await shoot('dashboard', `dashboard-light-${lang}.png`, { lang })
await shoot('dashboard', 'dashboard-dark-zh.png', { lang: 'zh', theme: 'dark' })
await browser.close()
host.stop()
// Chromium teardown can keep the loop alive; the work is done, so stop here.
process.exit(0)
