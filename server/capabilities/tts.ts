import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

/** Billing characters: CJK counts double, everything else single (DeepSeek TTS rule). */
export function billingChars(text: string): number {
  let n = 0
  for (const ch of text) n += /[\u3400-\u9fff\uf900-\ufaff]/.test(ch) ? 2 : 1
  return n
}

/** DeepSeek TTS: POST /v1/tools/tts returns audio/wav (stella | tide). */
export async function synthesizeDeepSeek(
  text: string,
  opts: { apiKey: string; baseUrl?: string; voice?: string; format?: 'wav' | 'pcm' },
): Promise<{ buffer: Buffer; mime: string; engine: string }> {
  const chars = billingChars(text)
  if (chars > 10_000) throw new Error('DeepSeek TTS 单次最多 10,000 计费字符，请分段合成')
  if (Buffer.byteLength(text) > 64 * 1024) throw new Error('DeepSeek TTS 请求体上限 64 KiB')
  const base = (opts.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/$/, '')
  const res = await fetch(`${base}/tools/tts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      voice_id: opts.voice === 'stella' || opts.voice === 'tide' ? opts.voice : 'stella',
      format: opts.format ?? 'wav',
      filter_markdown: true,
    }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`DeepSeek TTS HTTP ${res.status}: ${detail.slice(0, 200)}`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  if (!buffer.length) throw new Error('DeepSeek TTS 返回空音频')
  return { buffer, mime: opts.format === 'pcm' ? 'audio/pcm' : 'audio/wav', engine: 'deepseek-tts' }
}

function quote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Local speech synthesis: IFG_TTS_CMD or macOS `say`. */
export function synthesizeSpeech(text: string, options: { voice?: string; rate?: number } = {}): { buffer: Buffer; mime: string; engine: string } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-tts-'))
  const outFile = path.join(tmp, 'out.aiff')
  try {
    const command = process.env.IFG_TTS_CMD
    if (command) {
      const rendered = command
        .replaceAll('{out}', quote(outFile))
        .replaceAll('{voice}', quote(options.voice ?? ''))
        .replaceAll('{rate}', String(options.rate ?? 180))
      const out = spawnSync('sh', ['-c', rendered], { input: text, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 })
      // A command that never reads stdin (it synthesises from an argument, say) makes the write
      // fail with EPIPE once it exits. That is not a failure if the command succeeded and
      // produced output — on Linux the race is reliable enough to fail every run.
      const epipe = (out.error as NodeJS.ErrnoException | undefined)?.code === 'EPIPE'
      if (out.error && !(epipe && out.status === 0 && (out.stdout as Buffer)?.length)) {
        throw new Error(`TTS command failed: ${String(out.error.message)}`)
      }
      if (out.status !== 0) throw new Error(`TTS exited ${out.status}: ${String(out.stderr ?? '').slice(0, 200)}`)
      if (command.includes('{out}') && fs.existsSync(outFile)) {
        const buffer = fs.readFileSync(outFile)
        return { buffer, mime: 'audio/aiff', engine: 'local-command' }
      }
      const buffer = out.stdout as Buffer
      if (!buffer?.length) throw new Error('TTS produced no audio')
      return { buffer, mime: 'audio/wav', engine: 'local-command' }
    }
    const textFile = path.join(tmp, 'text.txt')
    fs.writeFileSync(textFile, text)
    // AIFF plays in Safari but not in Chromium, where `new Audio(blob)` fails silently.
    // Ask `say` for 16-bit PCM WAV instead; every browser decodes it.
    const wavFile = path.join(tmp, 'out.wav')
    const args = ['-o', wavFile, '--data-format=LEI16@22050', '-f', textFile]
    if (options.voice) args.push('-v', options.voice)
    if (options.rate) args.push('-r', String(options.rate))
    const out = spawnSync('say', args, { encoding: 'utf8', timeout: 60_000 })
    if (out.error) throw Object.assign(new Error('no TTS engine configured (set IFG_TTS_CMD)'), { status: 503 })
    if (out.status !== 0 || !fs.existsSync(wavFile)) throw new Error(`say failed: ${String(out.stderr ?? '').slice(0, 200)}`)
    return { buffer: fs.readFileSync(wavFile), mime: 'audio/wav', engine: 'macos-say' }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
