import { pricing } from '../config'
import type { TokenUsage } from './types'

function rateFor(model: string) {
  if (pricing[model]) return pricing[model]
  // Longest matching prefix: deepseek-chat-2026-01 → deepseek-chat
  const key = Object.keys(pricing)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0]
  return key ? pricing[key] : { in: 0, out: 0 }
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
