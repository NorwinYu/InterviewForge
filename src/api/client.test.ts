import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { streamSessionEvents } from './client'

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  let i = 0
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length ? { done: false, value: encoder.encode(chunks[i++]) } : { done: true, value: undefined },
      }),
    },
    json: async () => ({ code: 'invalid_profile_token' }),
  } as unknown as Response
}

describe('streamSessionEvents', () => {
  beforeEach(() => {
    window.localStorage.setItem('ifg-profile-token', 'token-before')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    window.localStorage.clear()
  })

  it('parses several events in one chunk and events split across chunks', async () => {
    const seen: any[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          'data: {"seq":1,"type":"a"}\n\ndata: {"seq":2,"ty',
          'pe":"b"}\n\n',
          'data: {"seq":3,"type":"c"}\n\n',
        ]),
      ),
    )
    await streamSessionEvents('s1', 'debug', (e) => seen.push(e), new AbortController().signal, 0)
    expect(seen.map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('ignores malformed blocks but keeps parsing the rest', async () => {
    const seen: any[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['data: {not json}\n\ndata: {"seq":9,"type":"ok"}\n\n'])),
    )
    await streamSessionEvents('s1', 'debug', (e) => seen.push(e), new AbortController().signal, 0)
    expect(seen.map((e) => e.seq)).toEqual([9])
  })

  it('calls onOpen only after a successful response', async () => {
    const onOpen = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(['data: {"seq":1,"type":"a"}\n\n'])))
    await streamSessionEvents('s1', 'debug', () => {}, new AbortController().signal, 0, onOpen)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('a 401 invalid_profile_token clears the stored token and notifies the auth gate', async () => {
    const onAuth = vi.fn()
    window.addEventListener('ifg-auth', onAuth)
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([], 401)))
    await expect(
      streamSessionEvents('s1', 'debug', () => {}, new AbortController().signal, 0),
    ).rejects.toMatchObject({ status: 401 })
    expect(window.localStorage.getItem('ifg-profile-token')).toBeNull()
    expect(onAuth).toHaveBeenCalledTimes(1)
    window.removeEventListener('ifg-auth', onAuth)
  })

  it('a 500 throws with its status and keeps the token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([], 500)))
    await expect(
      streamSessionEvents('s1', 'debug', () => {}, new AbortController().signal, 0),
    ).rejects.toMatchObject({ status: 500 })
    expect(window.localStorage.getItem('ifg-profile-token')).toBe('token-before')
  })
})