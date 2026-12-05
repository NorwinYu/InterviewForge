import fs from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { config, VERSION, envNum } from './config'
import { languageAvailability } from './capabilities/code-multi'
import { app, auth } from './api'
import { waitForIdle } from './http'
import { runtime } from './runtime'

/**
 * Startup failures are the least forgiving moment: the host is not up, so the user has no UI
 * to tell them what happened. Translate the common SQLite failures into something actionable
 * instead of a raw stack trace.
 */
function boot(): ReturnType<typeof runtime> {
  try {
    return runtime()
  } catch (err: any) {
    const code = String(err?.code ?? '')
    const dir = config.dataDir
    const hint =
      code === 'SQLITE_READONLY'
        ? `数据目录不可写：${dir}\n  检查权限（chmod -R u+w），或以有写权限的用户运行。`
        : code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED'
          ? `数据库被另一个进程锁定：${dir}\n  可能有别的 Host 正在运行（lsof -i :${config.port}），先停掉再启动。`
          : code === 'SQLITE_FULL' || code === 'ENOSPC'
            ? `磁盘空间不足，无法写入：${dir}\n  清理磁盘后重试；数据库可能已部分写入，建议先从备份恢复。`
            : code === 'EACCES' || code === 'EPERM'
              ? `没有权限访问：${dir}\n  检查目录归属与权限。`
              : ''
    console.error(hint
      ? `\n✖ Host 无法启动\n  ${hint}\n  （${code}: ${String(err?.message ?? err).slice(0, 160)}）\n`
      : `\n✖ Host 无法启动：${String(err?.message ?? err)}\n  数据目录：${dir}\n`)
    process.exit(1)
  }
}

const rt = boot()
const hostFile = path.join(config.dataDir, 'host.json')
const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  fs.mkdirSync(config.dataDir, { recursive: true })
  // A brand-new install has no Profiles yet (the first person creates the admin in the UI),
  // so there is nobody to issue a CLI token for. Writing the file without a token keeps
  // `ifg` usable for onboarding instead of crashing the host on boot.
  const owner = rt.system.getProfile(config.defaultProfile) ? config.defaultProfile : rt.system.profiles()[0]?.id
  let hostToken: { token: string; expiresAt: string } | null = null
  if (owner) {
    try {
      hostToken = auth.issue(owner, { userAgent: 'ifg-cli', ip: '127.0.0.1' })
    } catch (err: any) {
      console.warn(`[host] could not issue a CLI token: ${String(err?.message ?? err).slice(0, 120)}`)
    }
  }
  fs.writeFileSync(
    hostFile,
    JSON.stringify(
      {
        port: info.port,
        host: config.host,
        pid: process.pid,
        profile: owner ?? null,
        token: hostToken?.token ?? null,
        tokenExpiresAt: hostToken?.expiresAt ?? null,
        startedAt: new Date().toISOString(),
        version: VERSION,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )
  // A background job (e.g. question preparation) must never take the host down.
  process.on('unhandledRejection', (reason: any) => {
    console.error('[host] unhandled rejection:', String(reason?.message ?? reason).slice(0, 400))
  })
  // An uncaught exception leaves the process in an undefined state: log it fully and drain
  // gracefully instead of swallowing it and serving on with possibly corrupted internals.
  process.on('uncaughtException', (err: any) => {
    console.error('[host] uncaught exception — shutting down:', err)
    void shutdown('uncaughtException')
  })

console.log(`\nInterviewForge Agent Host`)
  console.log(`  HTTP  http://${config.host}:${info.port}`)
  console.log(`  data  ${config.dataDir}`)
  console.log(`  mode  ${config.mock ? 'forced mock provider' : 'provider gateway (mock fallback)'}`)
  console.log(`  agents planner · question-smith · interviewer · turn-analyst · judge · coach · memory-curator`)
  const langs = languageAvailability()
  const mark = (ok: boolean) => (ok ? '✓' : '✗')
  const missing = (['javascript', 'cpp', 'java'] as const).filter((l) => !langs[l])
  console.log(`  code  python ${mark(langs.python)} · js ${mark(langs.javascript)} · cpp ${mark(langs.cpp)} · java ${mark(langs.java)}${missing.length ? `  (missing: ${missing.join(', ')} — install to enable, or use Python)` : ''}`)
  // Reconcile sessions that were mid-flight when the previous host stopped, so the UI
  // never waits on a preparation panel that can no longer finish.
  for (const prof of rt.loadedProfiles()) {
    const out = prof.engine.reconcileInterrupted()
    const answers = prof.engine.reconcileUnscoredAnswers()
    // Question generation that a crash interrupted picks up where it stopped, instead of
    // leaving a session permanently short of the questions its plan promised.
    const resumed = prof.engine.resumeInterruptedPreparation()
    if (out.paused || out.finished || answers.interrupted || resumed) {
      console.log(
        `  recover ${out.paused} paused · ${out.finished} settled · ${answers.interrupted} unscored answer(s) flagged · ${resumed} preparation(s) resumed`,
      )
    }
  }
  console.log(`  SSE   GET /api/v1/sessions/:id/events?audience=debug\n`)
})

/**
 * Graceful shutdown.
 *
 * `server.close()` stops accepting new work but does not abort in-flight requests, and a
 * bare `process.exit()` right after it cuts a judge call mid-flight — the session is left
 * in `judging` with no way forward. So: stop listening, let running requests finish within
 * a grace window, abort whatever is still running, then close the databases.
 */
// A real answer takes 12-20 s (analyst + judge + follow-up), and judging takes longer still.
// An 8 s budget therefore cancelled the run and dropped the client's request on every
// Ctrl-C during a live turn. 30 s covers one answer; raise it if you judge with a panel.
const GRACE_MS = Math.max(0, envNum('IFG_SHUTDOWN_GRACE_MS', 30_000))
let shuttingDown = false

async function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  const started = Date.now()
  // One deadline for the whole shutdown: each phase gets whatever time is left, so a slow
  // rescore cannot double the real wait.
  const deadline = started + GRACE_MS
  const remaining = () => Math.max(0, deadline - Date.now())
  console.log(`\n[host] ${signal} received — draining (budget ${GRACE_MS}ms)…`)

  // 1. Stop accepting new connections. `close()` waits for open SSE streams, which can
  //    stay open for minutes, so give it a small slice of the budget and move on.
  await Promise.race([
    new Promise<void>((resolve) => server.close(() => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, Math.min(1000, remaining()))),
  ])

  // 2. Wait for agent runs: they write the report, so cutting them leaves a half state.
  const profiles = rt.loadedProfiles()
  const running = [...new Set(profiles.flatMap((p) => p.kernel.activeRuns()))].length
  if (running) {
    console.log(`[host] ${running} run(s) in flight, waiting up to ${remaining()}ms`)
    const left = await Promise.all(profiles.map((p) => p.kernel.drain(remaining())))
    const stillRunning = left.reduce((a, b) => a + b, 0)
    if (stillRunning) {
      for (const p of profiles) p.kernel.cancelAll('host shutting down')
      console.log(`[host] cancelled ${stillRunning} run(s) at the deadline`)
    }
  }

  // 3. Let the handlers that produced those runs finish writing their responses.
  const busy = await waitForIdle(remaining())
  if (busy) console.log(`[host] ${busy} request(s) abandoned at the deadline`)

  // 4. Last write-out window before the sockets die.
  await new Promise<void>((resolve) => setTimeout(resolve, 120))

  try {
    fs.rmSync(hostFile, { force: true })
  } catch (err) {
    // A stale host.json makes the next `ifg` invocation talk to a dead port; log it.
    console.error('[host] could not remove host.json:', String((err as any)?.message ?? err).slice(0, 160))
  }
  try {
    rt.close()
  } catch (err: any) {
    console.error('[host] close failed:', String(err?.message ?? err).slice(0, 200))
  }
  console.log(`[host] stopped in ${Date.now() - started}ms`)
  process.exit(busy ? 1 : 0)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
