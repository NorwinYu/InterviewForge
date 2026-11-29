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

export function clampTimeout(requested?: number, capMs = MAX_RUN_MS): number {
  const n = Number(requested ?? 0)
  if (!Number.isFinite(n) || n <= 0) return Math.min(3000, capMs)
  return Math.min(Math.max(500, Math.round(n)), capMs)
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
  opts: { cwd: string; timeMs?: number; input?: string; maxBuffer?: number; capMs?: number } = { cwd: process.cwd() },
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }> {
  // capMs lets compilation (g++/javac on template-heavy code) exceed the run budget;
  // candidate programs themselves stay under MAX_RUN_MS.
  const timeMs = clampTimeout(opts.timeMs, opts.capMs ?? MAX_RUN_MS)
  const maxBuffer = Math.min(opts.maxBuffer ?? MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES)
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: sandboxEnv(opts.cwd), detached: true })
    const outChunks: Buffer[] = []
    const errChunks: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let timedOut = false
    let settled = false
    const finish = (status: number | null, error?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Concat raw bytes and cut once: per-chunk String() used to split multi-byte UTF-8
      // and let output overshoot the cap by a whole chunk.
      const stdout = Buffer.concat(outChunks).subarray(0, maxBuffer).toString('utf8')
      const stderr = Buffer.concat(errChunks).subarray(0, maxBuffer).toString('utf8')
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
    child.stdout?.on('data', (chunk: Buffer) => {
      if (outBytes < maxBuffer) {
        outChunks.push(chunk)
        outBytes += chunk.length
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errBytes < maxBuffer) {
        errChunks.push(chunk)
        errBytes += chunk.length
      }
    })
    child.on('error', (err: any) => finish(null, String(err?.code ?? err?.message ?? err)))
    child.on('close', (code) => finish(code))
    if (opts.input !== undefined) child.stdin?.end(opts.input)
    else child.stdin?.end()
  })
}
