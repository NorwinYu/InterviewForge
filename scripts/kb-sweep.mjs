/**
 * 融合参数网格搜索：对 kb_eval_sets 里的每个评测集跑一遍，比较 recall@5 / MRR。
 * 只读；用 --profile 指定 profile，默认取第一个。
 *
 *   node --import tsx scripts/kb-sweep.mjs
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const require = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))
const root = fileURLToPath(new URL('..', import.meta.url))
const Database = require('better-sqlite3')
const base = path.join(root, 'server')
const kb = await import(`${base}/capabilities/kb.ts`)
const { ProfileStore } = await import(`${base}/store/profile-store.ts`)
const dataDir = path.join(os.homedir(), '.interviewforge')
const profiles = path.join(dataDir, 'profiles')
const profileId = process.argv.includes('--profile') ? process.argv[process.argv.indexOf('--profile') + 1] : fs.readdirSync(profiles)[0]
const dir = path.join(profiles, profileId)
const store = new ProfileStore(profileId, new Database(path.join(dir,'app.db')), new Database(path.join(dir,'lineage.db')))
const modelsDir = path.join(dataDir, 'models')
const modelDir = fs.existsSync(modelsDir) ? path.join(modelsDir, fs.readdirSync(modelsDir).find((d) => d.startsWith('model_')) ?? '') : ''
if (modelDir) kb.activateLocalEmbedding(modelDir)
const sets = store.db.prepare('SELECT id, name, golden FROM kb_eval_sets').all().map(s => ({ ...s, golden: JSON.parse(s.golden) }))
const evaluate = () => sets.map(s => {
  let hit = 0, rr = 0
  for (const g of s.golden) {
    const ids = new Set((g.chunkIds ?? g.ids ?? g.relevant ?? []).map(String))
    if (!ids.size) continue
    const rank = kb.searchKb(store, g.query, { topK: 5 }).findIndex(h => ids.has(String(h.id)))
    if (rank >= 0) { hit += 1; rr += 1 / (rank + 1) }
  }
  return { name: s.name, n: s.golden.length, recall: hit / s.golden.length, mrr: rr / s.golden.length }
})
const grid = []
for (const w of [0.6, 0.85]) for (const k of [20, 60]) for (const b of [0, 0.005, 0.01, 0.02]) grid.push({ w, k, b })
const rows = []
for (const g of grid) {
  process.env.IFG_KB_FTS_WEIGHT = String(g.w)
  process.env.IFG_KB_RRF_K = String(g.k)
  process.env.IFG_KB_MIX_BONUS = String(g.b)
  const r = evaluate()
  const wsum = r.reduce((n, x) => n + x.n, 0)
  const recall = r.reduce((n, x) => n + x.recall * x.n, 0) / wsum
  const mrr = r.reduce((n, x) => n + x.mrr * x.n, 0) / wsum
  rows.push({ ...g, recall, mrr, per: r.map(x => `${x.name.slice(0,6)} ${(x.recall*100).toFixed(0)}%/${x.mrr.toFixed(2)}`).join('  ') })
}
rows.sort((a, b) => b.recall - a.recall || b.mrr - a.mrr)
for (const r of rows.slice(0, 8)) console.log(`w=${r.w} k=${String(r.k).padStart(2)} bonus=${r.b}  →  recall ${(r.recall*100).toFixed(1)}%  MRR ${r.mrr.toFixed(3)}  | ${r.per}`)
process.exit(0)
