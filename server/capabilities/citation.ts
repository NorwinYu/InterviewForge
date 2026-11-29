import type { ProfileStore } from '../store/profile-store'
import type { ProvenanceLedger } from '../kernel/provenance'
import { json } from '../db'
import { getChunk } from './kb'
import { reportHash } from '../interview/report-hash'
import { signReportHash } from '../interview/report-signature'

export interface CitationVerification {
  verified: number
  partial: number
  unsupported: number
  claims: number
  coverage: number
  questions: { questionId: string; verified: number; partial: number; unsupported: number; total: number }[]
}

/**
 * Verify every claim for a session against its cited KB chunks.
 * `artifactSuffix` scopes the pass to one report version ('' = initial, ':vN' = rescore N);
 * without it, claims from earlier scorings of the same question are counted again and
 * overwrite each other's verification.
 */
export function verifySessionCitations(store: ProfileStore, ledger: ProvenanceLedger, sessionId: string, artifactSuffix = ''): CitationVerification {
  ledger.flush()
  const claims = (store.lineage.prepare('SELECT * FROM claims WHERE session_id = ? OR session_id IS NULL').all(sessionId) as any[]).filter((cl) => {
    const aid = String(cl.artifact_id ?? '')
    if (!aid.startsWith('score:')) return true
    return artifactSuffix ? aid.endsWith(artifactSuffix) : aid.split(':').length === 2
  })
  let verified = 0
  let partial = 0
  let unsupported = 0
  const byQuestion = new Map<string, { verified: number; partial: number; unsupported: number }>()
  for (const cl of claims) {
    if (!cl.artifact_id || !cl.question_id) continue
    const ids = json(cl.source_ids, []) as string[]
    let best: 'verified' | 'partial' | 'unsupported' = 'unsupported'
    for (const sourceId of ids) {
      const chunk = getChunk(store, sourceId)
      if (!chunk) continue
      const verdict = ledger.entailment(`${chunk.text} ${chunk.heading}`, cl.text)
      if (verdict === 'verified') {
        best = 'verified'
        break
      }
      if (verdict === 'partial') best = 'partial'
    }
    store.lineage.prepare('UPDATE claims SET verification = ? WHERE id = ?').run(best, cl.id)
    const bucket = byQuestion.get(cl.question_id) ?? { verified: 0, partial: 0, unsupported: 0 }
    bucket[best] += 1
    byQuestion.set(cl.question_id, bucket)
    if (best === 'verified') verified += 1
    else if (best === 'partial') partial += 1
    else unsupported += 1
  }
  const questions = [...byQuestion.entries()].map(([questionId, c]) => ({
    questionId,
    ...c,
    total: c.verified + c.partial + c.unsupported,
  }))
  const covered = questions.filter((q) => q.verified > 0).length
  return {
    verified,
    partial,
    unsupported,
    claims: verified + partial + unsupported,
    coverage: questions.length ? Math.round((covered / questions.length) * 100) : 0,
    questions,
  }
}

/** Persist coverage to the latest report version and the session row. */
export function persistCitationCoverage(store: ProfileStore, sessionId: string, out: CitationVerification) {
  const latest = store.db.prepare('SELECT * FROM report_versions WHERE session_id = ? ORDER BY version DESC LIMIT 1').get(sessionId) as any
  if (!latest) return null
  const rep = json<any>(latest.report, {})
  rep.citationCoverage = out.coverage
  rep.citationCounts = { verified: out.verified, partial: out.partial, unsupported: out.unsupported }
  rep.citationByQuestion = out.questions
  store.db.prepare('UPDATE report_versions SET report = ?, hash = ?, signature = ? WHERE id = ?').run(JSON.stringify(rep), reportHash(rep), signReportHash(reportHash(rep)), latest.id)
  store.db.prepare('UPDATE sessions SET report = ? WHERE id = ?').run(JSON.stringify(rep), sessionId)
  return rep
}
