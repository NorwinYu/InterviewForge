#!/usr/bin/env node
/**
 * One-command smoke test: boot a throwaway host, check the API surface, load the UI in a
 * real browser, then shut everything down. Catches "it builds but does not run" problems
 * without needing the user's data.
 *
 *   node scripts/smoke.mjs            # uses a temp data dir, random port
 *   IFG_SMOKE_KEEP=1 node scripts/smoke.mjs   # keep the temp dir for inspection
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { launchUi } from './ui-browser.mjs'

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-smoke-'))
const port = await freePort()
const base = `http://127.0.0.1:${port}`

const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
  env: { ...process.env, IFG_DATA_DIR: dataDir, IFG_PORT: String(port), IFG_MOCK: '1', IFG_SEED_DEMO: '1', IFG_JOBS: '0', IFG_WATCH: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
child.stdout.on('data', (d) => { serverLog += d })
child.stderr.on('data', (d) => { serverLog += d })

const fail = (msg) => {
  console.error(`✖ ${msg}`)
  console.error(serverLog.split('\n').slice(-12).join('\n'))
  child.kill('SIGKILL')
  if (!process.env.IFG_SMOKE_KEEP) fs.rmSync(dataDir, { recursive: true, force: true })
  process.exit(1)
}

let up = false
for (let i = 0; i < 60; i += 1) {
  await wait(500)
  try {
    const res = await fetch(`${base}/api/v1/health`)
    if (res.ok) { up = true; break }
  } catch { /* not yet */ }
}
if (!up) fail('host did not start within 30s')

const checks = []
const check = async (name, fn) => {
  try {
    await fn()
    checks.push(`✔ ${name}`)
  } catch (err) {
    fail(`${name}: ${String(err?.message ?? err)}`)
  }
}

await check('health reports ok + version', async () => {
  const h = await (await fetch(`${base}/api/v1/health`)).json()
  if (!h.ok) throw new Error('health.ok is false')
  if (!h.version) throw new Error('health is missing a version')
  if (!Array.isArray(h.agents) || h.agents.length !== 8) throw new Error(`expected 8 agents, got ${h.agents?.length}`)
})

let token = ''
await check('profile unlocks with its PIN', async () => {
  const prof = (await (await fetch(`${base}/api/v1/profiles`)).json()).profiles?.[0]
  if (!prof) throw new Error('no profile was seeded')
  const res = await fetch(`${base}/api/v1/profiles/${prof.id}/unlock`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: '1234' }),
  })
  if (!res.ok) throw new Error(`unlock returned ${res.status}`)
  token = (await res.json()).token
  if (!token) throw new Error('unlock returned no token')
})

const authed = (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })

await check('an unauthenticated API call is refused', async () => {
  const res = await fetch(`${base}/api/v1/sessions`)
  if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`)
})

await check('a session can be created and read back', async () => {
  const created = await (await authed('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({ config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 }, durationMin: 10 } }),
  })).json()
  if (!created.sessionId) throw new Error('no sessionId returned')
  let ready = false
  for (let i = 0; i < 40; i += 1) {
    await wait(500)
    const s = await (await authed(`/api/v1/sessions/${created.sessionId}`)).json()
    if ((s.session?.state?.questions ?? []).length > 0) { ready = true; break }
  }
  if (!ready) throw new Error('session never produced a question')
  await authed(`/api/v1/sessions/${created.sessionId}/archive`, { method: 'POST', body: JSON.stringify({ archived: true }) })
  await authed(`/api/v1/sessions/${created.sessionId}/purge`, { method: 'DELETE' })
})

await check('the built UI loads without console errors', async () => {
  const browser = await launchUi()
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    await ctx.addInitScript(({ t, p, port }) => {
      localStorage.setItem('ifg-profile-token', t)
      localStorage.setItem('ifg-profile', p)
      localStorage.setItem('ifg-theme', 'light')
      localStorage.setItem('ifg-lang', 'zh')
    }, { t: token, p: 'lin', port })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url().slice(0, 60)}`) })
    await page.goto(`${base}/#/dashboard`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(3000)
    const text = (await page.locator('body').innerText()).trim()
    if (text.length < 50) throw new Error(`the page rendered ${text.length} characters`)
    if (errors.length) throw new Error(`page errors: ${errors.slice(0, 3).join(' | ')}`)
  } finally {
    await browser.close()
  }
})

child.kill('SIGTERM')
await wait(1500)
if (!process.env.IFG_SMOKE_KEEP) fs.rmSync(dataDir, { recursive: true, force: true })
console.log(checks.join('\n'))
console.log(`\n✔ smoke passed (${checks.length} checks)`)
