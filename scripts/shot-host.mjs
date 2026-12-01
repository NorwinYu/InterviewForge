/**
 * A throwaway, seeded Agent Host for screenshots.
 *
 * The screenshot scripts used to drive whatever Host happened to be running on :8787 — which on a
 * real machine means the author's own knowledge base, sessions and API keys end up in the published
 * images. This boots its own instead: a temp data dir, the deterministic mock provider, demo seed
 * rows (张三 / 示例科技), and no background jobs.
 *
 *   const host = await startShotHost()
 *   await host.unlock()          // token for the seeded `lin` profile
 *   … host.base, host.api …
 *   await host.stop()
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

/** Screenshots are served by the Host from `dist/`; a stale or missing build would be misleading. */
export function requireBuiltUi(root = process.cwd()) {
  const entry = path.join(root, 'dist', 'index.html')
  if (!fs.existsSync(entry)) {
    throw new Error('dist/index.html is missing — run `pnpm build` before taking screenshots')
  }
}

export async function startShotHost({ seed = true, jobs = false } = {}) {
  requireBuiltUi()
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-shots-'))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const env = {
    ...process.env,
    IFG_DATA_DIR: dataDir,
    IFG_PORT: String(port),
    // Deterministic local provider: no keys, no network, no cost.
    IFG_MOCK: '1',
    IFG_JOBS: jobs ? '1' : '0',
    IFG_WATCH: '0',
    IFG_SEED_DEMO: seed ? '1' : '0',
  }
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stdout.on('data', (d) => { log += d })
  child.stderr.on('data', (d) => { log += d })

  let up = false
  for (let i = 0; i < 60; i += 1) {
    await wait(500)
    try {
      if ((await fetch(`${base}/api/v1/health`)).ok) { up = true; break }
    } catch { /* still starting */ }
  }
  if (!up) {
    child.kill('SIGKILL')
    fs.rmSync(dataDir, { recursive: true, force: true })
    throw new Error(`shot host did not start within 30s\n${log.split('\n').slice(-15).join('\n')}`)
  }

  const api = `${base}/api/v1`
  const stop = () => {
    child.kill('SIGKILL')
    if (process.env.IFG_SHOTS_KEEP) console.log('kept data dir', dataDir)
    else fs.rmSync(dataDir, { recursive: true, force: true })
  }

  return {
    base,
    api,
    dataDir,
    stop,
    async unlock(profile = 'lin', pin = '1234') {
      const res = await fetch(`${api}/profiles/${profile}/unlock`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin }),
      })
      const body = await res.json().catch(() => ({}))
      if (!body.token) throw new Error(`unlock failed for ${profile}: ${res.status} ${JSON.stringify(body).slice(0, 120)}`)
      return body.token
    },
  }
}

/**
 * Run two complete mock interviews and finish them.
 *
 * A fresh seed has no sessions, so every screenshot came out in an empty state ("no interviews
 * yet"), which is honest but useless as documentation. The mock provider is deterministic and
 * free, so the shot host can generate a real, finished history: same code paths as a user, no
 * network, no cost, and nothing from the developer's own database.
 */
export async function seedDemoRuns(host, token, { count = 2 } = {}) {
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const call = async (method, path, body) => {
    const res = await fetch(`${host.api}${path}`, { method, headers: auth, body: body ? JSON.stringify(body) : undefined })
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${(await res.text()).slice(0, 120)}`)
    return res.json()
  }
  const answers = [
    '先看数据规模与一致性要求：迁移分三步，双写、回填、切读。双写阶段用幂等键保证重复写入不产生重复行，回填按主键分片批量推进，切读前用对账任务比对两侧计数与抽样哈希。',
    '缓存击穿的根因是热点 key 过期瞬间的并发穿透。用单飞（singleflight）把并发的回源合并成一次，再给过期时间加随机抖动避免同一时刻集体失效。',
    '这里我会用一致性哈希分片，但要把虚拟节点数调大以缓解倾斜；扩容时按分片迁移，迁移期间新旧两组都接受写入，读侧按双读校验。',
    '复杂度上，这个解法的瓶颈在排序。如果输入规模到十万级，换成计数排序可以把常数项压下来，代价是额外的 O(n) 空间。',
  ]
  const made = []
  for (let i = 0; i < count; i += 1) {
    const created = await call('POST', '/sessions', {
      // Text-answerable rounds only: a coding round refuses to close until code has actually run,
      // so a seeded coding session would show up as an incomplete report.
      config: {
        type: i === 0 ? 'mixed' : 'fundamentals',
        counts: i === 0 ? { fundamentals: 2, project: 1, coding: 0 } : { fundamentals: 3, project: 1, coding: 0 },
        durationMin: 30,
        style: i === 0 ? 'standard' : 'sharp',
        difficulty: i === 0 ? 3 : 4,
      },
      title: i === 0 ? '后端 · 缓存与迁移' : '后端 · 并发与一致性',
      company: '示例科技',
      role: '后端工程师',
    })
    const id = created.sessionId
    // Let the background plan settle; the first question is ready before the rest.
    for (let tick = 0; tick < 40; tick += 1) {
      await new Promise((r) => setTimeout(r, 400))
      const s = await call('GET', `/sessions/${id}`)
      if (s.session?.state?.questions?.length) break
    }
    // `index` is the active question: a follow-up keeps it in place, so answering only
    // "unanswered" questions stopped after the first round and left the report at 25%.
    for (let n = 0; n < 14; n += 1) {
      const s = await call('GET', `/sessions/${id}`)
      const state = s.session?.state
      if (!state || state.phase === 'ended' || state.phase === 'scoring' || s.session?.report) break
      const next = state.questions?.[state.index]
      if (!next) break
      try {
        await call('POST', `/sessions/${id}/answers`, { questionId: next.id, text: answers[n % answers.length], durationSec: 45 })
      } catch {
        break
      }
    }
    try {
      await call('POST', `/sessions/${id}/end`, {})
    } catch {
      /* scoring may be asynchronous; the report poll below decides */
    }
    for (let tick = 0; tick < 30; tick += 1) {
      const s = await call('GET', `/sessions/${id}`)
      if (s.session?.report?.score || s.session?.score) break
      await new Promise((r) => setTimeout(r, 500))
    }
    made.push(id)
  }
  return made
}
