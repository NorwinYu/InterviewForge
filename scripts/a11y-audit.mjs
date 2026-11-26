#!/usr/bin/env node
/**
 * Static a11y audit: finds icon-only buttons with no accessible name, and form controls
 * with neither a <label> nor an aria-label. Both are common, invisible-to-sighted-users
 * regressions that no type check catches.
 */
import ts from 'typescript'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const files = []
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.tsx$/.test(e.name)) files.push(p)
  }
}
walk(path.join(ROOT, 'src'))

const problems = []
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const rel = path.relative(ROOT, f)
  const visit = (n) => {
    if (ts.isJsxElement(n)) {
      const tag = n.openingElement.tagName.getText(sf)
      const attrs = n.openingElement.attributes.properties
      const has = (k) => attrs.some((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === k)
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
      if (tag === 'button' || tag === 'Button' || tag === 'IconButton') {
        // Icon-only = the children are JSX elements and nothing else (no text, no expression
        // that could render text). Nested text inside those elements still counts.
        const visibleText = (node) => {
          if (ts.isJsxText(node)) return node.getText(sf).trim().length > 0
          if (ts.isJsxExpression(node)) return true
          if (ts.isJsxElement(node)) {
            if (node.children.some(visibleText)) return true
            return false
          }
          return false
        }
        const kids = n.children.filter((c) => !ts.isJsxText(c) || c.getText(sf).trim())
        const iconOnly = kids.length > 0 && !n.children.some(visibleText)
        const hasLabelProp = tag === 'IconButton' && has('label')
        if (iconOnly && !hasLabelProp && !has('aria-label') && !has('title')) {
          problems.push({ rel, line, kind: 'icon-button', text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 90) })
        }
      }
      if (['input', 'textarea', 'select'].includes(tag) && !has('aria-label') && !has('id')) {
        problems.push({ rel, line, kind: `${tag}-unlabelled`, text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 80) })
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
}

const byKind = problems.reduce((a, p) => ((a[p.kind] = (a[p.kind] ?? 0) + 1), a), {})
console.log('a11y findings:', problems.length, JSON.stringify(byKind))
for (const p of problems.slice(0, Number(process.env.SHOW ?? 40))) console.log(`  ${p.rel}:${p.line}  [${p.kind}]  ${p.text}`)
if (process.argv.includes('--strict') && problems.length) process.exit(1)
