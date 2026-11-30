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
  difficulty?: number
  keyPoints?: { point: string; sources?: string[] }[]
  sources?: { id: string; kind: string; label: string }[]
  /** Present on scored/reviewed questions: the answer is an object so it can carry citations. */
  referenceAnswer?: { text: string; sources?: { id: string; kind?: string; label?: string }[] } | null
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

/** One scored question inside a report — mirrors the server's report builder. */
export interface ReportQuestion {
  questionId: string
  stem: string
  type: string
  topic: string
  score: number
  confidence: string
  answer: string
  keyPoints: { point: string; verdict: string; evidence: string; basis?: unknown }[]
  referenceAnswer: { text: string; sources?: { id: string; kind?: string; label?: string }[] } | null
  improvements: string[]
  sources: { id: string; kind?: string; label?: string }[]
  /** Coding questions: test outcome and the reviewer's verdict (shown on the coding card). */
  objective?: { testsPassed: number; testsTotal: number; hintsUsed: number; durationSec: number }
  codeReview?: { verdict?: string; style?: string; approach?: string; edgeCases?: string; issues?: string[] }
  meta?: { judgeEngine?: string; promptVersion?: string; rubricVersion?: string }
  dimensions?: { name: string; level: number; rationale: string }[]
  unavailable?: { reason: string }
}

export interface SessionReport {
  score: number
  verdict?: string
  summary?: string
  strengths?: string[]
  improvements?: string[]
  dimensions?: { name: string; value: number; previous?: number }[]
  typeScores?: { label: string; value: number }[]
  questions?: ReportQuestion[]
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
  retryOf: string | null
  role: string | null
  type: string | null
  status: string
  phase: Phase
  startedAt: string | null
  endedAt: string | null
  score: number | null
  costUsd: number | null
  tokens: number | null
  config: SessionConfig
  state: SessionState
  durationSec: number
  report: SessionReport | null
  events: number
}

export interface SessionResponse {
  session: SessionRow
}

/** List shape: enough for every list view, without shipping full state or report. */
export interface SessionSummaryRow {
  id: string
  title: string
  retryOf: string | null
  role: string | null
  type: string | null
  status: string
  phase: Phase
  startedAt: string | null
  endedAt: string | null
  score: number | null
  costUsd: number | null
  tokens: number | null
  config: SessionConfig
  durationSec: number
  events: number
  questionCount: number
  answeredCount: number
  verdict: string | null
  prepareDone: number
  prepareTotal: number
  /** Locked sessions are exempt from cleanup; the list shows the toggle. */
  locked: boolean
}

/** What an age-based cleanup would remove. Preview only — nothing is deleted by this shape. */
export interface SessionCleanupPlan {
  days: number
  cutoff: string
  candidates: { id: string; title: string; startedAt: string | null; endedAt: string | null; score: number | null; bytes: number }[]
  locked: number
  totalBytes: number
  running: number
}

export interface SessionsResponse {
  sessions: SessionSummaryRow[]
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

export interface StartResponse {
  sessionId: string
  preparing: boolean
  session: SessionRow
}

export interface RetryResponse {
  sessionId: string
  retryOf: string
  session: SessionRow
  state: SessionState
  firstQuestion: SessionQuestion
}

export interface HintResponse {
  hint: string
  level: number
  state: SessionState
  session: SessionRow
}

export interface StateResponse {
  state: SessionState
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
  run_id: string | null
  session_id: string | null
  agent: string | null
  engine: string | null
  model: string | null
  protocol: string | null
  prompt_version: string | null
  started_at: string | null
  duration_ms: number | null
  input_tokens: number | null
  output_tokens: number | null
  cost: number | null
  context: unknown[]
  saw: unknown[]
  request_ref: string | null
  response_ref: string | null
  thinking: string | null
  error: string | null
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

/** Mirrors configSchema in server/routes/sessions.ts. */
export interface SessionConfig {
  type?: 'mixed' | 'fundamentals' | 'project' | 'coding'
  mode?: 'simulation' | 'practice'
  durationMin?: number
  difficulty?: number
  style?: 'calm' | 'standard' | 'sharp'
  basis?: 'kb_strict' | 'kb_first' | 'kb_web' | 'llm_only'
  webTiming?: 'off' | 'prepare' | 'live' | 'auto'
  locale?: 'zh-CN' | 'en-US'
  collections?: string[]
  resumeId?: string
  counts?: { fundamentals: number; project: number; coding: number }
  services?: Record<string, unknown>
  title?: string
  company?: string
  recruiterRole?: string
  jd?: string
  focusKp?: string
  focusKps?: string[]
}

/** Mirrors the POST /providers schema in server/routes/providers.ts. */
export interface ProviderInput {
  name: string
  protocol: string
  baseUrl?: string
  key?: string
  capabilities?: string[]
  scope?: string
}

export interface CapabilityRoute {
  providerId: string
  engine: string
  model: string
  locality: string
}

export interface ProviderSummary {
  id: string
  name: string
  protocol: string
  baseUrl: string | null
  keyMasked: string | null
  capabilities: string[]
  default_model: string | null
  scope: string
  enabled: boolean
  hasKey: boolean
  available: boolean
}

export interface ProvidersResponse {
  providers: ProviderSummary[]
  routes: Record<string, CapabilityRoute>
}

export interface ProbeResponse {
  ok: boolean
  latencyMs?: number
  engine?: string
  sample?: string
  error?: string
}

export interface KeyHistoryEntry {
  id: string
  key_masked: string
  actor: string
  created_at: string
}

export interface ModelRow {
  id: string
  name: string
  capability: string
  source_url: string
  file_name: string | null
  size_bytes: number
  downloaded_bytes: number
  status: string
  error: string | null
  sha256: string | null
  installed_at: string | null
  created_at: string
  extra_files: string | null
  etag: string | null
  progress: number
}

export interface ModelCatalogItem {
  id: string
  name: string
  capability: string
  files: { url: string; name: string }[]
  sizeHint: string
  note: string
  runtime: string
  installed: boolean
}

export interface ModelCatalogResponse {
  source: 'official' | 'mirror'
  items: ModelCatalogItem[]
}

export interface ActivateModelResponse {
  ok: boolean
  kind: 'embedding' | 'asr' | 'other'
  dir: string
  reindexRequired?: boolean
  command?: string
  commandRequired?: boolean
}

export type RetentionCategory = 'payload' | 'debug' | 'snapshot' | 'web' | 'recording' | 'export'
export type RetentionPolicy = Record<RetentionCategory, number | null>
export type RetentionStats = Record<RetentionCategory, { rows: number; bytes: number }>

export interface RetentionResponse {
  policy: RetentionPolicy
  stats: RetentionStats
}

export interface BudgetResponse {
  usd: number | null
  effective: number
  systemDefault: number
}

export interface TtsSettingsResponse {
  warnOnFirst: boolean
  engine: string
  voices: string[]
}

export interface VoicePrices {
  ttsPer1kChars: number
  asrPerMinute: number
}

export interface PricingResponse {
  voice: VoicePrices
  note: string
}

export interface InboxResponse {
  path: string
  defaultPath: string
  exists: boolean
  watchedDirs: string[]
  exclude: string
  include: string
}

export interface AsrGlossaryResponse {
  glossary: string
  terms: string[]
}

export interface KbChunk {
  id: string
  documentId: string
  collectionId: string
  path: string
  heading: string
  text: string
  ordinal: number
}

export interface KbHit extends KbChunk {
  score: number
  bm25: number
  vector: number
}

export interface KbSearchResponse {
  query: string
  hits: KbHit[]
  shared: number
}

export interface KbChunkRow {
  id: string
  document_id: string
  collection_id: string
  ordinal: number
  heading: string
  text: string
}

export interface DocumentChunksResponse {
  document: { id: string; title: string }
  chunks: KbChunkRow[]
}

export interface KbRefResponse {
  chunk: KbChunk & { score?: number; bm25?: number; vector?: number }
}

export interface ClaimRow {
  id: string
  session_id: string | null
  artifact_id: string | null
  question_id: string | null
  text: string
  status: string
  source_ids: string[]
  verification: string | null
  created_at: string | null
}

export interface LineageStatsResponse {
  calls: { n: number }
  claims: { n: number }
  nodes: { type: string; n: number }[]
  invalid: { n: number }
  pendingOutbox: { n: number }
}

export interface LineageNode {
  id: string
  type: string
  label: string | null
  meta: Record<string, unknown>
  created_at: string | null
}

export interface LineageEdge {
  id: number
  from_id: string
  to_id: string
  type: string
  meta: string | null
  created_at: string | null
}

export interface LineageGraphResponse {
  nodes: LineageNode[]
  edges: LineageEdge[]
  total: { nodes: number; edges: number }
  truncated: boolean
  limit: number
}

export interface LineageSearchHit {
  call: string
  type: string
  text: string
  id: string
}

export interface LineageSearchResponse {
  q: string
  hits: LineageSearchHit[]
  tookMs: number
}

export interface ResumeDoc {
  id: string
  name: string
  headline: string
  summary: string
  skills: string[]
  projects: { id: string; name: string; role: string; bullets: string[] }[]
  experiences: { org: string; role: string; period: string; bullets: string[] }[]
}

export interface ResumeVersionRow {
  id: string
  version: string
  track: string
  source_name: string | null
  structured: string
  confirmed: number
  active: number
  created_at: string | null
}

export interface ResumesResponse {
  resumes: ResumeVersionRow[]
  current: string | null
}

export interface ResumeResponse {
  version: ResumeVersionRow
  doc: ResumeDoc
}

export interface ResumeCompareResponse {
  from: { id: string; version: string; name: string }
  to: { id: string; version: string; name: string }
  changes: { field: string; from: unknown; to: unknown }[]
}

export interface MemoryBlockRow {
  id: string
  title: string
  body: string
  tokens: number
  pinned: number
  updated_at: string | null
}

export interface ReviewCompletion {
  id: string
  kpId: string
  rating: 'again' | 'hard' | 'good' | 'easy'
  stability: number
  difficulty: number
  dueAt: string
  intervalDays: number
  mastery: number | null
}

export interface FactRow {
  id: string
  text: string
  entity: string | null
  valid_from: string | null
  valid_to: string | null
  confidence: number | null
  source: string | null
  created_at: string | null
}

export interface EpisodeRow {
  id: string
  session_id: string | null
  summary: string
  importance: number
  created_at: string | null
}

export interface ReflectionRow {
  id: string
  text: string
  session_id: string | null
  tags: string | null
  created_at: string | null
}

export interface ReviewQueueRow {
  id: string
  session_id: string | null
  kp_id: string
  due_at: string | null
  reason: string | null
  stability: number
  difficulty: number
  created_at: string | null
}

export interface LearnerKpRow {
  kp_id: string
  theme: string | null
  name: string | null
  importance: number
  mastery: number
  confidence: number
  attempts: number
  last_at: string | null
  outside: number
}

export interface ReviewLogRow {
  id: string
  review_id: string | null
  kp_id: string | null
  rating: string | null
  stability: number | null
  difficulty: number | null
  due_at: string | null
  created_at: string | null
}

export interface MemoryResponse {
  blocks: MemoryBlockRow[]
  facts: FactRow[]
  episodes: EpisodeRow[]
  reflections: ReflectionRow[]
  review: ReviewQueueRow[]
  reviewTotal: number
  learner: LearnerKpRow[]
  reviewLog: ReviewLogRow[]
  reviewLogTotal: number
  reviewStats: { total: number; byRating: Record<string, number>; avgStability: number | null }
}

export interface WrongBookItem {
  sessionId: string
  sessionTitle: string | null
  type: string | null
  endedAt: string | null
  questionId: string
  topic: string
  stem: string
  score: number
  answer: string
  referenceAnswer: string
  missing: string[]
}

export interface WrongBookResponse {
  threshold: number
  total: number
  items: WrongBookItem[]
}

export interface OverviewResponse {
  sessions: number
  completed: number
  week: number
  streak: number
  latestScore: number | null
  latestTitle: string | null
  latestId: string | null
  latestConfig: SessionConfig | null
  avgScore: number | null
  reviewsDue: number
  mastery: number | null
  costUsd: number
  budgetUsd: number
  budgetUsedPct: number
  calls: number
  tokens: number
  radar: { name: string; value: number; previous: number }[] | null
  trend: { label: string; score: number }[]
  reviews: { id: string; kp: string; dueAt: string | null; due: string; dueTone: 'today' | 'soon'; reason: string | null }[]
  active: { id: string; title: string | null; startedAt: string | null; phase: string; questions: number; ageSec: number; state: 'ready' | 'stale' | 'preparing' }[]
  recent: { id: string; title: string | null; score: number | null; startedAt: string | null; status: string; questions: number }[]
}

/* ---------------- session misc: versions / timeline / compare / code ---------------- */

export interface ReportVersionRow {
  id: string
  version: number
  score: number | null
  verdict: string | null
  model: string | null
  note: string | null
  hash: string | null
  signature: string | null
  meta: string
  created_at: string
}

export interface VersionsResponse {
  versions: ReportVersionRow[]
  current: number
}

export interface VersionReportResponse {
  version: number
  report: SessionReport | null
  model: string | null
  note: string | null
  createdAt: string
}

export interface VerifyVersionResponse {
  ok: boolean
  valid: boolean
  signatureValid: boolean
  stored: string | null
  actual: string
}

export interface ActivateVersionResponse {
  ok: boolean
  version: number
  report: SessionReport | null
}

export interface RescoreResponse {
  version: number
  report: SessionReport
  state: SessionState
  session: SessionRow
}

export interface RecordingRow {
  id: string
  session_id: string
  question_id: string | null
  path: string
  mime: string
  bytes: number
  created_at: string
}

export interface ValidationResponse {
  events: number
  byAgent: Record<string, { count: number; issues: string[] }>
}

export interface CitationVerificationResponse {
  ok: boolean
  verified: number
  partial: number
  unsupported: number
  claims: number
  coverage: number
  questions: { questionId: string; verified: number; partial: number; unsupported: number; total: number }[]
}

export interface SessionCompareResponse {
  from: { id: string; title: string | null; score: number }
  to: { id: string; title: string | null; score: number }
  deltaScore: number
  summary: string
  typeScores: { label: string; from: number; to: number; delta: number }[]
  dimensions: { name: string; from: number; to: number; delta: number }[]
  questions: {
    questionId: string
    topic: string
    fromScore: number
    toScore: number | null
    delta: number | null
    comparable: boolean
    keyPoints: { point: string; fromVerdict: string; toVerdict: string; fromEvidence: string; toEvidence?: string; changed: boolean }[]
  }[]
}

export interface VersionCompareResponse {
  from: VersionCompareSide
  to: VersionCompareSide
  deltaScore: number
  summary: string
  typeScores: { label: string; from: number; to: number; delta: number }[]
  dimensions: { name: string; from: number; to: number; delta: number }[]
  questions: {
    questionId: string
    topic: string
    stem: string
    fromScore: number
    toScore: number
    delta: number
    keyPoints: { point: string; fromVerdict: string | null; toVerdict: string; fromEvidence: string; toEvidence: string; changed: boolean }[]
  }[]
}

export interface VersionCompareSide {
  version: number
  score: number | null
  verdict: string | null
  note: string | null
  model: string | null
  meta: Record<string, unknown>
  citationCoverage: unknown | null
  citationCounts: unknown | null
  createdAt: string
}

export interface TimelineEvent {
  seq: number
  at: string
  sessionId: string
  runId: string
  audience: 'candidate' | 'debug'
  type: string
  [key: string]: unknown
}

export interface CodeRunResponse {
  status: 'ok' | 'compile_error' | 'runtime_error' | 'timeout'
  cases: { id: string; passed: boolean; hidden: boolean; timeMs: number; stdout?: string; error?: string }[]
  stdout: string
  stderr: string
  durationMs: number
  warm?: boolean
  engine?: string
  fallbackReason?: string
  passed: number
  total: number
  record: {
    questionId: string
    code: string
    status: string
    passed: number
    total: number
    cases: { id: string; passed: boolean; timeMs: number; error?: string }[]
    at: string
  }
}

/** ---------------- Knowledge points (topics) ---------------- */

export interface TopicSource {
  heading: string
  path: string | null
  documentId: string | null
  chunks: number
}

/** A knowledge point as stored in `kb_topics`. */
export interface StoredTopic {
  id: string
  collectionId: string
  theme: string
  name: string
  /** Name the user chose; falls back to `name`. */
  displayName: string
  status: 'active' | 'ignored'
  /** `technical` is a drillable knowledge point; `project` is a piece of your own story; `group` is a parent row. */
  kind: 'technical' | 'project' | 'group'
  importance: number
  chunks: number
  sources: TopicSource[]
  mergedFrom: string[]
  /** Parent group row id, when the hierarchy proposal was accepted. */
  parentId: string | null
  note: string | null
  updatedAt: string
}

export interface TopicThemeGroup {
  theme: string
  total: number
  topics: StoredTopic[]
}

export interface KbTopicsResponse {
  topics: StoredTopic[]
  /** What the interview picker reads. */
  groups: TopicThemeGroup[]
  /** The same list for the Knowledge page. */
  themes: TopicThemeGroup[]
  /** Accepted hierarchy: parent groups with their child counts. */
  groups2: { id: string; name: string; theme: string; childCount: number }[]
  total: number
  pending: number
  stored: boolean
  counts: { technical: number; project: number }
  kind: 'technical' | 'project' | 'all'
  raw: number
  merged: number
}

export interface RebuildTopicsResponse {
  ok: boolean
  topics: number
  created: number
  updated: number
  sources: number
  suggestions: number
  merged: number
}

export interface TopicMergeSuggestion {
  id: string
  intoTopic: string
  intoName: string
  fromName: string
  score: number
  reason: string
  createdAt: string
}

/** What a curation run would send — shown to the user before anything leaves the machine. */
/** What a hierarchy run would cluster, per theme. Nothing is sent for this endpoint. */
export interface TopicHierarchyPreview {
  themes: { theme: string; topics: number; clusters: number; unclustered: number }[]
  totalTopics: number
  /** False when the embedder is the hashed fallback: clustering on spelling is meaningless. */
  usesRealEmbedder: boolean
  providerId: string | null
  model: string | null
  /** True only when a real provider will receive the cluster members' names. */
  leavesMachine: boolean
}

export interface TopicCuratePreview {
  topics: { id: string; name: string; theme: string; chunks: number }[]
  total: number
  providerId: string | null
  model: string | null
  usesModel: boolean
  /** The modal says this out loud; the field name makes the check impossible to skip. */
  leavesMachine: boolean
}

/** A stored model proposal; nothing is applied until the user accepts it. */
export interface TopicProposal {
  id: string
  groups: { name: string; members: string[]; reason: string }[]
  renames: { id: string; name: string; reason: string }[]
  junk: { id: string; reason: string }[]
  model: string | null
  provider: string | null
  topicsSent: number
  createdAt: string
}

/** ---------------- MCP servers & tool approvals ---------------- */

/** A tool advertised by an external MCP server. */
export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: unknown
  /** Toggled per server; the list endpoint folds in `disabled_tools`. */
  enabled: boolean
}

export interface McpSessionStatus {
  running: boolean
  pending: number
  initialized: boolean
}

export interface McpServerRow {
  id: string
  name: string
  url: string
  /** `http` or `stdio`. */
  transport: string
  command: string
  enabled: boolean
  approval_mode: 'auto' | 'confirm'
  hasToken: boolean
  created_at: string
  tools: McpToolInfo[]
  /** Only the list endpoint attaches this; add/patch responses do not. */
  session?: McpSessionStatus
}

export interface McpCallResult {
  isError?: boolean
  content?: { type?: string; text?: string }[]
}

/** A pending tool invocation waiting for the user's decision. */
export interface ToolApprovalRow {
  id: string
  session_id: string | null
  run_id: string | null
  server_id: string
  tool: string
  args: string | null
  status: string
  note: string | null
  created_at: string
  resolved_at: string | null
}

/** ---------------- Shared knowledge base ---------------- */

/** A document in a shared collection, as the owner/editor list sees it. */
export interface SharedDocumentRow {
  id: string
  collection_id: string
  path: string
  title: string
  hash: string
  imported_at: string
  /** Joined from the collection and the caller's ACL row. */
  collection_name: string
  permission: 'use' | 'edit' | 'admin'
  chunks: number
  bytes: number
}

export interface SharedDocVersionRow {
  id: string
  document_id: string | null
  collection_id: string
  path: string
  title: string
  created_at: string
}

export interface SharedVersionDiff {
  version: { id: string; title: string; path: string; created_at: string }
  current: { id: string; title: string } | null
  diff: { type: string; text?: string }[]
  added: number
  removed: number
}

/** One ACL entry; `name`/`title` are joined from the profile table. */
export interface SharedAclRow {
  profile_id: string
  permission: 'use' | 'edit' | 'admin'
  created_at: string
  name: string
  title: string
}

export interface SharedImportResponse {
  ok: boolean
  documentId: string
  chunks: { id: string }[]
  collectionId: string
  shared: boolean
}

export interface SharedSyncResponse {
  ok: boolean
  scanned: number
  imported: number
  skipped: number
  changed: string[]
}

export interface SharedReindexResponse {
  ok: boolean
  job: ReindexJob
}

export interface SharedReindexStatusResponse {
  ok: boolean
  job: ReindexJob | null
}

/** ---------------- ASR, code quota/pool, auth tokens, egress ---------------- */

export interface AsrBenchRow {
  file: string
  reference: string
  hypothesis: string
  cer: number
  engine: string
  referenceChars: number
  terms: string[]
  termHits: string[]
  termAccuracy: number
  latencyMs: number
  error?: string
}

/** `GET /asr/bench?dir=` — the CLI benchmark, exposed so the VoiceTab button is real. */
export interface AsrBenchResponse {
  ok: boolean
  dir: string
  files: number
  scored: number
  cer: number
  termAccuracy: number
  latencyMs: number
  rows: AsrBenchRow[]
}

/** The summary VoiceTab stores via `PUT /asr/bench/last`. */
export interface AsrBenchSummary {
  at: string
  dir: string
  cer: number
  termAccuracy: number
  latencyMs: number
  files: number
  rows?: Partial<AsrBenchRow>[]
}

export interface AsrCorrection {
  from: string
  to: string
  kind: 'map' | 'term' | 'acronym'
}

export interface AsrTranscribeResponse {
  text: string
  engine: string
  locale: string
  editable: boolean
  durationSec: number
  recordingId: string | null
  corrections: AsrCorrection[]
}

export interface CodeLanguagesResponse {
  languages: { python: boolean; javascript: boolean; cpp: boolean; java: boolean }
}

export interface CodePoolStatus {
  size: number
  target: number
}

export interface CodeQuotaSnapshot {
  policy: { maxRunsPerWindow: number; windowMs: number; maxConcurrent: number }
  runsInWindow: number
  remaining: number
  active: number
  totalMs: number
  resetAt: string | null
}

export interface ProfileTokenRow {
  jti: string
  profile_id: string
  issued_at: string
  expires_at: string
  revoked_at: string | null
  user_agent: string | null
  ip: string | null
  last_seen_at: string | null
  /** Added by the route. */
  current: boolean
  active: boolean
}

export interface RotateTokenResponse {
  ok: boolean
  token: string
  expiresAt: string
  tokenVersion: number
}

export interface EgressRow {
  id: string
  session_id: string | null
  destination: string
  data_class: string
  bytes: number
  at: string
}

/** ---------------- Admin: jobs, audit, exports, runtime ---------------- */

export interface JobRunRow {
  id: string
  job: string
  started_at: string
  finished_at: string | null
  status: string
  detail: string | null
}

export interface JobsStatus {
  running: boolean
  last: JobRunRow | null
  nextRun: string | null
  intervalHours: number
  inboxRunning: boolean
  inboxLast: JobRunRow | null
  inboxNextRun: string | null
  inboxIntervalMinutes: number
  watchedDirs: string[]
}

export interface AdminJobsResponse extends JobsStatus {
  history: JobRunRow[]
}

/** `POST /admin/jobs/run` / `/inbox` / `/:id/retry`: the run's own result plus the new status. */
export interface JobRunResponse {
  ok: boolean
  message?: string
  results?: Record<string, unknown>
  status: JobsStatus
}

export interface AuditRow {
  id: number
  at: string
  actor: string | null
  action: string
  target: string | null
  detail: string | null
}

export interface AdminAuditResponse {
  audit: AuditRow[]
  total: number
  limit: number
  offset: number
}

export interface AdminExportsResponse {
  exports: { name: string; bytes: number; createdAt: string }[]
}

export interface AdminRuntimeInfo {
  node: string
  platform: string
  asr: { engine: string; configured: boolean; model: string }
  tts: { available: boolean; voice: string; rate: number }
  embedding: { modelDir: string | null; modelFile: string | null; command: string; executable: string | null; onnxruntime: string | null; dims: number | null }
  rerank: { command: string; executable: string | null; enabled: boolean }
  ocr: { engine: string; configured: boolean; command: string; executable: string | null }
  python: { pyodide: string | null; quota: CodeQuotaSnapshot; pool: CodePoolStatus }
  providers: { id: string; protocol: string; enabled: boolean; hasKey: boolean }[]
}

export interface RuntimeProbeResponse {
  ok: boolean
  kind: 'asr' | 'embed' | 'tts' | 'search' | 'fetch'
  latencyMs: number
  detail: string
}

/** Settings are stored as TEXT; every value arrives as a string. */
export interface AdminSettingsResponse {
  settings: {
    allowMemberCreate: string
    costBudgetUsd: string
    sessionBudgetUsd: string
    embedCommand: string
    ttsVoice: string
    ttsRate: string
    rerankCommand: string
    modelSource: string
    ocrCommand: string
  }
}

/** ---------------- Profiles, onboarding, system storage ---------------- */

export interface AdminProfileSummary {
  id: string
  name: string
  role: 'admin' | 'member'
  title: string
}

export interface CreateProfileResponse {
  ok: boolean
  profile: AdminProfileSummary
}

/** The raw provider row `createProvider` returns — not the sanitised list shape. */
export interface CreatedProviderRow {
  id: string
  name: string
  protocol: string
  base_url: string | null
  key_ref: string | null
  /** JSON-encoded string[] as stored. */
  capabilities: string
  scope: string
  enabled: number
  created_at: string
}

export interface OnboardingResponse {
  ok: boolean
  profile: AdminProfileSummary
  token: string
  expiresAt: string
}

export interface SystemStorageResponse {
  dataDir: string
  host: { port: number; url: string }
  version: string
  node: string
  system: number
  shared: number
  models: number
  exports: number
  profiles: { id: string; name: string; app: number; lineage: number; total: number }[]
  total: number
}

/** ---------------- Retrieval eval, KB maintenance, web snapshots, misc ---------------- */

export interface GoldenQuery {
  query: string
  relevant: string[]
}

export interface EvalQueryResult {
  query: string
  recall: number
  reciprocalRank: number
  hits: { id: string; score: number; relevant: boolean }[]
}

export interface RetrievalEval {
  queries: number
  topK: number
  recall: number
  mrr: number
  hitRate: number
  results: EvalQueryResult[]
}

export interface EvalSetSummary {
  id: string
  name: string
  collectionId: string | null
  queries: number
  createdAt: string
}

export interface EvalSet {
  id: string
  name: string
  collectionId: string | null
  golden: GoldenQuery[]
  createdAt: string
}

export interface EvalRunRow {
  id: string
  set_id: string
  name: string
  top_k: number
  recall: number
  mrr: number
  hit_rate: number
  created_at: string
}

export interface KbEvalSetsResponse {
  sets: EvalSetSummary[]
  runs: EvalRunRow[]
}

export interface RunEvalSetResponse extends RetrievalEval {
  ok: boolean
  runId: string
  setName: string
}

export interface JudgeCalibrationResponse {
  calibration: {
    labels: number
    matched: number
    missing: number
    mae: number
    bias: number
    maxError: number
    correlation: number
    rows: { sessionId: string; questionId: string; human: number; model: number; delta: number }[]
  }
}

export interface KbSyncResponse {
  ok: boolean
  scanned: number
  imported: number
  skipped: number
  changed: string[]
}

export interface ReindexJob {
  status: 'running' | 'success' | 'failed'
  done: number
  total: number
  chunks?: number
  collections?: number
  error?: string
  startedAt: string
  finishedAt?: string
}

export interface KbReindexResponse {
  ok: boolean
  job: ReindexJob
}

export interface KbReindexStatusResponse {
  ok: boolean
  job: ReindexJob | null
}

export interface KbSharedAuditRow {
  id: string
  at: string
  actor: string
  action: string
  collection_id: string | null
  target: string | null
  detail: string | null
  /** Joined in the route. */
  actor_name: string
  collection_name: string
}

export interface WebSnapshotRow {
  id: string
  url: string
  title: string
  fetched_at: string
  chars: number
}

export interface WebSnapshotDetail extends WebSnapshotRow {
  text: string
}

export interface JdAnalysis {
  score: number
  matched: string[]
  missing: string[]
  suggestions: string[]
  resumeId: string | null
}

export interface CoachQuestionResponse {
  ok: boolean
  reply: string
  missing: string[]
}

export interface AssistantReply {
  paragraphs: string[]
  bullets: string[]
  cites: string[]
}

export interface AssistantChatResponse {
  reply: AssistantReply
  engine: 'deterministic' | 'llm'
}

export interface EmbedInfoResponse {
  configured: boolean
  dir: string | null
  active: boolean
  info: unknown
  commandFallback: boolean
  identity: { kind: string; dims: number }
  indexedDims: number
  fallbacks: string[]
  mismatch: boolean
}
