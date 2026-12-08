/**
 * 在本地重跑所有检索评测集，并把结果写回 kb_eval_runs（与 API 的 runEvalSet 同一套逻辑）。
 *
 * 为什么需要它：`pnpm metrics` 读的是 kb_eval_runs 里最近一次的结果。改了融合参数之后，
 * 如果没人重跑评测，指标会一直显示旧数字——文档写着 82.8%，库里还是 81.3%，两边对不上。
 *
 *   node --import tsx scripts/kb-eval.mjs            # 跑全部评测集
 *   node --import tsx scripts/kb-eval.mjs --top 10   # 换 topK
 *   node --import tsx scripts/kb-eval.mjs --dry      # 只算不写库
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))
const Database = require('better-sqlite3')
const root = fileURLToPath(new URL('..', import.meta.url))

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const flag = (name) => args.includes(`--${name}`)

const dataDir = path.join(os.homedir(), '.interviewforge')
const profilesDir = path.join(dataDir, 'profiles')
const profileId = arg('profile', fs.existsSync(profilesDir) ? fs.readdirSync(profilesDir)[0] : '')
const topK = Number(arg('top', '5'))

const kb = await import(path.join(root, 'server/capabilities/kb.ts'))
const evalMod = await import(path.join(root, 'server/capabilities/kb-eval.ts'))
const { ProfileStore } = await import(path.join(root, 'server/store/profile-store.ts'))

const dir = path.join(profilesDir, profileId)
const store = new ProfileStore(profileId, new Database(path.join(dir, 'app.db')), new Database(path.join(dir, 'lineage.db')))

// 本地 ONNX 嵌入器存在就激活，否则评测跑的是哈希兜底——那测的不是线上的那条腿。
const modelsDir = path.join(dataDir, 'models')
const modelDir = fs.existsSync(modelsDir)
  ? path.join(modelsDir, fs.readdirSync(modelsDir).find((d) => d.startsWith('model_')) ?? '')
  : ''
if (modelDir && fs.existsSync(path.join(modelDir, 'model_quantized.onnx'))) {
  kb.activateLocalEmbedding(modelDir)
  console.log(`embedder: ${path.basename(modelDir)} · ${JSON.stringify(kb.embeddingIdentity())}`)
} else {
  console.log('embedder: hashed fallback（未找到本地模型，评测结果不代表线上）')
}

let weightSum = 0
let recallSum = 0
let mrrSum = 0
for (const set of evalMod.listEvalSets(store)) {
  const out = evalMod.runEvalSet(store, set.id, topK)
  if (!out) continue
  const n = out.results?.length ?? set.queries
  weightSum += n
  recallSum += out.recall * n
  mrrSum += out.mrr * n
  console.log(`  ${set.name.padEnd(28)} ${n} 条 · recall@${topK} ${(out.recall * 100).toFixed(1)}% · MRR ${out.mrr.toFixed(3)}${flag('dry') ? '（dry，未写库）' : ''}`)
}
if (weightSum) {
  console.log(`加权：recall ${((recallSum / weightSum) * 100).toFixed(1)}% · MRR ${(mrrSum / weightSum).toFixed(3)}`)
}
process.exit(0)
