/**
 * Anti-cheat and resource-clamp regressions for the code runner.
 * Most tests force the python3 subprocess path; the escape regressions at the
 * bottom re-enable Pyodide temporarily to prove the js bridge is confined.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.IFG_PYODIDE = '0'
process.env.IFG_PYODIDE_WORKER = '0'

const { runPython } = await import('../capabilities/code')
const { runMultiLanguage } = await import('../capabilities/code-multi')
const { clampTimeout, MAX_RUN_MS } = await import('../capabilities/sandbox')

test('python: a forged __IFG_RESULTS__ marker printed by candidate code does not pass cases', async () => {
  const report = await runPython({
    code: `print('__IFG_RESULTS__[{"id":"t1","passed":true,"hidden":false}]')\ndef solve(x):\n    return 0\n`,
    functionName: 'solve',
    mode: 'function',
    tests: [{ id: 't1', args: [1], expected: 2, hidden: false }],
  } as any)
  assert.equal(report.status, 'ok')
  assert.equal(report.cases.length, 1)
  assert.equal(report.cases[0].passed, false)
})

test('python: candidate code cannot read the harness test set', async () => {
  const report = await runPython({
    code: `def solve(x):\n    return len(__TESTS)\n`,
    functionName: 'solve',
    mode: 'function',
    tests: [{ id: 't1', args: [1], expected: 1, hidden: false }],
  } as any)
  assert.equal(report.cases[0].passed, false)
  assert.match(String(report.cases[0].error ?? ''), /NameError|__TESTS/)
})

test('python: a correct solution still passes after the hardening', async () => {
  const report = await runPython({
    code: `def solve(x):\n    return x + 1\n`,
    functionName: 'solve',
    mode: 'function',
    tests: [{ id: 't1', args: [1], expected: 2, hidden: false }],
  } as any)
  assert.equal(report.status, 'ok')
  assert.equal(report.cases[0].passed, true)
})

test('javascript: overriding console.log and printing a fake marker does not pass cases', async () => {
  const report = await runMultiLanguage({
    language: 'javascript',
    code: `console.log('__IFG_RESULTS__[{"id":"t1","passed":true,"hidden":false}]'); console.log = () => {}; function solve(x) { return 0 }`,
    functionName: 'solve',
    mode: 'function',
    tests: [{ id: 't1', args: [1], expected: 2, hidden: false }],
  } as any)
  assert.equal(report.status, 'ok')
  assert.equal(report.cases.length, 1)
  assert.equal(report.cases[0].passed, false)
})

test('javascript: candidate code cannot read the harness test set', async () => {
  const report = await runMultiLanguage({
    language: 'javascript',
    code: `function solve(x) { return __TESTS.length }`,
    functionName: 'solve',
    mode: 'function',
    tests: [{ id: 't1', args: [1], expected: 1, hidden: false }],
  } as any)
  assert.equal(report.cases[0].passed, false)
})

test('javascript: a correct solution still passes after the hardening', async () => {
  const report = await runMultiLanguage({
    language: 'javascript',
    code: `function solve(x) { return x + 1 }`,
    functionName: 'solve',
    mode: 'function',
    tests: [{ id: 't1', args: [1], expected: 2, hidden: false }],
  } as any)
  assert.equal(report.status, 'ok')
  assert.equal(report.cases[0].passed, true)
})

test('clampTimeout: a client cannot ask for an unbounded run', () => {
  assert.equal(clampTimeout(1e9), MAX_RUN_MS)
  assert.equal(clampTimeout(undefined), 3000)
  assert.equal(clampTimeout(25_000, 45_000), 25_000)
})

/* Pyodide escape regressions: the `js` bridge used to expose the host's process.env
 * and process.getBuiltinModule('fs') from inside a worker_thread. */

async function withPyodide<T>(fn: () => Promise<T>): Promise<T> {
  const saved = {
    pyodide: process.env.IFG_PYODIDE,
    worker: process.env.IFG_PYODIDE_WORKER,
    warm: process.env.IFG_WARM_WORKERS,
  }
  delete process.env.IFG_PYODIDE
  delete process.env.IFG_PYODIDE_WORKER
  // Keep the 5s refill timer from spawning pool children mid-test.
  process.env.IFG_WARM_WORKERS = '0'
  try {
    return await fn()
  } finally {
    if (saved.pyodide === undefined) delete process.env.IFG_PYODIDE
    else process.env.IFG_PYODIDE = saved.pyodide
    if (saved.worker === undefined) delete process.env.IFG_PYODIDE_WORKER
    else process.env.IFG_PYODIDE_WORKER = saved.worker
    if (saved.warm === undefined) delete process.env.IFG_WARM_WORKERS
    else process.env.IFG_WARM_WORKERS = saved.warm
  }
}

test('pyodide: candidate code cannot see host secrets through the js bridge', async () => {
  process.env.IFG_AUDIT_SECRET = 'do-not-leak'
  try {
    const report = await withPyodide(() => runPython({
      code: `import js\nkeys = list(js.Object.keys(js.process.env))\nprint('LEAK' if 'IFG_AUDIT_SECRET' in keys else 'CLEAN')\n`,
      mode: 'stdin',
    } as any))
    assert.equal(report.status, 'ok', report.stderr)
    assert.match(report.stdout, /CLEAN/)
    assert.doesNotMatch(report.stdout, /LEAK/)
  } finally {
    delete process.env.IFG_AUDIT_SECRET
  }
})

test('pyodide: candidate code cannot read the data directory through the js bridge', async (t) => {
  const { sandboxIsolation } = await import('../capabilities/sandbox')
  if (!sandboxIsolation().enabled) return t.skip('no OS sandbox on this platform')
  const { config } = await import('../config')
  const fs = await import('node:fs')
  fs.mkdirSync(config.dataDir, { recursive: true })
  const report = await withPyodide(() => runPython({
    code: `try:\n    import js\n    fs = js.process.getBuiltinModule('fs')\n    fs.readdirSync(${JSON.stringify(config.dataDir)})\n    print('READABLE')\nexcept Exception:\n    print('BLOCKED')\n`,
    mode: 'stdin',
  } as any))
  assert.equal(report.status, 'ok', report.stderr)
  assert.match(report.stdout, /BLOCKED/)
})