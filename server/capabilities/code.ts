import { clampTimeout, runSandboxedAsync, sandboxCommand, sandboxEnv } from './sandbox'
import { envNum } from '../config'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CodingLanguage } from '../kernel/types'

export type PerfKind = 'range_sum' | 'sorted_array' | 'lru_ops' | 'two_sum'
/** Cases whose answer is not unique are validated semantically instead of by string equality. */
export type CaseCheck = 'two_sum'
import { runMultiLanguage } from './code-multi'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'

export interface CodeQuotaPolicy {
  maxRunsPerWindow: number
  windowMs: number
  maxConcurrent: number
}

export interface CodeQuotaState {
  runs: number[]
  active: number
  totalMs: number
}

const QUOTA: CodeQuotaPolicy = {
  maxRunsPerWindow: Math.max(1, envNum('IFG_CODE_MAX_RUNS', 30)),
  windowMs: Math.max(1000, envNum('IFG_CODE_WINDOW_MS', 300_000)),
  maxConcurrent: Math.max(1, envNum('IFG_CODE_MAX_CONCURRENT', 2)),
}

const quotaState = new Map<string, CodeQuotaState>()

function quotaFor(key: string): CodeQuotaState {
  let state = quotaState.get(key)
  if (!state) {
    state = { runs: [], active: 0, totalMs: 0 }
    quotaState.set(key, state)
  }
  const cutoff = Date.now() - QUOTA.windowMs
  state.runs = state.runs.filter((t) => t > cutoff)
  return state
}

export function codeQuotaSnapshot(key: string) {
  const state = quotaFor(key)
  return {
    policy: QUOTA,
    runsInWindow: state.runs.length,
    remaining: Math.max(0, QUOTA.maxRunsPerWindow - state.runs.length),
    active: state.active,
    totalMs: state.totalMs,
    resetAt: state.runs.length ? new Date(state.runs[0] + QUOTA.windowMs).toISOString() : null,
  }
}

export function resetCodeQuota(key?: string) {
  if (key) quotaState.delete(key)
  else quotaState.clear()
}

export interface RunRequest {
  code: string
  language?: CodingLanguage
  functionName?: string
  /** 'function' (LeetCode) | 'class' (operation sequence) | 'stdin' (ACM). */
  mode?: 'function' | 'class' | 'stdin'
  tests?: { id: string; args?: unknown[]; ops?: string[]; arguments?: unknown[][]; input?: unknown; expected?: unknown; hidden?: boolean; check?: CaseCheck; perf?: { kind: PerfKind; n: number; q?: number; seed: number } }[]
  limits?: { timeMs?: number; outputKb?: number }
  quotaKey?: string
}

export interface RunReport {
  status: 'ok' | 'compile_error' | 'runtime_error' | 'timeout'
  cases: { id: string; passed: boolean; hidden: boolean; timeMs: number; stdout?: string; error?: string }[]
  stdout: string
  stderr: string
  durationMs: number
  warm?: boolean
  /** Which engine actually ran the code, when it is not the default one. */
  engine?: string
  /** Why the default engine was skipped (e.g. Pyodide load timeout). */
  fallbackReason?: string
}

/** Deterministic generator for the built-in range-sum stress case. */
export function genRangeSum(n: number, q: number, seed: number): { input: string; expected: string } {
  let s = seed >>> 0
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
  const nums: number[] = []
  const prefix = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) {
    const v = Math.floor(rnd() * 2_000_001) - 1_000_000
    nums.push(v)
    prefix[i] = prefix[i - 1] + v
  }
  const queries: string[] = []
  const answers: string[] = []
  for (let i = 0; i < q; i++) {
    const l = 1 + Math.floor(rnd() * n)
    const r = l + Math.floor(rnd() * (n - l + 1))
    queries.push(`${l} ${r}`)
    answers.push(String(prefix[r] - prefix[l - 1]))
  }
  return { input: `${n} ${q}\n${nums.join(' ')}\n${queries.join('\n')}\n`, expected: `${answers.join('\n')}\n` }
}

/** Deterministic sorted-array stress case: O(n log n) passes, O(n^2) sort does not. */
export function genSortedArray(n: number, seed: number): { input: string; expected: string } {
  let s0 = seed >>> 0
  const rnd = () => {
    s0 = (s0 * 1664525 + 1013904223) >>> 0
    return s0 / 4294967296
  }
  const nums: number[] = []
  for (let i = 0; i < n; i++) nums.push(Math.floor(rnd() * 2_000_001) - 1_000_000)
  const sorted = [...nums].sort((a, b) => a - b)
  return { input: `${n}\n${nums.join(' ')}\n`, expected: `${sorted.join(' ')}\n` }
}

/**
 * Deterministic two-sum stress case: the answer is not unique, so the harness validates
 * the returned indices semantically. n = 200k makes O(n^2) brute force time out while O(n) passes.
 */
export function genTwoSum(n: number, seed: number): { args: [number[], number]; expected: 'semantic'; check: CaseCheck } {
  let s0 = seed >>> 0
  const rnd = () => {
    s0 = (s0 * 1664525 + 1013904223) >>> 0
    return s0 / 4294967296
  }
  // Every background value is <= 1e6, so no accidental pair can reach a target of 3e6+1:
  // a brute-force scan has to reach the planted pair at the very end, an O(n) hash map does not.
  const nums: number[] = []
  for (let i = 0; i < n; i++) nums.push(Math.floor(rnd() * 1_000_001))
  nums[n - 2] = 1_500_000
  nums[n - 1] = 1_500_001
  return { args: [nums, 3_000_001], expected: 'semantic', check: 'two_sum' }
}

/** Deterministic LRU operation sequence: O(1) map/list passes, per-op O(n) scan does not. */
export function genLruOps(n: number, seed: number): { ops: string[]; arguments: unknown[][]; expected: (number | null)[] } {
  let s0 = seed >>> 0
  const rnd = () => {
    s0 = (s0 * 1664525 + 1013904223) >>> 0
    return s0 / 4294967296
  }
  // Large capacity keeps the working set big enough that a per-op O(n) scan blows the limit.
  const cap = Math.max(1000, Math.floor(n / 2))
  const ops = ['LRUCache']
  const args: unknown[][] = [[cap]]
  const expected: (number | null)[] = [null]
  const map = new Map<number, number>()
  for (let i = 1; i < n; i++) {
    const key = Math.floor(rnd() * Math.min(50000, Math.max(5000, n)))
    if (rnd() < 0.5) {
      ops.push('get')
      args.push([key])
      if (!map.has(key)) expected.push(-1)
      else {
        const v = map.get(key)!
        map.delete(key)
        map.set(key, v)
        expected.push(v)
      }
    } else {
      const value = Math.floor(rnd() * 1_000_000)
      ops.push('put')
      args.push([key, value])
      expected.push(null)
      if (map.has(key)) map.delete(key)
      map.set(key, value)
      if (map.size > cap) map.delete(map.keys().next().value as number)
    }
  }
  return { ops, arguments: args, expected }
}

/** Fill generated stress cases so backends only ever see literal input/expected. */
export function materializeTests(req: RunRequest): RunRequest {
  if (!req.tests?.length) return req
  return {
    ...req,
    tests: req.tests.map((t) => {
      if (!t.perf) return t
      if (t.perf.kind === 'sorted_array') {
        const g = genSortedArray(t.perf.n, t.perf.seed)
        return { ...t, input: g.input, expected: g.expected, perf: undefined }
      }
      if (t.perf.kind === 'lru_ops') {
        const g = genLruOps(t.perf.n, t.perf.seed)
        return { ...t, ops: g.ops, arguments: g.arguments, expected: g.expected, perf: undefined }
      }
      if (t.perf.kind === 'two_sum') {
        const g = genTwoSum(t.perf.n, t.perf.seed)
        return { ...t, args: g.args, expected: g.expected, check: g.check, perf: undefined }
      }
      const g = genRangeSum(t.perf.n, t.perf.q ?? t.perf.n, t.perf.seed)
      return { ...t, input: g.input, expected: g.expected, perf: undefined }
    }),
  }
}

function effectiveMode(req: RunRequest): 'function' | 'class' | 'stdin' {
  return req.mode ?? (req.functionName ? 'function' : 'stdin')
}

/**
 * Build a single self-contained Python program that runs the user code against
 * the test cases in either mode, then prints `__IFG_RESULTS__` + JSON.
 *
 * - `function` (LeetCode): exec user code, call `functionName` per case, compare `==`.
 * - `stdin` (ACM): per case, exec user code with `sys.stdin`/stdout redirected, tolerant compare.
 */
function buildFullCode(req: RunRequest): string {
  const mode = effectiveMode(req)
  const tests = req.tests ?? []
  const userCode = JSON.stringify(req.code)
  const _testsJson = JSON.stringify(tests)
  const fnName = JSON.stringify(req.functionName ?? 'solve')
  const modeStr = JSON.stringify(mode)
  return `import json, sys, io, contextlib, traceback

__USER_CODE = ${userCode}
__TESTS = json.loads(${JSON.stringify(JSON.stringify(tests))})
__MODE = ${modeStr}
__FN_NAME = ${fnName}

def __ifg_deep(a, b):
    if a == b:
        return True
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(float(a) - float(b)) < 1e-6
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(__ifg_deep(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(__ifg_deep(a[k], b[k]) for k in a)
    return False

def __ifg_check_two_sum(got, args):
    """Validate a non-unique answer: indices distinct, in range, and summing to target."""
    try:
        nums, target = args[0], args[1]
        if not isinstance(got, (list, tuple)) or len(got) != 2:
            return False, 'expected a pair of indices, got %r' % (got,)
        i, j = int(got[0]), int(got[1])
        if not (0 <= i < len(nums) and 0 <= j < len(nums)):
            return False, 'index out of range: %r' % (got,)
        if i == j:
            return False, 'the same element was used twice: %r' % (got,)
        if nums[i] + nums[j] != target:
            return False, 'nums[%d] + nums[%d] = %d, expected %d' % (i, j, nums[i] + nums[j], target)
        return True, ''
    except Exception as e:
        return False, 'invalid answer: %s' % (e,)

def __ifg_cmp(got, exp):
    g = str(got).strip().replace('\\r\\n', '\\n')
    e = str(exp).strip().replace('\\r\\n', '\\n')
    if g == e:
        return True
    def _norm(s):
        return '\\n'.join(l.rstrip() for l in s.split('\\n')).strip()
    ng, ne = _norm(g), _norm(e)
    if ng == ne:
        return True
    try:
        a, b = float(ng), float(ne)
        return abs(a - b) < 1e-6
    except Exception:
        pass
    return False

__out = []

if not __TESTS:
    try:
        if __MODE == 'function':
            exec(compile(__USER_CODE, '<user>', 'exec'), {'__name__': '__main__'})
        else:
            exec(compile(__USER_CODE, '<user>', 'exec'), {'__name__': '__main__'})
    except Exception:
        print('__IFG_FATAL__' + traceback.format_exc()[-1600:])
elif __MODE == 'class':
    try:
        # A dedicated namespace: with globals() the candidate could read __TESTS (hidden
        # expected values included) or rewrite __out before the harness printed it.
        __user_ns = {'__name__': '__main__'}
        exec(compile(__USER_CODE, '<user>', 'exec'), __user_ns)
        __cls = __user_ns.get(__FN_NAME)
        if __cls is None:
            raise RuntimeError('class not found: ' + __FN_NAME)
        for __t in __TESTS:
            try:
                __ops = __t.get('ops') or []
                __args = __t.get('arguments') or []
                __obj = None
                __got = []
                for __name, __a in zip(__ops, __args):
                    if __obj is None:
                        __obj = __cls(*(__a or []))
                        __got.append(None)
                    else:
                        __got.append(getattr(__obj, __name)(*(__a or [])))
                __out.append({'id': __t['id'], 'passed': bool(__ifg_deep(__got, __t.get('expected'))), 'hidden': bool(__t.get('hidden')), 'got': repr(__got)[:200]})
            except Exception:
                __out.append({'id': __t.get('id'), 'passed': False, 'hidden': bool(__t.get('hidden')), 'error': traceback.format_exc()[-1200:]})
    except Exception:
        __out = [{'id': '__compile__', 'passed': False, 'hidden': False, 'error': traceback.format_exc()[-1200:]}]
elif __MODE == 'function':
    try:
        __user_ns = {'__name__': '__main__'}
        exec(compile(__USER_CODE, '<user>', 'exec'), __user_ns)
        __fn = __user_ns.get(__FN_NAME)
        if __fn is None:
            raise RuntimeError('function not found: ' + __FN_NAME)
        for __t in __TESTS:
            try:
                __args = __t.get('args')
                __input = __t.get('input')
                __got = __fn(*__args) if __args is not None else __fn(__input)
                __check = __t.get('check')
                if __check == 'two_sum':
                    __ok, __why = __ifg_check_two_sum(__got, __args)
                    __out.append({'id': __t['id'], 'passed': __ok, 'hidden': bool(__t.get('hidden')), 'got': repr(__got)[:200], 'error': None if __ok else __why})
                else:
                    __out.append({'id': __t['id'], 'passed': bool(__got == __t.get('expected')), 'hidden': bool(__t.get('hidden')), 'got': repr(__got)[:200]})
            except Exception:
                __out.append({'id': __t.get('id'), 'passed': False, 'hidden': bool(__t.get('hidden')), 'error': traceback.format_exc()[-1200:]})
    except Exception:
        __out = [{'id': '__compile__', 'passed': False, 'hidden': False, 'error': traceback.format_exc()[-1200:]}]
else:
    for __t in __TESTS:
        __raw = str(__t.get('input') or '').encode('utf-8')
        __buf = io.TextIOWrapper(io.BytesIO(__raw), encoding='utf-8')
        __cap = io.StringIO()
        try:
            with contextlib.redirect_stdout(__cap):
                __old = sys.stdin
                sys.stdin = __buf
                try:
                    exec(compile(__USER_CODE, '<user>', 'exec'), {'__name__': '__main__'})
                finally:
                    sys.stdin = __old
            __got = __cap.getvalue()
            __out.append({'id': __t['id'], 'passed': bool(__ifg_cmp(__got, __t.get('expected'))), 'hidden': bool(__t.get('hidden')), 'got': __got[:200]})
        except Exception:
            __out.append({'id': __t.get('id'), 'passed': False, 'hidden': bool(__t.get('hidden')), 'error': traceback.format_exc()[-1200:]})

print('__IFG_RESULTS__' + json.dumps(__out, default=str))
`
}

function parseMarker(stdout: string, stderr: string, durationMs: number, tests?: RunRequest['tests']): RunReport {
  // The harness prints its marker last, so lastIndexOf keeps any marker the candidate
  // printed earlier as plain stdout. The id cross-check below rejects forged payloads.
  const marker = stdout.lastIndexOf('__IFG_RESULTS__')
  const fatal = stdout.lastIndexOf('__IFG_FATAL__')
  if (marker < 0) {
    if (fatal >= 0) {
      return { status: 'runtime_error', cases: [], stdout: stdout.slice(0, fatal), stderr: stdout.slice(fatal + '__IFG_FATAL__'.length).trim(), durationMs }
    }
    return { status: 'ok', cases: [], stdout, stderr, durationMs }
  }
  const raw = stdout.slice(marker + '__IFG_RESULTS__'.length).trim().split('\n')[0]
  let parsed: any[] = []
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'runtime_error', cases: [], stdout: stdout.slice(0, marker), stderr: `${stderr}\n无法解析测试结果`, durationMs }
  }
  if (!Array.isArray(parsed)) {
    return { status: 'runtime_error', cases: [], stdout: stdout.slice(0, marker), stderr: `${stderr}\n无法解析测试结果`, durationMs }
  }
  // The no-tests harness prints __IFG_FATAL__ and then still falls through to the final
  // empty results marker; a fatal traceback plus an empty payload is a runtime error.
  if (parsed.length === 0 && fatal >= 0) {
    return { status: 'runtime_error', cases: [], stdout: stdout.slice(0, fatal), stderr: stdout.slice(fatal + '__IFG_FATAL__'.length).trim(), durationMs }
  }
  const expectedIds = (tests ?? []).map((t) => String(t.id)).sort()
  if (expectedIds.length) {
    const gotIds = parsed.map((c) => String(c?.id)).sort()
    const compileOnly = gotIds.length === 1 && gotIds[0] === '__compile__'
    if (!compileOnly && (gotIds.length !== expectedIds.length || gotIds.some((id, i) => id !== expectedIds[i]))) {
      return { status: 'runtime_error', cases: [], stdout: stdout.slice(0, marker), stderr: '测试结果与用例集不符', durationMs }
    }
  }
  const cases = parsed.map((c) => ({ id: c.id, passed: Boolean(c.passed), hidden: Boolean(c.hidden), timeMs: 0, error: c.error }))
  const compile = parsed.find((c) => c.id === '__compile__')
  if (compile) {
    return { status: 'compile_error', cases, stdout: stdout.slice(0, marker), stderr: compile.error ?? stderr, durationMs }
  }
  return { status: 'ok', cases, stdout: stdout.slice(0, marker), stderr, durationMs }
}

/** Subprocess fallback when Pyodide cannot be loaded. */
export async function runPythonSubprocess(rawReq: RunRequest, opts: { fallbackReason?: string } = {}): Promise<RunReport> {
  // Stress cases emit megabytes of stdout; make sure the buffer can hold them.
  const hasPerf = Boolean(rawReq.tests?.some((t) => t.perf))
  const req = materializeTests(rawReq)
  const limits = { timeMs: req.limits?.timeMs ?? 3000, outputKb: req.limits?.outputKb ?? (hasPerf ? 32768 : 64) }
  const started = Date.now()
  // The program goes in over stdin, never a file in the candidate's cwd: a main.py sitting
  // there let `open('main.py').read()` dump the harness with every hidden expected value.
  // stdin has no ARG_MAX limit, so megabyte stress programs still fit. (Frame introspection
  // into the harness remains possible — inherent to running the judge in the same process.)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-py-'))
  let result: Awaited<ReturnType<typeof runSandboxedAsync>>
  try {
    result = await runSandboxedAsync('python3', ['-I', '-'], {
      cwd: tmp,
      input: buildFullCode(req),
      timeMs: limits.timeMs,
      maxBuffer: limits.outputKb * 1024,
    })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const durationMs = Date.now() - started
  const stdout = String(result.stdout ?? '')
  const stderr = String(result.stderr ?? '')
  if (result.timedOut) {
    return { status: 'timeout', cases: [], stdout, stderr: 'timeout', durationMs }
  }
  if (result.status !== 0 && !stdout.includes('__IFG_RESULTS__')) {
    return { status: 'runtime_error', cases: [], stdout, stderr, durationMs }
  }
  const parsed = parseMarker(stdout, stderr, durationMs, req.tests)
  // Say why the slower path was used instead of silently switching engines.
  return opts.fallbackReason ? { ...parsed, engine: 'python3-subprocess', fallbackReason: opts.fallbackReason } : parsed
}

/* ---------------- Pyodide runtime ---------------- */

let pyodidePromise: Promise<any> | null = null

/**
 * Loading Pyodide is a wasm fetch + compile. It is normally ~2 s, but on a cold cache it can
 * stall for minutes — and because every Python run awaits this promise, one stalled load made
 * the whole runner look hung (a test waited 12 minutes). Bound it and let the caller fall back
 * to the subprocess, which is slower per run but always available.
 */
const PYODIDE_LOAD_TIMEOUT_MS = envNum('IFG_PYODIDE_LOAD_TIMEOUT_MS', 60_000)

async function getPyodide() {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      const require = createRequire(import.meta.url)
      const { loadPyodide } = await import('pyodide')
      const dir = path.dirname(require.resolve('pyodide/package.json'))
      return loadPyodide({ indexURL: dir })
    })()
    // A rejected promise must not be cached forever, or every later run fails instantly.
    pyodidePromise.catch(() => {
      pyodidePromise = null
    })
  }
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`pyodide load timeout after ${PYODIDE_LOAD_TIMEOUT_MS}ms`)), PYODIDE_LOAD_TIMEOUT_MS)
  })
  try {
    return await Promise.race([pyodidePromise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Pyodide inside the host process (in-between backend). */
export async function runPythonInProcess(req: RunRequest): Promise<RunReport> {
  if (process.env.IFG_PYODIDE === '0') return await runPythonSubprocess(req)
  const started = Date.now()
  let stdout = ''
  let stderr = ''
  let py: any
  try {
    py = await getPyodide()
  } catch (err: any) {
    // Cold-cache wasm load timed out or failed: still run the code, just not in-process.
    return await runPythonSubprocess(req, { fallbackReason: String(err?.message ?? err).slice(0, 120) })
  }
  const timeMs = Math.max(500, req.limits?.timeMs ?? 3000)
  // Hard interrupt: Pyodide checks this SharedArrayBuffer between bytecodes, so an
  // infinite loop still terminates instead of blocking the host event loop forever.
  const sab = new SharedArrayBuffer(1)
  const sig = new Int8Array(sab)
  let timer: NodeJS.Timeout | undefined
  let timedOut = false
  try {
    py.setStdout({ batched: (line: string) => { stdout += line + '\n' } })
    py.setStderr({ batched: (line: string) => { stderr += line + '\n' } })
    try {
      py.setInterruptBuffer(sab)
      timer = setTimeout(() => { timedOut = true; sig[0] = 2 }, timeMs)
    } catch {
      /* older pyodide: no interrupt buffer, rely on caller timeout */
    }
    await py.runPythonAsync(buildFullCode(req))
    if (timedOut) return { status: 'timeout', cases: [], stdout, stderr: 'Pyodide timeout', durationMs: Date.now() - started }
    return parseMarker(stdout, stderr, Date.now() - started, req.tests)
  } catch (err: any) {
    if (timedOut) {
      return { status: 'timeout', cases: [], stdout, stderr: 'Pyodide timeout', durationMs: Date.now() - started }
    }
    return {
      status: 'runtime_error',
      cases: [],
      stdout,
      stderr: stderr || String(err?.message ?? err),
      durationMs: Date.now() - started,
    }
  } finally {
    if (timer) clearTimeout(timer)
    try { py.setInterruptBuffer(undefined) } catch { /* ignore */ }
  }
}

/* ---------------- isolated Pyodide child process ---------------- */

/**
 * Worker-shaped adapter over a sandboxed child process running pyodide-worker.mjs.
 * worker_threads share the host's process.env and Pyodide's `js` bridge exposes
 * process.getBuiltinModule, so in-thread Pyodide could read every host secret/file.
 * As a child behind sandboxCommand + sandboxEnv the whole runtime is confined.
 */
class PyodideChild extends EventEmitter {
  private child: ReturnType<typeof spawn>

  constructor() {
    super()
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-pyodide-'))
    const script = fileURLToPath(new URL('./pyodide-worker.mjs', import.meta.url))
    const wrapped = sandboxCommand(process.execPath, [script])
    this.child = spawn(wrapped.cmd, wrapped.args, {
      env: sandboxEnv(scratch),
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdin!.on('error', () => { /* child died; exit event reports it */ })
    // child.unref() alone is not enough: the stdio pipes are separate ref'd handles
    // and would keep the host's event loop alive forever.
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr]) {
      (stream as unknown as { unref?: () => void } | null)?.unref?.()
    }
    let buf = ''
    this.child.stdout!.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      if (buf.length > 32 * 1024 * 1024) {
        buf = ''
        this.terminate()
        this.emit('error', new Error('Pyodide worker output exceeded 32 MB'))
        return
      }
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        try { this.emit('message', JSON.parse(line)) } catch { /* not protocol output */ }
      }
    })
    this.child.stderr!.resume()
    this.child.on('error', (err) => this.emit('error', err))
    this.child.on('exit', (code) => {
      try { fs.rmSync(scratch, { recursive: true, force: true }) } catch { /* ignore */ }
      this.emit('exit', code ?? 1)
    })
  }

  postMessage(value: unknown) {
    this.child.stdin!.write(JSON.stringify(value) + '\n')
  }

  terminate() {
    const pid = this.child.pid
    try { if (pid) process.kill(-pid, 'SIGKILL') } catch { try { this.child.kill('SIGKILL') } catch { /* gone */ } }
    this.child.stdin?.destroy()
    this.child.stdout?.destroy()
    this.child.stderr?.destroy()
    return Promise.resolve()
  }

  unref() { this.child.unref() }
}

interface WarmWorker {
  worker: PyodideChild
  /** true only when Pyodide actually finished loading; false on error or boot timeout. */
  ready: Promise<boolean>
}

const warmPool: WarmWorker[] = []
const POOL_SIZE = Math.max(0, envNum('IFG_WARM_WORKERS', 1))

function spawnWorker(): WarmWorker {
  const worker = new PyodideChild()
  worker.unref()
  // Resolve true only when the worker says Pyodide is loaded. Resolving on the boot timer
  // or on error used to mark a broken worker as ready, so the first run after takeWarm()
  // burned a full execution timeout before falling back.
  const ready = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 60_000)
    const onMessage = (value: any) => {
      if (!value?.warm) return
      clearTimeout(timer)
      worker.off('message', onMessage)
      resolve(true)
    }
    worker.on('message', onMessage)
    worker.once('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
  worker.postMessage({ warm: true, fullCode: 'pass' })
  return { worker, ready }
}

export function codePoolStatus() {
  return { size: warmPool.length, target: POOL_SIZE }
}

function refillPool() {
  if (process.env.IFG_PYODIDE_WORKER === '0' || process.env.IFG_WARM_WORKERS === '0' || !POOL_SIZE) return
  while (warmPool.length < POOL_SIZE) warmPool.push(spawnWorker())
}

function takeWarm(): WarmWorker | undefined {
  if (process.env.IFG_WARM_WORKERS === '0') return undefined
  return warmPool.pop()
}

refillPool()
const poolTimer = setInterval(refillPool, 5000)
poolTimer.unref?.()

async function runWorker(req: RunRequest): Promise<RunReport> {
  const started = Date.now()
  const warm = takeWarm()
  const worker = warm?.worker ?? new PyodideChild()
  try {
    // Wait for the runtime to boot *before* starting the execution timer, and do it with an
    // explicit handshake: a pooled worker's `ready` promise could resolve before Pyodide had
    // actually finished loading, which then charged the load time to the user's limit and
    // surfaced as a spurious "Pyodide worker timeout".
    if (warm) {
      if (!(await warm.ready)) throw new Error('warm worker failed to load Pyodide')
    }
    else await new Promise<void>((resolve, reject) => {
      let settled = false
      const done = (err?: Error) => {
        if (settled) return
        settled = true
        worker.off('message', onMessage)
        if (err) reject(err)
        else resolve()
      }
      const onMessage = (value: any) => {
        if (value?.warm) done()
      }
      worker.on('message', onMessage)
      worker.once('error', (err: any) => done(new Error(`Pyodide worker failed to start: ${String(err?.message ?? err)}`)))
      const timer = setTimeout(() => done(new Error('Pyodide worker did not become ready in 60s')), 60_000)
      const clear = () => clearTimeout(timer)
      worker.once('message', clear)
      worker.once('exit', (code: number) => {
        clear()
        if (code !== 0) done(new Error(`Pyodide worker exited with ${code}`))
      })
      // Ask for readiness: the worker replies {warm:true} once Pyodide is loaded.
      worker.postMessage({ warm: true })
    })
    const message = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate()
        reject(Object.assign(new Error('Pyodide worker timeout'), { code: 'TIMEOUT' }))
      }, Math.max(1000, clampTimeout(req.limits?.timeMs ?? 5000)))
      const onMessage = (value: any) => {
        if (value?.warm) return
        clearTimeout(timer)
        worker.off('message', onMessage)
        resolve(value)
      }
      worker.on('message', onMessage)
      worker.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      worker.once('exit', (code) => {
        if (code !== 0) {
          clearTimeout(timer)
          reject(new Error(`Pyodide worker exited with ${code}`))
        }
      })
      worker.postMessage({ fullCode: buildFullCode(req) })
    })
    const durationMs = Date.now() - started
    const stdout = String(message.stdout ?? '')
    const stderr = String(message.stderr ?? '')
    if (!message.ok) return { status: 'runtime_error', cases: [], stdout, stderr: stderr || message.error, durationMs }
    const report = parseMarker(stdout, stderr, durationMs, req.tests)
    return { ...report, warm: Boolean(warm) }
  } catch (err: any) {
    if (err?.code === 'TIMEOUT') {
      return { status: 'timeout', cases: [], stdout: '', stderr: 'Pyodide worker timeout', durationMs: Date.now() - started }
    }
    throw err
  } finally {
    worker.terminate()
    refillPool()
  }
}

/** Python runtime: isolated Pyodide worker, then in-process Pyodide, then subprocess. */
export async function runPython(rawReq: RunRequest): Promise<RunReport> {
  const req = materializeTests(rawReq)
  if (!req.quotaKey) return runPythonUnquoted(req)
  const state = quotaFor(req.quotaKey)
  if (state.runs.length >= QUOTA.maxRunsPerWindow) {
    return { status: 'runtime_error', cases: [], stdout: '', stderr: `code quota exceeded: ${QUOTA.maxRunsPerWindow} runs / ${Math.round(QUOTA.windowMs / 60000)} min`, durationMs: 0 }
  }
  if (state.active >= QUOTA.maxConcurrent) {
    return { status: 'runtime_error', cases: [], stdout: '', stderr: `too many concurrent code runs (max ${QUOTA.maxConcurrent})`, durationMs: 0 }
  }
  state.runs.push(Date.now())
  state.active += 1
  try {
    const report = await runPythonUnquoted(req)
    state.totalMs += report.durationMs
    return report
  } finally {
    state.active -= 1
  }
}

async function runPythonUnquoted(req: RunRequest): Promise<RunReport> {
  if (req.language && req.language !== 'python') return runMultiLanguage(req)
  // User code must always run behind a hard timeout. In-process Pyodide cannot be
  // interrupted (a tight loop blocks the host event loop), so it is opt-in only.
  if (process.env.IFG_PYODIDE === '0') return runPythonSubprocess(req)
  if (process.env.IFG_PYODIDE_WORKER !== '0') {
    try {
      return await runWorker(req)
    } catch {
      /* fall through to a killable runtime */
    }
  }
  const sub = await runPythonSubprocess(req)
  if (sub.status === 'runtime_error' && /spawn|ENOENT|not found/i.test(sub.stderr)) {
    if (process.env.IFG_PYODIDE_INPROCESS === '1') return runPythonInProcess(req)
    return {
      status: 'runtime_error',
      cases: [],
      stdout: '',
      stderr: 'no Python runtime available: Pyodide worker failed and python3 is missing',
      durationMs: 0,
    }
  }
  return sub
}