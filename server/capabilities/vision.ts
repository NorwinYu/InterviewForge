/** DeepSeek vision: deepseek-flash accepts OpenAI-style content blocks with image_url. */
export interface VisionResult {
  text: string
  model: string
  usage: { input: number; output: number }
}

const MIME_OK = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

export async function analyzeImage(
  input: { buffer: Buffer; mime: string; prompt?: string; detail?: 'low' | 'high' | 'auto' },
  creds: { apiKey: string; baseUrl?: string; model?: string },
): Promise<VisionResult> {
  const mime = MIME_OK.has(input.mime) ? input.mime : 'image/png'
  if (input.buffer.length > 32 * 1024 * 1024) throw new Error('图片超过 32 MiB')
  const prompt = (input.prompt ?? '').trim() || '请描述这张图片，并结合面试场景指出关键信息。'
  const base = (creds.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/$/, '')
  const dataUrl = `data:${mime};base64,${input.buffer.toString('base64')}`
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${creds.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: creds.model ?? 'deepseek-flash',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUrl, detail: input.detail ?? 'auto' } },
          ],
        },
      ],
      max_tokens: 1200,
      stream: false,
    }),
    signal: AbortSignal.timeout(90_000),
  })
  const raw = await res.text()
  if (!res.ok) throw new Error(`DeepSeek vision HTTP ${res.status}: ${raw.slice(0, 200)}`)
  const body = JSON.parse(raw) as any
  const text = String(body.choices?.[0]?.message?.content ?? '').trim()
  if (!text) throw new Error('模型未返回图片描述')
  return {
    text,
    model: String(body.model ?? creds.model ?? 'deepseek-flash'),
    usage: { input: Number(body.usage?.prompt_tokens ?? 0), output: Number(body.usage?.completion_tokens ?? 0) },
  }
}
