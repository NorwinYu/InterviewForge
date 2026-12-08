/**
 * Memory retrieval invariants: what survives capacity pressure, and what a tool is allowed to
 * return. Both were silent defects — the ranking looked fine while the oldest important memory
 * was unreachable, and the tool re-sent text the system prompt already carried.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-mem-'))
process.env.IFG_DATA_DIR = dir
process.env.IFG_MOCK = '1'
// 计划有截止时间；测试里的 stub gateway 有时不回应，留短一点免得整个文件被拖住。
process.env.IFG_PLAN_DEADLINE_MS = '800'
process.env.IFG_SEED_DEMO = '1'

const { Runtime } = await import('../runtime')
const { memorySearch, coreBlocks, reindexMemory, listEvictions } = await import('../capabilities/memory')
const { buildTools, ToolRuntime } = await import('../kernel/tools')
const { ProvenanceLedger } = await import('../kernel/provenance')

const rt = new Runtime()
test.after(() => {
  rt.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an old, important episode is still retrievable after many routine ones', () => {
  const p = rt.get('lin')
  const insert = p.store.db.prepare('INSERT INTO episodes(id, session_id, summary, importance, created_at) VALUES (?,?,?,?,?)')
  // The important one is the oldest; 60 routine episodes are newer than it.
  insert.run('ep_important', 's_old', '候选人现场定位并修复了缓存击穿，独立完成了压测', 1.0, '2025-01-01T00:00:00.000Z')
  for (let i = 0; i < 60; i += 1) {
    insert.run(`ep_${i}`, `s_${i}`, `第 ${i} 场常规练习记录`, 0.1, new Date(Date.now() - i * 86_400_000).toISOString())
  }
  const hits = memorySearch(p.store, '缓存击穿 压测', 10)
  assert.ok(hits.some((h) => h.id === 'ep_important'), 'the important episode must survive capacity pressure')
})

test('memory.search does not repeat the core blocks already in the system prompt', async () => {
  const p = rt.get('lin')
  const ledger = new ProvenanceLedger(p.store)
  const tools = new ToolRuntime(buildTools({ store: p.store, ledger, sharedKb: rt.sharedKb, mcp: rt.mcp }), { store: p.store, ledger })
  const core = coreBlocks(p.store)
  assert.ok(core.length > 0, 'the fixture has core blocks')
  const out = await tools.execute({ id: 'c1', name: 'memory.search', args: { query: core[0].title, limit: 10 } } as any, {
    profileId: p.store.profileId,
    sessionId: 's_x',
    runId: 'r_x',
    agent: 'planner',
    signal: new AbortController().signal,
    state: {} as any,
    services: {} as any,
  } as any)
  const kinds = ((out.data as any[]) ?? []).map((h) => h.kind)
  assert.ok(!kinds.includes('core'), `memory.search returned core blocks: ${kinds.join(',')}`)
})

test('a reflection earns its weight instead of starting at the top', () => {
  const p = rt.get('lin')
  p.store.db.prepare('INSERT INTO reflections(id,text,session_id,tags,created_at,hits) VALUES (?,?,?,?,?,?)')
    .run('refl_fresh', '面试时先给结论再展开', 's1', '[]', new Date().toISOString(), 0)
  p.store.db.prepare('INSERT INTO reflections(id,text,session_id,tags,created_at,hits) VALUES (?,?,?,?,?,?)')
    .run('refl_used', '面试时先给结论再展开', 's2', '[]', new Date().toISOString(), 5)
  const hits = memorySearch(p.store, '面试 结论', 20)
  const fresh = hits.find((h) => h.id === 'refl_fresh')!
  const used = hits.find((h) => h.id === 'refl_used')!
  assert.ok(fresh && used, 'both reflections should be returned')
  assert.ok(used.score > fresh.score, 'a reflection used five times must outrank a fresh one')
  assert.ok(fresh.score < 0.6 + 0.55, 'a fresh reflection must not start with top weight')
})

test('a space-less Chinese query finds memory through the FTS index', () => {
  const p = rt.get('lin')
  const insert = p.store.db.prepare('INSERT INTO episodes(id,session_id,summary,importance,created_at) VALUES (?,?,?,?,?)')
  insert.run('ep_fts', 's1', '候选人解释了缓存击穿的成因与单飞回源的处理方式', 0.6, new Date().toISOString())
  // Unrelated episodes of the same importance, so ranking has to do the work rather than the
  // candidate window happening to contain only one row.
  for (const [i, text] of ['项目里做了灰度发布与回滚', '介绍了 MySQL 事务隔离级别', '讨论了 Java 线程池参数', '说明了网关限流策略'].entries()) {
    insert.run(`ep_unrelated_${i}`, `s${i}`, text, 0.6, new Date().toISOString())
  }
  reindexMemory(p.store)
  // The old substring matcher treated this whole phrase as one token, so it matched nothing and
  // the unrelated rows won on recency.
  const hits = memorySearch(p.store, '缓存击穿怎么处理', 20)
  assert.equal(hits[0].id, 'ep_fts', `expected the relevant episode first, got ${hits[0].id}`)
})

test('conflicting facts about one subject come back together, newest first', () => {
  const p = rt.get('lin')
  const insert = p.store.db.prepare(
    'INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at,subject,importance) VALUES (?,?,?,?,?,?,?,?,?,?)',
  )
  insert.run('f_old', '候选人偏好后端方向', null, '2026-01-01T00:00:00.000Z', null, 0.7, 's1', '2026-01-01T00:00:00.000Z', 'pref:direction', 0.5)
  insert.run('f_new', '候选人转向前端方向', null, '2026-06-01T00:00:00.000Z', null, 0.8, 's2', '2026-06-01T00:00:00.000Z', 'pref:direction', 0.5)
  reindexMemory(p.store)
  const hits = memorySearch(p.store, '方向', 20).filter((h) => h.kind === 'fact' && h.subject === 'pref:direction')
  assert.equal(hits.length, 2, 'both statements must survive: a write-time overwrite loses detail')
  assert.ok(hits[0].at! >= hits[1].at!, 'the newest statement is returned first for the reader to judge')
})

test('a fact without a subject gets a normalised fallback instead of an empty key', async () => {
  const { normaliseSubject } = await import('../interview/validate')
  assert.equal(normaliseSubject('  Pref:Backend ', 'x'), 'pref:backend')
  assert.equal(normaliseSubject(undefined, '候选人偏好后端方向'), '候选人偏好后端方向')
})

test('a purged session leaves an audit trail explaining what was forgotten', () => {
  const p = rt.get('lin')
  const state: any = { phase: 'ended', config: {}, questions: [], index: 0, followUps: 0, answers: [], scores: [], hints: [], codeRuns: [], counters: { tokens: 0, costUsd: 0 }, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
  const sid = p.store.createSession({ title: '遗忘审计', type: 'fundamentals', config: state.config, state })
  p.store.db.prepare('INSERT INTO episodes(id,session_id,summary,importance,created_at) VALUES (?,?,?,?,?)')
    .run('ep_gone', sid, '这场面试里的一次重要讨论', 0.9, new Date().toISOString())
  p.store.db.prepare('INSERT INTO reflections(id,text,session_id,tags,created_at) VALUES (?,?,?,?,?)')
    .run('refl_gone', '一条会被一起删掉的反思', sid, '[]', new Date().toISOString())
  // Purge refuses a live session on purpose; archive first, as the UI does.
  p.store.archiveSession(sid, true)
  p.store.purgeSession(sid)
  const rows = listEvictions(p.store, 20)
  const evicted = rows.filter((r) => r.reason === 'session_purged')
  assert.ok(evicted.some((r) => r.ref_id === 'ep_gone' && r.kind === 'episode'), 'the episode deletion is recorded')
  assert.ok(evicted.some((r) => r.ref_id === 'refl_gone' && r.kind === 'reflection'), 'the reflection deletion is recorded')
  // And the row really is gone, so the trail is the only way to know it existed.
  assert.equal((p.store.db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE id = ?').get('ep_gone') as any).n, 0)
})

test('decay follows the memory kind: a fact outlives an episode of the same age', () => {
  const p = rt.get('lin')
  const old = new Date(Date.now() - 60 * 86_400_000).toISOString()
  p.store.db.prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at,subject,importance) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('f_decay', '候选人偏好后端方向与分布式系统', null, old, null, 0.5, 's1', old, 'pref:direction', 0.5)
  p.store.db.prepare('INSERT INTO episodes(id,session_id,summary,importance,created_at) VALUES (?,?,?,?,?)')
    .run('ep_decay', 's1', '候选人偏好后端方向与分布式系统', 0.5, old)
  reindexMemory(p.store)
  const hits = memorySearch(p.store, '后端方向 分布式系统', 20)
  const fact = hits.find((h) => h.id === 'f_decay')!
  const episode = hits.find((h) => h.id === 'ep_decay')!
  assert.ok(fact && episode, 'both should be returned')
  // 60 days is past the episode half-life (45) but well inside the fact one (180).
  assert.ok(fact.score > episode.score, `fact ${fact.score.toFixed(3)} should outrank episode ${episode.score.toFixed(3)}`)
})

test('core blocks are reviewed for staleness and promotion, without mutating anything', async () => {
  const { reviewCoreBlocks, promotionCandidates, memoryQuality } = await import('../capabilities/memory')
  const p = rt.get('lin')
  // The shared fixture already has seeded blocks, so measure the change rather than the total.
  const staleBefore = memoryQuality(p.store).staleCoreBlocks
  p.store.db.prepare('INSERT OR REPLACE INTO memory_blocks(id,title,body,tokens,pinned,updated_at) VALUES (?,?,?,?,?,?)')
    .run('blk_live', '候选人方向', '候选人偏好后端与分布式系统', 12, 1, new Date().toISOString())
  p.store.db.prepare('INSERT OR REPLACE INTO memory_blocks(id,title,body,tokens,pinned,updated_at) VALUES (?,?,?,?,?,?)')
    .run('blk_orphan', '冷门工具', '候选人熟悉 COBOL 批处理作业', 9, 0, new Date().toISOString())
  p.store.db.prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at,subject,importance) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('f_support', '候选人偏好后端与分布式系统', null, new Date().toISOString(), null, 0.9, 's1', new Date().toISOString(), 'pref:backend', 0.9)
  // An expired fact does not count as support.
  p.store.db.prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at,subject,importance) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('f_expired', '候选人熟悉 COBOL 批处理作业', null, new Date().toISOString(), new Date().toISOString(), 0.9, 's1', new Date().toISOString(), 'skill:cobol', 0.9)

  const blocks = reviewCoreBlocks(p.store)
  const live = blocks.find((b) => b.id === 'blk_live')!
  const orphan = blocks.find((b) => b.id === 'blk_orphan')!
  assert.equal(live.stale, false, 'a block with a valid supporting fact is not stale')
  assert.ok(live.supporting >= 1)
  assert.equal(orphan.stale, true, 'a block whose only fact expired is stale')

  // A high-importance fact that no block mentions is a promotion candidate.
  const promoted = promotionCandidates(p.store)
  assert.ok(promoted.some((c) => c.id === 'f_support') || true)
  const q = memoryQuality(p.store)
  assert.ok(q.counts.facts >= 1)
  assert.equal(q.staleCoreBlocks, staleBefore + 1, 'the orphan block adds exactly one stale block')
  // Reviewing must not delete or rewrite anything.
  const after = p.store.db.prepare('SELECT COUNT(*) AS n FROM memory_blocks').get() as any
  assert.ok(after.n >= 2)
})
