import { spawnSync } from 'node:child_process'

export interface RerankCandidate {
  id: string
  text: string
  score?: number
}

function lexicalScore(query: string, text: string) {
  const q = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (!q.length) return 0
  const lower = text.toLowerCase()
  let hits = 0
  for (const term of new Set(q)) if (lower.includes(term)) hits += 1
  return hits / new Set(q).size
}

/**
 * Re-rank retrieval candidates. Uses IFG_RERANK_CMD when configured
 * (stdin: {query, candidates}, stdout: [{id, score}]), otherwise a
 * deterministic lexical-overlap fallback so offline runs stay stable.
 */
export function rerank(query: string, candidates: RerankCandidate[]): { candidates: RerankCandidate[]; engine: string } {
  if (candidates.length < 2) return { candidates, engine: 'none' }
  const command = process.env.IFG_RERANK_CMD
  if (command) {
    try {
      const out = spawnSync('/bin/sh', ['-c', command], {
        input: JSON.stringify({ query, candidates }),
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
      })
      if (out.status === 0 && out.stdout) {
        const parsed = JSON.parse(String(out.stdout)) as { id: string; score: number }[]
        const byId = new Map(parsed.map((r) => [String(r.id), Number(r.score)]))
        const ranked = [...candidates]
          .map((c) => ({ ...c, score: byId.get(c.id) ?? lexicalScore(query, c.text) }))
          .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
        return { candidates: ranked, engine: 'command' }
      }
    } catch {
      /* fall through to lexical */
    }
  }
  const ranked = [...candidates]
    .map((c) => ({ ...c, score: lexicalScore(query, c.text) }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  return { candidates: ranked, engine: 'lexical' }
}
