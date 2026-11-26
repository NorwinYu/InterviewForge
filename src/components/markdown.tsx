import type { ReactNode } from 'react'

/**
 * Minimal Markdown renderer for model output. Models answer in Markdown — headings,
 * bold, inline code, fenced code, lists, tables and rules — and rendering it as plain
 * text looks broken. This covers that subset without pulling in a parser dependency.
 */

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g

/** Inline spans: **bold**, `code`, *italic*. */
export function InlineMarkdown({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const src = String(text ?? '')
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = INLINE.exec(src))) {
    if (m.index > last) parts.push(src.slice(last, m.index))
    const token = m[0]
    if (token.startsWith('**')) parts.push(<strong key={`b${k++}`}>{token.slice(2, -2)}</strong>)
    else if (token.startsWith('`')) parts.push(<code key={`c${k++}`} className="md-code">{token.slice(1, -1)}</code>)
    else parts.push(<em key={`i${k++}`}>{token.slice(1, -1)}</em>)
    last = m.index + token.length
  }
  if (last < src.length) parts.push(src.slice(last))
  return <>{parts}</>
}

const isTableRow = (l: string) => l.trim().startsWith('|') && l.trim().endsWith('|')
const isTableSep = (l: string) => /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(l) && l.includes('-')
const cells = (l: string) =>
  l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())

export function Markdown({ text, className }: { text: string; className?: string }) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]

    // fenced code
    if (/^\s*```/.test(line)) {
      const lang = line.replace(/^\s*```/, '').trim()
      const body: string[] = []
      i += 1
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++])
      i += 1
      blocks.push(
        <pre className="md-pre" key={`p${key++}`}>
          {lang ? <span className="md-lang">{lang}</span> : null}
          <code>{body.join('\n')}</code>
        </pre>,
      )
      continue
    }

    // heading
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      const level = h[1].length
      const Tag = (['h3', 'h4', 'h5', 'h6', 'h6', 'h6'][level - 1] ?? 'h6') as 'h3' | 'h4' | 'h5' | 'h6'
      blocks.push(
        <Tag className={`md-h md-h${level}`} key={`h${key++}`}>
          <InlineMarkdown text={h[2]} />
        </Tag>,
      )
      i += 1
      continue
    }

    // horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr className="md-hr" key={`r${key++}`} />)
      i += 1
      continue
    }

    // table
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]))
      blocks.push(
        <div className="md-table-wrap" key={`t${key++}`}>
          <table className="md-table">
            <thead>
              <tr>{head.map((c, ci) => <th key={ci}><InlineMarkdown text={c} /></th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{r.map((c, ci) => <td key={ci}><InlineMarkdown text={c} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // list (contiguous items)
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line)
      const items: string[] = []
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
        i += 1
      }
      const ListTag = ordered ? 'ol' : 'ul'
      blocks.push(
        <ListTag className="md-list" key={`l${key++}`}>
          {items.map((it, ii) => <li key={ii}><InlineMarkdown text={it} /></li>)}
        </ListTag>,
      )
      continue
    }

    // blockquote
    if (/^\s*>\s?/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      blocks.push(<blockquote className="md-quote" key={`q${key++}`}><Markdown text={body.join('\n')} /></blockquote>)
      continue
    }

    // blank
    if (!line.trim()) {
      i += 1
      continue
    }

    // paragraph (join until a blank line or another block)
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(#{1,6}\s|```|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]) &&
      !isTableRow(lines[i]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])
    ) {
      para.push(lines[i++])
    }
    blocks.push(<p className="md-p" key={`x${key++}`}><InlineMarkdown text={para.join(' ')} /></p>)
  }

  return <div className={className ? `md ${className}` : 'md'}>{blocks}</div>
}
