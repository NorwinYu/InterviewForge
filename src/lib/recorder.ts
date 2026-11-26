/**
 * Microphone capture that produces what the ASR service actually accepts: 16-bit PCM WAV.
 *
 * `MediaRecorder` in Chromium can only produce WebM/Opus, and DeepSeek ASR rejects that
 * ("Unsupported audio format: expected 16-bit PCM WAV"), so recording from the mic failed
 * with a 502 for every Chrome user. Capturing raw PCM through the Web Audio API and writing
 * the WAV header ourselves works everywhere without a server-side transcoder.
 */
export interface WavRecorder {
  stop: () => Promise<{ blob: Blob; seconds: number }>
  cancel: () => void
}

function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const bytes = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(bytes)
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
  }
  write(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // format = PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  write(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let offset = 44
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }
  return new Blob([bytes], { type: 'audio/wav' })
}

/** Start capturing; returns a handle whose `stop()` resolves with a WAV blob. */
export async function startWavRecording(): Promise<WavRecorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
  // 16 kHz is what speech models expect and keeps the upload small.
  const AudioCtor = window.AudioContext ?? (window as any).webkitAudioContext
  const ctx: AudioContext = new AudioCtor({ sampleRate: 16000 })
  const source = ctx.createMediaStreamSource(stream)
  const processor = ctx.createScriptProcessor(4096, 1, 1)
  const chunks: Float32Array[] = []
  processor.onaudioprocess = (event) => {
    chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
  }
  source.connect(processor)
  processor.connect(ctx.destination)
  const startedAt = Date.now()
  let finished = false

  const teardown = () => {
    try {
      processor.disconnect()
      source.disconnect()
    } catch {
      /* already disconnected */
    }
    stream.getTracks().forEach((t) => t.stop())
    void ctx.close().catch(() => {})
  }

  return {
    async stop() {
      if (finished) return { blob: new Blob([], { type: 'audio/wav' }), seconds: 0 }
      finished = true
      teardown()
      const total = chunks.reduce((n, c) => n + c.length, 0)
      const merged = new Float32Array(total)
      let offset = 0
      for (const c of chunks) {
        merged.set(c, offset)
        offset += c.length
      }
      return { blob: encodeWav(merged, ctx.sampleRate), seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)) }
    },
    cancel() {
      if (finished) return
      finished = true
      teardown()
    },
  }
}
