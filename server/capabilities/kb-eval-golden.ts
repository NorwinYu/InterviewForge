import type { ProfileStore } from '../store/profile-store'
import type { GoldenQuery } from './kb-eval'

/**
 * Golden sets built from the local corpus, so retrieval quality can be re-measured by the
 * user at any time without any external service and without shipping a fixture that encodes
 * someone's documents.
 *
 * The measurement only works if the query type matches the leg being tested, which is why
 * the sets are named after what they measure rather than "golden".
 */

export interface GoldenBuildResult {
  name: string
  queries: number
  /** Per-collection breakdown, so a lopsided corpus is visible rather than averaged away. */
  byCollection: { collectionId: string; queries: number }[]
  skipped: { reason: string; count: number }[]
}

export const HEADING_SET_NAME = '标题自检索（自动生成）'

/**
 * Queries whose text is a section title and whose target is that same section.
 *
 * This measures the lexical leg honestly: the tokens are literally in the chunk, so anything
 * below ~80% recall@5 means ranking is losing to unrelated body text — which is exactly the
 * regression the heading-weighted bm25 and the rescue-only vector leg were built to fix.
 *
 * Rules that keep it from measuring noise:
 *  - the heading must be unique in the corpus (duplicate titles make any tie "correct");
 *  - it must read like a topic, not a page marker or a sentence;
 *  - the chunk must carry real text (a 3-word stub cannot be retrieved for meaning).
 */
export function buildHeadingGoldenSet(
  store: ProfileStore,
  opts: { limit?: number; perCollection?: number; minChars?: number } = {},
): { golden: GoldenQuery[]; result: GoldenBuildResult } {
  const limit = opts.limit ?? 60
  const perCollection = opts.perCollection ?? 20
  const minChars = opts.minChars ?? 200
  const skipped = new Map<string, number>()
  const bump = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1)

  // Duplicate headings in one aggregate pass. The obvious correlated subquery
  // (COUNT(*) per row) full-scans the chunk table once per candidate row: 14k chunks made
  // this take two minutes instead of milliseconds.
  const duplicates = new Set(
    (store.db.prepare('SELECT heading FROM kb_chunks WHERE heading IS NOT NULL GROUP BY heading HAVING COUNT(*) > 1').all() as { heading: string }[]).map((r) => r.heading),
  )
  const rows = store.db
    .prepare(
      `SELECT id, heading, collection_id AS collectionId, LENGTH(text) AS chars
       FROM kb_chunks
       WHERE heading IS NOT NULL AND LENGTH(text) >= ?
       ORDER BY RANDOM()
       LIMIT 6000`,
    )
    .all(minChars) as { id: string; heading: string; collectionId: string; chars: number }[]

  const perCollectionCount = new Map<string, number>()
  const golden: GoldenQuery[] = []
  const seenHeadings = new Set<string>()

  for (const row of rows) {
    if (golden.length >= limit) break
    if (seenHeadings.has(row.heading)) continue
    const count = perCollectionCount.get(row.collectionId) ?? 0
    if (count >= perCollection) continue

    const verdict = usableHeading(row.heading, duplicates.has(row.heading) ? 2 : 1)
    if (verdict !== 'ok') {
      bump(verdict)
      continue
    }
    seenHeadings.add(row.heading)
    perCollectionCount.set(row.collectionId, count + 1)
    golden.push({ query: row.heading.slice(row.heading.lastIndexOf(' › ') + 3).trim(), relevant: [row.id] })
  }

  return {
    golden,
    result: {
      name: HEADING_SET_NAME,
      queries: golden.length,
      byCollection: [...perCollectionCount.entries()].map(([collectionId, queries]) => ({ collectionId, queries })),
      skipped: [...skipped.entries()].map(([reason, n]) => ({ reason, count: n })),
    },
  }
}

const SCAFFOLDING = /^(前言|后记|附录|目录|导读|索引|总结|小结|概述|概览|背景|说明|备注|参考|参考链接|资料来源|Notes?|Source|Sources|Overview|Summary)$/i

function usableHeading(raw: string, occurrences: number): string {
  const full = String(raw ?? '').trim()
  const leaf = full.slice(full.lastIndexOf(' › ') + 3).trim()
  if (occurrences > 1) return 'duplicate heading'
  if (leaf.length < 4) return 'too short'
  if (leaf.length > 30) return 'too long'
  if (SCAFFOLDING.test(leaf)) return 'scaffolding word'
  if (/[。！？；]/.test(leaf)) return 'sentence, not title'
  if (/^[\d\s.、()（）-]+$/.test(leaf)) return 'page marker'
  // "pages/188", "batch/b47", "第 3 页": OCR page dumps make meaningless "topics".
  if (/(^|\/)(pages?|batch|full|docs?)\/[^/]*$/i.test(leaf)) return 'raw material path'
  if (/^第\s*\d+\s*页$/.test(leaf)) return 'page marker'
  return 'ok'
}
