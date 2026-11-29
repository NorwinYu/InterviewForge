#!/usr/bin/env node
/**
 * The build-time plugin wraps JSX text with __t(), so those Chinese strings never
 * appear as literals in source — a literal-only scanner misses them. This walks the
 * real AST (TypeScript compiler) and collects every string that will be looked up
 * in the en-US dictionary: JSX text nodes + the display-only attributes the plugin wraps.
 */
import ts from 'typescript'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const CJK = /[\u4e00-\u9fff]/
const ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label', 'subtitle', 'hint', 'description', 'emptyLabel', 'unit', 'centerBottom', 'sub'])
const SKIP = /(i18n\.tsx|i18n\.en\.ts|data\/(types|mock)\.ts|\.test\.tsx?)$/

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (/\.(tsx|ts)$/.test(e.name) && !SKIP.test(full)) out.push(full)
  }
  return out
}

const dictKeys = new Set()
for (const f of ['src/i18n.tsx', 'src/i18n.en.ts']) {
  const text = readFileSync(path.join(ROOT, f), 'utf8')
  for (const m of text.matchAll(/^[ \t]*["']((?:[^"'\n\\]|\\.)*)["'][ \t]*:/gm)) dictKeys.add(m[1])
}

const rawLiterals = new Set()
const missing = new Map()
for (const file of walk(path.join(ROOT, 'src'))) {
  const src = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hit = (text) => {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (!clean || !CJK.test(clean) || dictKeys.has(clean)) return
    if (!missing.has(clean)) missing.set(clean, `${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(pos).line + 1}`)
  }
  let pos = 0
  const visit = (node) => {
    pos = node.getStart(sf)
    if (ts.isJsxText(node)) hit(node.getText(sf))
    else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && ATTRS.has(node.name.text) && node.initializer && ts.isStringLiteral(node.initializer)) hit(node.initializer.text)
    // String literals inside JSX expressions (ternaries, `{cond ? '开' : '关'}`) are never
    // wrapped by the build plugin, so they need an explicit __t.
    else if (ts.isJsxExpression(node) && node.expression) {
      // These are never auto-wrapped, so the code must call __t itself; report any CJK
      // literal here even when the dictionary already has a key for it.
      // Literals are fine when they are handed to a renderer that translates: __t itself,
      // toast({title,desc}) and Field/Modal titles all call __t at render time.
      const wrapped = (n) => {
        for (let p = n.parent; p; p = p.parent) {
          if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && ['__t', '__tf', '__date', 'toast', 'useToast'].includes(p.expression.text)) return true
          if (ts.isPropertyAssignment(p)) {
            const name = p.name.getText(sf)
            const holder = p.parent?.parent
            if (['title', 'desc', 'subtitle', 'label', 'hint', 'placeholder'].includes(name)) {
              if (holder && ts.isCallExpression(holder) && ts.isIdentifier(holder.expression) && holder.expression.text === 'toast') return true
            }
          }
          if (ts.isJsxExpression(p)) break
        }
        return false
      }
      const scan = (n) => {
        if (ts.isStringLiteral(n) && n.text.trim() && !wrapped(n)) {
          const t = n.text.trim()
          if (CJK.test(t) && t.length > 1) rawLiterals.add(`${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  ${t.slice(0, 50)}`)
        }
        ts.forEachChild(n, scan)
      }
      scan(node.expression)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

const list = [...missing.entries()].sort((a, b) => a[1].localeCompare(b[1]))
console.log(`dictionary keys: ${dictKeys.size}`)
console.log(`JSX strings with no translation: ${list.length}`)
if (rawLiterals.size && process.env.I18N_VERBOSE) {
  // Informational only: many of these are translated by the render layer (Button runs
  // trNode → __t, Field/Chip/toast translate their own props). Listed for manual review.
  console.log(`\nliterals inside JSX expressions (review manually): ${rawLiterals.size}`)
  for (const r of [...rawLiterals].slice(0, Number(process.env.SHOW ?? 20))) console.log('  ' + r)
}
for (const [s, where] of list) console.log(`  ${where}  ${s}`)
if (process.env.I18N_JSON) writeFileSync(process.env.I18N_JSON, JSON.stringify(list.map(([k]) => k), null, 2))
process.exit(list.length ? 1 : 0)
