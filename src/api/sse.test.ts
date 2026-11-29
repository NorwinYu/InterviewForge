import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { streamSessionEvents, type LiveEvent } from './client'

/**
 * The SSE reader is hand-rolled (EventSource cannot send the Profile header), so its framing
 * rules are ours to get wrong. These tests pin the three things that actually broke or could
 * break silently: frames split across network chunks, multi-line data, and the auth path that
 * has to clear a dead token instead of looping forever on 401.
 */

const encoder = new TextEncoder()

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close()
        return
      }
      controller.enqueue(encoder.encode(chunks[i]))
      i += 1
    },
  })
}

function mockFetch(body: ReadableStream<Uint8Array> | null, status = 200) {
  const fetchMock = vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  window.localStorage.setItem('ifg-profile-token', 'tok')
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('streamSessionEvents', () => {
  it('reassembles a frame that is split across two chunks', async () => {
    const events: LiveEvent[] = []
    mockFetch(streamOf(['data: {"type":"QuestionAsked","seq":1}\n', '\ndata: {"type":"AnswerScored","seq":2}\n\n']))
    await streamSessionEvents('s1', 'candidate', (e) => events.push(e), new AbortController().signal)
    expect(events.map((e) => (e as any).type)).toEqual(['QuestionAsked', 'AnswerScored'])
  })

  it('joins multi-line data into one event and ignores malformed frames', async () => {
    const events: LiveEvent[] = []
    // SSE allows a payload across several `data:` lines; a JSON split that way is valid.
    mockFetch(
      streamOf([
        'data: {"type":"HintGiven",\n',
        'data: "seq":3}\n\n',
        'data: not-json\n\n',
        'data: {"type":"Ended","seq":4}\n\n',
      ]),
    )
    await streamSessionEvents('s1', 'candidate', (e) => events.push(e), new AbortController().signal)
    expect(events).toHaveLength(2)
    expect((events[0] as any).seq).toBe(3)
    expect((events[1] as any).type).toBe('Ended')
  })

  it('asks for events after fromSeq so a reconnect does not replay the whole session', async () => {
    const fetchMock = mockFetch(streamOf([]))
    await streamSessionEvents('s1', 'debug', () => {}, new AbortController().signal, 17)
    const url = String((fetchMock.mock.calls[0] as any[])[0])
    expect(url).toContain('fromSeq=17')
    expect((fetchMock.mock.calls[0] as any[])[1].headers['x-ifg-profile']).toBeDefined()
  })

  it('reports the connection once, before the first frame', async () => {
    const order: string[] = []
    mockFetch(streamOf(['data: {"type":"X","seq":1}\n\n']))
    await streamSessionEvents(
      's1',
      'candidate',
      () => order.push('event'),
      new AbortController().signal,
      0,
      () => order.push('open'),
    )
    expect(order).toEqual(['open', 'event'])
  })

  it('clears a dead token on 401 so the next request does not loop on it', async () => {
    const dispatch = vi.fn()
    window.addEventListener('ifg-auth-expired', dispatch)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'invalid_profile_token' }), { status: 401 })),
    )
    await expect(
      streamSessionEvents('s1', 'candidate', () => {}, new AbortController().signal),
    ).rejects.toMatchObject({ status: 401 })
    expect(window.localStorage.getItem('ifg-profile-token')).toBeNull()
    window.removeEventListener('ifg-auth-expired', dispatch)
  })
})
