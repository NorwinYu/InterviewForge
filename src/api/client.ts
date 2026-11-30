import { noteReachable } from './connection'
import type {
  AnswerResponse,
  CallsResponse,
  HeatmapResponse,
  UsageResponse,
  BootstrapResponse,
  HealthResponse,
  KbResponse,
  MeResponse,
  ProfilesResponse,
  SessionResponse,
  SessionRow,
  EndResponse,
  ReportResponse,
  SessionCleanupPlan,
  SessionSummaryRow,
  SessionsResponse,
  UnlockResponse,
  SessionConfig,
  ProviderInput,
  StartResponse,
  RetryResponse,
  HintResponse,
  StateResponse,
  ProvidersResponse,
  ProbeResponse,
  KeyHistoryEntry,
  CapabilityRoute,
  ModelRow,
  ModelCatalogResponse,
  ActivateModelResponse,
  TtsSettingsResponse,
  PricingResponse,
  VoicePrices,
  BudgetResponse,
  AsrGlossaryResponse,
  InboxResponse,
  RetentionResponse,
  RetentionPolicy,
  RetentionStats,
  RetentionCategory,
  KbSearchResponse,
  DocumentChunksResponse,
  KbRefResponse,
  KbChunkRow,
  ClaimRow,
  LineageStatsResponse,
  LineageGraphResponse,
  LineageSearchResponse,
  ResumeDoc,
  ResumeVersionRow,
  ResumesResponse,
  ResumeResponse,
  ResumeCompareResponse,
  MemoryBlockRow,
  ReviewCompletion,
  MemoryResponse,
  WrongBookResponse,
  OverviewResponse,
  VersionsResponse,
  VersionReportResponse,
  VerifyVersionResponse,
  ActivateVersionResponse,
  RescoreResponse,
  RecordingRow,
  ValidationResponse,
  CitationVerificationResponse,
  SessionCompareResponse,
  VersionCompareResponse,
  TimelineEvent,
  CodeRunResponse,
  KbTopicsResponse,
  RebuildTopicsResponse,
  StoredTopic,
  TopicCuratePreview,
  TopicHierarchyPreview,
  TopicProposal,
  TopicMergeSuggestion,

  McpServerRow,
  McpToolInfo,
  McpCallResult,
  ToolApprovalRow,

  SharedDocumentRow,
  SharedDocVersionRow,
  SharedVersionDiff,
  SharedAclRow,
  SharedImportResponse,
  SharedSyncResponse,
  SharedReindexResponse,
  SharedReindexStatusResponse,

  EgressRow,
  ProfileTokenRow,
  RotateTokenResponse,
  CodePoolStatus,
  CodeLanguagesResponse,
  CodeQuotaSnapshot,
  AsrBenchResponse,
  AsrBenchSummary,
  AsrTranscribeResponse,

  AdminJobsResponse,
  AdminExportsResponse,
  AdminAuditResponse,
  JobRunResponse,
  AdminRuntimeInfo,
  RuntimeProbeResponse,
  AdminSettingsResponse,

  SystemStorageResponse,
  OnboardingResponse,
  CreateProfileResponse,
  CreatedProviderRow,

  WebSnapshotRow,
  WebSnapshotDetail,
  KbEvalSetsResponse,
  EvalSet,
  RunEvalSetResponse,
  JudgeCalibrationResponse,
  EmbedInfoResponse,
  GoldenQuery,
  RetrievalEval,
  KbSharedAuditRow,
  JdAnalysis,
  CoachQuestionResponse,
  AssistantChatResponse,
  KbSyncResponse,
  KbReindexResponse,
  KbReindexStatusResponse,
} from './types'

const BASE = '/api/v1'

function currentProfile() {
  try {
    return window.localStorage.getItem('ifg-profile') || 'lin'
  } catch {
    return 'lin'
  }
}

function profileToken() {
  try {
    return window.localStorage.getItem('ifg-profile-token')
  } catch {
    return null
  }
}

function notifyAuth() {
  try {
    window.dispatchEvent(new Event('ifg-auth'))
  } catch {
    /* ignore */
  }
}

function authHeaders(): Record<string, string> {
  const token = profileToken()
  return token ? { authorization: `Bearer ${token}` } : {}
}

function parseJsonBody(text: string): Record<string, unknown> {
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return { message: text }
  }
}

function httpError(data: Record<string, unknown>, status: number) {
  return Object.assign(new Error(typeof data?.message === 'string' ? data.message : `HTTP ${status}`), { status, data })
}

function dropTokenOn401(status: number, data: Record<string, unknown> | null) {
  if (status !== 401 || data?.code !== 'invalid_profile_token') return
  try {
    window.localStorage.removeItem('ifg-profile-token')
    notifyAuth()
  } catch {
    /* ignore */
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', 'x-ifg-profile': currentProfile(), ...authHeaders(), ...(init?.headers ?? {}) },
    })
    noteReachable(true)
  } catch {
    // Network-level failure: the host is down, not the request.
    noteReachable(false)
    throw Object.assign(new Error('无法连接本地 Agent Host'), { offline: true })
  }
  const data = parseJsonBody(await res.text())
  dropTokenOn401(res.status, data)
  if (!res.ok) throw httpError(data, res.status)
  return data as T
}

/** For non-JSON payloads (blobs, forms). Shares auth, reachability and 401-logout with request(). */
async function rawRequest(path: string, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { 'x-ifg-profile': currentProfile(), ...authHeaders(), ...(init?.headers ?? {}) },
    })
    noteReachable(true)
  } catch {
    noteReachable(false)
    throw Object.assign(new Error('无法连接本地 Agent Host'), { offline: true })
  }
  if (!res.ok) {
    const data = parseJsonBody(await res.text())
    dropTokenOn401(res.status, data)
    throw httpError(data, res.status)
  }
  return res
}

async function postForm(path: string, form: FormData): Promise<any> {
  const res = await rawRequest(path, { method: 'POST', body: form })
  return parseJsonBody(await res.text())
}

export const api = {
  storage: () => request<SystemStorageResponse>('/system/storage'),
  health: () => request<HealthResponse>('/health'),
  onboarding: async (input: { name: string; title?: string; pin?: string }) => {
    const out = await request<OnboardingResponse>('/onboarding', { method: 'POST', body: JSON.stringify(input) })
    try {
      window.localStorage.setItem('ifg-profile-token', out.token)
      window.localStorage.setItem('ifg-profile', out.profile.id)
      window.localStorage.removeItem('ifg-demo-session')
      notifyAuth()
    } catch {
      /* ignore */
    }
    return out
  },
  unlock: async (id: string, pin: string) => {
    const out = await request<UnlockResponse>(`/profiles/${id}/unlock`, { method: 'POST', body: JSON.stringify({ pin }) })
    try {
      window.localStorage.setItem('ifg-profile-token', out.token)
      window.localStorage.setItem('ifg-profile', id)
      window.localStorage.removeItem('ifg-demo-session')
      notifyAuth()
    } catch {
      /* ignore */
    }
    return out
  },
  me: () => request<MeResponse>('/auth/me'),
  usage: (since?: string) => request<UsageResponse>(`/usage${since ? `?since=${encodeURIComponent(since)}` : ''}`),
  egress: () => request<{ egress: EgressRow[] }>('/egress'),
  tokens: (limit?: number, offset?: number) =>
    request<{ tokens: ProfileTokenRow[]; total: number }>(
      `/auth/tokens${limit ? `?limit=${limit}&offset=${offset ?? 0}` : ''}`,
    ),
  revokeDevice: (jti: string) =>
    request<{ ok: boolean; currentRevoked: boolean; tokens: ProfileTokenRow[] }>(`/auth/tokens/${jti}/revoke`, {
      method: 'POST',
      body: '{}',
    }),
  mcpServers: () => request<{ servers: McpServerRow[] }>('/mcp/servers'),
  addMcpServer: (input: { name: string; url: string; token?: string }) =>
    request<{ server: McpServerRow }>('/mcp/servers', { method: 'POST', body: JSON.stringify(input) }),
  removeMcpServer: (id: string) => request<{ ok: boolean }>(`/mcp/servers/${id}`, { method: 'DELETE' }),
  probeMcpServer: (id: string) =>
    request<{ ok: boolean; tools?: McpToolInfo[]; message?: string }>(`/mcp/servers/${id}/probe`, { method: 'POST', body: '{}' }),
  callMcpTool: (id: string, tool: string, args: Record<string, unknown> = {}) =>
    request<{ ok: boolean; result?: McpCallResult; message?: string }>(`/mcp/servers/${id}/call`, { method: 'POST', body: JSON.stringify({ tool, arguments: args }) }),
  setMcpTool: (id: string, tool: string, enabled: boolean) =>
    request<{ ok: boolean; server?: McpServerRow }>(`/mcp/servers/${id}/tools/${encodeURIComponent(tool)}`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  setMcpApproval: (id: string, approvalMode: 'auto' | 'confirm') =>
    request<{ server: McpServerRow }>(`/mcp/servers/${id}`, { method: 'PATCH', body: JSON.stringify({ approvalMode }) }),
  approvals: (sessionId?: string) => request<{ approvals: ToolApprovalRow[] }>(`/approvals${sessionId ? `?sessionId=${sessionId}` : ''}`),
  approve: (id: string, note = 'approved') =>
    request<{ ok: boolean; approval: ToolApprovalRow | null }>(`/approvals/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  reject: (id: string, note = 'rejected') =>
    request<{ ok: boolean; approval: ToolApprovalRow | null }>(`/approvals/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  rotateToken: async () => {
    const out = await request<RotateTokenResponse>('/auth/rotate', { method: 'POST', body: '{}' })
    try {
      window.localStorage.setItem('ifg-profile-token', out.token)
      notifyAuth()
    } catch {
      /* ignore */
    }
    return out
  },
  revokeToken: async () => {
    const out = await request<{ ok: boolean; tokenVersion: number }>('/auth/revoke', { method: 'POST', body: '{}' })
    try {
      window.localStorage.removeItem('ifg-profile-token')
      notifyAuth()
    } catch {
      /* ignore */
    }
    return out
  },
  lock: () => {
    try {
      window.localStorage.removeItem('ifg-profile-token')
      notifyAuth()
    } catch {
      /* ignore */
    }
  },
  bootstrap: () => request<BootstrapResponse>('/bootstrap'),
  assistantChat: (message: string) =>
    request<AssistantChatResponse>('/assistant/chat', { method: 'POST', body: JSON.stringify({ message }) }),
  overview: () => request<OverviewResponse>('/overview'),
  searchSessions: (q: string) => request<{ sessions: SessionRow[] }>(`/sessions/search?q=${encodeURIComponent(q)}`),
  sessions: (archived = false) => request<SessionsResponse>(`/sessions${archived ? '?archived=1' : ''}`),
  purgeSession: (id: string) => request<{ ok: boolean; recordings: number }>(`/sessions/${id}/purge`, { method: 'DELETE' }),
  sessionCleanupPlan: (days: number) => request<{ plan: SessionCleanupPlan }>(`/sessions/cleanup?days=${days}`),
  applySessionCleanup: (days: number, confirm: number) =>
    request<{ ok: boolean; purged: number; skipped: number; recordings: number; code?: string; message?: string; plan?: SessionCleanupPlan }>(
      '/sessions/cleanup',
      { method: 'POST', body: JSON.stringify({ days, confirm }) },
    ),
  lockSession: (id: string, locked: boolean) =>
    request<{ ok: boolean; session: SessionSummaryRow }>(`/sessions/${id}/lock`, { method: 'PATCH', body: JSON.stringify({ locked }) }),
  archiveSession: (id: string, archived = true) => request<{ ok: boolean; archived: boolean }>(`/sessions/${id}/archive?archived=${archived ? '1' : '0'}`, { method: 'POST', body: '{}' }),
  retrySession: (id: string, sameQuestions = true) => request<RetryResponse>(`/sessions/${id}/retry`, { method: 'POST', body: JSON.stringify({ sameQuestions }) }),
  session: (id: string) => request<SessionResponse>(`/sessions/${id}`),
  start: (config: SessionConfig) => request<StartResponse>('/sessions', { method: 'POST', body: JSON.stringify({ config }) }),
  answer: (id: string, text: string, questionId?: string, requestKey?: string) =>
    request<AnswerResponse>(`/sessions/${id}/answers`, {
      method: 'POST',
      body: JSON.stringify({ text, inputMode: 'text', questionId }),
      headers: requestKey ? { 'idempotency-key': requestKey } : undefined,
    }),
  hint: (id: string, requestKey?: string) =>
    request<HintResponse>(`/sessions/${id}/hints`, {
      method: 'POST',
      body: '{}',
      headers: requestKey ? { 'idempotency-key': requestKey } : undefined,
    }),
  end: (id: string) => request<EndResponse>(`/sessions/${id}/end`, { method: 'POST', body: '{}' }),
  pause: (id: string) => request<StateResponse>(`/sessions/${id}/pause`, { method: 'POST', body: '{}' }),
  compareResumes: (from: string, to: string) => request<ResumeCompareResponse>(`/resumes/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  resume: (id: string) => request<StateResponse>(`/sessions/${id}/resume`, { method: 'POST', body: '{}' }),
  report: (id: string) => request<ReportResponse>(`/sessions/${id}/report`),
  reportExportUrl: (id: string, fmt: 'html' | 'pdf') => `${BASE}/sessions/${id}/report.${fmt}`,
  verifyVersion: (id: string, version: number) => request<VerifyVersionResponse>(`/sessions/${id}/versions/${version}/verify`),
  activateVersion: (id: string, version: number) => request<ActivateVersionResponse>(`/sessions/${id}/versions/${version}/activate`, { method: 'POST', body: '{}' }),
  versions: (id: string) => request<VersionsResponse>(`/sessions/${id}/versions`),
  versionReport: (id: string, version: number) => request<VersionReportResponse>(`/sessions/${id}/versions/${version}`),
  rescore: (id: string, note = '重新评分') =>
    request<RescoreResponse>(`/sessions/${id}/rescore`, { method: 'POST', body: JSON.stringify({ note }) }),
  recordings: (id: string) => request<{ recordings: RecordingRow[] }>(`/sessions/${id}/recordings`),
  recordingAudio: async (id: string) => {
    const res = await rawRequest(`/recordings/${id}/audio`)
    return res.blob()
  },
  validation: (id: string) => request<ValidationResponse>(`/sessions/${id}/validation`),
  tts: async (text: string, voice?: string) => {
    const res = await rawRequest('/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, voice }),
    })
    return { blob: await res.blob(), engine: res.headers.get('x-ifg-tts-engine') ?? '' }
  },
  analyzeImage: async (file: File, prompt: string, sessionId?: string) => {
    const form = new FormData()
    form.append('image', file)
    form.append('prompt', prompt)
    if (sessionId) form.append('sessionId', sessionId)
    const res = await rawRequest('/vision/analyze', { method: 'POST', body: form })
    return parseJsonBody(await res.text()) as { ok: boolean; text: string; model: string; usage: { input: number; output: number } }
  },
  ttsSettings: () => request<TtsSettingsResponse>('/settings/tts'),
  saveTtsSettings: (warnOnFirst: boolean) => request<{ ok: boolean; warnOnFirst: boolean }>('/settings/tts', { method: 'PUT', body: JSON.stringify({ warnOnFirst }) }),
  verifyCitations: (id: string) => request<CitationVerificationResponse>(`/sessions/${id}/verify-citations`, { method: 'POST', body: '{}' }),
  compareSessions: (a: string, b: string) => request<SessionCompareResponse>(`/sessions/${a}/compare/${b}`),
  compareVersions: (id: string, from: number, to: number) =>
    request<VersionCompareResponse>(`/sessions/${id}/versions/compare?from=${from}&to=${to}`),
  timeline: (id: string, audience: 'candidate' | 'debug' = 'debug') => request<{ events: TimelineEvent[] }>(`/sessions/${id}/timeline?audience=${audience}`),
  codePool: () => request<CodePoolStatus>('/code/pool'),
  codeLanguages: () => request<CodeLanguagesResponse>('/code/languages'),
  codeQuota: () => request<CodeQuotaSnapshot>('/code/quota'),
  pricing: () => request<PricingResponse>('/settings/pricing'),
  savePricing: (body: { ttsPer1kChars?: number; asrPerMinute?: number }) =>
    request<{ ok: boolean; voice: VoicePrices }>('/settings/pricing', { method: 'PUT', body: JSON.stringify(body) }),
  kbTopics: (collections?: string[], kind: 'technical' | 'project' | 'all' = 'all') =>
    request<KbTopicsResponse>(`/kb/topics?kind=${kind}${collections?.length ? `&collections=${collections.join(',')}` : ''}`),
  rebuildKbTopics: () => request<RebuildTopicsResponse>('/kb/topics/rebuild', { method: 'POST', body: '{}' }),
  kbCuratePreview: () => request<TopicCuratePreview>('/kb/topics/curate/preview'),
  kbHierarchyPreview: () => request<TopicHierarchyPreview>('/kb/topics/hierarchy/preview'),
  kbHierarchy: () =>
    request<{ ok: boolean; error: string | null; preview?: TopicHierarchyPreview; parents: { name: string; theme: string; members: number }[] | null }>(
      '/kb/topics/hierarchy',
      { method: 'POST', body: '{}' },
    ),
  kbCurate: (limit = 40) =>
    request<{ ok: boolean; proposal: TopicProposal | null; preview?: TopicCuratePreview; error?: string }>('/kb/topics/curate', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    }),
  kbProposals: () => request<{ proposals: TopicProposal[] }>('/kb/topics/proposals'),
  decideKbProposal: (id: string, accept: boolean) =>
    request<{ ok: boolean; merges?: number; renames?: number; hidden?: number; parents?: number; linked?: number }>(`/kb/topics/proposals/${id}/decision`, {
      method: 'POST',
      body: JSON.stringify({ accept }),
    }),
  kbTopicMerges: (limit = 50) => request<{ suggestions: TopicMergeSuggestion[] }>(`/kb/topics/merges?limit=${limit}`),
  decideKbTopicMerge: (id: string, accept: boolean) =>
    request<{ ok: boolean; topic?: StoredTopic }>(`/kb/topics/merges/${id}/decision`, { method: 'POST', body: JSON.stringify({ accept }) }),
  acceptKbTopicMerges: (minScore = 0.8) =>
    request<{ ok: boolean; applied: number; pending: number }>('/kb/topics/merges/batch', { method: 'POST', body: JSON.stringify({ minScore }) }),
  undoKbTopicMerge: (id: string) =>
    request<{ ok: boolean; topic?: StoredTopic }>(`/kb/topics/merges/${id}/undo`, { method: 'POST', body: '{}' }),
  recentKbTopicMerges: (limit = 5) => request<{ merges: TopicMergeSuggestion[] }>(`/kb/topics/merges/recent?limit=${limit}`),
  mergeKbTopics: (intoId: string, fromId: string) =>
    request<{ ok: boolean; topic: StoredTopic }>('/kb/topics/merge', { method: 'POST', body: JSON.stringify({ intoId, fromId }) }),
  updateKbTopic: (id: string, patch: { displayName?: string; status?: 'active' | 'ignored'; importance?: number; note?: string }) =>
    request<{ ok: boolean; topic: StoredTopic }>(`/kb/topics/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  resetCodeQuota: () => request<{ ok: boolean }>('/code/quota/reset', { method: 'POST', body: '{}' }),
  code: (id: string, code: string, language: 'python' | 'javascript' | 'cpp' | 'java' = 'python') => request<CodeRunResponse>(`/sessions/${id}/code`, { method: 'POST', body: JSON.stringify({ code, language }) }),
  asrBenchLast: () => request<{ result: AsrBenchSummary | null }>('/asr/bench/last'),
  saveAsrBench: (result: AsrBenchSummary) => request<{ ok: boolean }>('/asr/bench/last', { method: 'PUT', body: JSON.stringify({ result }) }),
  asrBench: (dir: string) => request<AsrBenchResponse>(`/asr/bench?dir=${encodeURIComponent(dir)}`),
  asrCer: (reference: string, hypothesis: string) =>
    request<{ cer: number }>('/asr/cer', { method: 'POST', body: JSON.stringify({ reference, hypothesis }) }),
  asr: (id: string, text?: string) =>
    request<AsrTranscribeResponse>('/asr/transcribe', { method: 'POST', body: JSON.stringify({ sessionId: id, text }) }),
  transcribeAudio: async (blob: Blob, sessionId: string, durationSec = 0, questionId?: string) => {
    const form = new FormData()
    // The filename must match the container: the ASR provider sniffs it, and the WAV
    // recorder used to upload audio/wav under a .webm name.
    const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') || blob.type.includes('m4a') ? 'm4a' : 'webm'
    form.append('audio', blob, `answer.${ext}`)
    form.append('sessionId', sessionId)
    form.append('durationSec', String(durationSec))
    if (questionId) form.append('questionId', questionId)
    return postForm('/asr/transcribe', form)
  },
  exportLineage: async () => {
    const res = await rawRequest('/lineage/export')
    return res.blob()
  },
  calls: (sessionId?: string) => request<CallsResponse>(`/lineage/calls${sessionId ? `?sessionId=${sessionId}` : ''}`),
  claims: () => request<{ claims: ClaimRow[] }>('/lineage/claims'),
  lineageExport: () => request<Record<string, unknown>>('/lineage/export'),
  lineageStats: () => request<LineageStatsResponse>('/lineage/stats'),
  lineageSearch: (q: string) => request<LineageSearchResponse>(`/lineage/search?q=${encodeURIComponent(q)}`),
  lineageGraph: (from?: string, depth = 2) => request<LineageGraphResponse>(`/lineage/graph?depth=${depth}${from ? `&from=${encodeURIComponent(from)}` : ''}`),
  lineagePayload: (id: string) =>
    request<{ request: string; response: string; thinking: string }>(`/lineage/calls/${encodeURIComponent(id)}/payload`),
  providers: () => request<ProvidersResponse>('/providers'),
  createProvider: (input: ProviderInput) =>
    request<{ ok: boolean; provider: CreatedProviderRow }>('/providers', { method: 'POST', body: JSON.stringify(input) }),
  probeProvider: (id: string) => request<ProbeResponse>(`/providers/${id}/probe`, { method: 'POST', body: '{}' }),
  providerKeyHistory: (id: string) => request<{ history: KeyHistoryEntry[] }>(`/providers/${id}/key-history`),
  updateProviderKey: (id: string, key: string) => request<{ ok: boolean }>(`/providers/${id}`, { method: 'PUT', body: JSON.stringify({ key }) }),
  deleteProvider: (id: string) => request<{ ok: boolean }>(`/providers/${id}`, { method: 'DELETE' }),
  setCapabilityRoute: (key: string, providerId: string, engine: string, model: string, locality: string) =>
    request<{ ok: boolean; routes: Record<string, CapabilityRoute> }>(`/capability-routes/${key}`, { method: 'PUT', body: JSON.stringify({ providerId, engine, model, locality }) }),
  heatmap: () => request<HeatmapResponse>('/heatmap'),
  kb: () => request<KbResponse>('/kb/collections'),
  webSnapshots: (q = '') => request<{ snapshots: WebSnapshotRow[] }>(`/web/snapshots${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  webSnapshot: (id: string) => request<{ snapshot: WebSnapshotDetail }>(`/web/snapshots/${id}`),
  kbRef: (id: string) => request<KbRefResponse>(`/kb/refs/${encodeURIComponent(id)}`),
  kbSearch: (q: string, topK = 8, collection?: string) =>
    request<KbSearchResponse>(`/kb/search?q=${encodeURIComponent(q)}&topK=${topK}${collection ? `&collection=${encodeURIComponent(collection)}` : ''}`),
  kbImportUrl: (input: { url: string; collectionId: string; title?: string }) =>
    request<{ ok: boolean; snapshot: string; documentId: string; chunks: number }>('/kb/import-url', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  kbImport: (input: { collectionId: string; path: string; title: string; content: string }) =>
    request<{ documentId: string; chunks: string[]; shared: boolean }>('/kb/import', { method: 'POST', body: JSON.stringify(input) }),
  kbImportFile: async (file: File, collectionId: string, useCloudOcr = false) => {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('collectionId', collectionId)
    if (useCloudOcr) form.append('useCloudOcr', 'true')
    return postForm('/kb/import-file', form)
  },
  deleteKbDocument: (id: string) => request<{ ok: boolean }>(`/kb/documents/${id}`, { method: 'DELETE' }),
  documentChunks: (id: string) => request<DocumentChunksResponse>(`/kb/documents/${id}/chunks`),
  sharedCollectionHistory: (collection: string) =>
    request<{ versions: SharedDocVersionRow[] }>(`/kb/shared/versions?collection=${encodeURIComponent(collection)}`),
  sharedDocumentHistory: (id: string) => request<{ versions: SharedDocVersionRow[] }>(`/kb/shared/documents/${id}/history`),
  sharedVersionDiff: (id: string) => request<SharedVersionDiff>(`/kb/shared/versions/${id}/diff`),
  restoreSharedVersion: (id: string) =>
    request<{ ok: boolean; document: SharedDocumentRow }>(`/kb/shared/versions/${id}/restore`, { method: 'POST', body: '{}' }),
  sharedDocumentChunks: (id: string) => request<{ chunks: KbChunkRow[] }>(`/kb/shared/documents/${id}/chunks`),
  profiles: () => request<ProfilesResponse>('/profiles'),
  runtimeInfo: () => request<AdminRuntimeInfo>('/admin/runtime/info'),
  probeRuntime: (kind: 'asr' | 'embed' | 'tts' | 'search' | 'fetch') =>
    request<RuntimeProbeResponse>('/admin/runtime/probe', { method: 'POST', body: JSON.stringify({ kind }) }),
  adminSettings: () => request<AdminSettingsResponse>('/admin/settings'),
  saveAdminSettings: (settings: Record<string, string | boolean | number>) =>
    request<{ ok: boolean; settings: AdminSettingsResponse['settings'] }>('/admin/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  createProfile: (input: { name: string; title?: string; role?: 'admin' | 'member'; pin?: string }) =>
    request<CreateProfileResponse>('/profiles', { method: 'POST', body: JSON.stringify(input) }),
  updateProfile: (id: string, input: { name?: string; title?: string; role?: 'admin' | 'member' }) =>
    request<CreateProfileResponse>(`/profiles/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteProfile: (id: string, pin?: string) =>
    request<{ ok: boolean }>(`/profiles/${id}`, { method: 'DELETE', body: JSON.stringify(pin ? { pin } : {}) }),
  resetPin: (id: string, pin: string) =>
    request<{ ok: boolean }>(`/profiles/${id}/reset-pin`, { method: 'POST', body: JSON.stringify({ pin }) }),
  restoreProfile: async (id: string, file: File) => {
    const form = new FormData()
    form.append('file', file, file.name || 'backup.tar.gz')
    return postForm(`/profiles/${id}/restore`, form)
  },
  exportProfile: async (id: string) => {
    const res = await rawRequest(`/profiles/${id}/export`)
    return res.blob()
  },
  kbAcl: (collectionId: string) => request<{ collectionId: string; acl: SharedAclRow[] }>(`/kb/collections/${collectionId}/acl`),
  kbEvalSets: () => request<KbEvalSetsResponse>('/kb/eval/sets'),
  kbGoldenRebuild: (limit = 60) =>
    request<{ ok: boolean; error: string | null; set: EvalSet | null; build: { queries: number; byCollection: { collectionId: string; queries: number }[]; skipped: { reason: string; count: number }[] }; run?: RunEvalSetResponse }>(
      '/kb/eval/golden',
      { method: 'POST', body: JSON.stringify({ limit }) },
    ),
  saveKbEvalSet: (input: { name: string; collectionId?: string; golden: GoldenQuery[] }) =>
    request<{ ok: boolean; set: EvalSet }>('/kb/eval/sets', { method: 'POST', body: JSON.stringify(input) }),
  kbEvalSet: (id: string) => request<{ set: EvalSet }>(`/kb/eval/sets/${id}`),
  deleteKbEvalSet: (id: string) => request<{ ok: boolean }>(`/kb/eval/sets/${id}`, { method: 'DELETE' }),
  runKbEvalSet: (id: string, topK = 5) =>
    request<RunEvalSetResponse>(`/kb/eval/sets/${id}/run`, { method: 'POST', body: JSON.stringify({ topK }) }),
  calibrateJudge: (labels: { sessionId: string; questionId: string; score: number }[]) =>
    request<JudgeCalibrationResponse>('/eval/judge', { method: 'POST', body: JSON.stringify({ labels }) }),
  embedInfo: () => request<EmbedInfoResponse>('/embed/info'),
  evalKb: (golden: GoldenQuery[], topK = 5, collection?: string) =>
    request<{ eval: RetrievalEval }>('/kb/eval', { method: 'POST', body: JSON.stringify({ golden, topK, collection }) }),
  exportKbAudit: async (collection?: string) => {
    const res = await rawRequest(`/kb/audit/export${collection ? `?collection=${encodeURIComponent(collection)}` : ''}`)
    return res.blob()
  },
  kbAudit: (collectionId?: string) =>
    request<{ audit: KbSharedAuditRow[] }>(`/kb/audit${collectionId ? `?collection=${collectionId}` : ''}`),
  reindexShared: (collectionId?: string) =>
    request<SharedReindexResponse>(`/kb/shared/reindex${collectionId ? `?collection=${collectionId}` : ''}`, { method: 'POST', body: '{}' }),
  reindexSharedStatus: () => request<SharedReindexStatusResponse>('/kb/shared/reindex/status'),
  reindexKb: () => request<KbReindexResponse>('/kb/reindex', { method: 'POST', body: '{}' }),
  reindexKbStatus: () => request<KbReindexStatusResponse>('/kb/reindex/status'),
  analyzeJd: (jd: string, resumeId?: string) =>
    request<{ analysis: JdAnalysis }>('/jd/analyze', { method: 'POST', body: JSON.stringify({ jd, resumeId }) }),
  settingsInbox: () => request<InboxResponse>('/settings/inbox'),
  coachQuestion: (sessionId: string, questionId: string, message: string) =>
    request<CoachQuestionResponse>(`/sessions/${sessionId}/questions/${questionId}/coach`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  wrongBook: (threshold = 70) => request<WrongBookResponse>(`/review/wrong-book?threshold=${threshold}`),
  budget: () => request<BudgetResponse>('/settings/budget'),
  saveBudget: (usd: number | null) => request<{ ok: boolean; usd: number | null }>('/settings/budget', { method: 'PUT', body: JSON.stringify({ usd }) }),
  asrGlossary: () => request<AsrGlossaryResponse>('/settings/asr-glossary'),
  saveAsrGlossary: (glossary: string) => request<{ ok: boolean; glossary: string }>('/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary }) }),
  saveInbox: (path: string, exclude?: string, include?: string) =>
    request<{ ok: boolean; path?: string; exclude?: string; include?: string; watchedDirs: string[] }>('/settings/inbox', { method: 'PUT', body: JSON.stringify({ path, exclude, include }) }),
  syncKb: () => request<KbSyncResponse>('/kb/sync', { method: 'POST', body: '{}' }),
  syncSharedKb: () => request<SharedSyncResponse>('/kb/shared/sync', { method: 'POST', body: '{}' }),
  sharedDocuments: (collection: string) =>
    request<{ documents: SharedDocumentRow[] }>(`/kb/shared/documents?collection=${encodeURIComponent(collection)}`),
  deleteSharedDocument: (id: string) => request<{ ok: boolean }>(`/kb/shared/documents/${id}`, { method: 'DELETE' }),
  importSharedFile: async (file: File, collectionId: string, useCloudOcr = false) => {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('collectionId', collectionId)
    if (useCloudOcr) form.append('useCloudOcr', 'true')
    return postForm('/kb/shared/import-file', form)
  },
  importSharedDocument: (input: { collectionId: string; path: string; title: string; content: string }) =>
    request<SharedImportResponse>('/kb/shared/documents', { method: 'POST', body: JSON.stringify(input) }),
  kbSetAcl: (collectionId: string, profileId: string, permission: 'use' | 'edit' | 'admin') =>
    request<{ ok: boolean; acl: SharedAclRow[] }>(`/kb/collections/${collectionId}/acl/${profileId}`, { method: 'PUT', body: JSON.stringify({ permission }) }),
  kbRemoveAcl: (collectionId: string, profileId: string) =>
    request<{ ok: boolean; acl: SharedAclRow[] }>(`/kb/collections/${collectionId}/acl/${profileId}`, { method: 'DELETE' }),
  memory: (opts: { sessionId?: string; limit?: number; offset?: number } = {}) => {
    const q = new URLSearchParams()
    if (opts.sessionId) q.set('sessionId', opts.sessionId)
    if (opts.limit) q.set('limit', String(opts.limit))
    if (opts.offset) q.set('offset', String(opts.offset))
    return request<MemoryResponse>(`/memory${q.toString() ? `?${q}` : ''}`)
  },
  completeReview: (id: string, rating: 'again' | 'hard' | 'good' | 'easy') =>
    request<{ ok: boolean; review: ReviewCompletion }>(`/memory/review/${id}`, { method: 'POST', body: JSON.stringify({ rating }) }),
  resumes: () => request<ResumesResponse>('/resumes'),
  resumeDoc: (id: string) => request<ResumeResponse>(`/resumes/${id}`),
  importResume: (input: { text: string; track?: string; sourceName?: string }) =>
    request<{ ok: boolean; doc: ResumeDoc; version: ResumeVersionRow | null }>('/resumes', { method: 'POST', body: JSON.stringify(input) }),
  importResumeFile: async (file: File, track = 'backend', useCloudOcr = false) => {
    const form = new FormData()
    form.append('file', file)
    form.append('track', track)
    if (useCloudOcr) form.append('useCloudOcr', 'true')
    return postForm('/resumes/import', form)
  },
  activateResume: (id: string) => request<{ ok: boolean; current: ResumeVersionRow | null }>(`/resumes/${id}/activate`, { method: 'POST', body: '{}' }),
  confirmResume: (id: string) => request<{ ok: boolean; version: ResumeVersionRow }>(`/resumes/${id}`, { method: 'PATCH', body: JSON.stringify({ confirmed: true }) }),
  updateResumeStructured: (id: string, structured: Record<string, unknown>) =>
    request<{ ok: boolean; id: string; doc: ResumeDoc; current: ResumeVersionRow | null }>(`/resumes/${id}/versions`, { method: 'POST', body: JSON.stringify({ structured }) }),
  jobs: (params: { limit?: number; job?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.limit) q.set('limit', String(params.limit))
    if (params.job) q.set('job', params.job)
    return request<AdminJobsResponse>(`/admin/jobs${q.toString() ? `?${q}` : ''}`)
  },
  exportAuditJob: (params: { q?: string; from?: string; to?: string } = {}) =>
    request<{ ok: boolean; job: string; file: string; rows: number; bytes: number }>('/admin/audit/export-job', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  adminExports: () => request<AdminExportsResponse>('/admin/exports'),
  downloadExport: async (name: string) => {
    const res = await rawRequest(`/admin/exports/${encodeURIComponent(name)}`)
    return res.blob()
  },
  exportAudit: async (params: { q?: string; from?: string; to?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.q) q.set('q', params.q)
    if (params.from) q.set('from', params.from)
    if (params.to) q.set('to', params.to)
    const res = await rawRequest(`/admin/audit/export${q.toString() ? `?${q}` : ''}`)
    return res.blob()
  },
  audit: (params: { limit?: number; offset?: number; q?: string; from?: string; to?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.limit) q.set('limit', String(params.limit))
    if (params.offset) q.set('offset', String(params.offset))
    if (params.q) q.set('q', params.q)
    if (params.from) q.set('from', params.from)
    if (params.to) q.set('to', params.to)
    return request<AdminAuditResponse>(`/admin/audit${q.toString() ? `?${q}` : ''}`)
  },
  runJobs: () => request<JobRunResponse>('/admin/jobs/run', { method: 'POST', body: '{}' }),
  retryJob: (id: string) =>
    request<JobRunResponse | { ok: boolean; job: string; file: string; rows: number; previous: Record<string, unknown> }>(`/admin/jobs/${id}/retry`, {
      method: 'POST',
      body: '{}',
    }),
  runInboxSync: () => request<JobRunResponse>('/admin/jobs/inbox', { method: 'POST', body: '{}' }),
  activateModel: (id: string) => request<ActivateModelResponse>(`/models/${id}/activate`, { method: 'POST', body: '{}' }),
  modelCatalog: () => request<ModelCatalogResponse>('/models/catalog'),
  installModel: (id: string) => request<{ ok: boolean; model: ModelRow | null }>(`/models/catalog/${id}/install`, { method: 'POST', body: '{}' }),
  models: () => request<{ models: ModelRow[] }>('/models'),
  addModel: (input: { name: string; capability: string; url: string; sha256?: string }) =>
    request<{ model: ModelRow }>('/models', { method: 'POST', body: JSON.stringify(input) }),
  downloadModel: (id: string) => request<{ ok: boolean; model: ModelRow | null }>(`/models/${id}/download`, { method: 'POST', body: '{}' }),
  pauseModel: (id: string) => request<{ ok: boolean; model: ModelRow | null }>(`/models/${id}/pause`, { method: 'POST', body: '{}' }),
  removeModel: (id: string) => request<{ ok: boolean }>(`/models/${id}`, { method: 'DELETE' }),
  retention: () => request<RetentionResponse>('/settings/retention'),
  saveRetention: (input: Record<string, number | null>) =>
    request<{ ok: boolean; policy: RetentionPolicy; stats: RetentionStats }>('/settings/retention', { method: 'PUT', body: JSON.stringify(input) }),
  runRetention: () => request<{ ok: boolean; policy: RetentionPolicy; result: Record<RetentionCategory | 'orphan', number>; stats: RetentionStats }>('/admin/retention/run', { method: 'POST', body: '{}' }),
  updateMemoryBlock: (id: string, body: string) => request<{ ok: boolean; block: MemoryBlockRow }>(`/memory/blocks/${id}`, { method: 'PATCH', body: JSON.stringify({ body }) }),
  deleteMemoryBlock: (id: string) => request<{ ok: boolean }>(`/memory/blocks/${id}`, { method: 'DELETE' }),
  addReflection: (text: string, tags: string[] = ['手动']) =>
    request<{ id: string; text: string; session_id: string; tags: string; created_at: string }>('/memory/reflections', { method: 'POST', body: JSON.stringify({ text, tags }) }),
}

export interface LiveEvent {
  seq: number
  at: string
  sessionId?: string
  runId?: string
  audience?: string
  type: string
  [key: string]: any
}


/**
 * Idempotency key for one user action.
 *
 * The caller generates it once per submit and reuses it if that submit is retried; a fresh
 * submit gets a fresh key. `crypto.randomUUID` is available in every browser this app targets.
 */
export function newRequestKey(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  }
}

/** Minimal SSE client over fetch, because EventSource cannot set the profile header. */
export async function streamSessionEvents(
  sessionId: string,
  audience: 'candidate' | 'debug',
  onEvent: (event: LiveEvent) => void,
  signal: AbortSignal,
  fromSeq = 0,
  onOpen?: () => void,
): Promise<void> {
  const res = await fetch(`${BASE}/sessions/${sessionId}/events?audience=${audience}&fromSeq=${fromSeq}`, {
    headers: { accept: 'text/event-stream', 'x-ifg-profile': currentProfile(), ...authHeaders() },
    signal,
  })
  if (!res.ok || !res.body) {
    if (res.status === 401) {
      let code = ''
      try {
        code = (await res.json())?.code ?? ''
      } catch {
        /* body may be empty */
      }
      if (code === 'invalid_profile_token') {
        try {
          window.localStorage.removeItem('ifg-profile-token')
          notifyAuth()
        } catch {
          /* ignore */
        }
      }
    }
    throw Object.assign(new Error(`SSE HTTP ${res.status}`), { status: res.status })
  }
  onOpen?.()
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx = buffer.indexOf('\n\n')
    while (idx >= 0) {
      const block = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      const dataLines = block
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
      if (dataLines.length) {
        try {
          onEvent(JSON.parse(dataLines.join('\n')) as LiveEvent)
        } catch {
          /* ignore malformed event */
        }
      }
      idx = buffer.indexOf('\n\n')
    }
  }
}
