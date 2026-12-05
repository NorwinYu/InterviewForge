/**
 * Runs routes, extracted from the monolithic api.ts. Behaviour unchanged.
 */
import { adminProfile, profileOf, readJson, rt } from '../http'
import { softError } from '../log'
import { transcribeDeepSeek } from '../capabilities/asr'
import { correctTranscript } from '../capabilities/asr-glossary'
import { sandboxIsolation } from '../capabilities/sandbox'
import { codePoolStatus, codeQuotaSnapshot, resetCodeQuota, runPython } from '../capabilities/code'
import { languageAvailability } from '../capabilities/code-multi'
import { activateLocalEmbedding } from '../capabilities/kb'
import { EMBED_META_FILE, embedMetadataFor } from '../capabilities/embed-metadata'
import { ocrDeepSeek, ocrImage, ocrPagesToText } from '../capabilities/ocr'
import { listRecordings, recordingFile, saveRecording } from '../capabilities/recordings'
import { billingChars, synthesizeDeepSeek, synthesizeSpeech } from '../capabilities/tts'
import { recordVoiceUsage, voicePrices } from '../capabilities/voice-usage'
import { analyzeImage } from '../capabilities/vision'
import { json } from '../db'
import { AGENTS } from '../kernel/agents'
import { modelCatalog } from '../model-catalog'
import { streamSSE } from 'hono/streaming'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { Hono } from 'hono'
import type { SessionState } from '../kernel/types'
import { waitForSessionEvent } from '../events'

export function registerRuns(app: Hono) {
/* ---------------- runs ---------------- */

app.get('/api/v1/runs/:id', (c) => {
  const p = profileOf(c)
  const run = p.store.getRun(c.req.param('id'))
  if (!run) return c.json({ code: 'not_found', message: 'run not found', retryable: false }, 404)
  return c.json({ run, snapshot: p.store.getCheckpoint(run.id), events: p.store.eventsSince(run.session_id, 0, ['candidate', 'debug']).filter((e) => e.runId === run.id) })
})

app.get('/api/v1/runs/:id/events', async (c) => {
  const p = profileOf(c)
  const run = p.store.getRun(c.req.param('id'))
  if (!run) return c.json({ code: 'not_found', message: 'run not found', retryable: false }, 404)
  const from = Number(c.req.header('last-event-id') ?? c.req.query('fromSeq') ?? 0)
  const audience = c.req.query('audience') === 'debug' ? ['candidate', 'debug'] : ['candidate']
  return streamSSE(c, async (stream) => {
    let cursor = from
    let idle = 0
    let closed = false
    while (!stream.aborted && !closed) {
      const events = p.store.eventsSince(run.session_id, cursor, audience as any).filter((e) => e.runId === run.id)
      for (const e of events) {
        cursor = e.seq
        idle = 0
        // A disconnected client leaves the writer pending forever; bound each write.
        const written = await Promise.race([
          stream.writeSSE({ id: String(e.seq), event: e.type, data: JSON.stringify(e) }).then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
        ])
        if (!written) {
          closed = true
          break
        }
      }
      if (closed) break
      const current = p.store.getRun(run.id)
      if (!events.length) idle += 1
      if (current?.status !== 'running' && idle > 4) break
      if (idle > 2400) break
      await waitForSessionEvent(p.store.profileId, run.session_id, 15_000)
    }
  })
})

app.post('/api/v1/runs/:id/cancel', (c) => {
  const p = profileOf(c)
  p.kernel.cancel(c.req.param('id'))
  return c.json({ ok: true })
})

app.post('/api/v1/runs/:id/resume', async (c) => {
  const p = profileOf(c)
  const resolution = await c.req.json().catch(() => ({}))
  try {
    const out = await p.kernel.resume(c.req.param('id'), resolution)
    return c.json({ ok: true, interruptId: out.resolved, sessionId: out.sessionId })
  } catch (err: any) {
    const status = err?.status ?? 400
    return c.json({ code: err?.code ?? 'bad_request', message: String(err?.message ?? err), retryable: false }, status)
  }
})


app.post('/api/v1/runs', async (c) => {
  const p = profileOf(c)
  const input = await readJson(
    c,
    z.object({
      agent: z.string(),
      sessionId: z.string(),
      task: z.record(z.string(), z.any()).optional(),
      taskLabel: z.string().optional(),
    }),
  )
  const row = p.store.getSession(input.sessionId)
  if (!row) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  if (!(input.agent in AGENTS)) return c.json({ code: 'bad_agent', message: `unknown agent ${input.agent}`, retryable: false }, 400)
  const state = json<SessionState>(row.state, {} as SessionState)
  const handle = await p.kernel.start({
    agent: input.agent as any,
    sessionId: input.sessionId,
    state,
    input: { task: input.task ?? {}, taskLabel: input.taskLabel ?? 'generic run' },
  })
  handle.done.catch(() => {})
  return c.json({ runId: handle.runId, sessionId: input.sessionId })
})

app.post('/api/v1/asr/transcribe', async (c) => {
  const p = profileOf(c)
  const ct = c.req.header('content-type') ?? ''
  let sessionId: string | undefined
  let text: string | undefined
  let durationSec = 0
  let questionId: string | undefined
  let audio: File | null = null
  if (ct.includes('multipart/form-data')) {
    const body = await c.req.parseBody()
    sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    text = typeof body.text === 'string' ? body.text : undefined
    durationSec = Number(body.durationSec ?? 0)
    questionId = typeof body.questionId === 'string' ? body.questionId : undefined
    audio = body.audio instanceof File ? body.audio : null
    if (audio && audio.size > 12 * 1024 * 1024) {
      return c.json({ code: 'audio_too_large', message: 'audio must be under 12 MB', retryable: false }, 413)
    }
  } else {
    const input = await readJson(c, z.object({ sessionId: z.string().optional(), text: z.string().optional(), durationSec: z.number().optional() }))
    sessionId = input.sessionId
    text = input.text
    durationSec = input.durationSec ?? 0
  }
  const row = sessionId ? p.store.getSession(sessionId) : null
  const state = row ? (json<SessionState>(row.state, {} as SessionState)) : null
  const q = state?.questions?.[state.index]
  const fallback =
    text ??
    (q?.type === 'coding'
      ? '我先澄清边界：capacity 为 0 时 put 直接返回，ttl 小于等于 0 按不过期处理。get 时比较过期时间，容量满就淘汰最旧节点。'
      : '我会先给结论，再解释失败路径与对账。旧库写成功、新库写失败时保留本地消息表里的任务，补偿失败进入死信并告警；定时对账扫描漂移并修复，人工兜底。')

  let transcript = fallback
  let engine = 'mock-asr'
  let recordingId: string | null = null
  const audioBuffer = audio && audio.size > 0 ? Buffer.from(await audio.arrayBuffer()) : null
  if (audioBuffer) {
    recordVoiceUsage(p.store, { kind: 'asr', seconds: durationSec, engine: 'deepseek-asr', sessionId: row?.id })
  }
  if (audioBuffer && row && state?.config?.services?.record) {
    try {
      recordingId = saveRecording(p.store, row.id, audioBuffer, audio!.type || 'audio/webm', questionId).id
    } catch (err) {
      // Best-effort: the answer is already scored, a missing recording must not fail the request.
      softError('runs.saveRecording', err)
    }
  }
  if (audioBuffer) {
    const key = rt.system.providerKeyFor('deepseek', p.store.profileId)
    if (!key) {
      return c.json({ code: 'asr_not_configured', message: '请在「服务与密钥」配置 DeepSeek Key（语音识别与对话共用）', retryable: false }, 400)
    }
    try {
      const provider = rt.system.getProvider('deepseek')!
      const out = await transcribeDeepSeek({ baseUrl: provider.base_url ?? 'https://api.deepseek.com/v1', apiKey: key }, { buffer: audioBuffer, filename: audio?.name ?? 'answer.wav' })
      transcript = out.text
      engine = out.engine
      p.store.recordEgress({ sessionId, destination: 'api.deepseek.com', dataClass: 'audio', bytes: audioBuffer.length })
    } catch (err: any) {
      return c.json({ code: 'asr_failed', message: String(err?.message ?? err).slice(0, 300), retryable: true }, 502)
    }
  }

  const correction = correctTranscript(p.store, transcript)
  transcript = correction.text

  p.store.appendEvent({
    sessionId: sessionId ?? '',
    audience: 'debug',
    type: 'asr.transcribe',
    data: { engine, durationSec, chars: transcript.length, uploadedBytes: audio?.size ?? 0 },
  })
  return c.json({ text: transcript, engine, locale: process.env.IFG_ASR_LANGUAGE ?? 'zh-CN', editable: true, durationSec, recordingId, corrections: correction.applied })
})

app.get('/api/v1/sessions/:id/recordings', (c) => {
  const p = profileOf(c)
  if (!p.store.getSession(c.req.param('id'))) return c.json({ code: 'not_found', message: 'session not found', retryable: false }, 404)
  return c.json({ recordings: listRecordings(p.store, c.req.param('id')) })
})

app.get('/api/v1/recordings/:id/audio', (c) => {
  const p = profileOf(c)
  const out = recordingFile(p.store, c.req.param('id'))
  if (!out) return c.json({ code: 'not_found', message: 'recording not found', retryable: false }, 404)
  c.header('content-type', out.row.mime || 'audio/webm')
  c.header('content-length', String(out.buffer.length))
  return c.body(out.buffer as any)
})

app.post('/api/v1/ocr', async (c) => {
  const p = profileOf(c)
  const ct = c.req.header('content-type') ?? ''
  if (!ct.includes('multipart/form-data')) {
    return c.json({ code: 'bad_request', message: 'expect multipart/form-data', retryable: false }, 400)
  }
  const body = await c.req.parseBody()
  const file = body.file instanceof File ? body.file : null
  if (!file) return c.json({ code: 'bad_request', message: 'file is required', retryable: false }, 400)
  const purpose = body.purpose === 'rich_layout_recognition' ? 'rich_layout_recognition' : 'text_recognition'
  const buffer = Buffer.from(await file.arrayBuffer())
  const key = rt.system.providerKeyFor('deepseek', p.store.profileId)
  try {
    if (key) {
      const provider = rt.system.getProvider('deepseek')
      const out = await ocrDeepSeek(buffer, file.name, { apiKey: key, baseUrl: provider?.base_url ?? undefined, purpose })
      p.store.recordEgress({ destination: 'api.deepseek.com/ocr', dataClass: 'document', bytes: buffer.length })
      return c.json({ ok: true, engine: 'deepseek-ocr', text: ocrPagesToText(out), pageCount: out.pageCount, usage: out.usage, pages: out.pages.map((pg) => ({ index: pg.index, textLength: pg.text.length, finishReason: pg.finishReason })) })
    }
    const local = ocrImage(buffer, file.name)
    p.store.recordEgress({ destination: 'ocr:local', dataClass: 'document', bytes: buffer.length })
    return c.json({ ok: true, engine: local.engine, text: local.text, pageCount: 1 })
  } catch (err: any) {
    return c.json({ code: 'ocr_failed', message: String(err?.message ?? err).slice(0, 300), retryable: true }, 502)
  }
})

app.post('/api/v1/vision/analyze', async (c) => {
  const p = profileOf(c)
  const key = rt.system.providerKeyFor('deepseek', p.store.profileId)
  if (!key) return c.json({ code: 'vision_not_configured', message: '请先配置 DeepSeek Key（图像理解与对话共用）', retryable: false }, 400)
  const ct = c.req.header('content-type') ?? ''
  let buffer: Buffer
  let mime = 'image/png'
  let prompt = ''
  let sessionId: string | undefined
  if (ct.includes('multipart/form-data')) {
    const body = await c.req.parseBody()
    const file = body.image instanceof File ? body.image : null
    if (!file) return c.json({ code: 'bad_request', message: 'image is required', retryable: false }, 400)
    if (file.size > 8 * 1024 * 1024) return c.json({ code: 'image_too_large', message: '图片需小于 8 MB', retryable: false }, 413)
    buffer = Buffer.from(await file.arrayBuffer())
    mime = file.type || 'image/png'
    prompt = typeof body.prompt === 'string' ? body.prompt : ''
    sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
  } else {
    const input = await readJson(c, z.object({ image: z.string().min(16), prompt: z.string().optional(), sessionId: z.string().optional() }))
    const m = /^data:([^;]+);base64,(.+)$/.exec(input.image)
    if (!m) return c.json({ code: 'bad_request', message: 'image must be a data URL', retryable: false }, 400)
    mime = m[1]
    buffer = Buffer.from(m[2], 'base64')
    prompt = input.prompt ?? ''
    sessionId = input.sessionId
  }
  try {
    const provider = rt.system.getProvider('deepseek')
    const out = await analyzeImage(
      { buffer, mime, prompt },
      { apiKey: key, baseUrl: provider?.base_url ?? undefined, model: 'deepseek-flash' },
    )
    p.store.recordEgress({ sessionId, destination: 'api.deepseek.com/vision', dataClass: 'image', bytes: buffer.length })
    if (sessionId) {
      p.store.appendEvent({ sessionId, audience: 'debug', type: 'vision.analyzed', data: { prompt: prompt.slice(0, 200), bytes: buffer.length, model: out.model, chars: out.text.length } })
    }
    return c.json({ ok: true, text: out.text, model: out.model, usage: out.usage })
  } catch (err: any) {
    return c.json({ code: 'vision_failed', message: String(err?.message ?? err).slice(0, 300), retryable: true }, 502)
  }
})

app.get('/api/v1/settings/tts', (c) => {
  const p = profileOf(c)
  const row = p.store.db.prepare("SELECT value FROM settings WHERE key = 'tts.warnOnFirst'").get() as any
  return c.json({
    warnOnFirst: row?.value !== 'false',
    engine: rt.system.providerKeyFor('deepseek', p.store.profileId) ? 'deepseek' : 'local',
    voices: ['stella', 'tide'],
  })
})

app.put('/api/v1/settings/tts', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ warnOnFirst: z.boolean() }))
  p.store.db
    .prepare("INSERT INTO settings(key,value) VALUES ('tts.warnOnFirst',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(input.warnOnFirst))
  return c.json({ ok: true, warnOnFirst: input.warnOnFirst })
})

app.post('/api/v1/tts', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ text: z.string().min(1).max(12_000), voice: z.string().optional(), format: z.enum(['wav', 'pcm']).optional(), sessionId: z.string().optional() }))
  try {
    const key = rt.system.providerKeyFor('deepseek', p.store.profileId)
    if (key) {
      const provider = rt.system.getProvider('deepseek')
      const out = await synthesizeDeepSeek(input.text, {
        apiKey: key,
        baseUrl: provider?.base_url ?? undefined,
        voice: input.voice,
        format: input.format,
      })
      p.store.recordEgress({ destination: 'api.deepseek.com/tts', dataClass: 'text', bytes: Buffer.byteLength(input.text) })
      recordVoiceUsage(p.store, { kind: 'tts', chars: billingChars(input.text), engine: out.engine, sessionId: input.sessionId })
      c.header('content-type', out.mime)
      c.header('x-ifg-tts-engine', out.engine)
      c.header('x-ifg-tts-chars', String(billingChars(input.text)))
      return c.body(out.buffer as any)
    }
    const settings = rt.system.settings()
    const out = synthesizeSpeech(input.text, {
      voice: input.voice ?? settings.ttsVoice,
      rate: settings.ttsRate ? Number(settings.ttsRate) : undefined,
    })
    p.store.recordEgress({ destination: 'tts:local', dataClass: 'text', bytes: Buffer.byteLength(input.text) })
    c.header('content-type', out.mime)
    c.header('x-ifg-tts-engine', out.engine)
    return c.body(out.buffer as any)
  } catch (err: any) {
    return c.json({ code: 'tts_failed', message: String(err?.message ?? err).slice(0, 240), retryable: true }, 503)
  }
})

app.get('/api/v1/settings/pricing', (c) => {
  const p = profileOf(c)
  return c.json({ voice: voicePrices(p.store), note: '默认价格为公开价目估算，不是最终账单；可在此调整。' })
})

app.put('/api/v1/settings/pricing', async (c) => {
  const p = profileOf(c)
  const input = await readJson(c, z.object({ ttsPer1kChars: z.number().min(0).max(100).optional(), asrPerMinute: z.number().min(0).max(100).optional() }))
  const save = (key: string, value: number | undefined) => {
    if (value == null) return
    p.store.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value))
  }
  save('price.ttsPer1kChars', input.ttsPer1kChars)
  save('price.asrPerMinute', input.asrPerMinute)
  return c.json({ ok: true, voice: voicePrices(p.store) })
})

app.get('/api/v1/code/languages', (c) =>
  c.json({
    languages: languageAvailability(),
    // Say how candidate code is confined, so "it runs" is never mistaken for "it is isolated".
    sandbox: sandboxIsolation(),
  }),
)

app.get('/api/v1/code/pool', (c) => {
  profileOf(c)
  return c.json(codePoolStatus())
})

app.get('/api/v1/code/quota', (c) => {
  const p = profileOf(c)
  return c.json(codeQuotaSnapshot(p.store.profileId))
})

app.post('/api/v1/code/quota/reset', (c) => {
  // Self-service reset made the per-Profile run quota meaningless; only admins may reset.
  const p = adminProfile(c)
  resetCodeQuota(p.store.profileId)
  return c.json({ ok: true })
})

app.post('/api/v1/code/run', async (c) => {
  const p = profileOf(c)
  const input = await readJson(
    c,
    z.object({
      code: z.string().min(1),
      // Identifiers only: ids are interpolated into C++/Java harness source and used as
      // side-file names, so anything outside this charset is injection/traversal.
      functionName: z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/).optional(),
      language: z.enum(['python', 'javascript', 'cpp', 'java']).optional(),
      mode: z.enum(['function', 'class', 'stdin']).optional(),
      tests: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), args: z.array(z.any()).optional(), ops: z.array(z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/)).optional(), arguments: z.array(z.array(z.any())).optional(), input: z.any().optional(), expected: z.any().optional(), hidden: z.boolean().optional(), perf: z.object({ kind: z.enum(['range_sum', 'sorted_array', 'lru_ops']), n: z.number().int().positive().max(1_000_000), q: z.number().int().positive().max(1_000_000).optional(), seed: z.number().int() }).optional() })).max(30).optional(),
      limits: z.object({ timeMs: z.number().int().min(100).max(10_000).optional(), outputKb: z.number().int().min(1).max(16_384).optional() }).optional(),
    }),
  )
  return c.json(await runPython({ ...(input as any), quotaKey: p.store.profileId }))
})

app.get('/api/v1/models/catalog', (c) => {
  adminProfile(c)
  const mirror = rt.system.settings().modelSource === 'mirror'
  const installed = new Set(rt.models.list().map((m: any) => m.source_url))
  return c.json({
    source: mirror ? 'mirror' : 'official',
    items: modelCatalog(mirror).map((m) => ({ ...m, installed: m.files.every((f) => installed.has(f.url)) })),
  })
})

app.post('/api/v1/models/catalog/:id/install', async (c) => {
  const p = adminProfile(c)
  const mirror = rt.system.settings().modelSource === 'mirror'
  const entry = modelCatalog(mirror).find((m) => m.id === c.req.param('id'))
  if (!entry) return c.json({ code: 'not_found', message: 'catalog entry not found', retryable: false }, 404)
  const [primary, ...rest] = entry.files
  const existing = rt.models.list().find((m: any) => m.source_url === primary.url || m.source_url === primary.url.replace('huggingface.co', 'hf-mirror.com'))
  const model = existing ?? rt.models.add({ name: entry.name, capability: entry.capability, url: primary.url })
  if (rest.length) {
    rt.system.db.prepare('UPDATE models SET extra_files = ?, file_name = ? WHERE id = ?').run(JSON.stringify(rest), primary.name, model.id)
  }
  rt.models.download(model.id).catch(() => {})
  rt.system.audit(p.store.profileId, 'model.install', model.id, entry.id)
  return c.json({ ok: true, model: rt.models.get(model.id) })
})

app.get('/api/v1/models', (c) => {
  const models = rt.models.list().map((m: any) => ({
    ...m,
    progress: m.size_bytes ? Math.min(100, Math.round((m.downloaded_bytes / m.size_bytes) * 100)) : 0,
  }))
  return c.json({ models })
})

app.post('/api/v1/models', async (c) => {
  const p = adminProfile(c)
  const input = await readJson(
    c,
    z.object({ name: z.string().min(1), capability: z.string().min(1), url: z.string().url(), sha256: z.string().optional() }),
  )
  const model = rt.models.add(input)
  rt.system.audit(p.store.profileId, 'model.add', model.id, model.name)
  return c.json({ model })
})

app.post('/api/v1/models/:id/download', async (c) => {
  const _p = adminProfile(c)
  rt.models.download(c.req.param('id')).catch(() => {})
  return c.json({ ok: true, model: rt.models.get(c.req.param('id')) })
})

app.post('/api/v1/models/:id/activate', (c) => {
  const p = adminProfile(c)
  const row = rt.models.get(c.req.param('id'))
  if (!row) return c.json({ code: 'not_found', message: 'model not found', retryable: false }, 404)
  if (row.status !== 'installed') return c.json({ code: 'bad_request', message: 'model is not installed yet', retryable: false }, 400)
  const runtime = rt.models.runtimeDir(row.id)
  if (!runtime) return c.json({ code: 'bad_request', message: 'model directory missing', retryable: false }, 400)
  if (/embedding|vector|bge/i.test(String(row.capability))) {
    rt.system.setSetting('embeddingModelDir', runtime.dir)
    // Record what this model is, so pooling is a fact rather than a guess from the folder name.
    try {
      const existing = fs.existsSync(path.join(runtime.dir, EMBED_META_FILE))
      if (!existing) fs.writeFileSync(path.join(runtime.dir, EMBED_META_FILE), embedMetadataFor({ id: row.id, name: row.name }))
    } catch {
      /* metadata is an optimisation for correctness of pooling; failure must not block activation */
    }
    activateLocalEmbedding(runtime.dir)
    rt.system.audit(p.store.profileId, 'model.activate', row.id, `embedding dir ${runtime.dir}`)
    return c.json({ ok: true, kind: 'embedding', dir: runtime.dir, reindexRequired: true })
  }
  if (/asr|speech|voice/i.test(String(row.capability))) {
    const runner = ['run.sh', 'asr.sh', 'sensevoice.sh'].map((n) => path.join(runtime.dir, n)).find((f) => fs.existsSync(f))
    if (runner) {
      try {
        fs.chmodSync(runner, 0o755)
      } catch {
        /* ignore */
      }
      const command = `sh '${runner.replace(/'/g, `'\\''`)}' {file}`
      rt.system.audit(p.store.profileId, 'model.activate', row.id, `asr runner ${runner}`)
      return c.json({ ok: true, kind: 'asr', dir: runtime.dir, command })
    }
    rt.system.audit(p.store.profileId, 'model.activate', row.id, 'asr model requires a command wrapper')
    return c.json({ ok: true, kind: 'asr', dir: runtime.dir, commandRequired: true })
  }
  return c.json({ ok: true, kind: 'other', dir: runtime.dir })
})

app.post('/api/v1/models/:id/pause', (c) => {
  adminProfile(c)
  return c.json({ ok: true, model: rt.models.pause(c.req.param('id')) })
})

app.delete('/api/v1/models/:id', (c) => {
  const p = adminProfile(c)
  rt.models.remove(c.req.param('id'))
  rt.system.audit(p.store.profileId, 'model.remove', c.req.param('id'), 'removed')
  return c.json({ ok: true })
})


}
