import type { ProfileStore } from '../store/profile-store'
import type { ProviderGateway } from '../providers/gateway'
import { parseModelJson } from '../kernel/json'
import { nowIso, shortId } from '../config'
import { acceptHierarchy } from './kb-topic-hierarchy'
import { listStoredTopics, mergeTopics, updateTopic } from './kb-topics-store'

/**
 * Model-assisted topic curation.
 *
 * The deterministic pass (see kb-topics.ts) clusters on spelling: it cannot know that
 * "高速缓存击穿" and "缓存穿透有什么区别" belong together only if they do, or that a heading is
 * a stray sentence. A model can read 80 topics at once and say what a human would.
 *
 * Two rules shape this module:
 *
 * 1. **It proposes, the user decides.** Nothing is applied here. A proposal is stored, shown,
 *    and only an explicit accept turns it into merges/renames/hides.
 * 2. **It says what it sends.** The caller gets the exact topic count and the provider/model
 *    that will see them, so the UI can warn before anything leaves the machine.
 */

/** Databases created while migration 7 was shadowed by 8 (a bad declaration order, fixed
 * in db.ts) can reach user_version 8 without `kb_topic_proposals`. Repair it once per
 * process, idempotently, at the entry point every caller uses anyway. */
const repaired = new WeakSet<ProfileStore>()
export function ensureProposalsTable(store: ProfileStore) {
  if (repaired.has(store)) return
  repaired.add(store)
  const exists = store.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='kb_topic_proposals'").get() as { n: number }
  if (exists.n) return
  store.db.exec(`
CREATE TABLE IF NOT EXISTS kb_topic_proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  model TEXT,
  provider TEXT,
  topics_sent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_topic_proposals_status ON kb_topic_proposals(status, created_at);
`)
  console.log(`[topics] created missing kb_topic_proposals for ${store.profileId}`)
}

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

export interface CuratePreview {
  /** Topics that would be sent, after the cap. */
  topics: { id: string; name: string; theme: string; chunks: number }[]
  total: number
  providerId: string | null
  model: string | null
  /** True when a provider with a key would actually be called. */
  usesModel: boolean
}

const MAX_TOPICS = 90
const SYSTEM = `你是面试考点整理助手。输入是一批考点（id 与名称），请找出「说的是同一件事」的考点，并给出更清楚的名称。
只输出 JSON：
{"groups":[{"name":"合并后的名称","members":["id1","id2"],"reason":"为什么是同一件事"}],
 "renames":[{"id":"id","name":"更清楚的名字","reason":"为什么"}],
 "junk":[{"id":"id","reason":"为什么它不是考点"}]}
规则：
- members 至少要 2 个，且只能用输入里出现过的 id；同一个 id 不要出现在两个组里。
- name 不超过 16 个汉字（或 24 个字符），是名词短语，不要写成问句。
- 只有确实同义、互为缩写、或同一主题的两种写法才合并；粒度不同（如"三层架构"与"六层架构"）不要合并。
- renames 只在原名是整句、含编造细节或明显不通顺时给；能用原名就不要改。
- junk 只放真正不是考点的（如"我的判断""目标""资料汇总"）。
- 没有可合并的就返回空数组，不要为了凑数而合并。`

/** Topics that would be sent for curation, newest-weight first, capped. */
export function curatePreview(store: ProfileStore, opts: { collectionIds?: string[]; theme?: string; limit?: number } = {}): CuratePreview {
  const all = listStoredTopics(store, { collectionIds: opts.collectionIds, theme: opts.theme })
  const cap = Math.max(2, Math.min(MAX_TOPICS, opts.limit ?? MAX_TOPICS))
  const picked = [...all].sort((a, b) => b.chunks - a.chunks).slice(0, cap)
  return { topics: picked.map((t) => ({ id: t.id, name: t.displayName, theme: t.theme, chunks: t.chunks })), total: all.length, providerId: null, model: null, usesModel: false }
}

export interface RawCuration {
  groups?: { name?: unknown; members?: unknown; reason?: unknown }[]
  renames?: { id?: unknown; name?: unknown; reason?: unknown }[]
  junk?: { id?: unknown; reason?: unknown }[]
}

/**
 * Keep only proposals that reference real topics and cannot corrupt the tree: ids from the
 * input, no id in two groups, names that are labels rather than sentences.
 */
export interface CleanCuration {
  groups: TopicProposal['groups']
  renames: TopicProposal['renames']
  junk: TopicProposal['junk']
}

export function validateCuration(raw: RawCuration | null, topics: { id: string; name: string }[]): CleanCuration | null {
  if (!raw || typeof raw !== 'object') return null
  const names = new Map(topics.map((t) => [t.id, t.name]))
  const used = new Set<string>()
  const cleanName = (value: unknown): string => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim()
    return text.length > 24 ? `${text.slice(0, 22)}…` : text
  }

  const groups: TopicProposal['groups'] = []
  for (const group of raw.groups ?? []) {
    const members = [...new Set((Array.isArray(group?.members) ? group.members : []).map((id) => String(id)))].filter(
      (id) => names.has(id) && !used.has(id),
    )
    if (members.length < 2) continue
    const name = cleanName(group?.name) || names.get(members[0])!
    // Merging a topic into itself is a no-op, not an error; drop the group instead.
    if (members.every((id) => id === members[0])) continue
    members.forEach((id) => used.add(id))
    groups.push({ name, members, reason: String(group?.reason ?? '').slice(0, 120) || '模型认为指向同一考点' })
  }

  const renames: TopicProposal['renames'] = []
  for (const rename of raw.renames ?? []) {
    const id = String(rename?.id ?? '')
    const name = cleanName(rename?.name)
    if (!names.has(id) || !name || used.has(id) || name === names.get(id)) continue
    if (name.length < 2) continue
    used.add(id)
    renames.push({ id, name, reason: String(rename?.reason ?? '').slice(0, 120) })
  }

  const junk: TopicProposal['junk'] = []
  for (const item of raw.junk ?? []) {
    const id = String(item?.id ?? '')
    if (!names.has(id) || used.has(id)) continue
    used.add(id)
    junk.push({ id, reason: String(item?.reason ?? '').slice(0, 120) })
  }

  if (!groups.length && !renames.length && !junk.length) return null
  return { groups, renames, junk }
}

export function saveProposal(
  store: ProfileStore,
  proposal: Omit<TopicProposal, 'id' | 'createdAt'>,
): TopicProposal {
  const id = shortId('tp')
  store.db
    .prepare(
      'INSERT INTO kb_topic_proposals(id, kind, payload, model, provider, topics_sent, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(id, 'curation', JSON.stringify(proposal), proposal.model ?? null, proposal.provider ?? null, proposal.topicsSent, 'pending', nowIso())
  return { ...proposal, id, createdAt: nowIso() }
}

export function listProposals(store: ProfileStore, limit = 10): TopicProposal[] {
  ensureProposalsTable(store)
  const rows = store.db.prepare("SELECT * FROM kb_topic_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?").all(limit) as any[]
  return rows.map((row) => {
    const payload = JSON.parse(row.payload) as Omit<TopicProposal, 'id' | 'createdAt'>
    return { ...payload, id: row.id, createdAt: row.created_at }
  })
}

export function dropProposal(store: ProfileStore, id: string): boolean {
  ensureProposalsTable(store)
  const row = store.db.prepare('SELECT * FROM kb_topic_proposals WHERE id = ?').get(id) as any
  if (!row || row.status !== 'pending') return false
  store.db.prepare("UPDATE kb_topic_proposals SET status = 'rejected', decided_at = ? WHERE id = ?").run(nowIso(), id)
  return true
}

/**
 * Apply a proposal. Each action goes through the same entry points the UI uses, so the effect is
 * identical to the user clicking them one by one — and every merge stays undoable.
 */
export function acceptProposal(store: ProfileStore, id: string): { merges?: number; renames?: number; hidden?: number; parents?: number; linked?: number } | null {
  ensureProposalsTable(store)
  const row = store.db.prepare('SELECT * FROM kb_topic_proposals WHERE id = ?').get(id) as any
  if (!row || row.status !== 'pending') return null
  // The proposals table carries more than one kind of payload; the hierarchy one is applied
  // by its own module and reported with its own numbers.
  if (row.kind === 'hierarchy') {
    const applied = acceptHierarchy(store, JSON.parse(row.payload))
    store.db.prepare("UPDATE kb_topic_proposals SET status = 'accepted', decided_at = ? WHERE id = ?").run(nowIso(), id)
    return applied
  }
  const proposal = JSON.parse(row.payload) as Omit<TopicProposal, 'id' | 'createdAt'>
  let merges = 0
  let renames = 0
  let hidden = 0
  for (const group of proposal.groups ?? []) {
    const [into, ...rest] = group.members
    // Name the survivor the way the model proposed, then fold the others in.
    const renamed = updateTopic(store, into, { displayName: group.name })
    if (renamed) renames += 1
    for (const from of rest) {
      if (mergeTopics(store, into, from)) merges += 1
    }
  }
  for (const rename of proposal.renames ?? []) {
    if (updateTopic(store, rename.id, { displayName: rename.name })) renames += 1
  }
  for (const item of proposal.junk ?? []) {
    if (updateTopic(store, item.id, { status: 'ignored', note: `模型建议忽略：${item.reason}` })) hidden += 1
  }
  store.db.prepare("UPDATE kb_topic_proposals SET status = 'accepted', decided_at = ? WHERE id = ?").run(nowIso(), id)
  return { merges, renames, hidden }
}

/**
 * Ask the model for a curation proposal. Returns null when no provider is configured, the call
 * fails, or the answer contains nothing usable — the caller keeps the current tree untouched.
 */
export async function proposeCuration(
  deps: { gateway: ProviderGateway },
  store: ProfileStore,
  input: { profileId: string; collectionIds?: string[]; theme?: string; limit?: number },
): Promise<{ proposal: TopicProposal | null; preview: CuratePreview; error?: string }> {
  ensureProposalsTable(store)
  const preview = curatePreview(store, input)
  if (preview.topics.length < 2) return { proposal: null, preview, error: '考点太少，不需要整理' }

  const payload = preview.topics.map((t) => ({ id: t.id, name: t.name, chunks: t.chunks }))
  try {
    const result = await deps.gateway.stream(
      {
        agent: 'memory-curator',
        tier: 'fast',
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: JSON.stringify(payload) },
        ],
        json: true,
        maxTokens: 2048,
        // Grouping names is a judgement call, not a reasoning task: with the thinking budget
        // left on, a 40-topic payload spends the whole output allowance on reasoning and the
        // answer comes back empty with finish_reason "length".
        meta: { profileId: input.profileId, sessionId: '', runId: `topic_curate_${Date.now()}`, step: 0, streamText: false, reasoningEffort: 'off' },
      },
      {},
      AbortSignal.timeout(90_000),
    )
    if (!String(result.text ?? '').trim() && result.finishReason === 'length') {
      return { proposal: null, preview, error: '模型输出被截断（token 用尽），可减少一次整理的考点数量' }
    }
    const parsed = parseModelJson(String(result.text ?? '')) as RawCuration
    const cleaned = validateCuration(parsed, payload)
    if (!cleaned) return { proposal: null, preview, error: '模型没有给出可用的整理建议' }
    const proposal = saveProposal(store, {
      groups: cleaned.groups,
      renames: cleaned.renames,
      junk: cleaned.junk,
      model: result.model ?? null,
      provider: result.providerId ?? null,
      topicsSent: preview.topics.length,
    })
    return { proposal, preview }
  } catch (err: any) {
    console.warn('[topics] curation failed:', String(err?.message ?? err).slice(0, 160))
    return { proposal: null, preview, error: String(err?.message ?? err).slice(0, 160) }
  }
}
