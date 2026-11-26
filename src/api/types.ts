/**
 * Response shapes for the endpoints the UI leans on most.
 *
 * The client used to return `any` for every call, so a renamed field or a different envelope
 * only showed up as `undefined` at runtime. These types are the contract the server actually
 * returns; the client methods are parameterised with them, so a mismatch is a compile error.
 */

export type Phase = 'setup' | 'planning' | 'warmup' | 'round' | 'paused' | 'wrapup' | 'judging' | 'coaching' | 'consolidating' | 'ended' | 'failed'

export interface QuestionScore {
  questionId: string
  score: number
  confidence?: 'low' | 'medium' | 'high'
  keyPoints?: { point: string; verdict: 'hit' | 'partial' | 'miss'; evidence?: string }[]
  dimensions?: { name: string; value: number }[]
  review?: string
  unavailable?: { reason: string }
}

export interface SessionQuestion {
  id: string
  type: 'fundamentals' | 'project' | 'coding' | string
  topic?: string
  stem: string
  keyPoints?: { point: string; sources?: string[] }[]
  sources?: { id: string; kind: string; label: string }[]
  coding?: { language?: string; mode?: string; signature?: string; tests?: unknown[]; timeLimitMs?: number }
}

export interface SessionState {
  phase: Phase
  index?: number
  questions: SessionQuestion[]
  answers: { questionId: string; text: string; at?: string; inputMode?: string }[]
  scores: QuestionScore[]
  notes?: string[]
  counters?: { tokens: number; costUsd: number; steps: number }
  pausedAt?: string
  pausedMs?: number
  pauseReason?: string
  codeRuns?: { questionId: string; status: string; passed: number; total: number }[]
  report?: SessionReport
}

export interface SessionReport {
  score: number
  verdict?: string
  summary?: string
  strengths?: string[]
  improvements?: string[]
  dimensions?: { name: string; value: number; previous?: number }[]
  typeScores?: { label: string; value: number }[]
  questions?: (QuestionScore & { topic?: string; type?: string; unavailable?: { reason: string } })[]
  progress?: { planned: number; scored: number; skipped?: { questionId: string; topic: string }[] }
  costUsd?: number
  tokens?: number
  generatedAt?: string
  citationCoverage?: number
  citationCounts?: { verified: number; partial: number; unsupported: number; claims?: number }
  citationByQuestion?: { questionId: string; verified: number; partial: number; unsupported: number; total: number }[]
  degraded?: { steps: number; reason: string }
}

export interface SessionRow {
  id: string
  title: string
  role?: string
  type?: string
  status: string
  phase: Phase
  score?: number
  startedAt?: string
  endedAt?: string
  cost?: number
  tokens?: number
  state: SessionState
  report?: SessionReport
}

export interface SessionResponse {
  session: SessionRow
}

export interface SessionsResponse {
  sessions: SessionRow[]
}

export interface AnswerResponse {
  session: SessionRow
  state: SessionState
  done: boolean
  report?: SessionReport | null
  followUp?: boolean
  analysis?: unknown
  score?: number | null
}

export interface EndResponse {
  state: SessionState
  report: SessionReport
  session: SessionRow
}

export interface ReportResponse {
  report: SessionReport
  session: SessionRow
  jd?: unknown
}

export interface ProfileSummary {
  id: string
  name: string
  avatar?: string
  hasPin: boolean
  role?: 'admin' | 'member'
  title?: string
  lastUsed?: string
  sessions?: number
  diskBytes?: number
}

export interface ProfilesResponse {
  profiles: ProfileSummary[]
  onboardingDone: boolean
}

export interface UnlockResponse {
  token: string
  expiresAt: string
  profile?: { id: string; name: string; role: string; title: string }
}

export interface HealthResponse {
  ok: boolean
  version: string
  dataDir: string
  skills: { name: string; description: string; tools: string[]; dir: string; locales: string[]; rubric?: string | null }[]
  profiles?: number
  onboardingDone?: boolean
  agents: { id: string; name: string; tier: string; tools: string[]; interactive: boolean }[]
  providers: { id: string; name: string; protocol: string; enabled: boolean; hasKey: boolean }[]
  mock: boolean
  languages?: Record<string, boolean>
  routes?: Record<string, { providerId: string; engine: string; model: string; locality: string }>
}

export interface MeResponse {
  profileId?: string
  profile?: { id: string; name: string; role?: string; title?: string }
  name?: string
  role?: string
  authenticated: boolean
  expiresAt?: string | null
}

export interface KbCollection {
  id: string
  name: string
  documents?: number
  chunks?: number
  shared?: number
  permission?: string
}

export interface KbDocument {
  id: string
  title: string
  collection_id: string
  chunks: number
  bytes: number
  created_at?: string
  shared?: number
}

export interface KbResponse {
  collections: KbCollection[]
  documents: KbDocument[]
  stats: { documents: number; chunks: number; indexed?: number; pending?: number; avgChars?: number }
  embed?: { identity: { kind: string; dims: number; detail?: string }; indexDims?: number; mismatch?: boolean }
}

export interface BootstrapResponse {
  profile: { id: string; name: string; title?: string; role?: string }
  sessions: SessionRow[]
  providers: unknown[]
  routes: Record<string, { providerId: string; engine: string; model: string; locality: string }>
  memory: { core?: { text: string }[]; related?: { text: string }[] }
  usage: { tokens: number; cost: number }
}

export interface UsageResponse {
  summary: { calls: number; input: number; output: number; cost: number }
  since: string
  budgetUsd: number
  budgetUsedPct: number
  budget?: { limit: number; spent: number; remaining: number; usedPct: number; exceeded: boolean; source: string }
  byAgent?: { agent: string; calls: number; cost: number; tokens: number }[]
  byDay?: { day: string; cost: number; calls: number }[]
}

export interface AgentCall {
  id: string
  run_id: string
  session_id: string
  agent: string
  engine: string
  model: string
  protocol?: string
  prompt_version?: string
  started_at: string
  input_tokens?: number
  output_tokens?: number
  cost?: number
  fallback?: string | null
}

export interface CallsResponse {
  calls: AgentCall[]
}

export interface HeatmapPoint {
  id: string
  name: string
  theme: string
  mastery: number
  confidence: number
  attempts: number
  importance: number
  outside: boolean
  lastAt?: string
}

export interface HeatmapResponse {
  themes: { name: string; points: HeatmapPoint[] }[]
  metrics?: { coverage: number; avgMastery: number; attempts: number; outside?: number }
  snapshots?: { at: string; coverage: number; avgMastery: number }[]
}
