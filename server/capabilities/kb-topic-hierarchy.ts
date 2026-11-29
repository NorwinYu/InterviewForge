import type { ProfileStore } from '../store/profile-store'
import type { ProviderGateway } from '../providers/gateway'
import { parseModelJson } from '../kernel/json'
import { nowIso, shortId } from '../config'
import { cosine, embeddingIdentity } from './kb'
import { ensureProposalsTable } from './kb-topic-curation'
import { listStoredTopics, type StoredTopic } from './kb-topics-store'

/**
 * Hierarchical topics (领域 → 主题 → 考点) built from the flat topic list.
 *
 * The research consensus (TopicGPT for the LLM-in-the-loop shape; SPARROW for the failure
 * modes of naive partitioning; TopicForest for embedding clusters + LLM naming) maps onto
 * what this codebase already trusts:
 *
 *   1. Clustering is deterministic — bge embeddings of the topic NAMES, greedy agglomerative
 *      within a theme. Reproducible, free, and no model sees anything at this stage.
 *   2. The model's only job is naming each cluster, from the member names alone. One call
 *      per batch, reasoning off (the curation path showed reasoning burns the whole budget).
 *   3. Nothing is applied until the user accepts the stored proposal — the same contract as
 *      topic curation, so the UI can lean on the existing proposal card.
 *
 * Parents are themselves topic rows (`kind='group'`), which means rename/ignore/merge work
 * on them with the operations that already exist.
 */

/** Embed the stored topics' display names in batches. Hashed fallback is rejected by the caller. */
export function embedTopicNames(topics: StoredTopic[], embedBatch: (texts: string[]) => Float32Array[]): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>()
  if (!topics.length) return out
  const BATCH = 32
  for (let i = 0; i < topics.length; i += BATCH) {
    const slice = topics.slice(i, i + BATCH)
    const vectors = embedBatch(slice.map((t) => t.displayName))
    slice.forEach((t, j) => vectors[j] && out.set(t.id, vectors[j]))
  }
  return out
}

export interface TopicCluster {
  theme: string
  name: string
  memberIds: string[]
  memberNames: string[]
}

export interface HierarchyPreview {
  themes: { theme: string; topics: number; clusters: number; unclustered: number }[]
  totalTopics: number
  /** True when a real embedder is active; hashed names would cluster on spelling only. */
  usesRealEmbedder: boolean
}

export interface HierarchyProposalPayload {
  parents: { id: string; name: string; theme: string; memberIds: string[] }[]
  topicsSent: number
}

const CLUSTER_COSINE = 0.55
const MIN_CLUSTER = 3
const MAX_BATCH = 60

/**
 * Greedy agglomerative clustering inside a theme: take the topic with the strongest
 * similarity to any other as a seed, absorb everyone above the threshold, repeat. Small N
 * per theme (tens) makes the quadratic scan irrelevant.
 */
export function clusterByEmbeddings(
  topics: { id: string; name: string; embedding: Float32Array }[],
  opts: { threshold?: number; minSize?: number } = {},
): { clusters: { seedId: string; memberIds: string[] }[]; unclustered: string[] } {
  const threshold = opts.threshold ?? CLUSTER_COSINE
  const minSize = opts.minSize ?? MIN_CLUSTER
  const remaining = new Set(topics.map((t) => t.id))
  const byId = new Map(topics.map((t) => [t.id, t]))
  const clusters: { seedId: string; memberIds: string[] }[] = []
  const assigned = new Set<string>()

  while (remaining.size) {
    // Seed: the topic with the highest single similarity to any other remaining topic.
    let seedId: string | null = null
    let seedBest = -1
    for (const a of remaining) {
      for (const b of remaining) {
        if (a === b) continue
        const s = cosine(byId.get(a)!.embedding, byId.get(b)!.embedding)
        if (s > seedBest) {
          seedBest = s
          seedId = a
        }
      }
    }
    if (!seedId || seedBest < threshold) break
    const members: string[] = [seedId]
    for (const b of remaining) {
      if (b === seedId) continue
      if (cosine(byId.get(seedId)!.embedding, byId.get(b)!.embedding) >= threshold) members.push(b)
    }
    if (members.length >= minSize) {
      clusters.push({ seedId, memberIds: members })
      members.forEach((m) => {
        remaining.delete(m)
        assigned.add(m)
      })
    } else {
      // Too small to be a group: release the seed so the loop can try another region
      // instead of spinning on the same pair.
      remaining.delete(seedId)
    }
  }
  return { clusters, unclustered: [...remaining] }
}

/**
 * What a hierarchy run would do: per-theme cluster counts. No model call, no data leaves
 * the machine — the preview exists so the modal can say what will be sent before it is.
 */
export function hierarchyPreview(store: ProfileStore, embeddings: Map<string, Float32Array>): HierarchyPreview {
  // Group rows are containers: counting them would report 63 "topics" that are really the
  // output of a previous run.
  const topics = listStoredTopics(store).filter((t) => t.kind !== 'group')
  const byTheme = new Map<string, typeof topics>()
  for (const t of topics) {
    const list = byTheme.get(t.theme) ?? []
    list.push(t)
    byTheme.set(t.theme, list)
  }
  const themes: HierarchyPreview['themes'] = []
  for (const [theme, list] of byTheme) {
    const embeddable = list.filter((t) => embeddings.has(t.id))
    const { clusters, unclustered } = clusterByEmbeddings(
      embeddable.map((t) => ({ id: t.id, name: t.displayName, embedding: embeddings.get(t.id)! })),
    )
    themes.push({ theme, topics: list.length, clusters: clusters.length, unclustered: unclustered.length })
  }
  return {
    themes: themes.sort((a, b) => b.topics - a.topics),
    totalTopics: topics.length,
    usesRealEmbedder: embeddingIdentity().kind !== 'hashed',
  }
}

const NAMING_SYSTEM = `你是考点分组助手。输入是若干组考点名称，每组需要一个非常短的父级主题名。
只输出 JSON：{"labels":[{"g":"组1","name":"父级主题名"},…]}
规则：
- name 是 2–10 个汉字（或 ≤14 字符）的名词短语，概括该组成员的共同学科/主题。
- 不要写「其他/杂项/综合」；组内若确实无共同点，name 就写成员里最核心的那个词。
- 每组只返回一个名字，不要解释。`

/** Ask the model to name each cluster. Names only — same disclosure as topic curation. */
export async function nameClusters(
  deps: { gateway: ProviderGateway },
  input: { profileId: string; clusters: { key: string; memberNames: string[] }[] },
): Promise<Map<string, string> | null> {
  if (!input.clusters.length) return new Map()
  const labels = new Map<string, string>()
  for (let i = 0; i < input.clusters.length; i += MAX_BATCH) {
    const batch = input.clusters.slice(i, i + MAX_BATCH)
    const payload = batch.map((c) => ({ g: c.key, names: c.memberNames.slice(0, 12) }))
    try {
      const result = await deps.gateway.stream(
        {
          agent: 'memory-curator',
          tier: 'fast',
          messages: [
            { role: 'system', content: NAMING_SYSTEM },
            { role: 'user', content: JSON.stringify(payload) },
          ],
          json: true,
          maxTokens: 1500,
          // Curation measured this: with reasoning on, the whole budget goes to thinking.
          meta: { profileId: input.profileId, sessionId: '', runId: `topic_hierarchy_${Date.now()}_${i}`, step: 0, streamText: false, reasoningEffort: 'off' },
        },
        {},
        AbortSignal.timeout(90_000),
      )
      const parsed = parseModelJson(String(result.text ?? '')) as { labels?: { g?: unknown; name?: unknown }[] } | null
      for (const row of parsed?.labels ?? []) {
        const key = String(row?.g ?? '')
        const name = String(row?.name ?? '').replace(/\s+/g, ' ').trim()
        if (!key || !name || name.length > 16) continue
        labels.set(key, name)
      }
    } catch (err: any) {
      console.warn('[topics] hierarchy naming failed:', String(err?.message ?? err).slice(0, 160))
    }
  }
  return labels
}

/**
 * Build the hierarchy proposal: deterministic clusters per theme, LLM names, stored for
 * review. Nothing in kb_topics changes here.
 */
export async function proposeHierarchy(
  deps: { gateway: ProviderGateway },
  store: ProfileStore,
  input: { profileId: string; embeddings: Map<string, Float32Array> },
): Promise<{ ok: boolean; error?: string; preview?: HierarchyPreview; parents?: { name: string; theme: string; members: number }[] }> {
  ensureProposalsTable(store)
  if (embeddingIdentity().kind === 'hashed') {
    return { ok: false, error: '嵌入为哈希兜底：按拼写聚类没有意义。请先在「本地模型」启用向量模型。' }
  }
  const preview = hierarchyPreview(store, input.embeddings)
  const topics = listStoredTopics(store)
  const byTheme = new Map<string, StoredTopic[]>()
  for (const t of topics) {
    const list = byTheme.get(t.theme) ?? []
    list.push(t)
    byTheme.set(t.theme, list)
  }

  const clusters: { key: string; theme: string; memberIds: string[]; memberNames: string[] }[] = []
  for (const [theme, list] of byTheme) {
    const embeddable = list.filter((t) => input.embeddings.has(t.id))
    const { clusters: found } = clusterByEmbeddings(
      embeddable.map((t) => ({ id: t.id, name: t.displayName, embedding: input.embeddings.get(t.id)! })),
    )
    for (const c of found) {
      const key = shortId('grp')
      clusters.push({ key, theme, memberIds: c.memberIds, memberNames: c.memberIds.map((id) => embeddable.find((t) => t.id === id)!.displayName) })
    }
  }
  if (!clusters.length) return { ok: false, error: '聚类没有产生任何分组（阈值内无相似组）。', preview }

  const labels = (await nameClusters(deps, { profileId: input.profileId, clusters })) ?? new Map<string, string>()
  const parents = clusters.map((c) => ({
    id: c.key,
    name: labels.get(c.key) ?? c.memberNames[0]?.slice(0, 12) ?? '未命名组',
    theme: c.theme,
    memberIds: c.memberIds,
  }))

  const payload: HierarchyProposalPayload = { parents, topicsSent: topics.length }
  store.db
    .prepare(
      'INSERT INTO kb_topic_proposals(id, kind, payload, model, provider, topics_sent, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(shortId('tp'), 'hierarchy', JSON.stringify(payload), null, null, topics.length, 'pending', nowIso())
  return { ok: true, preview, parents: parents.map((p) => ({ name: p.name, theme: p.theme, members: p.memberIds.length })) }
}

/** Accept: create the parent rows and link their children. Idempotent per proposal. */
export function acceptHierarchy(store: ProfileStore, payload: HierarchyProposalPayload): { parents: number; linked: number } {
  ensureProposalsTable(store)
  const now = nowIso()
  let parents = 0
  let linked = 0
  const tx = store.db.transaction(() => {
    for (const parent of payload.parents ?? []) {
      // Re-running the hierarchy must not stack duplicate groups: a group with the same
      // name in the same theme is the same group, so its members are re-linked to it.
      const existing = store.db
        .prepare("SELECT id FROM kb_topics WHERE kind = 'group' AND theme = ? AND name = ? AND status = 'active'")
        .get(parent.theme, parent.name) as { id: string } | undefined
      const pid = existing?.id ?? shortId('grp')
      // A group belongs to whatever collection most of its children live in: the picker
      // filters by collection, and a fake id here would make every group disappear from it.
      const counts = new Map<string, number>()
      for (const memberId of parent.memberIds) {
        const row = store.db.prepare('SELECT collection_id FROM kb_topics WHERE id = ?').get(memberId) as { collection_id: string } | undefined
        if (row?.collection_id) counts.set(row.collection_id, (counts.get(row.collection_id) ?? 0) + 1)
      }
      const collectionId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'inbox'
      if (existing) {
        store.db.prepare('UPDATE kb_topics SET collection_id = ?, updated_at = ? WHERE id = ?').run(collectionId, now, pid)
      } else {
        store.db
          .prepare(
            "INSERT INTO kb_topics(id, collection_id, theme, name, canonical_name, status, kind, importance, chunks, merged_from, parent_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
          )
          .run(pid, collectionId, parent.theme, parent.name, null, 'active', 'group', 0.6, 0, '[]', null, now, now)
        parents += 1
      }
      for (const memberId of parent.memberIds) {
        const row = store.db.prepare('SELECT kind FROM kb_topics WHERE id = ?').get(memberId) as { kind: string } | undefined
        // Groups never nest under groups; leaves only.
        if (!row || row.kind === 'group') continue
        store.db.prepare('UPDATE kb_topics SET parent_id = ?, updated_at = ? WHERE id = ?').run(pid, now, memberId)
        linked += 1
      }
    }
  })
  tx()
  return { parents, linked }
}
