import type { z } from 'zod'

export type AgentId =
  | 'director'
  | 'planner'
  | 'question-smith'
  | 'interviewer'
  | 'turn-analyst'
  | 'judge'
  | 'coach'
  | 'memory-curator'

export type ModelTier = 'cheap' | 'fast' | 'strong'
export type Audience = 'candidate' | 'debug'
export type Phase =
  | 'setup'
  | 'planning'
  | 'warmup'
  | 'round'
  | 'paused'
  | 'wrapup'
  | 'judging'
  | 'coaching'
  | 'consolidating'
  | 'ended'
  | 'failed'

export type SourceKind = 'kb' | 'web' | 'llm' | 'resume' | 'answer' | 'code'
export interface SourceRef {
  id: string
  kind: SourceKind
  label: string
  detail?: string
}

export interface KeyPoint {
  point: string
  weight: number
  sources: SourceRef[]
}

export interface ReferenceAnswer {
  text: string
  sources: SourceRef[]
}

export interface CodingCase {
  id: string
  /** function mode: positional args; stdin mode: the raw stdin text. */
  input?: unknown
  args?: unknown[]
  /** class mode: operation names, e.g. ["LRUCache","put","get"]. */
  ops?: string[]
  /** class mode: arguments per operation. */
  arguments?: unknown[][]
  /** expected return value (function), stdout (stdin) or return list (class). */
  expected?: unknown
  /**
   * Large generated stress case (kept out of the session payload).
   * The runner materialises `input` + `expected` deterministically at run time.
   */
  perf?: { kind: 'range_sum' | 'sorted_array' | 'lru_ops'; n: number; q?: number; seed: number }
  hidden?: boolean
}

export type CodingLanguage = 'python' | 'javascript' | 'cpp' | 'java'

export interface CodingSpec {
  language: CodingLanguage
  /**
   * 'function' = LeetCode function; 'class' = LeetCode class with an operation
   * sequence (e.g. LRUCache); 'stdin' = ACM-style full program (read stdin, print stdout).
   */
  mode: 'function' | 'class' | 'stdin'
  /** function mode only: e.g. `def solve(nums: list[int]) -> int` */
  signature?: string
  /** initial editor template. */
  starter: string
  /** Optional per-language starter templates (falls back to `starter`). */
  starters?: Partial<Record<CodingLanguage, string>>
  tests: CodingCase[]
  timeLimitMs?: number
  memoryLimitMb?: number
}

export interface Question {
  id: string
  type: 'fundamentals' | 'coding' | 'project'
  topic: string
  knowledgePointIds: string[]
  difficulty: 1 | 2 | 3 | 4 | 5
  stem: string
  keyPoints: KeyPoint[]
  referenceAnswer: ReferenceAnswer
  commonMistakes: string[]
  sources: SourceRef[]
  coding?: CodingSpec
}

export interface InterviewPlanItem {
  type: Question['type']
  topic: string
  knowledgePointId: string
  difficulty: number
}
export interface InterviewPlan {
  title: string
  role: string
  durationMin: number
  items: InterviewPlanItem[]
  rationale: string
}

export interface SessionConfig {
  type: 'mixed' | 'fundamentals' | 'project' | 'coding'
  mode: 'simulation' | 'practice'
  durationMin: number
  difficulty: number
  style: 'calm' | 'standard' | 'sharp'
  basis: 'kb_strict' | 'kb_first' | 'kb_web' | 'llm_only'
  webTiming: 'off' | 'prepare' | 'live' | 'auto'
  locale: 'zh-CN' | 'en-US'
  collections: string[]
  resumeId: string
  counts: { fundamentals: number; project: number; coding: number }
  services: {
    chatFast: string
    chatStrong: string
    asr: string
    embedding: string
    record: boolean
    debug: boolean
    verifyCitations: boolean
    judgePanel?: 1 | 2 | 3
    reasoningEffort?: 'auto' | 'off' | 'low' | 'high' | 'max'
  }
  title?: string
  company?: string
  recruiterRole?: string
  jd?: string
  focusKp?: string
  /** Knowledge points the candidate explicitly chose to drill (from the KB). */
  focusKps?: string[]
}

export interface AnswerRecord {
  questionId: string
  text: string
  rawTranscript?: string
  inputMode: 'text' | 'voice'
  at: string
  durationSec?: number
  code?: string
}

export interface HintRecord {
  questionId: string
  level: 1 | 2 | 3
  text: string
  at: string
}

export interface CodeRunRecord {
  questionId: string
  code: string
  status: string
  passed: number
  total: number
  cases: { id: string; passed: boolean; timeMs: number; error?: string }[]
  at: string
}

export interface QuestionScore {
  questionId: string
  keyPoints: { point: string; verdict: 'hit' | 'partial' | 'miss'; evidence: string; basis: SourceRef[] }[]
  score: number
  confidence: 'high' | 'medium' | 'low'
  dimensions: { name: string; level: number; rationale: string }[]
  objective?: { testsPassed: number; testsTotal: number; hintsUsed: number; durationSec: number }
  codeReview?: { verdict?: string; style?: string; approach?: string; edgeCases?: string; issues?: string[] }
  review?: string
  /** True when the model could not produce a usable judgment (budget, outage, invalid output). */
  unavailable?: { reason: string }
  meta: { judgeEngine: string; promptVersion: string; rubricVersion: string; panel?: { scores: number[]; median: number; spread: number } }
}

export interface SessionReport {
  score: number
  verdict: string
  summary: string
  /** How much of the planned session was actually covered. */
  progress?: { planned: number; scored: number; skipped: { questionId: string; topic: string; type: string }[] }
  strengths: string[]
  improvements: string[]
  typeScores: { label: string; value: number }[]
  questions: {
    questionId: string
    stem: string
    type: string
    topic: string
    score: number
    confidence: string
    answer: string
    keyPoints: QuestionScore['keyPoints']
    referenceAnswer: ReferenceAnswer
    improvements: string[]
    sources: SourceRef[]
    /** Coding questions: test outcome and the reviewer's verdict, read by the report screen. */
    objective?: QuestionScore['objective']
    codeReview?: QuestionScore['codeReview']
    meta?: QuestionScore['meta']
    dimensions?: QuestionScore['dimensions']
  }[]
  dimensions: { name: string; value: number; previous: number }[]
  costUsd: number
  tokens: number
  generatedAt: string
  citationCoverage?: number
  citationCounts?: { verified: number; partial: number; unsupported: number; claims?: number }
  citationByQuestion?: { questionId: string; verified: number; partial: number; unsupported: number; total: number }[]
  /** Present when a provider call failed and the local mock produced part of this report. */
  degraded?: { steps: number; reason: string }
}

export interface InterruptRecord {
  id: string
  runId: string
  sessionId: string
  kind: 'await_answer' | 'approve_plan' | 'memory_review' | 'tool_approval'
  payload: unknown
}

export interface SessionState {
  phase: Phase
  config: SessionConfig
  plan?: InterviewPlan
  /**
   * Live progress while questions are being generated. Preparation can take minutes with a
   * real provider; without this the room sat on "0 / 9 题" for the whole run.
   */
  prepare?: { done: number; total: number; startedAt: string }
  questions: Question[]
  index: number
  followUps: number
  answers: AnswerRecord[]
  hints: HintRecord[]
  codeRuns: CodeRunRecord[]
  notes: string[]
  scores: QuestionScore[]
  report?: SessionReport
  pauseReason?: string
  /** When the session was paused (ISO); cleared on resume. */
  pausedAt?: string
  /** Total milliseconds spent paused, excluded from every duration shown to the user. */
  pausedMs?: number
  startedAt: string
  updatedAt: string
  pending?: InterruptRecord
  counters: { steps: number; toolCalls: number; tokens: number; costUsd: number }
}

/* ---------------- tools ---------------- */

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ToolResult {
  ok: boolean
  summary: string
  data?: unknown
  refs?: SourceRef[]
  artifactId?: string
  isError?: boolean
}

export interface ToolContext {
  profileId: string
  sessionId?: string
  runId: string
  agent: AgentId
  signal?: AbortSignal
  state?: SessionState
  services: unknown
}

export interface ToolDef {
  name: string
  description: string
  schema: z.ZodTypeAny
  readOnly: boolean
  sideEffect: boolean
  egress?: boolean
  requiresApproval?: boolean
  execute: (args: any, ctx: ToolContext) => Promise<ToolResult>
}

/* ---------------- model ---------------- */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  toolName?: string
  toolCalls?: ToolCall[]
  /** Thinking-mode chain-of-thought. Must be echoed back when the next request carries tools. */
  reasoning?: string
}

export interface ModelToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface TokenUsage {
  input: number
  output: number
  /** DeepSeek prompt cache: tokens served from the on-disk prefix cache. */
  cacheHit?: number
  cacheMiss?: number
}

export interface ChatRequest {
  agent: AgentId
  tier: ModelTier
  messages: ChatMessage[]
  tools?: ModelToolSchema[]
  model?: string
  provider?: string
  json?: boolean
  temperature?: number
  maxTokens?: number
  meta: {
    profileId: string
    sessionId?: string
    runId: string
    step: number
    streamText: boolean
    chatService?: string
    /** Overrides the tier-based thinking effort ('off'|'low'|'high'|'max'); absent/auto → tier default. */
    reasoningEffort?: 'auto' | 'off' | 'low' | 'high' | 'max'
  }
}

export interface ChatResult {
  text: string
  reasoning?: string
  toolCalls: ToolCall[]
  usage: TokenUsage
  engine: string
  model: string
  protocol: string
  finishReason: string
}

export interface ModelPort {
  id: string
  protocol: string
  available(): boolean
  stream(
    req: ChatRequest,
    handlers: { onText?: (delta: string) => void; onReasoning?: (delta: string) => void },
    signal?: AbortSignal,
  ): Promise<ChatResult>
}

/* ---------------- agent ---------------- */

export interface AgentDef {
  id: AgentId
  name: string
  tier: ModelTier
  promptVersion: string
  systemPrompt: string
  tools: string[]
  interactive: boolean
  maxSteps: number
  maxTokens?: number
  /** Sampling temperature; judges pin 0 so the same answer scores reproducibly. */
  temperature?: number
  streamText: boolean
  context: {
    memory: boolean
    resume: boolean
    conversation: boolean
    stateCard: boolean
    retrieval: boolean
    skill?: string
  }
}

export interface ContextManifestItem {
  id: string
  kind: SourceKind
  label: string
  layer: 'L2m' | 'L3' | 'L4' | 'L5'
  tokens: number
}

export interface AssembledContext {
  messages: ChatMessage[]
  manifest: ContextManifestItem[]
  layers: { name: string; tokens: number }[]
  tokens: number
}

export interface AgentEvent {
  seq: number
  at: string
  sessionId: string
  runId: string
  audience: Audience
  type: string
  [key: string]: unknown
}

export interface RunHandle {
  runId: string
  sessionId: string
  events(fromSeq?: number, audience?: Audience[]): AsyncIterable<AgentEvent>
}

export interface Checkpoint {
  seq: number
  state: unknown
  createdAt: string
}
