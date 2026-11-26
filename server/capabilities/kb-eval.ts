import fs from 'node:fs'
import type { ProfileStore } from '../store/profile-store'
import { searchKb } from './kb'
import { nowIso, shortId } from '../config'
import { json } from '../db'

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

export function parseGolden(file: string): GoldenQuery[] {
  const lines = fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
  return lines.map((line, i) => {
    const row = JSON.parse(line)
    if (!row.query || !Array.isArray(row.relevant)) throw new Error(`line ${i + 1}: expected {"query","relevant":[]}`)
    return { query: String(row.query), relevant: row.relevant.map(String) }
  })
}

export function evaluateRetrieval(store: ProfileStore, golden: GoldenQuery[], topK = 5, collectionId?: string) {
  const results: EvalQueryResult[] = golden.map((q) => {
    const hits = searchKb(store, q.query, { topK, collectionIds: collectionId ? [collectionId] : undefined })
    const listed = hits.map((h) => ({ id: h.id, score: h.score, relevant: q.relevant.includes(h.id) }))
    const found = new Set(listed.filter((h) => h.relevant).map((h) => h.id))
    const recall = q.relevant.length ? found.size / q.relevant.length : 0
    const rank = listed.findIndex((h) => h.relevant)
    return { query: q.query, recall, reciprocalRank: rank >= 0 ? 1 / (rank + 1) : 0, hits: listed }
  })
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
  return {
    queries: results.length,
    topK,
    recall: mean(results.map((r) => r.recall)),
    mrr: mean(results.map((r) => r.reciprocalRank)),
    hitRate: results.length ? results.filter((r) => r.reciprocalRank > 0).length / results.length : 0,
    results,
  }
}


export function saveEvalSet(store: ProfileStore, input: { name: string; collectionId?: string; golden: GoldenQuery[] }) {
  const existing = store.db.prepare('SELECT id FROM kb_eval_sets WHERE name = ?').get(input.name) as any
  const id = existing?.id ?? shortId('evalset')
  if (existing) {
    store.db.prepare('UPDATE kb_eval_sets SET collection_id = ?, golden = ? WHERE id = ?').run(input.collectionId ?? null, JSON.stringify(input.golden), id)
  } else {
    store.db
      .prepare('INSERT INTO kb_eval_sets(id,name,collection_id,golden,created_at) VALUES (?,?,?,?,?)')
      .run(id, input.name, input.collectionId ?? null, JSON.stringify(input.golden), nowIso())
  }
  return { id, name: input.name, queries: input.golden.length }
}

export function listEvalSets(store: ProfileStore) {
  return (store.db.prepare('SELECT id,name,collection_id,golden,created_at FROM kb_eval_sets ORDER BY created_at DESC').all() as any[]).map((r) => ({
    id: r.id,
    name: r.name,
    collectionId: r.collection_id,
    queries: (json<GoldenQuery[]>(r.golden, []) ?? []).length,
    createdAt: r.created_at,
  }))
}

export function deleteEvalSet(store: ProfileStore, id: string) {
  const row = store.db.prepare('SELECT id FROM kb_eval_sets WHERE id = ?').get(id) as any
  if (!row) return false
  store.db.prepare('DELETE FROM kb_eval_runs WHERE set_id = ?').run(id)
  store.db.prepare('DELETE FROM kb_eval_sets WHERE id = ?').run(id)
  return true
}

export function getEvalSet(store: ProfileStore, id: string) {
  const row = store.db.prepare('SELECT * FROM kb_eval_sets WHERE id = ?').get(id) as any
  if (!row) return null
  return { id: row.id, name: row.name, collectionId: row.collection_id, golden: json<GoldenQuery[]>(row.golden, []), createdAt: row.created_at }
}

export function runEvalSet(store: ProfileStore, id: string, topK = 5) {
  const row = store.db.prepare('SELECT * FROM kb_eval_sets WHERE id = ?').get(id) as any
  if (!row) return null
  const golden = json<GoldenQuery[]>(row.golden, [])
  const out = evaluateRetrieval(store, golden, topK, row.collection_id ?? undefined)
  const runId = shortId('evalrun')
  store.db
    .prepare('INSERT INTO kb_eval_runs(id,set_id,top_k,recall,mrr,hit_rate,detail,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(runId, id, topK, out.recall, out.mrr, out.hitRate, JSON.stringify({ queries: out.queries, results: out.results }), nowIso())
  return { runId, setName: row.name, ...out }
}

export function listEvalRuns(store: ProfileStore, limit = 20) {
  return store.db
    .prepare('SELECT r.id,r.set_id,s.name,r.top_k,r.recall,r.mrr,r.hit_rate,r.created_at FROM kb_eval_runs r LEFT JOIN kb_eval_sets s ON s.id = r.set_id ORDER BY r.created_at DESC LIMIT ?')
    .all(limit) as any[]
}
