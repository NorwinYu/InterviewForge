import { pricing } from '../config'
import type { TokenUsage } from './types'

function rateFor(model: string) {
  if (pricing[model]) return pricing[model]
  // Longest matching prefix: deepseek-chat-2026-01 → deepseek-chat
  const key = Object.keys(pricing)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0]
  if (key) return pricing[key]
  // An unknown model must not be free: budget enforcement would silently ignore its spend.
  // Charge the most expensive known rate as a conservative estimate (mock models are priced 0
  // explicitly, so local runs stay free).
  const rates = Object.values(pricing)
  if (!rates.length) return { in: 0, out: 0 }
  return { in: Math.max(...rates.map((r) => r.in)), out: Math.max(...rates.map((r) => r.out)) }
}

export function costOf(model: string, usage: TokenUsage): number {
  const p = rateFor(model)
  const hit = Math.min(usage.input, Math.max(0, usage.cacheHit ?? 0))
  const miss = usage.input - hit
  // DeepSeek charges cached input at ~10% of the normal input price.
  return (miss / 1_000_000) * p.in + (hit / 1_000_000) * p.in * 0.1 + (usage.output / 1_000_000) * p.out
}

export function estimateCost(model: string, usage: TokenUsage): number {
  return Math.round(costOf(model, usage) * 1e6) / 1e6
}
