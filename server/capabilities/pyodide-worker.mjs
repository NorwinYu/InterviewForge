/**
 * Pyodide host running as a SANDBOXED CHILD PROCESS (stdio JSON-line protocol).
 *
 * This used to be a worker_thread inside the host. worker_threads share the host's
 * process.env and Pyodide's `js` bridge exposes `process.getBuiltinModule`, so candidate
 * code could read every secret and every file the host could — the seatbelt hardening only
 * covered the python3 subprocess path. As a child process the whole runtime sits behind
 * sandboxCommand (seatbelt: no network, no data dir) and sandboxEnv (scrubbed environment),
 * so the JS bridge is confined instead of trusted.
 *
 * Protocol: one JSON request per stdin line, one JSON response per stdout line.
 * `{warm:true}` boots Pyodide and replies `{ok:true,warm:true}`; `{fullCode}` runs it.
 */
import readline from 'node:readline'
import { createRequire } from 'node:module'
import path from 'node:path'
import { loadPyodide } from 'pyodide'

// Pyodide (or a dependency) logging to stdout would corrupt the line protocol.
console.log = (...args) => console.error(...args)

const require = createRequire(import.meta.url)
let pyPromise = null

async function getPyodide() {
  if (!pyPromise) {
    const dir = path.dirname(require.resolve('pyodide/package.json'))
    pyPromise = loadPyodide({ indexURL: dir })
  }
  return pyPromise
}

const send = (msg) => {
  try {
    process.stdout.write(JSON.stringify(msg) + '\n')
  } catch {
    /* host went away; stdin EOF ends us */
  }
}

let chain = Promise.resolve()
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let req
  try {
    req = JSON.parse(line)
  } catch {
    return
  }
  chain = chain.then(() => handle(req)).catch((err) => send({ ok: false, error: String(err?.message ?? err) }))
})
rl.on('close', () => process.exit(0))

async function handle(req) {
  if (req?.warm) {
    try {
      await getPyodide()
      send({ ok: true, warm: true })
    } catch (err) {
      send({ ok: false, warm: true, error: String(err?.message ?? err) })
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
    send({ ok: true, stdout, stderr })
  } catch (err) {
    send({ ok: false, stdout, stderr, error: String(err?.message ?? err) })
  }
}