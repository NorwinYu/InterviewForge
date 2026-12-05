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
process.env.IFG_SEED_DEMO = '1'

const { Runtime } = await import('../runtime')
const { memorySearch, coreBlocks } = await import('../capabilities/memory')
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
