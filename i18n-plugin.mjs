/* Compile-time UI i18n:
   - JSX text nodes containing CJK are wrapped with __t("…")
   - a whitelist of display-only attributes is wrapped as well
   - an import of __t is injected once per file
   Keys are the Chinese source strings; translations live in src/i18n.tsx. */
import path from 'node:path'

const ATTRS = new Set([
  'title',
  'placeholder',
  'aria-label',
  'alt',
  'label',
  'subtitle',
  'hint',
  'description',
  'emptyLabel',
  'unit',
  'centerBottom',
  'sub',
])

const CJK = /[\u4e00-\u9fff]/

export default function ifgI18n({ types: t }) {
  return {
    name: 'ifg-i18n',
    visitor: {
      Program: {
        enter(programPath, state) {
          state.__ifg = { used: false }
        },
        exit(programPath, state) {
          const info = state.__ifg
          if (!info || !info.used) return
          const filename = state.filename || ''
          if (!filename.includes('/src/') || filename.endsWith('i18n.tsx') || filename.endsWith('i18n.ts')) return
          const rootIndex = filename.indexOf('/src/')
          const srcRoot = filename.slice(0, rootIndex + 5)
          let rel = path
            .relative(path.dirname(filename), path.join(srcRoot, 'i18n'))
            .split(path.sep)
            .join('/')
          if (!rel.startsWith('.')) rel = `./${rel}`
          const importDecl = t.importDeclaration(
            [t.importSpecifier(t.identifier('__t'), t.identifier('__t'))],
            t.stringLiteral(rel),
          )
          programPath.unshiftContainer('body', importDecl)
        },
      },
      JSXText(nodePath, state) {
        const raw = nodePath.node.value
        if (!CJK.test(raw)) return
        const text = raw.replace(/\s+/g, ' ').trim()
        if (!text) return
        if (state.__ifg) state.__ifg.used = true
        const leading = /^\s/.test(raw) ? ' ' : ''
        const trailing = /\s$/.test(raw) ? ' ' : ''
        const call = t.callExpression(t.identifier('__t'), [t.stringLiteral(text)])
        const expr =
          leading || trailing
            ? t.templateLiteral(
                [
                  t.templateElement({ raw: leading, cooked: leading, tail: false }),
                  t.templateElement({ raw: trailing, cooked: trailing, tail: true }),
                ],
                [call],
              )
            : call
        nodePath.replaceWith(t.jsxExpressionContainer(expr))
      },
      JSXAttribute(nodePath, state) {
        const name = nodePath.node.name
        if (!t.isJSXIdentifier(name) || !ATTRS.has(name.name)) return
        const value = nodePath.node.value
        if (!t.isStringLiteral(value) || !CJK.test(value.value)) return
        if (state.__ifg) state.__ifg.used = true
        nodePath.node.value = t.jsxExpressionContainer(
          t.callExpression(t.identifier('__t'), [t.stringLiteral(value.value)]),
        )
      },
    },
  }
}
