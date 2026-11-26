import type { ReactNode } from 'react'
import { navigate } from '../state'
import { __t } from '../i18n'

/** Anything the provenance ledger uses as an id: K12, S1a2b3c4d5e. */
const TOKEN = /\b([KSL]\d{1,5}|S[0-9a-f]{8,12})\b/gi

export interface CitationRef {
  id: string
  kind?: string
  label?: string
}

/**
 * Render model prose, turning source ids into readable chips.
 *
 * The Coach writes citations inline: "…与知识库一致（Se87fee24d4、K7）". Printed raw they
 * mean nothing to a reader; with a resolved label they become a traceable reference.
 */
export function CiteText({
  text,
  index,
  sessionId,
}: {
  text: string
  index?: Record<string, CitationRef>
  /** When set, chips deep-link into the lineage console focused on that source. */
  sessionId?: string
}) {
  const src = String(text ?? '')
  if (!index || !Object.keys(index).length) return <>{src}</>
  const parts: ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  TOKEN.lastIndex = 0
  while ((m = TOKEN.exec(src))) {
    const id = m[1]
    const hit = index[id] ?? index[id.toUpperCase()]
    if (!hit) continue
    if (m.index > last) parts.push(src.slice(last, m.index))
    const full = hit.label || id
    // Inline chips use the document title; the heading path stays in the tooltip.
    const short = full.split(' › ')[0]
    const clickable = Boolean(sessionId)
    parts.push(
      <span
        key={`c${k++}`}
        className={`cite ${hit.kind ?? 'kb'}${clickable ? ' clickable' : ''}`}
        title={clickable ? `${id} · ${full} — ${__t('点击在溯源调试台定位')}` : `${id} · ${full}`}
        role={clickable ? 'link' : undefined}
        tabIndex={clickable ? 0 : undefined}
        onClick={clickable ? () => navigate(`lineage/${sessionId}?focus=${encodeURIComponent(id)}`) : undefined}
        onKeyDown={
          clickable
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  navigate(`lineage/${sessionId}?focus=${encodeURIComponent(id)}`)
                }
              }
            : undefined
        }
      >
        <span className="cite-dot" />
        {short.length > 22 ? `${short.slice(0, 20)}…` : short}
      </span>,
    )
    last = m.index + m[0].length
  }
  if (last < src.length) parts.push(src.slice(last))
  return <>{parts}</>
}
