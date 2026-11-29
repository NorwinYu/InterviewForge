/**
 * Anti-cheat and resource-clamp regressions for the code runner.
 * Forces the python3 subprocess path so tests do not depend on a Pyodide wasm load.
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