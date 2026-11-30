/* ============================================================
   InterviewForge — domain types (UI prototype)
   ============================================================ */

export type Tone = 'brass' | 'ok' | 'warn' | 'bad' | 'info' | 'violet' | 'neutral'

export type InterviewType = 'fundamentals' | 'coding' | 'project' | 'mixed'

export interface Profile {
  id: string
  name: string
  initials: string
  role: '管理员' | '成员'
  title: string
  pin: boolean
  /** Only known when the backend reports it. */
  lastUsed?: string
  /** Only known when the backend reports it; never invented. */
  sessions?: number
  disk?: string
  accent: string
}

export interface Provider {
  id: string
  name: string
  monogram: string
  protocol: string
  baseUrl: string
  keyMasked: string
  status: 'ok' | 'degraded' | 'offline'
  latency: number
  capabilities: string[]
  scope: '共享' | '私有' | '本地'
  note?: string
}

export interface CapabilityRoute {
  key: string
  label: string
  hint: string
  engine: string
  locality: '本地 · 免费' | '云端 · 计费' | '未配置' | '预留'
  tone: Tone
}

export interface LocalModel {
  id: string
  name: string
  capability: string
  size: string
  status: 'installed' | 'downloading' | 'paused' | 'missing'
  progress?: number
  speed?: string
  eta?: string
  installedAt?: string
  defaultOn?: boolean
}

export interface ScoreDimension {
  name: string
  value: number
  previous: number
}

export interface SourceRef {
  id: string
  kind: 'kb' | 'web' | 'llm' | 'resume' | 'answer' | 'code'
  label: string
  verified: 'ok' | 'partial' | 'none' | 'invalid'
}

export interface KeyPoint {
  point: string
  verdict: 'hit' | 'partial' | 'miss'
  evidence: string
  sources: SourceRef[]
}

export interface QuestionReview {
  id: string
  index: number
  type: InterviewType
  topic: string
  stem: string
  difficulty: number
  score: number
  confidence: '高' | '中' | '低'
  duration: string
  answer: string
  keyPoints: KeyPoint[]
  reference: { text: string; sources: SourceRef[] }[]
  improvements: string[]
  sources: SourceRef[]
  tests?: { passed: number; total: number; hints: number }
}

export interface SessionSummary {
  id: string
  title: string
  company?: string
  role: string
  date: string
  dateLabel: string
  duration: string
  type: InterviewType
  score: number
  previous: number
  verdict: string
  cost: string
  tokens: string
  questions: number
  mode: '模拟模式' | '练习模式'
  tags: string[]
  /** Locked sessions are exempt from cleanup; the list shows and toggles it. */
  locked?: boolean
}

export interface SessionDetail extends SessionSummary {
  summary: string
  dimensions: ScoreDimension[]
  strengths: string[]
  improvements: string[]
  typeScores: { label: string; value: number }[]
  questionsDetail: QuestionReview[]
}

export interface KbCollection {
  id: string
  name: string
  desc: string
  sources: number
  chunks: number
  embedded: number
  shared: boolean
  acl?: string
  owner?: string
  updated: string
}

export interface KbSource {
  id: string
  name: string
  type: 'md' | 'pdf' | 'docx' | 'html' | 'py' | 'jsonl'
  collection: string
  size: string
  chunks: number
  status: 'synced' | 'indexing' | 'failed' | 'pending'
  updated: string
}

export interface KbSearchHit {
  id: string
  path: string
  snippet: string
  bm25: number
  vector: number
  rerank: number
  score: number
  note?: string
  docId?: string
}

export interface HeatPoint {
  id: string
  theme: string
  name: string
  weight: number
  baseMastery: number
  litAt: number | null
  outside?: boolean
  inKb: boolean
}

export interface HeatStatePoint extends HeatPoint {
  mastery: number | null
  exams: number
  lastSession: number | null
}

export interface HeatSnapshot {
  session: number
  coverage: number
  mastery: number
  breadth: number
  newLit: number
}

export interface LineageCall {
  id: string
  group: string
  name: string
  kind: 'llm' | 'tool' | 'capability'
  agent: string
  start: number
  dur: number
  tokens: number
  inTokens: number
  outTokens: number
  cost: number
  model?: string
  outbound?: string
  prompt: string
  output: string
  context: string[]
  ok: boolean
  seq: number
  promptVersion?: string
  error?: string
}

export interface LineageClaim {
  id: string
  artifact: string
  claim: string
  source: string
  sourceType: 'kb' | 'web' | 'llm' | 'resume' | 'answer'
  status: '已验证' | '部分支持' | '不支持' | '未验证' | '引用无效'
}

export interface MemoryBlock {
  id: string
  title: string
  body: string
  tokens: number
  updated: string
  pinned?: boolean
}

export interface SemanticFact {
  id: string
  text: string
  previous?: string
  validFrom: string
  validTo?: string
  confidence: number
  source: string
}

export interface Reflection {
  id: string
  text: string
  session: string
  date: string
  tags: string[]
}

export interface MemoryOp {
  id: string
  time: string
  text: string
  action: string
}

export interface ReviewQueueItem {
  id: string
  kp: string
  reason: string
  due: string
  dueTone: 'now' | 'soon' | 'later'
  mastery: number
}

export interface ResumeVersion {
  id: string
  version: string
  name: string
  createdAt: string
  current: boolean
  structured: boolean
}

export interface AuditEntry {
  id: string
  time: string
  text: string
  actor: string
  scope: string
}

export interface AssistantMessage {
  id: string
  role: 'user' | 'assistant'
  paragraphs: string[]
  bullets?: string[]
  cites?: string[]
  time?: string
}
