import { spawn } from 'node:child_process'
import path from 'node:path'

const root = process.cwd()
const children = []
function run(name, args) {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', env: process.env })
  child.on('exit', (code) => {
    if (code && code !== 0) console.log(`[${name}] exited with ${code}`)
    for (const c of children) if (c !== child) c.kill('SIGTERM')
    process.exit(code ?? 0)
  })
  children.push(child)
}

run('ui', [path.join(root, 'node_modules/vite/bin/vite.js')])
run('agent-host', [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'server/index.ts'])

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const c of children) c.kill('SIGTERM')
    process.exit(0)
  })
}
