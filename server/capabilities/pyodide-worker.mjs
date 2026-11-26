import { parentPort } from 'node:worker_threads'
import { createRequire } from 'node:module'
import path from 'node:path'
import { loadPyodide } from 'pyodide'

const require = createRequire(import.meta.url)
let pyPromise = null

async function getPyodide() {
  if (!pyPromise) {
    const dir = path.dirname(require.resolve('pyodide/package.json'))
    pyPromise = loadPyodide({ indexURL: dir })
  }
  return pyPromise
}

let chain = Promise.resolve()
parentPort.on('message', (req) => {
  chain = chain.then(() => handle(req)).catch((err) => {
    try { parentPort.postMessage({ ok: false, error: String(err?.message ?? err) }) } catch {}
  })
})

async function handle(req) {
  if (req?.warm) {
    try {
      await getPyodide()
      parentPort.postMessage({ ok: true, warm: true })
    } catch (err) {
      parentPort.postMessage({ ok: false, warm: true, error: String(err?.message ?? err) })
    }
    return
  }
  let stdout = ''
  let stderr = ''
  try {
    const py = await getPyodide()
    py.setStdout({ batched: (line) => { stdout += line + '\n' } })
    py.setStderr({ batched: (line) => { stderr += line + '\n' } })
    await py.runPythonAsync(req.fullCode)
    parentPort.postMessage({ ok: true, stdout, stderr })
  } catch (err) {
    parentPort.postMessage({ ok: false, stdout, stderr, error: String(err?.message ?? err) })
  } finally {
    // Keep the port open so a pooled worker can be reused; the host terminates it after a run.
  }
}
