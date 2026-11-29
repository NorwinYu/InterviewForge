import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import net from 'node:net'
import type { ProfileStore } from '../store/profile-store'
import type { SourceRef } from '../kernel/types'
import { nowIso } from '../config'

export interface WebSnapshot {
  id: string
  url: string
  title: string
  text: string
  hash: string
  fetchedAt: string
}

function decodeEntities(text: string) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function stripHtml(html: string) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
  summary?: string
  content?: string
  date?: string | null
  authority?: number
}

export interface WebCredentials {
  apiKey: string
  baseUrl?: string
}

/** DeepSeek Search API: POST /v1/tools/search (same Bearer key as chat). */
export async function deepseekSearch(query: string, count: number, creds: WebCredentials): Promise<SearchHit[]> {
  const base = (creds.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/$/, '')
  const res = await fetch(`${base}/tools/search`, {
    method: 'POST',
    headers: { authorization: `Bearer ${creds.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, count: Math.min(50, Math.max(1, count)), need_content: false }),
    signal: AbortSignal.timeout(20_000),
  })
  const raw = await res.text()
  if (!res.ok) throw new Error(`DeepSeek search HTTP ${res.status}: ${raw.slice(0, 180)}`)
  const body = JSON.parse(raw) as { results?: any[] }
  return (body.results ?? []).map((r) => ({
    title: String(r.title ?? ''),
    url: String(r.url ?? ''),
    snippet: String(r.snippet ?? r.summary ?? ''),
    summary: r.summary ? String(r.summary) : undefined,
    content: r.content ? String(r.content) : undefined,
    date: r.date ?? null,
    authority: Number(r.authority ?? 0),
  }))
}

/** DeepSeek Fetch API: POST /v1/tools/fetch, returns Markdown content. */
export async function deepseekFetch(url: string, creds: WebCredentials): Promise<{ title: string; content: string }> {
  const base = (creds.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/$/, '')
  const res = await fetch(`${base}/tools/fetch`, {
    method: 'POST',
    headers: { authorization: `Bearer ${creds.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(30_000),
  })
  const raw = await res.text()
  if (!res.ok) throw new Error(`DeepSeek fetch HTTP ${res.status}: ${raw.slice(0, 180)}`)
  const body = JSON.parse(raw) as { title?: string; content?: string }
  return { title: String(body.title ?? ''), content: String(body.content ?? '') }
}

export async function webSearch(query: string, topK = 5) {
  const endpoint = process.env.IFG_SEARCH_ENDPOINT ?? 'https://www.bing.com/search'
  const url = `${endpoint}?q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`search HTTP ${res.status}`)
  const html = await res.text()
  const hits: { title: string; url: string; snippet: string }[] = []
  for (const block of html.match(/<li class="b_algo"[\s\S]*?<\/li>/gi) ?? []) {
    if (hits.length >= topK) break
    const a = block.match(/<h2><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/i)
    if (!a) continue
    let href = decodeEntities(a[1])
    try {
      const parsed = new URL(href)
      const u = parsed.searchParams.get('u')
      if (u?.startsWith('a1')) href = Buffer.from(u.slice(2), 'base64url').toString('utf8')
    } catch {
      /* keep */
    }
    const snippet = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? ''
    hits.push({ url: href, title: stripHtml(a[2]), snippet: stripHtml(snippet) })
  }
  return hits
}


/** Private, loopback and link-local ranges. Fetching these is server-side request forgery. */
function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 10 || a === 127 || a === 0) return true
    if (a === 169 && b === 254) return true // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
    return false
  }
  const v = ip.toLowerCase()
  if (v === '::1' || v === '::') return true
  if (v.startsWith('fe80') || v.startsWith('fc') || v.startsWith('fd')) return true
  // IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateAddress(mapped[1])
  return false
}

/**
 * Reject URLs that point at the machine itself or the local network.
 *
 * Without this, `POST /kb/import-url` and the `web.fetch` tool would happily read
 * `http://169.254.169.254/` or any unauthenticated service on the LAN and store the
 * response as knowledge-base material. Set IFG_ALLOW_PRIVATE_FETCH=1 to opt out.
 */
export async function assertFetchableUrl(raw: string): Promise<URL> {
  const parsed = new URL(raw)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('web.fetch only supports http(s)')
  if (process.env.IFG_ALLOW_PRIVATE_FETCH === '1') return parsed
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error(`refusing to fetch local host: ${host}`)
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error(`refusing to fetch private address: ${host}`)
    return parsed
  }
  let addresses: string[] = []
  try {
    const records = await dns.lookup(host, { all: true })
    addresses = records.map((r) => r.address)
  } catch {
    // Unresolvable: let fetch() produce the real error rather than masking it.
    return parsed
  }
  const blocked = addresses.find((a) => isPrivateAddress(a))
  if (blocked) throw new Error(`refusing to fetch ${host}: resolves to private address ${blocked}`)
  return parsed
}

/**
 * Follow redirects hop by hop, re-running the SSRF guard on every Location.
 * A plain fetch() follows redirects internally, so a public page could 302 into
 * http://127.0.0.1:8787/ or the LAN after only the initial URL was checked.
 * Residual risk: DNS rebinding between lookup and connect (would need connection-level
 * IP pinning); the Host/Origin allowlist on the API itself limits what such a hop can reach.
 */
async function fetchGuarded(url: URL, init: RequestInit, maxHops = 5): Promise<Response> {
  let current = url
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, { ...init, redirect: 'manual' })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= maxHops) throw new Error('web.fetch: too many redirects')
      await res.body?.cancel()
      current = await assertFetchableUrl(new URL(location, current).toString())
      continue
    }
    return res
  }
}

export async function webFetch(store: ProfileStore, url: string, sessionId?: string, creds?: WebCredentials): Promise<WebSnapshot> {
  const parsed = await assertFetchableUrl(url)
  let raw = ''
  let text = ''
  let title = parsed.hostname
  if (creds) {
    const page = await deepseekFetch(parsed.toString(), creds)
    text = page.content.slice(0, 200_000)
    title = page.title || parsed.hostname
    raw = page.content
  } else {
    const res = await fetchGuarded(parsed, { headers: { 'user-agent': 'Mozilla/5.0 InterviewForge/0.4' }, signal: AbortSignal.timeout(20_000) })
    if (!res.ok) throw new Error(`fetch HTTP ${res.status}`)
    raw = (await res.text()).slice(0, 2_000_000)
    text = stripHtml(raw)
    title = stripHtml(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? parsed.hostname)
  }
  const hash = crypto.createHash('sha256').update(text).digest('hex')
  const id = `W${hash.slice(0, 12)}`
  store.db
    .prepare('INSERT INTO web_snapshots(id,url,title,text,hash,fetched_at,session_id) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET fetched_at=excluded.fetched_at')
    .run(id, parsed.toString(), title, text.slice(0, 200_000), hash, nowIso(), sessionId ?? '')
  store.recordEgress({ sessionId, destination: parsed.hostname, dataClass: 'web', bytes: raw.length })
  return { id, url: parsed.toString(), title, text: text.slice(0, 200_000), hash, fetchedAt: nowIso() }
}

export function getWebSnapshot(store: ProfileStore, id: string) {
  return store.db.prepare('SELECT * FROM web_snapshots WHERE id = ?').get(id) as any
}

export function webRef(snapshot: WebSnapshot): SourceRef {
  return { id: snapshot.id, kind: 'web', label: `网页 · ${snapshot.title}`, detail: snapshot.url }
}
