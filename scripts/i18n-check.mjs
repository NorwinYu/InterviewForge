#!/usr/bin/env node
/**
 * Report English-localisation coverage: Chinese string literals in src that have no
 * entry in the en-US dictionaries. Non-blocking by default; `--strict` exits 1 when
 * the missing count exceeds the recorded baseline.
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const CJK = /[\u4e00-\u9fff]/
const SKIP = [/i18n\.tsx$/, /i18n\.en\.ts$/, /data\/types\.ts$/, /data\/mock\.ts$/, /\.test\.tsx?$/]

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules') continue
      walk(full, out)
    } else if (/\.(ts|tsx)$/.test(ent.name) && !SKIP.some((re) => re.test(full))) {
      out.push(full)
    }
  }
  return out
}

const allSource = walk(path.join(ROOT, 'src')).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
const hasLiteral = (k) => allSource.includes(k)
const dictKeys = new Set()
for (const f of ['src/i18n.tsx', 'src/i18n.en.ts']) {
  const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
  for (const m of text.matchAll(/^[ \t]*["']((?:[^"'\n\\]|\\.)*)["'][ \t]*:/gm)) dictKeys.add(m[1])
}

const missing = new Map()
for (const file of walk(path.join(ROOT, 'src'))) {
  const text = fs.readFileSync(file, 'utf8')
  // Single-quoted literals and backtick templates. Templates were previously invisible to
  // this gate, so interpolated copy like `系统默认 $${x} · 当前生效 $${y}` shipped untranslated.
  // Fragments of a concatenated sentence (「欢迎，」+名字) cannot be translated in
  // isolation; those call sites must use __tf with a whole-sentence template instead.
  const isFragment = (s) => /^[·，。、：；)）]/.test(s) || /[·，。、：；]\s*$/.test(s) || s.length <= 3
  const add = (raw) => {
    const s = raw.trim()
    if (s.length > 1 && CJK.test(s) && !isFragment(s) && !dictKeys.has(s) && !missing.has(s)) {
      missing.set(s, path.relative(ROOT, file))
    }
  }
  for (const m of text.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) add(m[1])
  for (const m of text.matchAll(/`([^`]*)`/g)) {
    const body = m[1]
    // Skip templates that are code/JSON samples rather than UI copy.
    if (/[{}\[\]<>]/.test(body.replace(/\$\{[^}]*\}/g, ''))) continue
    // Only the literal text of a template is translatable; ${…} parts are runtime values.
    for (const part of body.replace(/\$\{[\s\S]*?\}/g, '\u0000').split('\u0000')) add(part)
  }
}

if (process.argv.includes('--unused')) {
  // Report-only: entries that no literal in src/ references. They are NOT auto-removable —
  // 98 dynamic `__t(variable)` call sites resolve through the dictionary at runtime.
  const { execSync } = await import('node:child_process')
  const referenced = execSync("grep -rho \"__t('[^']*'\" src || true", { encoding: 'utf8' })
  const unused = [...dictKeys].filter((k) => !referenced.includes(k) && !hasLiteral(k))
  console.log(`dictionary entries with no literal reference: ${unused.length} (report only)`)
  for (const k of unused.slice(0, Number(process.env.SHOW ?? 30))) console.log('  ' + k)
  process.exit(0)
}

const list = [...missing.entries()].sort((a, b) => a[1].localeCompare(b[1]))
console.log(`en-US dictionary keys: ${dictKeys.size}`)
console.log(`Chinese literals without a translation: ${list.length}`)
for (const [s, f] of list.slice(0, Number(process.env.I18N_SHOW ?? 40))) console.log(`  ${f}  ${s.slice(0, 60)}`)
if (list.length > 40) console.log(`  … ${list.length - 40} more (I18N_SHOW=200 to see all)`)

if (process.argv.includes('--strict')) {
  const baseline = Number(fs.existsSync('.i18n-baseline') ? fs.readFileSync('.i18n-baseline', 'utf8').trim() : 0)
  if (list.length > baseline) {
    console.error(`\n✖ i18n coverage regressed: ${list.length} missing > baseline ${baseline}`)
    process.exit(1)
  }
}
