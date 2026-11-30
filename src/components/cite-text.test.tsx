import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CiteText } from './cite-text'

/**
 * The citation renderer is the component that silently did nothing for a while: it was handed
 * `undefined` as the index and printed the raw ids, with no error anywhere. Rendering it with a
 * real index is the only way to catch that coming back.
 */

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

function render(node: React.ReactNode) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(node))
  return container
}

beforeEach(() => {
  window.location.hash = '#/live-report/s_1'
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('CiteText', () => {
  it('turns a cited id into a labelled chip', () => {
    const out = render(<CiteText text="与知识库一致（K12）" index={{ K12: { id: 'K12', kind: 'kb', label: 'SCOPE › 并发' } }} sessionId="s_1" />)
    const chip = out.querySelector('span.cite')
    expect(chip).toBeTruthy()
    // The chip shows the document title, not the opaque id.
    expect(chip?.textContent).toContain('SCOPE')
    expect(chip?.getAttribute('title')).toContain('K12')
    // The raw id must not remain in the surrounding plain text.
    expect(out.textContent).toBe('与知识库一致（SCOPE）')
  })

  it('renders plain text when there is no index (the silent-failure case)', () => {
    const out = render(<CiteText text="与知识库一致（K12）" sessionId="s_1" />)
    expect(out.querySelector('span.cite')).toBeNull()
    expect(out.textContent).toBe('与知识库一致（K12）')
  })

  it('leaves ids it cannot resolve as text instead of dropping them', () => {
    const out = render(<CiteText text="见 K12 与 K99" index={{ K12: { id: 'K12', label: '并发' } }} />)
    expect(out.querySelectorAll('span.cite')).toHaveLength(1)
    expect(out.textContent).toContain('K99')
  })

  it('is keyboard reachable when it can navigate', () => {
    const out = render(<CiteText text="K12" index={{ K12: { id: 'K12', label: '并发' } }} sessionId="s_1" />)
    const chip = out.querySelector('span.cite') as HTMLElement
    expect(chip.getAttribute('role')).toBe('link')
    expect(chip.tabIndex).toBe(0)
  })

  it('navigates to the lineage console on click, focused on that source', () => {
    const out = render(<CiteText text="K12" index={{ K12: { id: 'K12', label: '并发' } }} sessionId="s_1" />)
    const chip = out.querySelector('span.cite') as HTMLElement
    act(() => chip.click())
    expect(window.location.hash).toContain('lineage/s_1')
    expect(decodeURIComponent(window.location.hash)).toContain('focus=K12')
  })
})
