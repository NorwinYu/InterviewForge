import crypto from 'node:crypto'
import type { DB } from './db'
import { nowIso } from './config'
import { SystemStore } from './store/system-store'
import { SecretStore } from './store/secrets'
import { ProfileStore } from './store/profile-store'
import { importDocument } from './capabilities/kb'
import { snapshotLearner } from './capabilities/memory'

export const KB_DOCS = [
  {
    collection: 'backend',
    path: 'backend/redis-persistence.md',
    title: 'Redis 持久化笔记',
    content: `# Redis 持久化笔记

## AOF 重写
Redis 通过 fork 子进程完成 AOF 重写。子进程持有 fork 时刻的数据快照，将内存中的键值以命令形式写入新的 AOF 文件；主线程继续处理写命令，同时把增量写入「AOF 重写缓冲区」。fork 依赖操作系统的写时复制，不会全量复制内存，但页表复制与实例内存大小相关，大内存实例可能产生更长的停顿。

## AOF 缓冲与刷盘
子进程完成后，主线程把重写缓冲区里的增量追加到新文件，然后原子替换旧文件。若重写缓冲区超过阈值，Redis 会阻塞主线程直到子进程完成，这是大内存实例需要关注的风险。appendfsync 决定刷盘策略，everysec 是吞吐与安全的折中。

## Redis 7 多段 AOF
Redis 7 使用 manifest 管理一个基础 AOF 与多个增量文件，重写期间产生的增量可以独立存放，降低重写缓冲区的压力。`,
  },
  {
    collection: 'backend',
    path: 'backend/mysql-mvcc.md',
    title: 'MySQL 事务与锁',
    content: `# MySQL 事务与锁

## MVCC
InnoDB 在每行记录后保存 DB_TRX_ID 与 DB_ROLL_PTR 隐藏列，通过 undo log 串成版本链。Read View 由 m_ids、min_trx_id、max_trx_id、creator_trx_id 构成，决定当前事务能看到哪个版本。

## 隔离级别
RC 在每条语句开始时生成 Read View，RR 在事务开始时生成，因此 RR 可以重复读。快照读依赖 MVCC，当前读依赖 next-key lock；两者语义不同，不能混用。

## 长事务代价
长事务会阻止 purge，undo 表空间持续增长，并放大锁冲突。生产环境需要监控事务持续时间与 purge lag。`,
  },
  {
    collection: 'projects',
    path: 'projects/online-migration.md',
    title: '在线数据迁移设计',
    content: `# 在线数据迁移设计

## 双写与本地消息表
迁移采用「旧库先写、新库后写」的顺序双写。每次写入在本地消息表记录一条双写任务，新库失败时任务保留，由补偿任务重试。

## 灰度切流
读路径按用户 ID 灰度，从 1% 逐步放量。灰度期间运行影子读，抽样比较新旧库结果，发现差异立即停止放量。

## 对账与收敛
补偿任务重试三次仍失败时进入死信表并告警。定时对账任务扫描窗口内的记录，发现漂移后触发修复；无法自动修复的进入人工工单。一致性等级应与业务绑定：订单、账务必须强一致，资料类可以接受分钟级最终一致。`,
  },
  {
    collection: 'backend',
    path: 'backend/java-concurrency.md',
    title: 'Java 并发笔记',
    content: `# Java 并发笔记

## 线程池
线程池的扩容顺序是：核心线程 → 队列 → 最大线程 → 拒绝策略。无界队列会让最大线程数失效，推荐有界队列配合背压式拒绝策略。核心线程数按任务类型估算，再用压测校准。

## 监控与隔离
线程池应按业务隔离，暴露活跃线程数、队列长度与拒绝次数。拒绝之后需要有降级或补偿路径，否则请求会被静默丢弃。

## CAS 与并发容器
CAS 适合低冲突的计数与状态更新，高冲突时会自旋浪费 CPU。ConcurrentHashMap 通过分段或桶级同步降低锁粒度，但复合操作仍需原子方法。`,
  },
  {
    collection: 'backend',
    path: 'backend/algorithms-lru.md',
    title: '算法与缓存设计',
    content: `# 算法与缓存设计

## LRU 缓存
LRU 用哈希表加双向链表实现 O(1) 的读写：哈希表负责定位节点，链表头部是最近使用，尾部是最久未使用。容量满时淘汰尾部节点。

## 带 TTL 的 LRU
TTL 可以存在节点里，读取时惰性判断是否过期；过期节点仍可能占用容量，因此需要定期清理。容量为 0、TTL 小于等于 0、重复写入同一 key 都是必须显式处理的边界条件。

## 复杂度
get 与 put 的平均复杂度都是 O(1)，最坏情况取决于哈希冲突。并发访问需要额外加锁或使用无锁结构。`,
  },
]

const KPS: [string, string, number, number][] = [
  ['分布式系统', 'CAP 与权衡', 0.38, 6],
  ['分布式系统', '分布式事务', 0.35, 6],
  ['分布式系统', '一致性协议', 0.52, 5],
  ['分布式系统', '幂等设计', 0.57, 5],
  ['Redis', 'AOF 重写', 0.66, 6],
  ['Redis', 'RDB 持久化', 0.72, 4],
  ['Redis', '缓存穿透与雪崩', 0.77, 5],
  ['Redis', '集群与分片', 0.46, 5],
  ['MySQL', '索引与 B+ 树', 0.9, 7],
  ['MySQL', 'MVCC', 0.86, 6],
  ['MySQL', '事务隔离', 0.83, 6],
  ['MySQL', '锁机制', 0.7, 5],
  ['Java 基础', '集合框架', 0.75, 5],
  ['Java 基础', '字符串与不可变', 0.86, 5],
  ['JVM', '内存区域', 0.8, 5],
  ['JVM', '垃圾回收', 0.69, 6],
  ['JVM', '内存泄漏排查', 0.47, 5],
  ['并发编程', '线程池', 0.79, 6],
  ['并发编程', 'CAS 与原子类', 0.61, 4],
  ['并发编程', '并发容器', 0.68, 4],
  ['操作系统', 'IO 模型', 0.58, 5],
  ['操作系统', '零拷贝', 0.4, 4],
  ['算法', '动态规划', 0.48, 7],
  ['算法', '图搜索', 0.55, 6],
  ['项目经历', '数据迁移', 0.62, 7],
  ['项目经历', '技术选型', 0.74, 4],
  ['项目经历', '故障排查', 0.58, 5],
]

/**
 * Demo Profiles (张三 / 李四 with PIN 1234 and seeded knowledge bases) exist for tests, the
 * screenshot script and `ifg demo`. A real install must start empty and let the first person
 * create their own admin Profile, so the demo rows are opt-in via IFG_SEED_DEMO=1.
 */
export function ensureSystemSeeded(system: SystemStore) {
  const existing = system.profiles()
  if (existing.length === 0 && process.env.IFG_SEED_DEMO === '1') {
    const pinSalt = crypto.randomBytes(16).toString('hex')
    const pinHash = crypto.scryptSync('1234', pinSalt, 32).toString('hex')
    const now = nowIso()
    system.db
      .prepare('INSERT INTO profiles(id,name,role,title,pin_salt,pin_hash,avatar,created_at,last_used) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('lin', '张三', 'admin', '后端工程师 · 目标 P6', pinSalt, pinHash, '#d3a066', now, now)
    system.db
      .prepare('INSERT INTO profiles(id,name,role,title,pin_salt,pin_hash,avatar,created_at,last_used) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('chen', '李四', 'member', '前端工程师 · 目标 P5', pinSalt, crypto.scryptSync('1234', pinSalt, 32).toString('hex'), '#7ea3d6', now, now)
    system.audit('system', 'profile.seed', 'lin,chen', 'initial profiles')
  }

  backfillOnboarding(system)

  if (system.providers().length === 0) {
    const now = nowIso()
    const insert = system.db.prepare(
      'INSERT INTO providers(id,name,protocol,base_url,key_ref,capabilities,default_model,scope,enabled,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
    insert.run('mock', 'Mock Provider · 本地确定性', 'mock', null, null, JSON.stringify(['chat', 'embedding', 'asr', 'search', 'fetch']), null, 'local', 1, now)
    insert.run('deepseek', 'DeepSeek', 'openai', 'https://api.deepseek.com/v1', null, JSON.stringify(['chat', 'embedding', 'search', 'asr']), 'deepseek-chat', 'shared', 1, now)
    insert.run('anthropic', 'Anthropic', 'anthropic', 'https://api.anthropic.com', null, JSON.stringify(['chat']), 'claude-sonnet-4-5', 'private', 1, now)
    insert.run('ollama', '本地 Ollama', 'openai', 'http://127.0.0.1:11434/v1', null, JSON.stringify(['chat', 'embedding']), 'qwen2.5:7b', 'local', 0, now)
  }

  if (Object.keys(system.routes()).length === 0) {
    const deepseek = process.env.DEEPSEEK_API_KEY
    system.setRoute('chat.cheap', 'mock', 'mock', 'mock-cheap', 'local')
    system.setRoute('chat.fast', deepseek ? 'deepseek' : 'mock', deepseek ? 'deepseek-flash' : 'mock', deepseek ? process.env.IFG_DEEPSEEK_FAST ?? 'deepseek-chat' : 'mock-fast', deepseek ? 'cloud' : 'local')
    system.setRoute('chat.strong', deepseek ? 'deepseek' : 'mock', deepseek ? 'deepseek-v4-pro' : 'mock', deepseek ? process.env.IFG_DEEPSEEK_STRONG ?? 'deepseek-reasoner' : 'mock-strong', deepseek ? 'cloud' : 'local')
    system.setRoute('embedding', 'mock', 'local', 'hashed-256', 'local')
    system.setRoute('asr', 'mock', 'local', 'mock-asr', 'local')
    system.setRoute('search', 'mock', 'mock', 'mock-search', 'local')
    system.setRoute('fetch', 'mock', 'mock', 'mock-fetch', 'local')
    system.setRoute('rerank', 'mock', 'lexical', 'lexical-overlap', 'local')
    system.setRoute('ocr', 'mock', 'none', 'unset', 'local')
  }
}

/** Mark onboarding done for installs whose owner already has a real (non-placeholder) name. */
export function backfillOnboarding(system: SystemStore) {
  if (system.settings().onboardingDone === 'true') return
  const owner = system.profiles().find((p: any) => p.role === 'admin')
  if (!owner) return
  const placeholder = new Set(['', '张三', '李四', '林知遥', '陈屿', '待设置', '管理员'])
  if (!placeholder.has(owner.name ?? '')) {
    system.setSetting('onboardingDone', 'true')
  }
}

/** Insert provider presets added after first boot (existing installs). */
export function backfillProviders(system: SystemStore) {
  const _ids = new Set(system.providers().map((p: any) => p.id))
  const _now = nowIso()
  const defaults: Record<string, string> = {
    deepseek: 'deepseek-chat',
    anthropic: 'claude-sonnet-4-5',
    ollama: 'qwen2.5:7b',
  }
  // DeepSeek exposes ASR on the same key; make that visible in the provider capabilities.
  const ds = system.getProvider('deepseek')
  if (ds) {
    const caps = new Set<string>(JSON.parse(ds.capabilities ?? '[]'))
    if (!caps.has('asr')) {
      caps.add('asr')
      system.db.prepare('UPDATE providers SET capabilities = ? WHERE id = ?').run(JSON.stringify([...caps]), 'deepseek')
    }
  }
  for (const [id, model] of Object.entries(defaults)) {
    system.db.prepare('UPDATE providers SET default_model = ? WHERE id = ? AND (default_model IS NULL OR default_model = \'\')').run(model, id)
  }
}

/** Backfill routes added after the first boot so existing installs get them. */
export function backfillRoutes(system: SystemStore) {
  const routes = system.routes()
  const deepseekReady = Boolean(system.providerKey('deepseek'))
  if (deepseekReady && (!routes['asr'] || routes['asr'].providerId === 'mock')) {
    system.setRoute('asr', 'deepseek', 'deepseek', 'deepseek-asr', 'cloud')
  }
  if (!routes['rerank']) system.setRoute('rerank', 'mock', 'lexical', 'lexical-overlap', 'local')
  if (!routes['ocr']) system.setRoute('ocr', 'mock', 'none', 'unset', 'local')
}

/**
 * Profiles created before the seed used the profile's own name still carry a placeholder
 * resume (林知遥 / 张三 …), which reads as "this profile shows someone else's résumé".
 * Rename only the untouched demo résumé, never a real import.
 */
const SEED_PLACEHOLDER_NAMES = ['张三', '李四', '林知遥', '陈屿', '待设置', '管理员']

function migrateSeededResume(store: ProfileStore, displayName: string) {
  if (!displayName) return
  const row = store.db.prepare('SELECT id, source_name, structured FROM resumes WHERE active = 1').get() as any
  if (!row) return
  let doc: any
  try {
    doc = JSON.parse(row.structured)
  } catch {
    return
  }
  const name = String(doc?.name ?? '')
  if (!SEED_PLACEHOLDER_NAMES.includes(name) || name === displayName) return
  doc.name = displayName
  const source = String(row.source_name ?? '')
  const nextSource = SEED_PLACEHOLDER_NAMES.some((n) => source.startsWith(n))
    ? source.replace(/^[^_]+/, displayName)
    : source
  store.db.prepare('UPDATE resumes SET structured = ?, source_name = ? WHERE id = ?').run(JSON.stringify(doc), nextSource, row.id)
}

/**
 * Demo knowledge base, résumé and memory exist for tests, screenshots and `ifg demo`.
 * A real Profile starts empty: the first-run experience must not pretend the user already
 * imported 八股图谱 + 一份简历.
 */
export function ensureProfileSeeded(store: ProfileStore, profileName?: string) {
  if (process.env.IFG_SEED_DEMO !== '1') return
  // Every Profile used to be seeded with 张三's résumé, so 李四 opened their profile and saw
  // someone else's name — it looked like a data leak even though the rows were separate.
  const displayName = (profileName ?? '').trim() || '张三'
  migrateSeededResume(store, (profileName ?? '').trim())
  const collectionCount = (store.db.prepare('SELECT COUNT(*) AS n FROM kb_collections').get() as any).n
  if (!collectionCount) {
    const now = nowIso()
    store.db
      .prepare('INSERT INTO kb_collections(id,name,description,shared,owner,created_at) VALUES (?,?,?,?,?,?)')
      .run('backend', '后端八股', 'Redis、MySQL、Java 并发与算法笔记', 0, 'lin', now)
    store.db
      .prepare('INSERT INTO kb_collections(id,name,description,shared,owner,created_at) VALUES (?,?,?,?,?,?)')
      .run('projects', '项目资料', '在线数据迁移、网关重构与故障复盘', 0, 'lin', now)
    for (const doc of KB_DOCS) {
      importDocument(store, {
        collectionId: doc.collection,
        path: doc.path,
        title: doc.title,
        content: doc.content,
      })
    }
  }

  if (!(store.db.prepare('SELECT COUNT(*) AS n FROM resumes').get() as any).n) {
    const doc = {
      id: 'R3',
      name: displayName,
      headline: '后端工程师 · 4 年经验 · 分布式系统与高并发',
      summary:
        '4 年后端开发经验，长期负责交易与数据链路。主导过在线数据迁移（峰值 3.2k QPS）、网关重构与故障演练体系；熟悉 Java 并发、MySQL、Redis 与消息队列。',
      skills: ['Java', 'Spring Boot', 'MySQL', 'Redis', 'Kafka', '分布式事务', 'JVM 调优', 'Kubernetes', 'Python'],
      projects: [
        {
          id: 'R3-P1',
          name: '在线数据迁移',
          role: '技术负责人',
          bullets: [
            '主导 MySQL → 新存储在线迁移，双写 + 本地消息表保证可补偿，灰度读按用户 ID 切流。',
            '设计影子读与差异采样，迁移 4.2 亿行数据，回滚演练 3 次，零资损。',
          ],
        },
        {
          id: 'R3-P2',
          name: '交易网关重构',
          role: '核心开发',
          bullets: ['单体网关按域拆分为 3 个服务，引入限流与熔断，灰度发布覆盖 100% 流量。'],
        },
      ],
      experiences: [
        {
          org: '示例云',
          role: '高级后端工程师',
          period: '2024.03 — 至今',
          bullets: ['负责交易履约链路，支撑峰值 3.2k QPS，P99 从 180ms 降到 72ms。'],
        },
        {
          org: '示例网络',
          role: '后端工程师',
          period: '2022.07 — 2024.02',
          bullets: ['参与网关重构，负责 Redis 集群扩容与热点治理。'],
        },
      ],
    }
    store.db
      .prepare('INSERT INTO resumes(id,version,track,source_name,structured,confirmed,active,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('R3', 'v3', 'backend', `${displayName}_后端_P6_v3.pdf`, JSON.stringify(doc), 1, 1, nowIso())
  }

  if (!(store.db.prepare('SELECT COUNT(*) AS n FROM memory_blocks').get() as any).n) {
    const now = nowIso()
    const insert = store.db.prepare('INSERT INTO memory_blocks(id,title,body,tokens,pinned,updated_at) VALUES (?,?,?,?,?,?)')
    insert.run('mb-1', '身份与目标', '后端工程师，4 年经验，准备社招 P6。目标岗位：示例科技 后端开发（P6）。六周内补齐分布式一致性与系统设计表达。', 86, 1, now)
    insert.run('mb-2', '表达偏好', '回答先给结论，再给两到三条理由，最后补边界或代价。代码题先澄清题意再动手。', 64, 1, now)
    insert.run('mb-3', '已知薄弱点', '分布式一致性的取舍论证偏弱；项目题停在实现层，缺少失败路径与对账闭环；Coding 边界条件容易遗漏。', 78, 1, now)
    insert.run('mb-4', '面试节奏', '习惯 45 分钟完成 5–6 题，八股语速偏快；项目题追问上限建议 3 层。', 58, 0, now)
    store.db
      .prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('f-1', '在「在线数据迁移」项目中负责双写与灰度切流，峰值约 3.2k QPS。', '在线数据迁移', now, null, 0.94, 'R3-P1', now)
    store.db
      .prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('f-2', '目标岗位首轮集中在分布式一致性与项目深挖。', '目标岗位', now, null, 0.81, 'session history', now)
  }

  if (!(store.db.prepare('SELECT COUNT(*) AS n FROM learner_kp').get() as any).n) {
    const now = nowIso()
    const stmt = store.db.prepare(
      'INSERT INTO learner_kp(kp_id,theme,name,importance,mastery,confidence,attempts,last_at,outside) VALUES (?,?,?,?,?,?,?,?,0)',
    )
    KPS.forEach(([theme, name, mastery, importance]) => {
      const id = `${theme} · ${name}`
      // `attempts` must stay 0: it is what tells the dashboard whether any of this was
      // actually practised. Seeding fake attempts showed "平均掌握度 66%" on a fresh
      // install while the same page said "还没有完成过面试".
      stmt.run(id, theme, name, importance, mastery, 0.6, 0, now)
    })
  }
  const snapshots = (store.db.prepare('SELECT COUNT(*) AS n FROM kp_snapshots').get() as any).n
  if (!snapshots) snapshotLearner(store, 'baseline')
}

export function seedAll(systemDb: DB, openProfile: (id: string) => ProfileStore) {
  const secrets = new SecretStore()
  const system = new SystemStore(systemDb, secrets)
  ensureSystemSeeded(system)
  for (const p of system.profiles()) {
    ensureProfileSeeded(openProfile(p.id), p.name)
  }
  return system
}
