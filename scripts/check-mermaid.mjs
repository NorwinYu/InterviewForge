#!/usr/bin/env node
/**
 * Validate every ```mermaid block in the docs with the real Mermaid parser.
 * GitHub renders these diagrams, so a syntax error ships as a broken image.
 *
 *   node scripts/check-mermaid.mjs            # all markdown under the repo root + docs/
 *   node scripts/check-mermaid.mjs README.md  # specific files
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { JSDOM } from 'jsdom'

const ROOT = process.cwd()
const BLOCK = /```mermaid\n([\s\S]*?)```/g

function markdownFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) markdownFiles(full, out)
    else if (entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

// Mermaid touches the DOM during parsing; give it a minimal one.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

const mermaid = (await import('mermaid')).default
mermaid.initialize({ startOnLoad: false })

const files = process.argv.slice(2).length
  ? process.argv.slice(2).map((f) => path.resolve(ROOT, f))
  : markdownFiles(ROOT)

let checked = 0
let failed = 0
for (const file of files) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    console.error(`✖ cannot read ${file}`)
    failed += 1
    continue
  }
  const blocks = [...text.matchAll(BLOCK)].map((m) => m[1])
  for (const [i, src] of blocks.entries()) {
    checked += 1
    try {
      await mermaid.parse(src)
      console.log(`  ok   ${path.relative(ROOT, file)} · block ${i + 1}`)
    } catch (err) {
      failed += 1
      console.error(`  FAIL ${path.relative(ROOT, file)} · block ${i + 1}: ${String(err?.message ?? err).slice(0, 300)}`)
    }
  }
}

if (!checked) {
  console.log('no mermaid blocks found')
  process.exit(0)
}
console.log(`\n${checked - failed}/${checked} mermaid diagrams parsed`)
process.exit(failed ? 1 : 0)
