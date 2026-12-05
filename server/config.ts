import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Single source of truth: the version shown in /health, host.json and the CLI comes from
// package.json, so a release bump only touches one file.
export const VERSION: string = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'package.json'), 'utf8'))
    return String(raw.version ?? '0.0.0')
  } catch {
    return '0.0.0'
  }
})()

export const ROOT = path.resolve(import.meta.dirname, '..')

/**
 * Number(env) with a real fallback: a typo like IFG_PROFILE_TOKEN_TTL_HOURS=abc must not
 * become NaN — a NaN TTL locks everyone out and a NaN setInterval fires every millisecond.
 */
/** A boolean switch: unset or "0"/"false"/"off" is off, anything else is on. */
export function envFlag(name: string): boolean {
  const raw = (process.env[name] ?? '').trim().toLowerCase()
  return raw !== '' && raw !== '0' && raw !== 'false' && raw !== 'off'
}

export function envNum(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

export const config = {
  port: envNum('IFG_PORT', 8787),
  host: process.env.IFG_HOST ?? '127.0.0.1',
  dataDir: process.env.IFG_DATA_DIR ?? path.join(os.homedir(), '.interviewforge'),
  requireToken: process.env.IFG_REQUIRE_TOKEN === '1',
  requireProfileToken: process.env.IFG_REQUIRE_PROFILE_TOKEN !== '0',
  profileTokenTtlHours: envNum('IFG_PROFILE_TOKEN_TTL_HOURS', 12),
  /**
   * Legacy default kept for the CLI when it cannot discover a Profile. Real installs create
   * `p_…` ids, so this is only a fallback hint — the runtime picks the first Profile instead
   * of assuming one exists.
   */
  defaultProfile: 'lin',
  /** How long full prompt/output payloads are retained in lineage.db. */
  payloadRetentionDays: envNum('IFG_PAYLOAD_RETENTION_DAYS', 90),
  /** Deterministic local model is the default; real providers are used when keys are present. */
  mock: process.env.IFG_MOCK === '1',
  maxAgentSteps: envNum('IFG_MAX_STEPS', 8),
  perSessionBudgetUsd: envNum('IFG_SESSION_BUDGET_USD', 2),
  /** Max provider call retries (429/5xx) before falling back to Mock. */
  providerRetries: envNum('IFG_PROVIDER_RETRIES', 3),
  providerQps: envNum('IFG_PROVIDER_QPS', 20),
}

/**
 * USD per 1M tokens. Approximate public list prices; override with IFG_PRICING='{"model":{"in":0.1,"out":0.2}}'.
 * Unknown models fall back to the longest matching prefix, then to zero.
 */
const DEFAULT_PRICING: Record<string, { in: number; out: number }> = {
  'mock-fast': { in: 0, out: 0 },
  'mock-strong': { in: 0, out: 0 },
  'mock-cheap': { in: 0, out: 0 },
  'deepseek-chat': { in: 0.28, out: 0.42 },
  'deepseek-reasoner': { in: 0.28, out: 0.42 },
  'deepseek-v4-pro': { in: 0.55, out: 2.19 },
  'deepseek-v4.1-flash': { in: 0.3, out: 1.2 },
  'deepseek-flash': { in: 0.07, out: 0.28 },
  'claude-sonnet-4-5': { in: 3, out: 15 },
  'claude-sonnet-4.5': { in: 3, out: 15 },
  'claude-haiku-4-5': { in: 0.8, out: 4 },
  'glm-5.3-flash': { in: 0.15, out: 0.5 },
  'glm-5.3': { in: 1.4, out: 4.4 },
}

/**
 * Voice prices, in USD, used only to *estimate* spend so the usage panel is not blind to
 * ASR/TTS. They are editable in Settings and are not a bill.
 */
export const DEFAULT_VOICE_PRICING = {
  ttsPer1kChars: 0.0208, // ≈ ¥1.5 / 万字符
  asrPerMinute: 0.006,
}

export const pricing: Record<string, { in: number; out: number }> = (() => {
  const merged = { ...DEFAULT_PRICING }
  const override = process.env.IFG_PRICING
  if (override) {
    try {
      Object.assign(merged, JSON.parse(override))
    } catch {
      /* ignore malformed override */
    }
  }
  return merged
})()

export function profileDir(profileId: string) {
  return path.join(config.dataDir, 'profiles', profileId)
}

export function nowIso() {
  return new Date().toISOString()
}

export function shortId(prefix: string) {
  const s = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now().toString(36)}${s}`
}
