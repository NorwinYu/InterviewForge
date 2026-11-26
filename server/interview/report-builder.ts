/**
 * Report assembly, shared by the first submission and a rescore.
 *
 * The two paths had ~80 lines of identical code (mean score, skipped questions, citation
 * counters, degradation marker, version write) and had already drifted twice: the score mean was
 * fixed in one place only, and the signed copy was taken before citations in the other. Keeping
 * one builder means the report a user sees is produced by exactly one code path.
 */
import type { ProfileStore } from '../store/profile-store'
import type { SessionState, SessionReport, QuestionScore } from '../kernel/types'
import { nowIso } from '../config'

export interface ReportInput {
  store: ProfileStore
  sessionId: string
  state: SessionState
  scores: QuestionScore[]
  /** Detail rows as shown next to the score (per-question cards). */
  questionsDetail: NonNullable<SessionReport['questions']>
  coach: { verdict?: string; summary?: string; strengths?: string[]; improvements?: string[]; dimensions?: { name: string; value: number }[] }
  /** Type buckets (八股 / 项目 / Coding) derived from the detail rows. */
  typeScores: { label: string; value: number }[]
  /** Extra coaching improvements from the JD, already merged. */
  improvements: string[]
  /** Keep the previous citation coverage while a rescore recomputes it. */
  previous?: Pick<SessionReport, 'citationCoverage' | 'citationCounts'>
  /** Fills in progress/skipped when the run ended early. */
  markIncomplete: <T extends { verdict: string; summary: string; progress: { planned: number; scored: number } }>(report: T) => T
  citations: { coverage: number; verified: number; partial: number; unsupported: number; claims: number; questions: NonNullable<SessionReport['citationByQuestion']> }
  degradedSteps: number
}

/** Mean of the per-question scores: a report score must be recomputable from its own cards. */
export function meanScore(detail: { score: number }[]): number {
  return Math.round(detail.reduce((a, b) => a + b.score, 0) / Math.max(1, detail.length))
}

export function buildReport(input: ReportInput): SessionReport {
  const { state, questionsDetail, coach } = input
  const skipped = state.questions
    .filter((q) => !state.scores.some((s) => s.questionId === q.id))
    .map((q) => ({ questionId: q.id, topic: q.topic ?? '', type: q.type }))

  const report: SessionReport = input.markIncomplete({
    progress: { planned: state.questions.length, scored: questionsDetail.length, skipped },
    score: meanScore(questionsDetail),
    verdict: coach.verdict ?? '需要加强',
    summary: coach.summary ?? '本场完成。',
    strengths: coach.strengths ?? [],
    improvements: input.improvements,
    typeScores: input.typeScores,
    questions: questionsDetail,
    dimensions: (coach.dimensions ?? []) as SessionReport['dimensions'],
    costUsd: state.counters.costUsd,
    tokens: state.counters.tokens,
    generatedAt: nowIso(),
    ...(input.previous ?? {}),
  })

  report.citationCoverage = input.citations.coverage
  report.citationCounts = {
    verified: input.citations.verified,
    partial: input.citations.partial,
    unsupported: input.citations.unsupported,
    claims: input.citations.claims,
  }
  report.citationByQuestion = input.citations.questions
  if (input.degradedSteps > 0) {
    // A score produced by the local mock is not a model score. Say it in the report itself.
    report.degraded = { steps: input.degradedSteps, reason: '模型调用失败，部分步骤由本地规则生成' }
  }
  return report
}

/** How many provider fallbacks this session hit — the signal that a score is partly local. */
export function degradedStepCount(store: ProfileStore, sessionId: string): number {
  const row = store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = 'provider.fallback'").get(sessionId) as any
  return Number(row?.n ?? 0)
}

/**
 * Build, then persist. Persisting last matters: the stored copy is what gets hashed and signed,
 * so it has to be the same object the user is shown.
 */
export function assembleAndSave(
  input: ReportInput & { save: (report: SessionReport) => void },
): SessionReport {
  const report = buildReport(input)
  input.save(report)
  return report
}
