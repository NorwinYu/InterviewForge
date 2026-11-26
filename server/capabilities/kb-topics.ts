import type { ProfileStore } from '../store/profile-store'

/**
 * Knowledge points extracted from the private KB.
 *
 * The KB is a set of documents split into chunks whose heading path looks like
 * `文档标题 › 小节`. Those section titles are the topics a candidate wants to drill, so they
 * are derived from the corpus instead of being a hardcoded list.
 *
 * A raw corpus of ~2000 documents yields thousands of heading strings, most of which are
 * near-duplicates of each other ("HashMap 扩容", "HashMap 扩容机制", "Hashmap 的扩容") or
 * paragraph fragments. Emitting one row per heading made the picker unusable, so extraction
 * runs three steps: drop what is not a topic, cluster the near-duplicates, then group the
 * survivors into a small set of themes.
 */
export interface KbTopic {
  /** Stable id used by the session config: `<collection>/<theme>/<name>`. */
  id: string
  theme: string
  name: string
  /** Full heading path of the most representative member, shown as the source. */
  path: string
  /** Chunks across every merged member. */
  chunks: number
  /** How many distinct headings were merged into this topic. */
  merged: number
  /** Other spellings that were folded in, for the tooltip. */
  aliases: string[]
  /** Ranking score: support, weighted by how trustworthy the source is. */
  score: number
  collectionId: string
}

/** Headings that are structure, not knowledge: section scaffolding and article furniture. */
const JUNK = [
  /^(前言|序言|后记|附录|目录|导读|索引|说明|总结|小结|概览|概述|背景|动机|结论|参考资料|参考文献|写在前面|作者|致谢)$/,
  /^(flow|steps?|notes?|overview|summary|intro|introduction|background|example|examples|appendix|references?|tl;?dr|faq)$/i,
  /^(reproduction steps?|data and request flow|request flow|data flow|next steps?|what next)$/i,
  /^(一|二|三|四|五|六|七|八|九|十)[、.．]/,
  /^[（(][一二三四五六七八九十\d]+[)）]/,
  /面经|复盘|全量正文|原始素材|kb-text|IMG\s?\d|batch\/|\.jpe?g|\.png|\.svg/i,
  // Code fragments and extraction artefacts that masquerade as headings.
  /\$\{|=>|\bfunction\b|\bconst\b|\breturn\b|^[\w.]+\.[a-z]{2,4}\(/,
  /OCR (原文|文本)|未校对|待校对/,
]

/** True when a heading is scaffolding rather than a topic worth drilling. */
export function isJunkTopic(name: string): boolean {
  const text = name.trim()
  if (text.length < 2 || text.length > 24) return true
  if (/[。！？；]/.test(text)) return true
  if (/^[\d\s.、·-]+$/.test(text)) return true
  if (/^[A-Za-z]{1,3}\d{4,}$/.test(text)) return true
  if (/^\d+[.、]/.test(text)) return true
  return JUNK.some((re) => re.test(text))
}

/**
 * Canonical form used for clustering: drop the numbering and punctuation that differ between
 * otherwise identical headings, fold case, and unify full-width characters.
 */
export function normalizeTopic(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*第\s*[一二三四五六七八九十百零\d]+\s*[章节讲部篇]\s*[·、.．:：-]?\s*/, '')
    .replace(/^[\s\d]+[.、)．]?\s*/, '')
    .replace(/[\s_\-·・,.，、:：;；!！?？"'“”‘’()（）[\]【】<>《》/\\|]+/g, '')
    .replace(/(详解|机制|原理|介绍|入门|浅析|小结|总结|实践|应用)$/u, '')
    .trim()
}

/** Tokens used to decide whether two headings talk about the same thing. */
function tokens(norm: string): Set<string> {
  const out = new Set<string>()
  for (const word of norm.match(/[a-z][a-z0-9+#.]{1,}/g) ?? []) out.add(word)
  const cjk = norm.replace(/[a-z0-9+#.]/g, '')
  for (let i = 0; i < cjk.length - 1; i += 1) out.add(cjk.slice(i, i + 2))
  if (cjk.length === 1) out.add(cjk)
  return out
}

/**
 * Same topic? Equal after normalisation, one a prefix of the other once long enough
 * ("hashmap扩容" / "hashmap扩容机制"), or most tokens shared.
 */
export function sameTopic(a: string, b: string): boolean {
  const na = normalizeTopic(a)
  const nb = normalizeTopic(b)
  if (!na || !nb) return false
  if (na === nb) return true
  if (na.length >= 4 && nb.length >= 4 && (na.startsWith(nb) || nb.startsWith(na))) return true
  const ta = tokens(na)
  const tb = tokens(nb)
  if (!ta.size || !tb.size) return false
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared += 1
  const jaccard = shared / (ta.size + tb.size - shared)
  return shared >= 2 && jaccard >= 0.6
}


/**
 * Vocabulary that marks a heading as a technical knowledge point. A raw corpus also contains
 * narrative section titles ("我的判断", "它证明了什么", "目标"), and those are not drillable
 * topics even though they are perfectly good headings.
 */
const TECH_TERMS = [
  'java', 'jvm', 'gc', 'gc日志', 'hashmap', 'concurrenthashmap', 'arraylist', 'synchronized', 'volatile', 'aqs', 'cas', 'threadlocal',
  'spring', 'springboot', 'springcloud', 'mybatis', 'netty', 'dubbo', 'tomcat', 'nacos', 'sentinel',
  'mysql', 'innodb', 'mvcc', 'b+树', '索引', '事务', '锁', '隔离级别', 'binlog', 'redolog', 'undolog', '分库分表', '慢查询',
  'redis', '缓存', '持久化', '哨兵', '集群', '分布式锁', '雪崩', '击穿', '穿透', 'lru', 'aof', 'rdb',
  'kafka', 'rocketmq', 'rabbitmq', '消息', '队列', '堆积', '幂等', '顺序消费', '死信',
  'tcp', 'http', 'https', 'grpc', 'dns', 'cdn', '网络', '连接池', 'keepalive', '拥塞', '三次握手',
  'linux', '进程', '线程', '协程', '内存', 'gc回收', '页表', '零拷贝', 'io', 'nio', 'epoll', 'select', 'poll',
  'docker', 'k8s', 'kubernetes', '容器', '部署', '灰度', '发布', '监控', '告警', '链路', '日志',
  'cap', 'base', '一致性', 'acid', '分布式', '微服务', '限流', '熔断', '降级', '重试', '超时', '故障', '雪崩效应',
  '算法', '复杂度', '动态规划', '二分', '回溯', '哈希', '红黑树', '跳表', '排序', '并查集', '滑动窗口',
  '系统设计', '架构', '领域模型', 'ddd', 'cqrs', '事件驱动', '状态机', '设计模式', '单例', '工厂', '代理',
  'agent', 'llm', 'rag', 'embedding', '向量', '召回', '精排', 'rerank', 'prompt', '提示词', '工具调用', 'function calling', 'mcp',
  '微调', '蒸馏', '量化', '推理', '上下文', '注意力', 'transformer', 'token', '对齐', '强化学习', 'rlhf', 'rlvr', '训练', '评测',
  '简历', '项目', '亮点', '量化', 'star', '复盘', '面试', '八股', 'coding', '手写',
]
const LATIN_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'you', 'we', 'it', 'is', 'are', 'be', 'to', 'of', 'in', 'on', 'at', 'as', 'by', 'or', 'an', 'a', 'my', 'our', 'your'])

/**
 * Interview topics come in two shapes: a thing you can be asked about ("HashMap 扩容") and a
 * paragraph of your own project story ("我的角色与决策"). Both are useful — the second is what
 * project questions drill — but mixing them in one list of 700 makes the picker unusable, so
 * each point carries a kind and the UI leads with the technical ones.
 */
const NARRATIVE = /(我的|我们|面试怎么讲|怎么讲|为什么|如何|第[一二三四五六七八九十\d]+层|复盘|踩坑|结论|取舍|决策|背景|目标|方案|收益|成本|时间线|故事|证据|经验|教训|亮点|一致么|吗$)/

export function topicKind(name: string, theme: string): 'technical' | 'project' {
  if (/(复盘|求职材料|面试)$/.test(theme)) return 'project'
  return NARRATIVE.test(name) ? 'project' : 'technical'
}

/** True when a heading names something you could actually be asked about. */
export function looksLikeTopic(name: string): boolean {
  const text = name.trim()
  if (!text) return false
  // Narrative fragments: pronouns, particles, conversational tone.
  if (/^[我你他她它咱这那其]/.test(text)) return false
  if (/[吗呢吧啊呀哦]$/.test(text)) return false
  if (/的$/.test(text)) return false
  if (/^[^\w\u4e00-\u9fa5]/.test(text)) return false
  // A date prefix marks a log entry, not a topic.
  if (/^\d{4}[-/.年]/.test(text)) return false
  // A topic is a term, not a sentence or an article title: those carry list separators and run
  // long. "AI Agent项目冲进简历，大厂面试官刮目相看" is a headline.
  if (/[，,、；;]/.test(text)) return false
  if (text.replace(/[^\u4e00-\u9fa5]/g, '').length > 16) return false
  if (text.length > 26) return false
  // "第一层：SDK 为什么失败" explains something; it is not something you drill.
  if (/[：:]/.test(text) && /(为什么|怎么|如何|吗|呢)/.test(text.split(/[：:]/).pop() ?? '')) return false
  const lower = text.toLowerCase()
  const latinWords = (lower.match(/[a-z][a-z0-9+#.]{1,}/g) ?? []).filter((w) => !LATIN_STOP.has(w))
  const hasCjk = /[\u4e00-\u9fa5]/.test(text)
  // Headings that are pure English are usually OCR fragments of prose ("Streaming",
  // "Source", "Risks And Failure Modes"); keep only names that really are technology.
  if (!hasCjk) return latinWords.some((w) => TECH_TERMS.includes(w))
  if (TECH_TERMS.some((term) => lower.includes(term))) return true
  if (latinWords.length) return true
  return /(机制|原理|模型|算法|架构|协议|索引|缓存|队列|事务|锁|线程|内存|网络|设计|优化|调优|一致性|幂等|分区|扩容|回收|持久化|限流|熔断|重试|隔离|死锁|泄漏|穿透|雪崩|降级|分片|迁移|监控|链路|评测|对齐|推理|训练)$/.test(text)
}

interface Candidate {
  name: string
  path: string
  theme: string
  collectionId: string
  chunks: number
}

/** First path segment of the source document, as a human theme label. */
function collectionLabel(collectionId: string): string {
  if (collectionId === 'java') return 'Java'
  if (collectionId === 'ai-agent') return 'AI Agent'
  if (collectionId === 'projects') return '项目经历'
  if (collectionId === 'inbox') return '本地收件箱'
  return collectionId
}

export function themeFor(path: string, collectionId: string): string {
  const segments = String(path ?? '').split('/').filter(Boolean)
  // A document that sits directly at the root has its filename as the first segment; the
  // theme should be the folder, not "README.md".
  const first = segments[0] ?? ''
  const isFile = /\.[a-z0-9]{2,5}$/i.test(first)
  const raw = isFile ? (segments.length > 1 ? segments[0] : '') : first
  const clean = raw.replace(/^\d+[_\-\s]*/, '').trim()
  if (!clean) return collectionLabel(collectionId)
  if (/^(原始素材|kb-text|raw|assets?)$/i.test(clean)) return '原始素材'
  // Code folders say nothing about the subject; fall back to what the collection is about.
  if (/^(src|docs?|skills?|scripts?|dist|node_modules|public|test|tests)$/i.test(clean)) {
    return collectionLabel(collectionId)
  }
  return clean
}

export interface TopicExtraction {
  topics: KbTopic[]
  /** Headings that survived the junk filter, before clustering. */
  raw: number
  /** Distinct headings folded into the returned topics. */
  merged: number
}

export function extractTopicStats(store: ProfileStore, opts: { collectionIds?: string[] } = {}): TopicExtraction {
  const topics = extractTopics(store, opts)
  const raw = topics.reduce((n, t) => n + t.merged, 0)
  return { topics, raw, merged: Math.max(0, raw - topics.length) }
}

export function extractTopics(store: ProfileStore, opts: { collectionIds?: string[]; limit?: number; perTheme?: number } = {}): KbTopic[] {
  const rows = store.db
    .prepare(
      `SELECT c.collection_id AS collectionId, c.heading AS heading, c.text AS text, d.path AS path
       FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id`,
    )
    .all() as { collectionId: string; heading: string; text: string; path: string }[]

  const allow = opts.collectionIds?.length ? new Set(opts.collectionIds) : null
  const candidates: Candidate[] = []
  /** Chunks whose heading carries no section, grouped so their counts still accumulate. */
  const loose = new Map<string, Candidate>()
  for (const row of rows) {
    if (allow && !allow.has(row.collectionId)) continue
    const parts = String(row.heading ?? '')
      .split('›')
      .map((x) => x.trim())
      .filter(Boolean)
    const theme = themeFor(row.path, row.collectionId)
    // OCR'd source material is kept in the KB for citation, but proposing its headings as
    // exam topics only adds noise.
    if (theme === '原始素材') continue
    if (parts.length >= 2) {
      // Every section of a document is a candidate: "文档标题 › 小节" and "文档 › 小节 › 子节".
      for (const name of parts.slice(1)) {
        if (isJunkTopic(name) || !looksLikeTopic(name)) continue
        candidates.push({ name, path: parts.join(' › '), theme, collectionId: row.collectionId, chunks: 1 })
      }
      continue
    }
    // Imported source modules (Q&A cards) have no section headings. Their first line is
    // usually the question itself, which makes a far better topic than the file path.
    const head = String(row.text ?? '')
      .split('\n')
      .map((x) => x.replace(/^[-*#>\s]+/, '').trim())
      .find((x) => x.length > 1) ?? ''
    const isQuestion = /[？?]$/.test(head)
    const name = head.length > 30 ? '' : head.replace(/[？?]$/, '').trim()
    // A card that literally asks a question is a knowledge point even when the wording has no
    // technology keyword ("重载和重写的区别").
    if (!name || isJunkTopic(name)) continue
    if (!isQuestion && !looksLikeTopic(name)) continue
    const key = `${row.collectionId}|${theme}|${name}`
    const existing = loose.get(key)
    if (existing) existing.chunks += 1
    else loose.set(key, { name, path: row.path, theme, collectionId: row.collectionId, chunks: 1 })
  }
  candidates.push(...loose.values())

  // Cluster: exact duplicates first, then near-duplicates sharing a token.
  const clusters: Candidate[][] = []
  const byNorm = new Map<string, number>()
  for (const cand of candidates) {
    const key = normalizeTopic(cand.name)
    if (!key) continue
    const hit = byNorm.get(key)
    if (hit !== undefined) {
      clusters[hit].push(cand)
      continue
    }
    byNorm.set(key, clusters.length)
    clusters.push([cand])
  }

  const tokenIndex = new Map<string, Set<number>>()
  clusters.forEach((members, idx) => {
    for (const t of tokens(normalizeTopic(members[0].name))) {
      const set = tokenIndex.get(t) ?? new Set<number>()
      set.add(idx)
      tokenIndex.set(t, set)
    }
  })

  const parent = clusters.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  clusters.forEach((members, idx) => {
    const norm = normalizeTopic(members[0].name)
    const seen = new Set<number>()
    for (const t of tokens(norm)) {
      for (const other of tokenIndex.get(t) ?? []) {
        if (other === idx || seen.has(other)) continue
        seen.add(other)
        if (sameTopic(members[0].name, clusters[other][0].name)) union(idx, other)
      }
    }
  })

  const mergedByRoot = new Map<number, Candidate[]>()
  clusters.forEach((members, idx) => {
    const root = find(idx)
    const list = mergedByRoot.get(root) ?? []
    list.push(...members)
    mergedByRoot.set(root, list)
  })

  const topics: KbTopic[] = []
  for (const members of mergedByRoot.values()) {
    // The most used heading names the cluster; ties break towards the shorter label.
    const byName = new Map<string, Candidate[]>()
    for (const m of members) {
      const list = byName.get(m.name) ?? []
      list.push(m)
      byName.set(m.name, list)
    }
    const ranked = [...byName.entries()].sort((a, b) => {
      const support = (list: Candidate[]) => list.reduce((n, c) => n + c.chunks, 0)
      return support(b[1]) - support(a[1]) || a[0].length - b[0].length
    })
    const [name, owners] = ranked[0]
    const chunks = members.reduce((n, c) => n + c.chunks, 0)
    const themeCount = new Map<string, number>()
    for (const m of members) themeCount.set(m.theme, (themeCount.get(m.theme) ?? 0) + m.chunks)
    const theme = [...themeCount.entries()].sort((a, b) => b[1] - a[1])[0][0]
    const collectionId = owners[0].collectionId
    topics.push({
      id: `${collectionId}/${theme}/${name}`,
      theme,
      name,
      path: owners[0].path,
      chunks,
      merged: members.length,
      aliases: ranked.slice(1, 6).map(([alias]) => alias),
      collectionId,
      score: 0,
    })
  }

  // Q&A cards are curated knowledge; OCR dumps and article notes are not. Without this a
  // theme's visible top 24 is dominated by whichever document was chunked the most.
  for (const t of topics) {
    const path = t.path.toLowerCase()
    const curated = /src\/(data|chapters)/.test(path) || /(qa|八股|考点)/.test(path)
    const noisy = /(09_原始素材|kb-text|ocr|原始素材|xhs-notes)/.test(path)
    t.score = t.chunks * (curated ? 1.6 : noisy ? 0.4 : 1)
  }
  const sorted = topics.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'))
  return opts.limit ? sorted.slice(0, opts.limit) : sorted
}

/** Group topics by theme for the picker UI, keeping the most substantial ones per theme. */
export function topicsByTheme(topics: KbTopic[], perTheme = 24): { theme: string; topics: KbTopic[]; total: number }[] {
  const map = new Map<string, KbTopic[]>()
  for (const t of topics) {
    const list = map.get(t.theme) ?? []
    list.push(t)
    map.set(t.theme, list)
  }
  return [...map.entries()]
    .map(([theme, list]) => ({
      theme,
      total: list.length,
      topics: list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh')).slice(0, perTheme),
    }))
    .sort((a, b) => b.total - a.total)
}
