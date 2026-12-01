import { toArrayBuffer } from './bytes'

/** ASR is DeepSeek-only: POST /v1/tools/asr, same API key as chat. */
export async function transcribeDeepSeek(
  opts: { baseUrl: string; apiKey: string },
  input: { buffer: Buffer; filename?: string },
): Promise<{ text: string; engine: string; durationMs?: number }> {
  if (input.buffer.length > 8 * 1024 * 1024) throw new Error('DeepSeek ASR 限制 8 MiB，请裁剪音频')
  const form = new FormData()
  form.append('file', new Blob([toArrayBuffer(input.buffer)]), input.filename || 'answer.wav')
  const base = opts.baseUrl.replace(/\/$/, '')
  const res = await fetch(`${base}/tools/asr`, {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  })
  const raw = await res.text()
  if (!res.ok) throw new Error(`DeepSeek ASR HTTP ${res.status}: ${raw.slice(0, 200)}`)
  let out: any = {}
  try {
    out = JSON.parse(raw)
  } catch {
    throw new Error(`DeepSeek ASR 返回非 JSON：${raw.slice(0, 120)}`)
  }
  const text = String(out.text ?? '').trim()
  if (!text) throw new Error('DeepSeek ASR 未返回文本')
  return { text, engine: 'deepseek-asr', durationMs: Number(out.duration_ms ?? 0) }
}
