import fs from 'node:fs'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import Database from 'better-sqlite3'
import path from 'node:path'
import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { bodyLimit } from 'hono/body-limit'
import { serveStatic } from '@hono/node-server/serve-static'
import { z } from 'zod'
import { config, ROOT, VERSION, nowIso, shortId, envNum } from './config'
import { softError } from './log'
import { json } from './db'
import { rt, auth, profileOf, sessionDto, readJson, trackRequest } from './http'
import { registerSessions } from './routes/sessions'
import { registerKnowledge } from './routes/knowledge'
import { registerProviders } from './routes/providers'
import { registerProvenance } from './routes/provenance'
import { registerMemory } from './routes/memory'
import { registerRuns } from './routes/runs'
import { registerA2A } from './routes/a2a'
import { AGENTS } from './kernel/agents'
import { listSkills } from './kernel/skills'
import { coreBlocks, heatmap } from './capabilities/memory'
import { codePoolStatus, codeQuotaSnapshot } from './capabilities/code'
import { analyzeJd } from './capabilities/jd'
import { deepseekFetch, deepseekSearch } from './capabilities/web'
import { LocalOnnxEmbedder } from './capabilities/local-embed'
import { embeddingIdentity, indexEmbeddingDims, indexIsStale, indexedEmbeddingFingerprint, localEmbeddingFallbacks, localEmbeddingInfo } from './capabilities/kb'
import { exportProfile, importProfile } from './capabilities/backup'
import { asrBench, characterErrorRate } from './capabilities/asr-bench'
import { transcribeDeepSeek } from './capabilities/asr'
import { synthesizeSpeech } from './capabilities/tts'
import { languageAvailability } from './capabilities/code-multi'
import { embed } from './capabilities/kb'
import { handleMcp } from './mcp'

const app = new Hono()

// Vite dev server ports plus whatever port this host actually serves the built UI on.
// Module scripts are fetched in CORS mode and therefore carry an `Origin` header: if the
// host's own origin is missing here the browser gets 403 for every asset and renders a blank
// page — which is what happened as soon as IFG_PORT was anything other than 8787.
const DEV_ORIGINS = ['http://127.0.0.1:5178', 'http://localhost:5178', 'http://127.0.0.1:5179', 'http://localhost:5179']
const selfOrigins = () =>
  new Set([...DEV_ORIGINS, `http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`, `http://${config.host}:${config.port}`])
const allowedOrigins = new Set([...selfOrigins(), 'http://127.0.0.1:8787', 'http://localhost:8787'])

/**
 * Request correlation. Every response carries `x-request-id` (the client may pass one in), and
 * logs include it, so a user can quote a single id and you can find the matching server lines.
 * Set `IFG_LOG_REQUESTS=1` to log one line per request.
 */
const logRequests = process.env.IFG_LOG_REQUESTS === '1'

app.use('*', async (c, next) => {
  const incoming = c.req.header('x-request-id')
  const requestId = incoming && /^[A-Za-z0-9_-]{6,64}$/.test(incoming) ? incoming : shortId('req')
  ;(c as any).set('requestId', requestId)
  c.header('x-request-id', requestId)
  const done = trackRequest()
  const started = Date.now()
  try {
    await next()
  } finally {
    done()
    if (logRequests) {
      const status = c.res?.status ?? 0
      const line = `${requestId} ${c.req.method} ${c.req.path} ${status} ${Date.now() - started}ms`
      if (status >= 500) console.error(`[req] ${line}`)
      else console.log(`[req] ${line}`)
    }
  }
})

// JSON payloads here are large (the lineage graph is ~2 MB); gzip cuts them by an order of
// magnitude. Only applied when the client advertises support.
app.use('*', compress())

// A single request may not buffer an unbounded body: multipart uploads are read into
// memory, so a 2 GB file would take the whole host down. bodyLimit also counts streamed
// (chunked) bodies, which carry no Content-Length to check.
const MAX_BODY_BYTES = Math.max(1, envNum('IFG_MAX_BODY_MB', 32)) * 1024 * 1024
const RESTORE_MAX_BYTES = 512 * 1024 * 1024

const limitBody = (maxSize: number, hint: string) =>
  bodyLimit({
    maxSize,
    onError: (c) =>
      c.json(
        {
          code: 'body_too_large',
          message: `request body exceeds ${maxSize / 1024 / 1024} MB${hint}`,
          retryable: false,
        },
        413,
      ),
  })
const defaultBodyLimit = limitBody(MAX_BODY_BYTES, ' (set IFG_MAX_BODY_MB to raise it)')
// The restore route promises 512 MB; the global 32 MB cap used to reject such uploads before
// the route's own check ever ran. Its own tier keeps the cap enforced while streaming.
const restoreBodyLimit = limitBody(RESTORE_MAX_BYTES, '')
const RESTORE_PATH = /^\/api\/v1\/profiles\/[^/]+\/restore$/

app.use('*', (c, next) =>
  c.req.method === 'POST' && RESTORE_PATH.test(c.req.path)
    ? restoreBodyLimit(c, next)
    : defaultBodyLimit(c, next),
)

app.use('*', async (c, next) => {
  const host = (c.req.header('host') ?? '').split(':')[0]
  if (!['127.0.0.1', 'localhost'].includes(host)) {
    return c.json({ code: 'forbidden_host', message: 'Only local host is allowed', retryable: false }, 403)
  }
  const origin = c.req.header('origin')
  if (origin) {
    if (!allowedOrigins.has(origin) && !selfOrigins().has(origin)) {
      return c.json({ code: 'forbidden_origin', message: 'Origin not allowed', retryable: false }, 403)
    }
    c.header('access-control-allow-origin', origin)
    c.header('access-control-allow-credentials', 'true')
    c.header('access-control-allow-headers', 'content-type,x-ifg-profile,x-ifg-token,x-ifg-profile-token,authorization,last-event-id')
    c.header('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
  }
  if (c.req.method === 'OPTIONS') return c.body(null, 204)
  if (config.requireToken && (c.req.path.startsWith('/api/') || c.req.path === '/mcp') && c.req.path !== '/api/v1/health') {
    const expected = process.env.IFG_TOKEN ?? ''
    const got = Buffer.from(c.req.header('x-ifg-token') ?? '')
    const want = Buffer.from(expected)
    // Fail closed when IFG_REQUIRE_TOKEN=1 but IFG_TOKEN is unset: `undefined !== undefined`
    // used to let header-less requests straight through.
    if (!expected || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return c.json({ code: 'unauthorized', message: 'Missing or invalid token', retryable: false }, 401)
    }
  }

  const bearer = c.req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  const profileToken = c.req.header('x-ifg-profile-token') ?? bearer
  const verified = profileToken ? auth.verify(profileToken) : null
  const isUnlockRoute = /^\/api\/v1\/profiles\/[^/]+\/unlock$/.test(c.req.path)
  if (profileToken && !verified && !isUnlockRoute) {
    return c.json({ code: 'invalid_profile_token', message: 'Invalid, revoked or expired Profile token', retryable: true }, 401)
  }
  if (verified) {
    ;(c as any).set('ifgProfile', verified.sub)
    ;(c as any).set('ifgProfilePayload', verified)
  }
  const publicProfileRoute =
    c.req.path === '/api/v1/health' ||
    c.req.path === '/api/v1/profiles' ||
    c.req.path === '/api/v1/onboarding' ||
    // With no Profiles on the machine there is nobody to authenticate as; restoring a bundle
    // is the only way back, so that one call has to be reachable before the first unlock.
    (rt.system.profiles().length === 0 && /^\/api\/v1\/profiles\/[^/]+\/restore$/.test(c.req.path)) ||
    /^\/api\/v1\/profiles\/[^/]+\/unlock$/.test(c.req.path)
  if (config.requireProfileToken && !verified && (c.req.path.startsWith('/api/') || c.req.path === '/mcp') && !publicProfileRoute) {
    return c.json({ code: 'profile_token_required', message: 'Unlock a Profile first', retryable: false, requestId: String((c as any).get?.('requestId') ?? '') }, 401)
  }
  c.header('x-content-type-options', 'nosniff')
  c.header('referrer-policy', 'no-referrer')
  c.header('cache-control', 'no-store')
  await next()
})

function codeOf(err: any, timedOut: boolean): string {
  if (typeof err?.code === 'string') return err.code
  if (timedOut) return 'provider_timeout'
  return 'request_error'
}

app.onError((err, c) => {
  const raw = String((err as any)?.message ?? err)
  // Provider timeouts surface as undici errors ("The operation was aborted due to timeout",
  // code 23). A raw 500 with a socket code tells the user nothing; say it is a timeout and
  // mark it retryable so the client can offer a retry instead of a dead end.
  const timedOut = /aborted due to timeout|UND_ERR_HEADERS_TIMEOUT|provider timeout/i.test(raw)
  const status = (err as any)?.status ?? (timedOut ? 504 : 500)
  // A rejected request (400/401/403/404/409/402) is normal traffic, not a crash: logging the
  // full stack for it buried real failures and made the log look alarming.
  const rid = String((c as any).get?.('requestId') ?? '')
  if (status >= 500) console.error(`[api] ${rid} ${status}`, err)
  else console.warn(`[api] ${rid} ${status} ${codeOf(err, timedOut)}: ${raw.slice(0, 160)}`)
  const code =
    (err as any)?.code && typeof (err as any).code === 'string'
      ? (err as any).code
      : timedOut
        ? 'provider_timeout'
        : status === 403
          ? 'forbidden'
          : status === 402
            ? 'budget_exceeded'
            : status >= 500
              ? 'internal'
              : 'bad_request'
  // Internal failures keep their detail in the host log (correlated by requestId); the
  // response must not leak SQL, filesystem paths or provider internals to the client.
  const message = timedOut
    ? `模型响应超时，请稍后重试（${raw.slice(0, 120)}）`
    : status >= 500
      ? '服务器内部错误，详情见 Host 日志。'
      : raw
  const requestId = String((c as any).get('requestId') ?? '')
  return c.json({ code, message, retryable: timedOut || status >= 500, ...(requestId ? { requestId } : {}) }, status)
})

/* ---------------- health / profiles ---------------- */

app.all('/mcp', (c) => handleMcp(c, rt))

app.get('/api/v1/health', (c) => {
  // Health must answer even on a brand-new install (no Profiles yet): it is how the UI
  // decides whether the host is up, before anyone has created an admin.
  const profileCount = rt.system.profiles().length
  return c.json({
    ok: true,
    at: nowIso(),
    dataDir: config.dataDir,
    host: config.host,
    port: config.port,
    version: VERSION,
    profiles: profileCount,
    onboardingDone: rt.system.settings().onboardingDone === 'true',
    // What the KB actually uses: onnx (<model file>), a command, or the hashed fallback.
    // Short label only: the full model path is long enough to break the gate layout.
    embedding: (() => {
      const id = embeddingIdentity()
      const dims = id.dims || 0
      return `${id.kind}${dims ? ` · ${dims}d` : ''}`
    })(),
    agents: Object.values(AGENTS).map((a) => ({ id: a.id, name: a.name, tier: a.tier, tools: a.tools, interactive: a.interactive })),
    // Enough for the UI to describe each skill truthfully: name, description, tools, where it
    // lives and which locales it ships. The settings page used to show a hardcoded demo list.
    skills: listSkills().map((s) => ({ name: s.name, description: s.description, tools: s.tools, dir: s.dir, locales: s.locales, rubric: s.rubric ?? null })),
    providers: rt.system.providers().map((x) => ({ id: x.id, name: x.name, protocol: x.protocol, enabled: Boolean(x.enabled), hasKey: Boolean(rt.system.providerKey(x.id)) })),
    mock: config.mock,
    languages: languageAvailability(),
    mcp: {
      endpoint: '/mcp',
      protocol: '2024-11-05',
      tools: ['start_interview', 'submit_answer', 'get_report', 'get_transcript', 'search_kb', 'list_sessions'],
    },
  })
})


app.get('/api/v1/system/storage', (c) => {
  adminProfile(c)
  const size = (f: string) => {
    try {
      return fs.statSync(f).size
    } catch {
      return 0
    }
  }
  const dirSize = (dir: string) => {
    let total = 0
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name)
        total += ent.isDirectory() ? dirSize(full) : size(full)
      }
    } catch (err) {
      // A directory that cannot be read makes the size wrong, which is worth knowing.
      softError('system.storage.dirSize', err)
    }
    return total
  }
  const profiles = rt.system.profiles().map((p) => {
    const dir = path.join(config.dataDir, 'profiles', p.id)
    return { id: p.id, name: p.name, app: size(path.join(dir, 'app.db')), lineage: size(path.join(dir, 'lineage.db')), total: dirSize(dir) }
  })
  return c.json({
    dataDir: config.dataDir,
    host: { port: config.port, url: `http://127.0.0.1:${config.port}` },
    version: VERSION,
    node: process.version,
    system: size(path.join(config.dataDir, 'system.db')),
    shared: size(path.join(config.dataDir, 'shared.db')),
    models: dirSize(path.join(config.dataDir, 'models')),
    exports: dirSize(path.join(config.dataDir, 'exports')),
    profiles,
    total: dirSize(config.dataDir),
  })
})

let adminEmbedder: { dir: string; embedder: any } | null = null

function embedderForDir(dir: string) {
  if (adminEmbedder?.dir === dir) return adminEmbedder.embedder
  const embedder = new LocalOnnxEmbedder(dir)
  adminEmbedder = { dir, embedder }
  return embedder
}

app.get('/api/v1/embed/info', (c) => {
  const p = profileOf(c)
  const dir = rt.system.settings().embeddingModelDir ?? ''
  return c.json({
    configured: Boolean(dir),
    dir: dir || null,
    active: Boolean(localEmbeddingInfo()),
    info: dir ? embedderForDir(dir).info() : localEmbeddingInfo(),
    commandFallback: Boolean(process.env.IFG_EMBED_CMD),
    identity: embeddingIdentity(),
    indexedDims: indexEmbeddingDims(p.store),
    fallbacks: localEmbeddingFallbacks(),
    mismatch: indexIsStale(p.store),
    indexed: indexedEmbeddingFingerprint(p.store),
  })
})

app.post('/api/v1/embed', async (c) => {
  const _p = profileOf(c)
  const input = await readJson(c, z.object({ texts: z.array(z.string().min(1)).min(1).max(32), dir: z.string().optional() }))
  // Loading an ONNX model from an arbitrary directory is an admin operation: a member must
  // not be able to probe the filesystem or load files outside the configured model dir.
  if (input.dir && input.dir !== rt.system.settings().embeddingModelDir) adminProfile(c)
  const dir = input.dir ?? rt.system.settings().embeddingModelDir
  if (!dir) return c.json({ code: 'bad_request', message: 'no embedding model directory configured', retryable: false }, 400)
  try {
    const vectors = await embedderForDir(dir).embed(input.texts)
    return c.json({ ok: true, dims: vectors[0]?.length ?? 0, vectors: vectors.map((v: Float32Array) => Array.from(v)) })
  } catch (err: any) {
    return c.json({ code: 'embed_failed', message: String(err?.message ?? err).slice(0, 240), retryable: true }, 503)
  }
})

app.post('/api/v1/asr/cer', async (c) => {
  const input = await readJson(c, z.object({ reference: z.string(), hypothesis: z.string() }))
  return c.json({ cer: characterErrorRate(input.reference, input.hypothesis) })
})

app.get('/api/v1/admin/runtime/info', async (c) => {
  adminProfile(c)
  const settings = rt.system.settings()
  const cmdPath = (cmd?: string) => {
    const first = String(cmd ?? '').trim().split(/\s+/)[0]
    if (!first) return null
    if (first.startsWith('/')) return fs.existsSync(first) ? first : null
    const found = String(process.env.PATH ?? '').split(':').map((dir) => path.join(dir, first)).find((p) => fs.existsSync(p))
    return found ?? null
  }
  const embedDir = settings.embeddingModelDir ?? ''
  const modelFile = embedDir ? ['model.onnx', 'model_quantized.onnx', 'model_int8.onnx'].map((n) => path.join(embedDir, n)).find((f) => fs.existsSync(f)) ?? null : null
  let ortVersion: string | null = null
  try {
    const ort = await import('onnxruntime-node')
    ortVersion = ort.env?.versions?.ort ?? 'installed'
  } catch {
    ortVersion = null
  }
  let pyodideVersion: string | null = null
  try {
    const mod = await import('pyodide')
    pyodideVersion = (mod as any).version ?? 'installed'
  } catch {
    pyodideVersion = null
  }
  const ttsAvailable = fs.existsSync('/usr/bin/say') || Boolean(settings.ttsCommand)
  return c.json({
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    asr: { engine: 'deepseek', configured: Boolean(rt.system.providerKey('deepseek')), model: 'deepseek-asr' },
    tts: { available: ttsAvailable, voice: settings.ttsVoice ?? '', rate: Number(settings.ttsRate ?? 180) },
    embedding: { modelDir: embedDir || null, modelFile, command: settings.embedCommand ?? '', executable: cmdPath(settings.embedCommand), onnxruntime: ortVersion, dims: localEmbeddingInfo()?.dimensions ?? null },
    rerank: { command: settings.rerankCommand ?? '', executable: cmdPath(settings.rerankCommand), enabled: process.env.IFG_RERANK === '1' },
    ocr: {
      engine: rt.system.providerKey('deepseek') ? 'deepseek' : settings.ocrCommand ? 'command' : 'none',
      configured: Boolean(rt.system.providerKey('deepseek') || settings.ocrCommand),
      command: settings.ocrCommand ?? '',
      executable: cmdPath(settings.ocrCommand),
    },
    python: { pyodide: pyodideVersion, quota: codeQuotaSnapshot('__runtime__'), pool: codePoolStatus() },
    providers: rt.system.providers().map((p: any) => ({ id: p.id, protocol: p.protocol, enabled: Boolean(p.enabled), hasKey: Boolean(rt.system.providerKey(p.id)) })),
  })
})

app.post('/api/v1/admin/runtime/probe', async (c) => {
  adminProfile(c)
  const input = await readJson(c, z.object({ kind: z.enum(['asr', 'embed', 'tts', 'search', 'fetch']) }))
  const started = Date.now()
  try {
    if (input.kind === 'asr') {
      const key = rt.system.providerKey('deepseek')
      if (!key) return c.json({ ok: false, kind: 'asr', latencyMs: 0, detail: '未配置 DeepSeek Key' })
      const provider = rt.system.getProvider('deepseek')!
      const out = await transcribeDeepSeek({ baseUrl: provider.base_url ?? 'https://api.deepseek.com/v1', apiKey: key }, { buffer: Buffer.from('probe-audio'), filename: 'probe.wav' })
      return c.json({ ok: true, kind: input.kind, latencyMs: Date.now() - started, detail: `${out.engine} · ${out.text.slice(0, 80)}` })
    }
    if (input.kind === 'search' || input.kind === 'fetch') {
      const key = rt.system.providerKey('deepseek')
      if (!key) return c.json({ ok: false, kind: input.kind, latencyMs: 0, detail: '未配置 DeepSeek Key（搜索与抓取共用对话 Key）' })
      const provider = rt.system.getProvider('deepseek')
      const creds = { apiKey: key, baseUrl: provider?.base_url ?? undefined }
      if (input.kind === 'search') {
        const hits = await deepseekSearch('DeepSeek V4 模型', 3, creds)
        return c.json({ ok: true, kind: 'search', latencyMs: Date.now() - started, detail: `${hits.length} 条 · ${hits[0]?.title ?? '无结果'}` })
      }
      const page = await deepseekFetch('https://example.com', creds)
      return c.json({ ok: true, kind: 'fetch', latencyMs: Date.now() - started, detail: `${page.title || '无标题'} · ${page.content.length} 字` })
    }
    if (input.kind === 'embed') {
      const vec = embed('InterviewForge runtime probe')
      return c.json({ ok: true, kind: input.kind, latencyMs: Date.now() - started, detail: `dims ${vec.length}` })
    }
    const settings = rt.system.settings()
    const speech = synthesizeSpeech('测试', { voice: settings.ttsVoice, rate: settings.ttsRate ? Number(settings.ttsRate) : undefined })
    return c.json({ ok: true, kind: input.kind, latencyMs: Date.now() - started, detail: `${speech.engine} · ${speech.buffer.length} bytes` })
  } catch (err: any) {
    return c.json({ ok: false, kind: input.kind, latencyMs: Date.now() - started, detail: String(err?.message ?? err).slice(0, 240) })
  }
})



/* ---------------- System settings + ASR benchmark ---------------- */

app.get('/api/v1/admin/settings', (c) => {
  adminProfile(c)
  const s = rt.system.settings()
  return c.json({
    settings: {
      allowMemberCreate: s.allowMemberCreate ?? 'false',
      costBudgetUsd: s.costBudgetUsd ?? '5',
      sessionBudgetUsd: s.sessionBudgetUsd ?? '2',
      embedCommand: s.embedCommand ?? '',
      ttsVoice: s.ttsVoice ?? '',
      ttsRate: s.ttsRate ?? '180',
      rerankCommand: s.rerankCommand ?? '',
      modelSource: s.modelSource ?? 'official',
      ocrCommand: s.ocrCommand ?? '',
    },
  })
})

app.put('/api/v1/admin/settings', async (c) => {
  adminProfile(c)
  const input = await readJson(
    c,
    z.object({
      allowMemberCreate: z.union([z.boolean(), z.string()]).optional(),
      costBudgetUsd: z.union([z.number(), z.string()]).optional(),
      sessionBudgetUsd: z.union([z.number(), z.string()]).optional(),
      embedCommand: z.string().max(400).optional(),
      ttsVoice: z.string().max(80).optional(),
      ttsRate: z.union([z.number(), z.string()]).optional(),
      rerankCommand: z.string().max(400).optional(),
      modelSource: z.enum(['official', 'mirror']).optional(),
      ocrCommand: z.string().max(400).optional(),
    }),
  )
  const saved: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue
    saved[key] = String(value)
    rt.system.setSetting(key, String(value))
  }
  rt.system.audit('admin', 'settings.update', 'system', Object.keys(saved).join(','))
  return c.json({ ok: true, settings: saved })
})

/**
 * Run the ASR engine over a directory of audio files with sibling `.txt` references.
 *
 * The VoiceTab button used to call this and get a 404 — the capability existed (the CLI uses
 * it) but no route was ever registered, which is the same "button without endpoint" class the
 * audit kept finding, one layer earlier (client method without route). Admin-only: reading
 * an arbitrary directory is the machine owner's call.
 */
app.get('/api/v1/asr/bench', async (c) => {
  adminProfile(c)
  const dir = c.req.query('dir') ?? ''
  if (!dir.trim()) return c.json({ code: 'bad_request', message: 'dir is required', retryable: false }, 400)
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return c.json({ code: 'bad_request', message: `目录不存在：${dir}`, retryable: false }, 400)
  }
  const audioExt = /\.(wav|mp3|m4a|webm|ogg|flac|aiff)$/i
  if (!fs.readdirSync(dir).some((f) => audioExt.test(f))) {
    return c.json({ code: 'bad_request', message: '该目录没有音频文件（wav/mp3/m4a/webm/ogg/flac/aiff）', retryable: false }, 400)
  }
  const key = rt.system.providerKey('deepseek')
  if (!key) return c.json({ code: 'bad_request', message: '未配置 DeepSeek Key，无法评测', retryable: false }, 400)
  const provider = rt.system.getProvider('deepseek')!
  const out = await asrBench(dir, (buffer, filename) =>
    transcribeDeepSeek({ baseUrl: provider.base_url ?? 'https://api.deepseek.com/v1', apiKey: key }, { buffer, filename }),
  )
  return c.json({ ok: true, dir, ...out })
})

app.get('/api/v1/asr/bench/last', (c) => {
  const p = profileOf(c)
  const row = p.store.db.prepare("SELECT value FROM settings WHERE key = 'asr.bench.last'").get() as any
  return c.json({ result: row?.value ? json<any>(row.value, null) : null })
})

app.put('/api/v1/asr/bench/last', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ result: z.record(z.string(), z.any()) }))
  p.store.db
    .prepare("INSERT INTO settings(key,value) VALUES ('asr.bench.last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify(input.result))
  return c.json({ ok: true })
})

/* ---------------- Profile administration ---------------- */

app.post('/api/v1/profiles', async (c) => {
  adminProfile(c)
  const input = await readJson(
    c,
    z.object({
      name: z.string().min(1).max(40),
      title: z.string().max(120).optional(),
      role: z.enum(['admin', 'member']).optional(),
      pin: z.string().regex(/^\d{4,8}$/).optional(),
    }),
  )
  const profile = rt.system.createProfile({ name: input.name.trim(), title: (input.title ?? '').trim(), role: input.role ?? 'member', pin: input.pin })
  // Create its isolated databases right away so the row is never a half-profile.
  rt.get(profile!.id)
  return c.json({ ok: true, profile: { id: profile!.id, name: profile!.name, role: profile!.role, title: profile!.title } })
})

app.patch('/api/v1/profiles/:id', async (c) => {
  adminProfile(c)
  const input = await readJson(c, z.object({ name: z.string().min(1).max(40).optional(), title: z.string().max(120).optional(), role: z.enum(['admin', 'member']).optional() }))
  const updated = rt.system.updateProfile(c.req.param('id'), { name: input.name?.trim(), title: input.title?.trim(), role: input.role })
  return c.json({ ok: true, profile: { id: updated!.id, name: updated!.name, role: updated!.role, title: updated!.title } })
})

app.delete('/api/v1/profiles/:id', async (c) => {
  const p = profileOf(c)
  const id = c.req.param('id')
  const isSelf = id === p.store.profileId
  if (!isSelf) adminProfile(c)
  if (isSelf) {
    // Self-delete comes from 设置 → 删除本 Profile and must re-enter the PIN. It is the one
    // path that may remove the last admin (the app then returns to first-run).
    const body = await c.req.json().catch(() => ({}))
    const pin = String((body as any)?.pin ?? '')
    if (!pin) return c.json({ code: 'pin_required', message: '删除前需要再次输入 PIN', retryable: false }, 400)
    if (!rt.system.verifyPin(id, pin)) return c.json({ code: 'invalid_pin', message: 'PIN 不正确', retryable: false }, 401)
  }
  rt.system.deleteProfile(id, { allowLastAdmin: isSelf })
  // No Profiles left means the next launch is a first run again — the flag must not survive
  // its own data, or the gate shows an empty picker instead of 首次设置.
  if (rt.system.profiles().length === 0) {
    rt.system.setSetting('onboardingDone', 'false')
    try {
      fs.rmSync(path.join(config.dataDir, 'host.json'), { force: true })
    } catch (err) {
      softError('api.clearHostFile', err)
    }
  }
  // Remove the data directory as well: a deleted Profile must not leave DB files behind.
  rt.closeProfile(id)
  fs.rmSync(path.join(config.dataDir, 'profiles', id), { recursive: true, force: true })
  return c.json({ ok: true })
})

app.get('/api/v1/profiles/:id/export', async (c) => {
  adminProfile(c)
  const id = c.req.param('id')
  const target = path.join(config.dataDir, 'exports', `InterviewForge_${id}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.tar.gz`)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const out = exportProfile(rt.system, id, target)
  // Stream the bundle: a multi-hundred-MB Profile must not be buffered whole in memory.
  return new Response(Readable.toWeb(fs.createReadStream(out.file)) as any, {
    headers: {
      'content-type': 'application/gzip',
      'content-length': String(out.bytes),
      'content-disposition': `attachment; filename="${path.basename(out.file)}"`,
    },
  })
})

app.post('/api/v1/profiles/:id/restore', async (c) => {
  // On a machine with no Profiles at all (fresh install, or after deleting the last one)
  // there is nobody to authenticate as — restoring a bundle is how you get your data back.
  const bootstrap = rt.system.profiles().length === 0
  if (!bootstrap) adminProfile(c)
  const id = c.req.param('id')
  const body = await c.req.parseBody()
  const file = body.file instanceof File ? body.file : null
  if (!file) return c.json({ code: 'missing_file', message: '请上传 .tar.gz 备份包', retryable: false }, 400)
  if (file.size > 512 * 1024 * 1024) return c.json({ code: 'file_too_large', message: '备份包超过 512 MB', retryable: false }, 413)
  const tmp = path.join(config.dataDir, 'exports', `restore-${Date.now()}.tar.gz`)
  fs.mkdirSync(path.dirname(tmp), { recursive: true })
  fs.writeFileSync(tmp, Buffer.from(await file.arrayBuffer()))
  try {
    // Close the live connections *before* the files are replaced: an open connection would
    // checkpoint its WAL into the newly copied database afterwards and corrupt it.
    rt.closeProfile(id)
    const out = importProfile(rt.system, tmp, { force: true, expectId: bootstrap ? undefined : id, keepCredentials: !bootstrap })
    // A restored bundle is a workspace that has already been set up.
    rt.system.setSetting('onboardingDone', 'true')
    return c.json({ ok: true, profile: out.id, name: out.meta.name })
  } finally {
    fs.rmSync(tmp, { force: true })
  }
})

app.post('/api/v1/profiles/:id/reset-pin', async (c) => {
  adminProfile(c)
  const input = await readJson(c, z.object({ pin: z.string().regex(/^\d{4,8}$/) }))
  rt.system.resetPin(c.req.param('id'), input.pin)
  return c.json({ ok: true })
})

/* Brute-force guard for 4-digit PINs: after a few misses the Profile is temporarily locked.
   In-memory by design: restarting the host needs local shell access, which already bypasses
   the PIN (the SQLite files are readable), so persisting the lockout adds no security. */
const pinFailures = new Map<string, { count: number; until: number }>()
const PIN_FREE_ATTEMPTS = 5

function pinLockedFor(id: string): number {
  const row = pinFailures.get(id)
  if (!row?.until) return 0
  return Math.max(0, row.until - Date.now())
}

function notePinFailure(id: string) {
  const row = pinFailures.get(id) ?? { count: 0, until: 0 }
  row.count += 1
  if (row.count >= PIN_FREE_ATTEMPTS) {
    const extra = Math.min(5 * 60_000, 15_000 * 2 ** (row.count - PIN_FREE_ATTEMPTS))
    row.until = Date.now() + extra
  }
  pinFailures.set(id, row)
}

function clearPinFailures(id: string) {
  pinFailures.delete(id)
}

/**
 * Profile list.
 *
 * The lock screen needs it before any token exists, so it is public — but public callers
 * only get what that screen renders (id / name / avatar). Admin-only details (role, title,
 * last used, whether a PIN is set) require an admin token. This route was referenced by
 * four callers and never implemented, so the admin table and the ACL picker were empty.
 */
app.get('/api/v1/profiles', (c) => {
  const payload = (c as any).get('ifgProfilePayload') as { sub?: string } | undefined
  const caller = payload?.sub ? rt.system.getProfile(payload.sub) : undefined
  const isAdmin = caller?.role === 'admin'
  // Admins get session counts and disk usage. Read them straight from each Profile's
  // database (read-only, one COUNT) instead of loading the full runtime per row.
  const stats = (id: string) => {
    const dir = path.join(config.dataDir, 'profiles', id)
    const file = (name: string) => {
      try {
        return fs.statSync(path.join(dir, name)).size
      } catch {
        return 0
      }
    }
    let sessions = 0
    try {
      const db = new Database(path.join(dir, 'app.db'), { readonly: true, fileMustExist: true })
      try {
        sessions = Number((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as any)?.n ?? 0)
      } finally {
        db.close()
      }
    } catch {
      /* no database yet */
    }
    // Include the WAL: on a freshly created Profile most rows still live there, so counting
    // only the main files reported "0.0 MB" while the directory held hundreds of KB.
    return { sessions, diskBytes: file('app.db') + file('app.db-wal') + file('lineage.db') + file('lineage.db-wal') }
  }
  const rows = rt.system.profiles().map((p) => ({
    id: p.id,
    name: p.name,
    avatar: p.avatar,
    hasPin: Boolean((p as any).pin_hash),
    ...(isAdmin
      ? {
          role: p.role,
          title: p.title,
          lastUsed: (p as any).last_used,
          disabled: Boolean((p as any).disabled),
          ...stats(p.id),
        }
      : {}),
  }))
  return c.json({ profiles: rows, onboardingDone: rt.system.settings().onboardingDone === 'true' })
})

app.post('/api/v1/onboarding', async (c) => {
  if (rt.system.settings().onboardingDone === 'true') {
    return c.json({ code: 'onboarding_done', message: '已初始化完成', retryable: false }, 409)
  }
  const input = await readJson(c, z.object({ name: z.string().min(1).max(40), title: z.string().max(120).optional(), pin: z.string().regex(/^\d{4,8}$/).optional() }))
  let owner: any = rt.system.profiles().find((p: any) => p.role === 'admin')
  if (!owner) {
    // A real first run has no Profiles at all: create the admin the user just described.
    // The PIN stays optional, matching the first-run screen: without one the app opens
    // directly, with one it asks for it on every unlock.
    owner = rt.system.createProfile({ name: input.name.trim(), title: (input.title ?? '').trim(), role: 'admin', pin: input.pin }) as any
  } else {
    rt.system.updateProfile(owner.id, { name: input.name.trim(), title: (input.title ?? '').trim() || owner.title })
    if (input.pin) rt.system.resetPin(owner.id, input.pin)
  }
  const id = owner.id
  rt.system.setSetting('onboardingDone', 'true')
  rt.system.audit('system', 'onboarding.complete', id, input.name.trim())
  const profile = rt.system.getProfile(id)!
  const issued = auth.issue(id, { userAgent: c.req.header('user-agent'), ip: c.req.header('x-forwarded-for') ?? '127.0.0.1' })
  return c.json({ ok: true, profile: { id: profile.id, name: profile.name, role: profile.role, title: profile.title }, token: issued.token, expiresAt: issued.expiresAt })
})

app.post('/api/v1/profiles/:id/unlock', async (c) => {
  const id = c.req.param('id')
  const { pin } = await readJson(c, z.object({ pin: z.string().optional() }))
  const locked = pinLockedFor(id)
  if (locked > 0) {
    return c.json({ code: 'pin_locked', message: `尝试次数过多，请 ${Math.ceil(locked / 1000)} 秒后再试`, retryAfter: Math.ceil(locked / 1000), retryable: true }, 429)
  }
  const profile = rt.system.getProfile(id)
  if (!profile) return c.json({ code: 'not_found', message: 'profile not found', retryable: false }, 404)
  if (profile.pin_hash && !pin) return c.json({ code: 'bad_pin', message: 'PIN required', retryable: true }, 401)
  if (profile.pin_hash && !rt.system.verifyPin(id, pin ?? '')) {
    notePinFailure(id)
    rt.system.audit(id, 'profile.unlock.failed', id, `PIN incorrect (${pinFailures.get(id)?.count ?? 1}/${PIN_FREE_ATTEMPTS})`)
    return c.json({ code: 'bad_pin', message: 'PIN incorrect', retryable: true }, 401)
  }
  clearPinFailures(id)
  rt.system.touchProfile(id)
  const issued = auth.issue(id, { userAgent: c.req.header('user-agent'), ip: c.req.header('x-forwarded-for') ?? '127.0.0.1' })
  rt.system.audit(id, 'profile.unlock', id, 'Signed Profile token issued')
  return c.json({ ok: true, profile: { id: profile.id, name: profile.name, role: profile.role, title: profile.title }, token: issued.token, expiresAt: issued.expiresAt })
})

app.get('/api/v1/auth/me', (c) => {
  const bound = (c as any).get('ifgProfile') as string | undefined
  const payload = (c as any).get('ifgProfilePayload') as { exp?: number; iat?: number; ver?: number; jti?: string } | undefined
  return c.json({
    profileId: bound ?? null,
    authenticated: Boolean(bound),
    required: config.requireProfileToken,
    expiresAt: payload?.exp ? new Date(payload.exp * 1000).toISOString() : null,
    issuedAt: payload?.iat ? new Date(payload.iat * 1000).toISOString() : null,
    tokenVersion: payload?.ver ?? null,
    tokenId: payload?.jti ?? null,
  })
})

app.get('/api/v1/auth/tokens', (c) => {
  const bound = (c as any).get('ifgProfile') as string | undefined
  const payload = (c as any).get('ifgProfilePayload') as { jti?: string } | undefined
  if (!bound) return c.json({ code: 'profile_token_required', message: 'A valid Profile token is required', retryable: false }, 401)
  const limit = Number(c.req.query('limit') ?? 0)
  const offset = Number(c.req.query('offset') ?? 0)
  const tokens = auth.listTokens(bound, { limit, offset }).map((t: any) => ({
    ...t,
    current: t.jti === payload?.jti,
    active: !t.revoked_at && Date.parse(t.expires_at) > Date.now(),
  }))
  return c.json({ tokens, total: auth.countTokens(bound), current: payload?.jti ?? null })
})

app.post('/api/v1/auth/tokens/:jti/revoke', (c) => {
  const bound = (c as any).get('ifgProfile') as string | undefined
  const payload = (c as any).get('ifgProfilePayload') as { jti?: string } | undefined
  if (!bound) return c.json({ code: 'profile_token_required', message: 'A valid Profile token is required', retryable: false }, 401)
  const jti = c.req.param('jti')
  const tokens = auth.revokeDevice(bound, jti)
  rt.system.audit(bound, 'profile.token.revoke_device', jti, jti === payload?.jti ? 'current device' : 'remote device')
  return c.json({ ok: true, currentRevoked: jti === payload?.jti, tokens })
})

app.post('/api/v1/auth/rotate', (c) => {
  const bound = (c as any).get('ifgProfile') as string | undefined
  if (!bound) return c.json({ code: 'profile_token_required', message: 'A valid Profile token is required to rotate', retryable: false }, 401)
  const issued = auth.rotate(bound, { userAgent: c.req.header('user-agent'), ip: c.req.header('x-forwarded-for') ?? '127.0.0.1' })
  rt.system.audit(bound, 'profile.token.rotate', bound, 'Token version incremented; previous tokens invalidated')
  return c.json({ ok: true, token: issued.token, expiresAt: issued.expiresAt, tokenVersion: rt.system.profileVersion(bound) })
})

app.post('/api/v1/auth/revoke', (c) => {
  const bound = (c as any).get('ifgProfile') as string | undefined
  if (!bound) return c.json({ code: 'profile_token_required', message: 'A valid Profile token is required to revoke', retryable: false }, 401)
  const version = auth.revoke(bound)
  rt.system.audit(bound, 'profile.token.revoke', bound, 'Token version incremented; all tokens invalidated')
  return c.json({ ok: true, tokenVersion: version })
})

app.get('/api/v1/bootstrap', (c) => {
  // Bound to the verified token: the header used to let a member read another Profile's
  // sessions, memory blocks and usage.
  const p = profileOf(c)
  const pid = p.store.profileId
  const sessions = p.store.listSessions(10).map((r) => sessionDto(p.store, r))
  const usage = p.store.usageSummary()
  const profile = rt.system.getProfile(pid)
  const hm = heatmap(p.store)
  return c.json({
    profile,
    sessions,
    usage,
    memory: { blocks: coreBlocks(p.store), stats: hm.metrics },
    routes: rt.system.routes(),
    providers: rt.system.providers().map((x) => ({ id: x.id, name: x.name, protocol: x.protocol, capabilities: json(x.capabilities, []), scope: x.scope, enabled: Boolean(x.enabled), hasKey: Boolean(rt.system.providerKey(x.id)) })),
  })
})

/* ---------------- sessions ---------------- */
registerSessions(app)

/* ---------------- runs ---------------- */
registerRuns(app)
registerA2A(app, rt)

/* ---------------- external MCP client ---------------- */

function adminProfile(c: any) {
  const p = profileOf(c)
  const profile = rt.system.getProfile(p.store.profileId)
  if (profile?.role !== 'admin') throw Object.assign(new Error('admin permission required'), { status: 403 })
  return p
}

app.get('/api/v1/mcp/servers', (c) => {
  adminProfile(c)
  return c.json({ servers: rt.mcp.list().map((s: any) => ({ ...s, session: rt.mcp.sessionStatus(s.id) })) })
})

app.post('/api/v1/mcp/servers', async (c) => {
  const p = adminProfile(c)
  const input = await readJson(
    c,
    z.object({
      name: z.string().min(1),
      url: z.string().optional(),
      command: z.string().max(2000).optional(),
      token: z.string().optional(),
      approvalMode: z.enum(['auto', 'confirm']).optional(),
    }),
  )
  const server = rt.mcp.add(input)
  rt.system.audit(p.store.profileId, 'mcp.server.add', server.id, server.url)
  return c.json({ server })
})

app.patch('/api/v1/mcp/servers/:id', async (c) => {
  const p = adminProfile(c)
  const input = await readJson(c, z.object({ approvalMode: z.enum(['auto', 'confirm']) }))
  const server = rt.mcp.setApproval(c.req.param('id'), input.approvalMode)
  if (!server) return c.json({ code: 'not_found', message: 'MCP server not found', retryable: false }, 404)
  rt.system.audit(p.store.profileId, 'mcp.server.approval', server.id, input.approvalMode)
  return c.json({ server })
})

app.get('/api/v1/approvals', (c) => {
  const p = profileOf(c)
  return c.json({ approvals: p.store.listApprovals(c.req.query('sessionId') ?? undefined) })
})

app.post('/api/v1/approvals/:id/approve', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ note: z.string().optional() }))
  const approval = p.store.resolveApproval(c.req.param('id'), 'approved', input.note)
  if (!approval) return c.json({ code: 'not_found', message: 'approval not found', retryable: false }, 404)
  if (approval.session_id) {
    p.store.appendEvent({ sessionId: approval.session_id, audience: 'candidate', type: 'approval.resolved', data: { approvalId: approval.id, status: 'approved', note: input.note ?? null } })
  }
  return c.json({ ok: true, approval })
})

app.post('/api/v1/approvals/:id/reject', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ note: z.string().optional() }))
  const approval = p.store.resolveApproval(c.req.param('id'), 'rejected', input.note)
  if (!approval) return c.json({ code: 'not_found', message: 'approval not found', retryable: false }, 404)
  if (approval.session_id) {
    p.store.appendEvent({ sessionId: approval.session_id, audience: 'candidate', type: 'approval.resolved', data: { approvalId: approval.id, status: 'rejected', note: input.note ?? null } })
  }
  return c.json({ ok: true, approval })
})

app.delete('/api/v1/mcp/servers/:id', (c) => {
  const p = adminProfile(c)
  const ok = rt.mcp.remove(c.req.param('id'))
  if (!ok) return c.json({ code: 'not_found', message: 'MCP server not found', retryable: false }, 404)
  rt.system.audit(p.store.profileId, 'mcp.server.remove', c.req.param('id'), 'removed')
  return c.json({ ok: true })
})

app.put('/api/v1/mcp/servers/:id/tools/:tool', async (c) => {
  adminProfile(c)
  const input = await readJson(c, z.object({ enabled: z.boolean() }))
  const server = rt.mcp.setToolEnabled(c.req.param('id'), c.req.param('tool'), input.enabled)
  rt.system.audit('admin', 'mcp.tool.toggle', `${c.req.param('id')}:${c.req.param('tool')}`, input.enabled ? 'enabled' : 'disabled')
  return c.json({ ok: true, server })
})

app.post('/api/v1/mcp/servers/:id/probe', async (c) => {
  adminProfile(c)
  try {
    const tools = await rt.mcp.probe(c.req.param('id'))
    return c.json({ ok: true, tools })
  } catch (err: any) {
    return c.json({ ok: false, message: String(err?.message ?? err).slice(0, 200) }, 502)
  }
})

app.post('/api/v1/mcp/servers/:id/call', async (c) => {
  const actor = adminProfile(c)
  const input = await readJson(c, z.object({ tool: z.string().min(1), arguments: z.record(z.string(), z.any()).optional() }))
  try {
    const result = await rt.mcp.call(c.req.param('id'), input.tool, input.arguments ?? {})
    rt.system.audit(actor.store.profileId, 'mcp.call', `${c.req.param('id')}:${input.tool}`, result?.isError ? 'error' : 'ok')
    return c.json({ ok: !result?.isError, result })
  } catch (err: any) {
    rt.system.audit(actor.store.profileId, 'mcp.call', `${c.req.param('id')}:${input.tool}`, 'failed')
    return c.json({ ok: false, message: String(err?.message ?? err).slice(0, 200) }, 502)
  }
})

/* ---------------- JD analysis ---------------- */

app.post('/api/v1/jd/analyze', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ jd: z.string().min(10).max(20000), resumeId: z.string().optional() }))
  return c.json({ analysis: analyzeJd(p.store, input.jd, input.resumeId) })
})

/* ---------------- web snapshots ---------------- */

app.get('/api/v1/web/snapshots', (c) => {
  const p = profileOf(c)
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20)))
  const q = c.req.query('q')
  const rows = q
    ? p.store.db.prepare('SELECT id,url,title,fetched_at,LENGTH(text) AS chars FROM web_snapshots WHERE title LIKE ? OR url LIKE ? OR text LIKE ? ORDER BY fetched_at DESC LIMIT ?').all(`%${q}%`, `%${q}%`, `%${q}%`, limit)
    : p.store.db.prepare('SELECT id,url,title,fetched_at,LENGTH(text) AS chars FROM web_snapshots ORDER BY fetched_at DESC LIMIT ?').all(limit)
  return c.json({ snapshots: rows })
})

app.get('/api/v1/web/snapshots/:id', (c) => {
  const p = profileOf(c)
  const row = p.store.db.prepare('SELECT * FROM web_snapshots WHERE id = ?').get(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'snapshot not found', retryable: false }, 404)
  return c.json({ snapshot: row })
})

/* ---------------- knowledge ---------------- */
registerKnowledge(app)

/* ---------------- resume / memory / heatmap ---------------- */
registerMemory(app)

/* ---------------- provenance ---------------- */
registerProvenance(app)

/* ---------------- providers / settings / ports ---------------- */
registerProviders(app)

/* ---------------- static production build ---------------- */

const dist = path.join(ROOT, 'dist')
if (fs.existsSync(dist)) {
  app.use('/*', serveStatic({ root: path.join(ROOT, 'dist') }))
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) return c.notFound()
    return c.html(fs.readFileSync(path.join(dist, 'index.html'), 'utf8'))
  })
}

export { app }
export { auth } from './http'
