import type { ProfileStore } from '../store/profile-store'
import { DEFAULT_VOICE_PRICING } from '../config'

/**
 * Voice calls cost money but never produced a usage row, so the usage panel showed $0 after
 * using ASR/TTS. Record an estimate using the (editable) voice prices.
 */
export function voicePrices(store: ProfileStore): { ttsPer1kChars: number; asrPerMinute: number } {
  const read = (key: string, fallback: number) => {
    const row = store.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as any
    const n = Number(row?.value)
    return Number.isFinite(n) && n >= 0 ? n : fallback
  }
  return {
    ttsPer1kChars: read('price.ttsPer1kChars', DEFAULT_VOICE_PRICING.ttsPer1kChars),
    asrPerMinute: read('price.asrPerMinute', DEFAULT_VOICE_PRICING.asrPerMinute),
  }
}

export function recordVoiceUsage(
  store: ProfileStore,
  input: { kind: 'tts' | 'asr'; chars?: number; seconds?: number; engine: string; sessionId?: string },
): number {
  const prices = voicePrices(store)
  const cost =
    input.kind === 'tts'
      ? (Math.max(0, input.chars ?? 0) / 1000) * prices.ttsPer1kChars
      : (Math.max(0, input.seconds ?? 0) / 60) * prices.asrPerMinute
  store.recordUsage({
    sessionId: input.sessionId,
    agent: input.kind,
    engine: input.engine,
    model: input.kind === 'tts' ? 'tts' : 'asr',
    inputTokens: input.kind === 'tts' ? Math.max(0, input.chars ?? 0) : 0,
    outputTokens: input.kind === 'asr' ? Math.round((input.seconds ?? 0) * 10) : 0,
    cost: Math.round(cost * 1e6) / 1e6,
  })
  return cost
}
