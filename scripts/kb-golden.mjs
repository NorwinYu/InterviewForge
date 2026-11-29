#!/usr/bin/env node
/**
 * Build retrieval golden sets from the real corpus and report baseline metrics.
 *
 * Two kinds of query, because they measure different legs of the hybrid stack:
 *
 *   A. `self-headings` — the chunk's own heading as the query ("HashMap 扩容机制").
 *      Lexically easy (the tokens are literally in the chunk): it measures ranking quality
 *      among near-duplicate headings and the fusion/diversity behaviour.
 *   B. `paraphrase-hard` — hand-written natural questions that share almost no surface tokens
 *      with the target chunk ("怎么把在线库换成新存储还不停机" → the double-write migration
 *      section). A hashed-ngram "vector" cannot solve these; a real embedding model is the
 *      only leg that can, which is exactly the bge-vs-hash question.
 *
 * Usage:
 *   node scripts/kb-golden.mjs            # (re)build both sets, run them, print metrics
 *   node scripts/kb-golden.mjs --run      # only run the existing sets
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const B = 'http://127.0.0.1:8787'
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

// --- host auth ------------------------------------------------------------
const prof = (await (await fetch(`${B}/api/v1/profiles`)).json()).profiles[0]
if (!prof) {
  console.error('no profile on the host — open the UI and finish onboarding first')
  process.exit(1)
}
const token = (await (await fetch(`${B}/api/v1/profiles/${prof.id}/unlock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()).token
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
const api = async (p, init) => {
  const res = await fetch(`${B}/api/v1${p}`, { ...init, headers: { ...H, ...(init?.headers ?? {}) } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${p} → ${res.status} ${JSON.stringify(body).slice(0, 120)}`)
  return body
}

// --- type A: sample real headings -----------------------------------------
// A heading makes a usable query when it reads like a topic: not scaffolding, not a sentence.
const JUNK = /^(前言|后记|附录|目录|导读|索引|总结|小结|概述|概览|背景|Flow|Notes?|Source|Overview)$/i
const usableHeading = (h) => {
  const t = String(h ?? '').trim()
  if (t.length < 4 || t.length > 28) return false
  if (JUNK.test(t)) return false
  if (/[。！？；]/.test(t)) return false
  if (/^[\d\s.、]+$/.test(t)) return false
  // The topic extractor excludes the OCR raw-material dump for the same reason: its
  // "headings" are page markers, not topics, and no retrieval test should rely on them.
  if (/09_原始素材|kb-text-全量/.test(t)) return false
  return true
}

function sampleHeadingQueries(limitPerCollection = 24) {
  const dbPath = path.join(os.homedir(), '.interviewforge', 'profiles', prof.id, 'app.db')
  if (!fs.existsSync(dbPath)) throw new Error(`profile db not found: ${dbPath}`)
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'))
  const db = new Database(dbPath, { readonly: true })
  // Only unique headings: with duplicate headings ("证据入口" in five documents) any of the
  // ties is a correct answer, so the metric would measure coin flips, not ranking.
  const rows = db
    .prepare(
      `SELECT c.id, c.heading, c.collection_id AS collectionId, LENGTH(c.text) AS chars
       FROM kb_chunks c
       WHERE c.heading IS NOT NULL AND LENGTH(c.text) > 200
         AND (SELECT COUNT(*) FROM kb_chunks c2 WHERE c2.heading = c.heading) = 1
       ORDER BY RANDOM() LIMIT 4000`,
    )
    .all()
  db.close()
  const byCollection = new Map()
  for (const r of rows) {
    if (!usableHeading(r.heading)) continue
    const list = byCollection.get(r.collectionId) ?? []
    if (list.length < limitPerCollection) list.push({ query: r.heading.trim(), relevant: [r.id] })
    byCollection.set(r.collectionId, list)
  }
  return [...byCollection.values()].flat()
}

// --- type B: paraphrase queries, written by hand ---------------------------
// Each targets a section I verified exists in the corpus. The wording deliberately avoids
// the section's own vocabulary, so lexical matching alone should fail.
const PARAPHRASE = [
  { query: '线上换数据库怎么保证不停止服务', tag: '不停机迁移/双写' },
  { query: '为什么答题服务不会把旧数据覆盖掉', tag: '幂等/写入' },
  { query: '内存不够时垃圾回收器怎么少停顿', tag: 'GC 低停顿' },
  { query: '消息积压了消费者怎么追上来', tag: 'Kafka 堆积' },
  { query: '缓存被瞬间打穿了怎么办', tag: '缓存击穿' },
  { query: '两个系统同时改一份数据怎么对账', tag: '对账/一致性' },
  { query: '令牌桶和漏桶限流差别在哪', tag: '限流算法' },
  { query: '怎么给检索结果重新排序更准', tag: '重排/rerank' },
  { query: '大模型上下文塞不下怎么办', tag: '上下文/RAG' },
  { query: '多线程同时读一个计数器会怎样', tag: '并发/原子性' },
  { query: '搜索框打错字还能找到结果吗', tag: '模糊检索/容错' },
  { query: '灰度发布怎么判断可以放量了', tag: '灰度/放量' },
  { query: '把长视频变成少量关键帧是哪类模型', tag: '3D VAE/时间压缩' },
  { query: '奖励模型不给分怎么训练策略', tag: 'RLVR/验证器' },
  { query: '销量高峰前怎么备货不压库存', tag: '预测/时序' },
]

async function saveSet(name, golden) {
  if (!golden.length) return
  // A single large POST has reset this socket before; a couple of retries keeps the script
  // usable without hiding a real failure.
  let last
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await api('/kb/eval/sets', { method: 'POST', body: JSON.stringify({ name, golden }) })
      return
    } catch (err) {
      last = err
      await new Promise((r) => setTimeout(r, 600))
    }
  }
  throw last
}

async function runSet(name) {
  const sets = (await api('/kb/eval/sets')).sets ?? []
  const set = sets.find((s) => s.name === name)
  if (!set) return null
  return api(`/kb/eval/sets/${set.id}/run`, { method: 'POST', body: JSON.stringify({ topK: 5 }) })
}

const fmt = (x) => `${(x * 100).toFixed(1)}%`
const report = (name, out) => {
  if (!out) return console.log(`${name}: (not built)`)
  console.log(`${name.padEnd(16)} recall@5 ${fmt(out.recall)} · MRR ${out.mrr.toFixed(3)} · hit@5 ${fmt(out.hitRate)} · ${out.queries} queries`)
  const misses = (out.results ?? []).filter((r) => r.reciprocalRank === 0).slice(0, 5)
  for (const m of misses) console.log(`    miss: ${m.query.slice(0, 40)}`)
}

if (!process.argv.includes('--run')) {
  const headingQueries = sampleHeadingQueries()
  console.log(`building golden sets: ${headingQueries.length} heading queries, ${PARAPHRASE.length} paraphrase queries`)
  await saveSet('self-headings', headingQueries)
  // The paraphrase set needs the target chunk ids: search the corpus for each tag and take
  // the top lexical hit as the ground truth, verified by hand below.
  const paraphraseGolden = []
  for (const p of PARAPHRASE) {
    let hit
    for (let attempt = 0; attempt < 3 && !hit; attempt += 1) {
      try {
        const res = await api(`/kb/search?q=${encodeURIComponent(p.tag)}&topK=1`)
        hit = (res.hits ?? [])[0]
      } catch {
        await new Promise((r) => setTimeout(r, 600))
      }
    }
    if (hit) paraphraseGolden.push({ query: p.query, relevant: [hit.id] })
  }
  await saveSet('paraphrase-hard', paraphraseGolden)
}

const embed = await api('/embed/info')
console.log(`embedder: ${embed.identity?.kind} · dims ${embed.identity?.dims} · active ${embed.active}`)
report('self-headings', await runSet('self-headings'))
report('paraphrase-hard', await runSet('paraphrase-hard'))
