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
  EndResponse,
  ReportResponse,
  SessionsResponse,
  UnlockResponse,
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
  const text = await res.text()
  let data: any
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { message: text }
  }
  if (res.status === 401 && data?.code === 'invalid_profile_token') {
    try {
      window.localStorage.removeItem('ifg-profile-token')
      notifyAuth()
    } catch {
      /* ignore */
    }
  }
  if (!res.ok) throw Object.assign(new Error(data?.message ?? `HTTP ${res.status}`), { status: res.status, data })
  return data as T
}

export const api = {
  storage: () => request<any>('/system/storage'),
  health: () => request<HealthResponse>('/health'),
  onboarding: async (input: { name: string; title?: string; pin?: string }) => {
    const out = await request<any>('/onboarding', { method: 'POST', body: JSON.stringify(input) })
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
  egress: () => request<any>('/egress'),
  tokens: () => request<any>('/auth/tokens'),
  revokeDevice: (jti: string) => request<any>(`/auth/tokens/${jti}/revoke`, { method: 'POST', body: '{}' }),
  mcpServers: () => request<any>('/mcp/servers'),
  addMcpServer: (input: { name: string; url: string; token?: string }) =>
    request<any>('/mcp/servers', { method: 'POST', body: JSON.stringify(input) }),
  removeMcpServer: (id: string) => request<any>(`/mcp/servers/${id}`, { method: 'DELETE' }),
  probeMcpServer: (id: string) => request<any>(`/mcp/servers/${id}/probe`, { method: 'POST', body: '{}' }),
  callMcpTool: (id: string, tool: string, args: Record<string, any> = {}) => request<any>(`/mcp/servers/${id}/call`, { method: 'POST', body: JSON.stringify({ tool, arguments: args }) }),
  setMcpTool: (id: string, tool: string, enabled: boolean) => request<any>(`/mcp/servers/${id}/tools/${encodeURIComponent(tool)}`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  setMcpApproval: (id: string, approvalMode: 'auto' | 'confirm') =>
    request<any>(`/mcp/servers/${id}`, { method: 'PATCH', body: JSON.stringify({ approvalMode }) }),
  approvals: (sessionId?: string) => request<any>(`/approvals${sessionId ? `?sessionId=${sessionId}` : ''}`),
  approve: (id: string, note = 'approved') => request<any>(`/approvals/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  reject: (id: string, note = 'rejected') => request<any>(`/approvals/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  rotateToken: async () => {
    const out = await request<any>('/auth/rotate', { method: 'POST', body: '{}' })
    try {
      window.localStorage.setItem('ifg-profile-token', out.token)
      notifyAuth()
    } catch {
      /* ignore */
    }
    return out
  },
  revokeToken: async () => {
    const out = await request<any>('/auth/revoke', { method: 'POST', body: '{}' })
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
  agents: () => request<any>('/agents'),
  bootstrap: () => request<BootstrapResponse>('/bootstrap'),
  assistantChat: (message: string) => request<any>('/assistant/chat', { method: 'POST', body: JSON.stringify({ message }) }),
  overview: () => request<any>('/overview'),
  searchSessions: (q: string) => request<any>(`/sessions/search?q=${encodeURIComponent(q)}`),
  sessions: (archived = false) => request<SessionsResponse>(`/sessions${archived ? '?archived=1' : ''}`),
  purgeSession: (id: string) => request<any>(`/sessions/${id}/purge`, { method: 'DELETE' }),
  archiveSession: (id: string, archived = true) => request<any>(`/sessions/${id}/archive?archived=${archived ? '1' : '0'}`, { method: 'POST', body: '{}' }),
  retrySession: (id: string, sameQuestions = true) => request<any>(`/sessions/${id}/retry`, { method: 'POST', body: JSON.stringify({ sameQuestions }) }),
  session: (id: string) => request<SessionResponse>(`/sessions/${id}`),
  start: (config: any) => request<any>('/sessions', { method: 'POST', body: JSON.stringify({ config }) }),
  answer: (id: string, text: string, questionId?: string) =>
    request<AnswerResponse>(`/sessions/${id}/answers`, { method: 'POST', body: JSON.stringify({ text, inputMode: 'text', questionId }) }),
  hint: (id: string) => request<any>(`/sessions/${id}/hints`, { method: 'POST', body: '{}' }),
  end: (id: string) => request<EndResponse>(`/sessions/${id}/end`, { method: 'POST', body: '{}' }),
  pause: (id: string) => request<any>(`/sessions/${id}/pause`, { method: 'POST', body: '{}' }),
  compareResumes: (from: string, to: string) => request<any>(`/resumes/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  resume: (id: string) => request<any>(`/sessions/${id}/resume`, { method: 'POST', body: '{}' }),
  report: (id: string) => request<ReportResponse>(`/sessions/${id}/report`),
  reportExportUrl: (id: string, fmt: 'html' | 'pdf') => `${BASE}/sessions/${id}/report.${fmt}`,
  verifyVersion: (id: string, version: number) => request<any>(`/sessions/${id}/versions/${version}/verify`),
  activateVersion: (id: string, version: number) => request<any>(`/sessions/${id}/versions/${version}/activate`, { method: 'POST', body: '{}' }),
  versions: (id: string) => request<any>(`/sessions/${id}/versions`),
  versionReport: (id: string, version: number) => request<any>(`/sessions/${id}/versions/${version}`),
  rescore: (id: string, note = '重新评分') =>
    request<any>(`/sessions/${id}/rescore`, { method: 'POST', body: JSON.stringify({ note }) }),
  recordings: (id: string) => request<any>(`/sessions/${id}/recordings`),
  recordingAudio: async (id: string) => {
    const res = await fetch(`${BASE}/recordings/${id}/audio`, { headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.blob()
  },
  validation: (id: string) => request<any>(`/sessions/${id}/validation`),
  tts: async (text: string, voice?: string) => {
    const res = await fetch(`${BASE}/tts`, {
      method: 'POST',
      headers: { 'x-ifg-profile': currentProfile(), ...authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ text, voice }),
    })
    if (!res.ok) {
      const detail = await res.json().catch(() => null)
      throw new Error(detail?.message ?? `HTTP ${res.status}`)
    }
    return { blob: await res.blob(), engine: res.headers.get('x-ifg-tts-engine') ?? '' }
  },
  analyzeImage: async (file: File, prompt: string, sessionId?: string) => {
    const form = new FormData()
    form.append('image', file)
    form.append('prompt', prompt)
    if (sessionId) form.append('sessionId', sessionId)
    const res = await fetch(`${BASE}/vision/analyze`, {
      method: 'POST',
      headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() },
      body: form,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.message ?? `HTTP ${res.status}`)
    return data as { ok: boolean; text: string; model: string; usage: { input: number; output: number } }
  },
  ttsSettings: () => request<any>('/settings/tts'),
  saveTtsSettings: (warnOnFirst: boolean) => request<any>('/settings/tts', { method: 'PUT', body: JSON.stringify({ warnOnFirst }) }),
  verifyCitations: (id: string) => request<any>(`/sessions/${id}/verify-citations`, { method: 'POST', body: '{}' }),
  compareSessions: (a: string, b: string) => request<any>(`/sessions/${a}/compare/${b}`),
  compareVersions: (id: string, from: number, to: number) =>
    request<any>(`/sessions/${id}/versions/compare?from=${from}&to=${to}`),
  timeline: (id: string, audience: 'candidate' | 'debug' = 'debug') => request<any>(`/sessions/${id}/timeline?audience=${audience}`),
  codePool: () => request<any>('/code/pool'),
  codeLanguages: () => request<any>('/code/languages'),
  codeQuota: () => request<any>('/code/quota'),
  pricing: () => request<any>('/settings/pricing'),
  savePricing: (body: { ttsPer1kChars?: number; asrPerMinute?: number }) =>
    request<any>('/settings/pricing', { method: 'PUT', body: JSON.stringify(body) }),
  kbTopics: (collections?: string[], kind: 'technical' | 'project' | 'all' = 'all') =>
    request<any>(`/kb/topics?kind=${kind}${collections?.length ? `&collections=${collections.join(',')}` : ''}`),
  rebuildKbTopics: () => request<any>('/kb/topics/rebuild', { method: 'POST', body: '{}' }),
  kbCuratePreview: () => request<any>('/kb/topics/curate/preview'),
  kbCurate: (limit = 40) => request<any>('/kb/topics/curate', { method: 'POST', body: JSON.stringify({ limit }) }),
  kbProposals: () => request<any>('/kb/topics/proposals'),
  decideKbProposal: (id: string, accept: boolean) =>
    request<any>(`/kb/topics/proposals/${id}/decision`, { method: 'POST', body: JSON.stringify({ accept }) }),
  kbTopicMerges: (limit = 50) => request<any>(`/kb/topics/merges?limit=${limit}`),
  decideKbTopicMerge: (id: string, accept: boolean) =>
    request<any>(`/kb/topics/merges/${id}/decision`, { method: 'POST', body: JSON.stringify({ accept }) }),
  acceptKbTopicMerges: (minScore = 0.8) => request<any>('/kb/topics/merges/batch', { method: 'POST', body: JSON.stringify({ minScore }) }),
  undoKbTopicMerge: (id: string) => request<any>(`/kb/topics/merges/${id}/undo`, { method: 'POST', body: '{}' }),
  recentKbTopicMerges: (limit = 5) => request<any>(`/kb/topics/merges/recent?limit=${limit}`),
  mergeKbTopics: (intoId: string, fromId: string) => request<any>('/kb/topics/merge', { method: 'POST', body: JSON.stringify({ intoId, fromId }) }),
  updateKbTopic: (id: string, patch: { displayName?: string; status?: 'active' | 'ignored'; importance?: number; note?: string }) =>
    request<any>(`/kb/topics/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  resetCodeQuota: () => request<any>('/code/quota/reset', { method: 'POST', body: '{}' }),
  code: (id: string, code: string, language: 'python' | 'javascript' | 'cpp' | 'java' = 'python') => request<any>(`/sessions/${id}/code`, { method: 'POST', body: JSON.stringify({ code, language }) }),
  asrBenchLast: () => request<any>('/asr/bench/last'),
  saveAsrBench: (result: any) => request<any>('/asr/bench/last', { method: 'PUT', body: JSON.stringify({ result }) }),
  asrBench: (dir: string) => request<any>(`/asr/bench?dir=${encodeURIComponent(dir)}`),
  asrCer: (reference: string, hypothesis: string) => request<any>('/asr/cer', { method: 'POST', body: JSON.stringify({ reference, hypothesis }) }),
  asr: (id: string, text?: string) => request<any>('/asr/transcribe', { method: 'POST', body: JSON.stringify({ sessionId: id, text }) }),
  transcribeAudio: async (blob: Blob, sessionId: string, durationSec = 0, questionId?: string) => {
    const form = new FormData()
    form.append('audio', blob, blob.type.includes('ogg') ? 'answer.ogg' : 'answer.webm')
    form.append('sessionId', sessionId)
    form.append('durationSec', String(durationSec))
    if (questionId) form.append('questionId', questionId)
    const res = await fetch(`${BASE}/asr/transcribe`, {
      method: 'POST',
      headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() },
      body: form,
    })
    const text = await res.text()
    let data: any = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { message: text }
    }
    if (!res.ok) throw Object.assign(new Error(data?.message ?? `HTTP ${res.status}`), { status: res.status })
    return data
  },
  exportLineage: async () => {
    const res = await fetch(`${BASE}/lineage/export`, { headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.blob()
  },
  calls: (sessionId?: string) => request<CallsResponse>(`/lineage/calls${sessionId ? `?sessionId=${sessionId}` : ''}`),
  claims: () => request<any>('/lineage/claims'),
  lineageExport: () => request<any>('/lineage/export'),
  lineageStats: () => request<any>('/lineage/stats'),
  lineageSearch: (q: string) => request<any>(`/lineage/search?q=${encodeURIComponent(q)}`),
  lineageGraph: (from?: string, depth = 2) => request<any>(`/lineage/graph?depth=${depth}${from ? `&from=${encodeURIComponent(from)}` : ''}`),
  providers: () => request<any>('/providers'),
  createProvider: (input: any) => request<any>('/providers', { method: 'POST', body: JSON.stringify(input) }),
  probeProvider: (id: string) => request<any>(`/providers/${id}/probe`, { method: 'POST', body: '{}' }),
  providerKeyHistory: (id: string) => request<any>(`/providers/${id}/key-history`),
  updateProviderKey: (id: string, key: string) => request<any>(`/providers/${id}`, { method: 'PUT', body: JSON.stringify({ key }) }),
  deleteProvider: (id: string) => request<any>(`/providers/${id}`, { method: 'DELETE' }),
  setCapabilityRoute: (key: string, providerId: string, engine: string, model: string, locality: string) =>
    request<any>(`/capability-routes/${key}`, { method: 'PUT', body: JSON.stringify({ providerId, engine, model, locality }) }),
  heatmap: () => request<HeatmapResponse>('/heatmap'),
  kb: () => request<KbResponse>('/kb/collections'),
  webSnapshots: (q = '') => request<any>(`/web/snapshots${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  webSnapshot: (id: string) => request<any>(`/web/snapshots/${id}`),
  kbRef: (id: string) => request<any>(`/kb/refs/${encodeURIComponent(id)}`),
  kbSearch: (q: string, topK = 8, collection?: string) =>
    request<any>(`/kb/search?q=${encodeURIComponent(q)}&topK=${topK}${collection ? `&collection=${encodeURIComponent(collection)}` : ''}`),
  kbImportUrl: (input: { url: string; collectionId: string; title?: string }) =>
    request<any>('/kb/import-url', { method: 'POST', body: JSON.stringify(input) }),
  kbImport: (input: { collectionId: string; path: string; title: string; content: string }) =>
    request<any>('/kb/import', { method: 'POST', body: JSON.stringify(input) }),
  kbImportFile: async (file: File, collectionId: string, useCloudOcr = false) => {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('collectionId', collectionId)
    if (useCloudOcr) form.append('useCloudOcr', 'true')
    const res = await fetch(`${BASE}/kb/import-file`, { method: 'POST', headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() }, body: form })
    const text = await res.text()
    let data: any = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { message: text }
    }
    if (!res.ok) throw Object.assign(new Error(data?.message ?? `HTTP ${res.status}`), { status: res.status })
    return data
  },
  deleteKbDocument: (id: string) => request<any>(`/kb/documents/${id}`, { method: 'DELETE' }),
  documentChunks: (id: string) => request<any>(`/kb/documents/${id}/chunks`),
  sharedCollectionHistory: (collection: string) => request<any>(`/kb/shared/versions?collection=${encodeURIComponent(collection)}`),
  sharedDocumentHistory: (id: string) => request<any>(`/kb/shared/documents/${id}/history`),
  sharedVersionDiff: (id: string) => request<any>(`/kb/shared/versions/${id}/diff`),
  restoreSharedVersion: (id: string) => request<any>(`/kb/shared/versions/${id}/restore`, { method: 'POST', body: '{}' }),
  sharedDocumentChunks: (id: string) => request<any>(`/kb/shared/documents/${id}/chunks`),
  profiles: () => request<ProfilesResponse>('/profiles'),
  runtimeInfo: () => request<any>('/admin/runtime/info'),
  probeRuntime: (kind: 'asr' | 'embed' | 'tts' | 'search' | 'fetch') => request<any>('/admin/runtime/probe', { method: 'POST', body: JSON.stringify({ kind }) }),
  adminSettings: () => request<any>('/admin/settings'),
  saveAdminSettings: (settings: Record<string, string | boolean | number>) => request<any>('/admin/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  createProfile: (input: { name: string; title?: string; role?: 'admin' | 'member'; pin?: string }) =>
    request<any>('/profiles', { method: 'POST', body: JSON.stringify(input) }),
  updateProfile: (id: string, input: { name?: string; title?: string; role?: 'admin' | 'member' }) =>
    request<any>(`/profiles/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteProfile: (id: string, pin?: string) =>
    request<any>(`/profiles/${id}`, { method: 'DELETE', body: JSON.stringify(pin ? { pin } : {}) }),
  resetPin: (id: string, pin: string) => request<any>(`/profiles/${id}/reset-pin`, { method: 'POST', body: JSON.stringify({ pin }) }),
  restoreProfile: async (id: string, file: File) => {
    const form = new FormData()
    form.append('file', file, file.name || 'backup.tar.gz')
    const res = await fetch(`${BASE}/profiles/${id}/restore`, { method: 'POST', headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() }, body: form })
    const text = await res.text()
    let data: any = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { message: text }
    }
    if (!res.ok) throw Object.assign(new Error(data?.message ?? `HTTP ${res.status}`), { status: res.status })
    return data
  },
  exportProfile: async (id: string) => {
    const res = await fetch(`${BASE}/profiles/${id}/export`, { headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.blob()
  },
  kbAcl: (collectionId: string) => request<any>(`/kb/collections/${collectionId}/acl`),
  kbEvalSets: () => request<any>('/kb/eval/sets'),
  saveKbEvalSet: (input: { name: string; collectionId?: string; golden: { query: string; relevant: string[] }[] }) => request<any>('/kb/eval/sets', { method: 'POST', body: JSON.stringify(input) }),
  kbEvalSet: (id: string) => request<any>(`/kb/eval/sets/${id}`),
  deleteKbEvalSet: (id: string) => request<any>(`/kb/eval/sets/${id}`, { method: 'DELETE' }),
  runKbEvalSet: (id: string, topK = 5) => request<any>(`/kb/eval/sets/${id}/run`, { method: 'POST', body: JSON.stringify({ topK }) }),
  calibrateJudge: (labels: { sessionId: string; questionId: string; score: number }[]) => request<any>('/eval/judge', { method: 'POST', body: JSON.stringify({ labels }) }),
  embedInfo: () => request<any>('/embed/info'),
  evalKb: (golden: { query: string; relevant: string[] }[], topK = 5, collection?: string) => request<any>('/kb/eval', { method: 'POST', body: JSON.stringify({ golden, topK, collection }) }),
  exportKbAudit: async (collection?: string) => {
    const res = await fetch(`${BASE}/kb/audit/export${collection ? `?collection=${encodeURIComponent(collection)}` : ''}`, { headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.blob()
  },
  kbAudit: (collectionId?: string) => request<any>(`/kb/audit${collectionId ? `?collection=${collectionId}` : ''}`),
  reindexShared: (collectionId?: string) => request<any>(`/kb/shared/reindex${collectionId ? `?collection=${collectionId}` : ''}`, { method: 'POST', body: '{}' }),
  reindexKb: () => request<any>('/kb/reindex', { method: 'POST', body: '{}' }),
  analyzeJd: (jd: string, resumeId?: string) => request<any>('/jd/analyze', { method: 'POST', body: JSON.stringify({ jd, resumeId }) }),
  settingsInbox: () => request<any>('/settings/inbox'),
  coachQuestion: (sessionId: string, questionId: string, message: string) => request<any>(`/sessions/${sessionId}/questions/${questionId}/coach`, { method: 'POST', body: JSON.stringify({ message }) }),
  wrongBook: (threshold = 70) => request<any>(`/review/wrong-book?threshold=${threshold}`),
  budget: () => request<any>('/settings/budget'),
  saveBudget: (usd: number | null) => request<any>('/settings/budget', { method: 'PUT', body: JSON.stringify({ usd }) }),
  asrGlossary: () => request<any>('/settings/asr-glossary'),
  saveAsrGlossary: (glossary: string) => request<any>('/settings/asr-glossary', { method: 'PUT', body: JSON.stringify({ glossary }) }),
  saveInbox: (path: string, exclude?: string, include?: string) => request<any>('/settings/inbox', { method: 'PUT', body: JSON.stringify({ path, exclude, include }) }),
  syncKb: () => request<any>('/kb/sync', { method: 'POST', body: '{}' }),
  syncSharedKb: () => request<any>('/kb/shared/sync', { method: 'POST', body: '{}' }),
  sharedDocuments: (collection: string) => request<any>(`/kb/shared/documents?collection=${encodeURIComponent(collection)}`),
  deleteSharedDocument: (id: string) => request<any>(`/kb/shared/documents/${id}`, { method: 'DELETE' }),
  importSharedFile: async (file: File, collectionId: string, useCloudOcr = false) => {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('collectionId', collectionId)
    if (useCloudOcr) form.append('useCloudOcr', 'true')
    const res = await fetch(`${BASE}/kb/shared/import-file`, { method: 'POST', headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() }, body: form })
    const text = await res.text()
    let data: any = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { message: text }
    }
    if (!res.ok) throw Object.assign(new Error(data?.message ?? `HTTP ${res.status}`), { status: res.status })
    return data
  },
  importSharedDocument: (input: { collectionId: string; path: string; title: string; content: string }) =>
    request<any>('/kb/shared/documents', { method: 'POST', body: JSON.stringify(input) }),
  kbSetAcl: (collectionId: string, profileId: string, permission: 'use' | 'edit' | 'admin') =>
    request<any>(`/kb/collections/${collectionId}/acl/${profileId}`, { method: 'PUT', body: JSON.stringify({ permission }) }),
  kbRemoveAcl: (collectionId: string, profileId: string) =>
    request<any>(`/kb/collections/${collectionId}/acl/${profileId}`, { method: 'DELETE' }),
  memory: (opts: { sessionId?: string; limit?: number; offset?: number } = {}) => {
    const q = new URLSearchParams()
    if (opts.sessionId) q.set('sessionId', opts.sessionId)
    if (opts.limit) q.set('limit', String(opts.limit))
    if (opts.offset) q.set('offset', String(opts.offset))
    return request<any>(`/memory${q.toString() ? `?${q}` : ''}`)
  },
  completeReview: (id: string, rating: 'again' | 'hard' | 'good' | 'easy') =>
    request<any>(`/memory/review/${id}`, { method: 'POST', body: JSON.stringify({ rating }) }),
  resumes: () => request<any>('/resumes'),
  resumeDoc: (id: string) => request<any>(`/resumes/${id}`),
  importResume: (input: { text: string; track?: string; sourceName?: string }) =>
    request<any>('/resumes', { method: 'POST', body: JSON.stringify(input) }),
  importResumeFile: async (file: File, track = 'backend', useCloudOcr = false) => {
    const form = new FormData()
    form.append('file', file)
    form.append('track', track)
    if (useCloudOcr) form.append('useCloudOcr', 'true')
    const res = await fetch(`${BASE}/resumes/import`, { method: 'POST', headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() }, body: form })
    const text = await res.text()
    let data: any = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { message: text }
    }
    if (!res.ok) throw Object.assign(new Error(data?.message ?? `HTTP ${res.status}`), { status: res.status })
    return data
  },
  activateResume: (id: string) => request<any>(`/resumes/${id}/activate`, { method: 'POST', body: '{}' }),
  confirmResume: (id: string) => request<any>(`/resumes/${id}`, { method: 'PATCH', body: JSON.stringify({ confirmed: true }) }),
  updateResumeStructured: (id: string, structured: any) =>
    request<any>(`/resumes/${id}/versions`, { method: 'POST', body: JSON.stringify({ structured }) }),
  jobs: (params: { limit?: number; job?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.limit) q.set('limit', String(params.limit))
    if (params.job) q.set('job', params.job)
    return request<any>(`/admin/jobs${q.toString() ? `?${q}` : ''}`)
  },
  exportAuditJob: (params: { q?: string; from?: string; to?: string } = {}) =>
    request<any>('/admin/audit/export-job', { method: 'POST', body: JSON.stringify(params) }),
  adminExports: () => request<any>('/admin/exports'),
  downloadExport: async (name: string) => {
    const res = await fetch(`${BASE}/admin/exports/${encodeURIComponent(name)}`, { headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.blob()
  },
  exportAudit: async (params: { q?: string; from?: string; to?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.q) q.set('q', params.q)
    if (params.from) q.set('from', params.from)
    if (params.to) q.set('to', params.to)
    const res = await fetch(`${BASE}/admin/audit/export${q.toString() ? `?${q}` : ''}`, { headers: { 'x-ifg-profile': currentProfile(), ...authHeaders() } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.blob()
  },
  audit: (params: { limit?: number; offset?: number; q?: string; from?: string; to?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.limit) q.set('limit', String(params.limit))
    if (params.offset) q.set('offset', String(params.offset))
    if (params.q) q.set('q', params.q)
    if (params.from) q.set('from', params.from)
    if (params.to) q.set('to', params.to)
    return request<any>(`/admin/audit${q.toString() ? `?${q}` : ''}`)
  },
  runJobs: () => request<any>('/admin/jobs/run', { method: 'POST', body: '{}' }),
  retryJob: (id: string) => request<any>(`/admin/jobs/${id}/retry`, { method: 'POST', body: '{}' }),
  runInboxSync: () => request<any>('/admin/jobs/inbox', { method: 'POST', body: '{}' }),
  activateModel: (id: string) => request<any>(`/models/${id}/activate`, { method: 'POST', body: '{}' }),
  modelCatalog: () => request<any>('/models/catalog'),
  installModel: (id: string) => request<any>(`/models/catalog/${id}/install`, { method: 'POST', body: '{}' }),
  models: () => request<any>('/models'),
  addModel: (input: { name: string; capability: string; url: string; sha256?: string }) =>
    request<any>('/models', { method: 'POST', body: JSON.stringify(input) }),
  downloadModel: (id: string) => request<any>(`/models/${id}/download`, { method: 'POST', body: '{}' }),
  pauseModel: (id: string) => request<any>(`/models/${id}/pause`, { method: 'POST', body: '{}' }),
  removeModel: (id: string) => request<any>(`/models/${id}`, { method: 'DELETE' }),
  retention: () => request<any>('/settings/retention'),
  saveRetention: (input: Record<string, number | null>) => request<any>('/settings/retention', { method: 'PUT', body: JSON.stringify(input) }),
  runRetention: () => request<any>('/admin/retention/run', { method: 'POST', body: '{}' }),
  updateMemoryBlock: (id: string, body: string) => request<any>(`/memory/blocks/${id}`, { method: 'PATCH', body: JSON.stringify({ body }) }),
  deleteMemoryBlock: (id: string) => request<any>(`/memory/blocks/${id}`, { method: 'DELETE' }),
  addReflection: (text: string, tags: string[] = ['手动']) => request<any>('/memory/reflections', { method: 'POST', body: JSON.stringify({ text, tags }) }),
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

/** Minimal SSE client over fetch, because EventSource cannot set the profile header. */
export async function streamSessionEvents(
  sessionId: string,
  audience: 'candidate' | 'debug',
  onEvent: (event: LiveEvent) => void,
  signal: AbortSignal,
  fromSeq = 0,
): Promise<void> {
  const res = await fetch(`${BASE}/sessions/${sessionId}/events?audience=${audience}&fromSeq=${fromSeq}`, {
    headers: { accept: 'text/event-stream', 'x-ifg-profile': currentProfile(), ...authHeaders() },
    signal,
  })
  if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`)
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
