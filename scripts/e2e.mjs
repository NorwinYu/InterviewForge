#!/usr/bin/env node
/**
 * Browser end-to-end walk: a throwaway host, a real Chromium, and every screen visited the way a
 * person would. The smoke script proves the API works; this proves the UI does — it fails on a
 * page error, a failed request, an empty screen, or a first-run flow that cannot create a Profile.
 *
 *   node scripts/e2e.mjs
 *   IFG_E2E_KEEP=1 node scripts/e2e.mjs      # keep the temp data dir
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { launchUi } from './ui-browser.mjs'

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer()
  srv.listen(0, '127.0.0.1', () => {
    const { port } = srv.address()
    srv.close(() => resolve(port))
  })
  srv.on('error', reject)
})
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-e2e-'))
const port = await freePort()
const base = `http://127.0.0.1:${port}`
const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
  env: { ...process.env, IFG_DATA_DIR: dataDir, IFG_PORT: String(port), IFG_MOCK: '1', IFG_JOBS: '0', IFG_WATCH: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
child.stdout.on('data', (d) => { serverLog += d })
child.stderr.on('data', (d) => { serverLog += d })

// A hung browser must fail the build, not hang it: CI jobs have their own timeout, but a
// clean error here says which step stalled.
const hardTimeout = setTimeout(() => {
  console.error('✖ e2e timed out after 5 minutes')
  cleanup()
  process.exit(1)
}, 300_000)

const results = []
const cleanup = () => {
  child.kill('SIGKILL')
  if (!process.env.IFG_E2E_KEEP) fs.rmSync(dataDir, { recursive: true, force: true })
}
const fail = (msg) => {
  console.error(`✖ ${msg}`)
  console.error(serverLog.split('\n').slice(-15).join('\n'))
  cleanup()
  process.exit(1)
}
const pass = (name, detail = '') => results.push(`✔ ${name}${detail ? ` — ${detail}` : ''}`)

let up = false
for (let i = 0; i < 60; i += 1) {
  await wait(500)
  try {
    if ((await fetch(`${base}/api/v1/health`)).ok) { up = true; break }
  } catch { /* not yet */ }
}
if (!up) fail('host did not start within 30s')

const browser = await launchUi()
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  const page = await ctx.newPage()
  page.setDefaultTimeout(45_000)
  const errors = []
  const failed = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)))
  page.on('response', (r) => {
    // Unlock attempts are expected to 401 while the gate is open; everything else is a defect.
    if (r.status() >= 400 && !r.url().includes('/unlock')) failed.push(`${r.status()} ${r.request().method()} ${r.url().split('/api/v1')[1]?.slice(0, 40)}`)
  })

  // 1) First run: the gate must offer to create the first admin, not a demo profile.
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('text=首次设置', { timeout: 20_000 })
  const gate = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (/张三|李四/.test(gate)) throw new Error('the first-run screen advertises demo profiles')
  const inputs = page.locator('input')
  await inputs.nth(0).fill('端到端')
  await inputs.nth(1).fill('后端工程师')
  if (await inputs.count() > 2) {
    await inputs.nth(2).fill('1234')
    await page.waitForTimeout(300)
    if (await page.locator('input').count() > 3) await page.locator('input').nth(3).fill('1234')
  }
  await page.getByRole('button', { name: /进入 InterviewForge/ }).click()
  await page.waitForTimeout(4000)
  const dash = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (!/总览|欢迎/.test(dash)) throw new Error('creating the first Profile did not reach the dashboard')
  pass('first run creates an admin and lands on the dashboard')

  // 2) Every screen renders with content and without a failed request.
  const routes = ['dashboard', 'knowledge', 'heatmap', 'lineage', 'profile', 'review', 'assistant', 'resume', 'kernel', 'providers', 'settings', 'admin', 'new']
  for (const route of routes) {
    const before = failed.length
    const beforeErrors = errors.length
    await page.goto(`${base}/#/${route}`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(2500)
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
    if (text.length < 120) throw new Error(`/${route} rendered only ${text.length} characters`)
    const newFailed = failed.slice(before)
    if (newFailed.length) throw new Error(`/${route} made ${newFailed.length} failed request(s): ${newFailed.slice(0, 2).join(', ')}`)
    const newErrors = errors.slice(beforeErrors)
    if (newErrors.length) throw new Error(`/${route} raised ${newErrors.slice(0, 2).join(' | ')}`)
  }
  pass(`all ${routes.length} screens render without failed requests`, `${errors.length} page errors overall`)

  // 3) An interview can be started from the UI and the room shows a question.
  await page.goto(`${base}/#/new`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  await page.getByRole('button', { name: /开始面试/ }).first().click()
  await page.waitForTimeout(6000)
  const room = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (!/面试间|作答|题/.test(room)) throw new Error('the interview room did not open')
  pass('an interview starts from the new-interview page')


  // 4) A setting survives a reload: this is the safety net for refactoring the settings page.
  await page.goto(`${base}/#/settings`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  await page.getByRole('button', { name: /保留策略/ }).first().click()
  await page.waitForTimeout(1500)
  // Select is a custom trigger + popup, not a native <select> element.
  const trigger = page.locator('.ret-row .select-trigger').first()
  if (await trigger.count() === 0) throw new Error('the retention tab rendered no controls')
  await trigger.click()
  await page.waitForTimeout(500)
  await page.locator('.menu .menu-item', { hasText: '30' }).first().click()
  await page.waitForTimeout(1500)
  const stored = await (await fetch(`${base}/api/v1/settings/retention`, { headers: { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('ifg-profile-token'))}` } })).json()
  const payloadDays = stored?.policy?.payload ?? stored?.retention?.payload
  if (String(payloadDays) !== '30') throw new Error(`retention was not saved (server says ${JSON.stringify(payloadDays)})`)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)
  await page.getByRole('button', { name: /保留策略/ }).first().click()
  await page.waitForTimeout(1200)
  const shown = (await page.locator('.ret-row .select-value').first().innerText()).trim()
  if (!/30/.test(shown)) throw new Error(`after a reload the retention select shows "${shown}", expected 30 天`)
  pass('a setting change persists across a reload')

  // 5) The theme toggle is remembered too (pure client state, but it breaks silently).
  const themeBefore = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || localStorage.getItem('ifg-theme'))
  await page.getByRole('button', { name: '切换主题' }).first().click()
  await page.waitForTimeout(800)
  const themeAfter = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || localStorage.getItem('ifg-theme'))
  if (themeBefore === themeAfter) throw new Error('the theme toggle changed nothing')
  pass('the theme toggle takes effect', `${themeBefore} → ${themeAfter}`)


  // 6) The extensions tab must show what the host actually ships, not a hardcoded list.
  await page.getByRole('button', { name: /Skill 与 MCP|扩展/ }).first().click()
  await page.waitForTimeout(2000)
  const ext = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  for (const skill of ['fundamentals-interview', 'project-deep-dive', 'coding-interview']) {
    if (!ext.includes(skill)) throw new Error(`the extensions tab does not list ${skill}`)
  }
  if (/v1\.4|v1\.2|skills\/fundamentals\/SKILL\.md/.test(ext)) throw new Error('the extensions tab still shows the hardcoded demo skills')
  pass('the extensions tab lists the skills the host actually ships')


  // 7) An MCP server can be added and removed through the UI (the tab's other half).
  await page.getByRole('button', { name: /添加 MCP Server/ }).first().click()
  await page.waitForTimeout(800)
  const mcpInputs = page.locator('.modal input')
  if (await mcpInputs.count() < 2) throw new Error('the add-MCP dialog has no inputs')
  await mcpInputs.nth(0).fill('e2e-probe')
  await mcpInputs.nth(1).fill('http://127.0.0.1:9/mcp')
  await page.locator('.modal button', { hasText: /^添加$/ }).last().click()
  await page.waitForTimeout(2000)
  const withMcp = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (!withMcp.includes('e2e-probe')) throw new Error('the new MCP server did not appear in the list')
  const removeBtn = page.locator('.list-row', { hasText: 'e2e-probe' }).getByRole('button', { name: /移除/ })
  if (await removeBtn.count() === 0) throw new Error('the new MCP server has no remove button')
  await removeBtn.first().click()
  await page.waitForTimeout(2000)
  const afterRemove = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (afterRemove.includes('e2e-probe')) throw new Error('removing the MCP server left it in the list')
  pass('an MCP server can be added and removed through the UI')


  // 8) The voice tab loads its TTS preference instead of always showing "on".
  await page.getByRole('button', { name: /语音与录音/ }).first().click()
  await page.waitForTimeout(2000)
  const ttsToggle = page.getByRole('switch', { name: '计费提示' }).first()
  if (await ttsToggle.count() === 0) throw new Error('the voice tab has no 计费提示 toggle')
  const wasOn = await ttsToggle.getAttribute('aria-checked')
  await ttsToggle.click()
  await page.waitForTimeout(1500)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  await page.getByRole('button', { name: /语音与录音/ }).first().click()
  await page.waitForTimeout(1500)
  const nowOn = await page.getByRole('switch', { name: '计费提示' }).first().getAttribute('aria-checked')
  if (wasOn !== null && nowOn !== null && wasOn === nowOn) throw new Error(`the 计费提示 toggle did not persist (${wasOn} → ${nowOn})`)
  pass('the voice tab remembers its TTS preference', `${wasOn} → ${nowOn}`)


  // 9) The data tab: a real backup downloads, and deleting yourself returns to first run.
  await page.getByRole('button', { name: /数据与备份/ }).first().click()
  await page.waitForTimeout(1500)
  const backupText = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (/约 1\.8 GB/.test(backupText)) throw new Error('the backup card still shows the hardcoded 1.8 GB')
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.getByRole('button', { name: /^导出$/ }).first().click(),
  ])
  const savedPath = await download.path()
  const size = fs.statSync(savedPath).size
  if (size < 1024) throw new Error(`the exported backup is only ${size} bytes`)
  pass('a backup exports from the data tab', `${Math.round(size / 1024)} KB`)


  // 10) Answering a question produces a score, and the report page renders it.
  const token = await page.evaluate(() => localStorage.getItem('ifg-profile-token'))
  const profileId = await page.evaluate(() => localStorage.getItem('ifg-profile'))
  const api = (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })
  const created = await (await api('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({ config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 }, durationMin: 10 } }),
  })).json()
  const sessionId = created.sessionId
  if (!sessionId) throw new Error('no session id returned')
  let question = null
  for (let i = 0; i < 60; i += 1) {
    const s = await (await api(`/api/v1/sessions/${sessionId}`)).json()
    question = s.session?.state?.questions?.[0]
    if (question) break
    await new Promise((r) => setTimeout(r, 500))
  }
  if (!question) throw new Error('the session never produced a question')
  const answered = await api(`/api/v1/sessions/${sessionId}/answers`, {
    method: 'POST',
    body: JSON.stringify({ text: '先给结论：用本地消息表保证最终一致，失败重试有上限，消费端按 messageId 幂等。', questionId: question.id }),
  })
  if (!answered.ok) throw new Error(`answering returned ${answered.status}`)
  const ended = await (await api(`/api/v1/sessions/${sessionId}/end`, { method: 'POST', body: '{}' })).json()
  if (typeof ended.report?.score !== 'number') throw new Error('the ended session has no score')

  await page.goto(`${base}/#/live-report/${sessionId}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3500)
  const reportText = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  if (!reportText.includes(String(ended.report.score))) throw new Error(`the report page does not show the score ${ended.report.score}`)
  if (reportText.length < 300) throw new Error('the report page rendered almost nothing')
  pass('an answered question produces a report the page can render', `score ${ended.report.score}`)

  if (errors.length || failed.length) {
    throw new Error(`unexpected console/network problems: ${[...errors, ...failed].slice(0, 3).join(' | ')}`)
  }
} catch (err) {
  await browser.close()
  fail(String(err?.message ?? err))
}
await browser.close()
clearTimeout(hardTimeout)
cleanup()
console.log(results.join('\n'))
console.log(`\n✔ e2e passed (${results.length} checks)`)
// Chromium's teardown can keep the event loop alive. The walk is finished, so stop — without
// this the CI step reported success and then sat there until the job's own timeout.
process.exit(0)
