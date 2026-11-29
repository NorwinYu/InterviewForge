import { config } from '../config'

/**
 * Time to first byte. `fetch` resolves as soon as headers arrive, so bounding only that
 * phase keeps long streams alive while still failing fast when a provider hangs.
 * Without it, a stalled provider burned undici's 300 s header timeout on every attempt:
 * one real answer took 17 minutes and then failed with a raw 500.
 */
export async function fetchWithHeadersTimeout(url: string, init: RequestInit): Promise<Response> {
  const timeoutMs = Number(process.env.IFG_PROVIDER_HEADERS_TIMEOUT_MS ?? 120_000)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`provider timeout: no response headers in ${timeoutMs}ms`)), timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
  try {
    return await fetch(url, { ...init, signal })
  } finally {
    clearTimeout(timer)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Retryable HTTP statuses: rate-limited and transient server errors. */
export function isRetryable(status: number): boolean {
  return status === 429 || status === 408 || status >= 500
}

/**
 * Fetch with bounded retry/backoff for provider calls. Respects `Retry-After`
 * (seconds or HTTP-date), otherwise exponential backoff with jitter.
 * The request body is kept as a string so idempotent chat/media calls can retry.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: { retries?: number; providerId?: string; onRetry?: (attempt: number, delayMs: number, status: number) => void } = {},
): Promise<Response> {
  const maxRetries = opts.retries ?? config.providerRetries
  let lastError: Error | undefined
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res: Response
    try {
      res = await fetchWithHeadersTimeout(url, init)
    } catch (err: any) {
      lastError = err
      // A caller-initiated abort (cancel/shutdown) is final: retrying hides it and burns budget.
      if (init.signal?.aborted || err?.name === 'AbortError') throw err
      if (attempt < maxRetries) {
        const delay = Math.min(8000, 300 * 2 ** attempt) + Math.random() * 200
        opts.onRetry?.(attempt + 1, delay, 0)
        await sleep(delay)
        continue
      }
      throw err
    }
    if (res.ok) return res
    const status = res.status
    if (isRetryable(status) && attempt < maxRetries) {
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'))
      const delay = retryAfter ?? Math.min(8000, 400 * 2 ** attempt) + Math.random() * 200
      // Drain the body so the socket is released before retrying.
      await res.text().catch(() => {})
      opts.onRetry?.(attempt + 1, Number(delay), status)
      await sleep(Number(delay))
      continue
    }
    const bodyText = await res.text().catch(() => '')
    throw new Error(`${opts.providerId ? `provider ${opts.providerId} ` : ''}HTTP ${status}: ${bodyText.slice(0, 400)}`)
  }
  throw lastError ?? new Error('fetch failed')
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null
  const secs = Number(value)
  if (Number.isFinite(secs)) return Math.min(30_000, secs * 1000)
  const dateMs = Date.parse(value)
  if (!Number.isNaN(dateMs)) return Math.min(30_000, Math.max(0, dateMs - Date.now()))
  return null
}

/**
 * Token-bucket rate limiter keyed by an arbitrary bucket name (e.g. provider id).
 * A very light local guard against exceeding provider QPS during agent bursts.
 */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; last: number }>()

  constructor(private ratePerSec = 20, private burst = 40) {}

  /** Returns after a slot is available; never rejects, so it is safe in agent loops. */
  async acquire(key: string): Promise<void> {
    const now = Date.now()
    let b = this.buckets.get(key)
    if (!b) {
      b = { tokens: this.burst, last: now }
      this.buckets.set(key, b)
    }
    const elapsed = (now - b.last) / 1000
    b.tokens = Math.min(this.burst, b.tokens + elapsed * this.ratePerSec)
    b.last = now
    if (b.tokens >= 1) {
      b.tokens -= 1
      return
    }
    const waitMs = Math.min(2000, ((1 - b.tokens) / this.ratePerSec) * 1000)
    await sleep(waitMs)
    return this.acquire(key)
  }
}