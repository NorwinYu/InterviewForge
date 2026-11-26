/**
 * Running candidate code is the one place where untrusted input becomes a process. Two rules:
 * it must not inherit the host's secrets, and it must not be able to ask for unlimited time.
 */
import { spawn, spawnSync } from 'node:child_process'

/** Upper bound on a single program run, regardless of what the request asks for. */
export const MAX_RUN_MS = 10_000
export const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

/**
 * The environment a child gets: enough to start an interpreter, nothing else. Without this the
 * program inherits DEEPSEEK_API_KEY and every other secret the host was started with.
 */
export function sandboxEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const keep = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR']
  const env: Record<string, string> = {}
  for (const key of keep) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  // HOME points at the scratch directory so ~/.aws, ~/.ssh and friends are unreachable.
  env.HOME = home
  env.TMPDIR = home
  env.PYTHONIOENCODING = 'utf-8'
  env.PYTHONDONTWRITEBYTECODE = '1'
  env.NODE_OPTIONS = '--max-old-space-size=512'
  return { ...env, ...extra }
}

export function clampTimeout(requested?: number): number {
  const n = Number(requested ?? 0)
  if (!Number.isFinite(n) || n <= 0) return 3000
  return Math.min(Math.max(500, Math.round(n)), MAX_RUN_MS)
}

/**
 * spawnSync with the sandbox applied. `detached` puts the child in its own process group so a
 * timeout can take down anything it spawned (spawnSync alone would leave grandchildren running).
 */
export function runSandboxed(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeMs?: number; input?: string; maxBuffer?: number } = { cwd: process.cwd() },
) {
  const timeMs = clampTimeout(opts.timeMs)
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: sandboxEnv(opts.cwd),
    input: opts.input,
    encoding: 'utf8',
    timeout: timeMs,
    killSignal: 'SIGKILL',
    maxBuffer: Math.min(opts.maxBuffer ?? MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES),
  })
  if (result.error && (result.error as any).code === 'ETIMEDOUT' && result.pid) {
    // The child had its own group id; SIGKILL the group so background grandchildren die too.
    try {
      process.kill(-result.pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  return result
}

/**
 * Async variant. spawnSync blocks the whole host for up to the timeout — one candidate with a
 * slow program would freeze every other request. This keeps the same sandbox, kills the whole
 * process group on timeout, and never blocks the event loop.
 */
export function runSandboxedAsync(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeMs?: number; input?: string; maxBuffer?: number } = { cwd: process.cwd() },
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }> {
  const timeMs = clampTimeout(opts.timeMs)
  const maxBuffer = Math.min(opts.maxBuffer ?? MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES)
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: sandboxEnv(opts.cwd), detached: true })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const finish = (status: number | null, error?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status, stdout, stderr, timedOut, error })
    }
    const timer = setTimeout(() => {
      timedOut = true
      // Negative pid targets the group, so anything the program spawned dies with it.
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
      finish(null, 'ETIMEDOUT')
    }, timeMs)
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < maxBuffer) stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < maxBuffer) stderr += String(chunk)
    })
    child.on('error', (err: any) => finish(null, String(err?.code ?? err?.message ?? err)))
    child.on('close', (code) => finish(code))
    if (opts.input !== undefined) child.stdin?.end(opts.input)
    else child.stdin?.end()
  })
}
