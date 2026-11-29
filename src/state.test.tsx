import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { navigate, useRoute } from './state'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

type Route = ReturnType<typeof useRoute>
let root: Root | null = null
let container: HTMLDivElement | null = null
let last: Route | null = null

function Probe() {
  last = useRoute()
  return null
}

beforeEach(() => {
  window.location.hash = '#/dashboard'
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(<Probe />))
})

afterEach(() => {
  act(() => root!.unmount())
  container?.remove()
  root = null
  container = null
  last = null
})

describe('hash router', () => {
  it('defaults to dashboard', () => {
    expect(last!.route).toBe('dashboard')
    expect(last!.param).toBeNull()
  })

  it('navigate normalizes leading # and / and exposes route + param', async () => {
    await act(async () => {
      navigate('#/live-report/s_1')
    })
    expect(window.location.hash).toBe('#/live-report/s_1')
    expect(last!.route).toBe('live-report')
    expect(last!.param).toBe('s_1')
  })

  it('parses query strings', async () => {
    await act(async () => {
      navigate('knowledge?q=缓存&page=2')
    })
    expect(last!.route).toBe('knowledge')
    expect(last!.query.get('q')).toBe('缓存')
    expect(last!.query.get('page')).toBe('2')
  })

  it('reacts to external hash changes (back/forward)', async () => {
    await act(async () => {
      window.location.hash = '#/review'
    })
    expect(last!.route).toBe('review')
  })
})