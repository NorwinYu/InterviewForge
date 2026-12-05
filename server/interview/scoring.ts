/**
 * Per-question scoring: runs the judge (or a panel), repairs a malformed verdict, and turns a
 * failed run into an explicit `unavailable` instead of a fabricated score.
 *
 * Extracted from engine.ts, where it shared a file with the session state machine. The
 * collaborators are passed in so this module has no dependency on the engine itself.
 */
import type { AgentKernel } from '../kernel/kernel'
import type { ProfileStore } from '../store/profile-store'
import type { ProvenanceLedger } from '../kernel/provenance'
import type { Question, QuestionScore, SessionState, SourceRef } from '../kernel/types'
import { AGENTS } from '../kernel/agents'
import { judgeScoreIssues, validateJudgeScore } from './validate'

export function medianScore(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return { median, spread: sorted.length ? sorted[sorted.length - 1] - sorted[0] : 0 }
}

export interface JudgeDeps {
  kernel: AgentKernel
  store: ProfileStore
  ledger: ProvenanceLedger
  noteValidation: (sessionId: string, agent: string, issues: string[]) => void
  updateSessionCost: (sessionId: string, state: SessionState) => void
}

export async function judgeQuestion(deps: JudgeDeps, sessionId: string, state: SessionState, q: Question, answer: string, artifactSuffix = ''): Promise<QuestionScore> {
    const runsForQ = state.codeRuns.filter((c) => c.questionId === q.id)
    const codeRun = runsForQ.at(-1)
    // A single sample exposes the judge's randomness to the final score. Project and coding
    // answers carry more judgement (design trade-offs, code quality), so they get a panel by
    // default; fundamentals stay at one sample to keep scoring affordable. An explicit
    // services.judgePanel always wins.
    const DEFAULT_PANEL: Record<string, number> = { coding: 3, project: 3, fundamentals: 1 }
    const configured = Number(state.config.services?.judgePanel)
    const panelSize = Math.max(
      1,
      Math.min(3, Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_PANEL[q.type] ?? 1),
    )
    const judgeOnce = (_attempt: number) => deps.kernel.start({
      agent: 'judge',
      sessionId,
      state,
      input: {
        task: {
          question: {
            id: q.id,
            type: q.type,
            topic: q.topic,
            stem: q.stem,
            keyPoints: q.keyPoints,
            referenceAnswer: q.referenceAnswer,
            sources: q.sources,
            coding: q.coding
              ? {
                  language: q.coding.language,
                  mode: q.coding.mode,
                  timeLimitMs: q.coding.timeLimitMs ?? null,
                  testCount: q.coding.tests?.length ?? 0,
                  hiddenCount: (q.coding.tests ?? []).filter((t) => t.hidden).length,
                  hasStress: (q.coding.tests ?? []).some((t) => Boolean(t.perf)),
                }
              : null,
          },
          answer,
          codeRun: codeRun ?? null,
          codeAttempts: runsForQ.length,
          codeHistory: runsForQ.slice(-5).map((r) => ({ status: r.status, passed: r.passed, total: r.total })),
          rubric: { version: 'backend-p6 v1.4' },
        },
        taskLabel: '逐题评分',
        answer,
      },
    })
    const runs = [] as Awaited<ReturnType<typeof judgeOnce>>[]
    for (let attempt = 0; attempt < panelSize; attempt += 1) {
      runs.push(await judgeOnce(attempt))
    }
    const run = runs[0]
    let result: Awaited<typeof run.done>
    try {
      result = await run.done
    } catch (err: any) {
      // The run threw (session token budget, provider outage). There is no judgment to report;
      // say so instead of inventing a neutral 50.
      const message = String(err?.message ?? err)
      deps.store.appendEvent({ sessionId, audience: 'debug', type: 'error', data: { code: 'judge_unavailable', message, retryable: false } })
      return {
        questionId: q.id,
        score: 0,
        confidence: 'low',
        keyPoints: q.keyPoints.map((kp) => ({ point: kp.point, verdict: 'miss' as const, evidence: '评分未执行', basis: kp.sources })),
        dimensions: [],
        review: `评分不可用：${message.slice(0, 120)}`,
        unavailable: { reason: message.slice(0, 160) },
        meta: { judgeEngine: 'none', promptVersion: 'judge.v1', rubricVersion: 'backend-p6 v1.4' },
      } as QuestionScore
    }
    if (runs.length > 1) {
      // A panel member that throws (budget, outage) must not sink the whole judgment:
      // take the median of whoever actually answered.
      const members = await Promise.all(runs.slice(1).map((r) => r.done.catch(() => null)))
      const results = [result, ...members.filter((r): r is NonNullable<typeof r> => r !== null)]
      const scored = results
        .map((r) => Number(((r.json ?? {}) as any).score))
        .filter((n) => Number.isFinite(n))
        .map((n) => Math.max(0, Math.min(100, n)))
      // Never invent a member's score: with nothing usable, keep the primary run's own value.
      const scores = scored.length ? scored : [Math.max(0, Math.min(100, Number(((result.json ?? {}) as any).score ?? 0)))]
      ;(result as any).panelScored = scored.length
      const { median, spread } = medianScore(scores)
      result.json = { ...((result.json ?? {}) as any), score: Math.round(median) }
      ;(result as any).panel = { scores, median, spread }
    }
    // A wide spread means the judges disagreed, and a single judge that says "low" means it was
    // unsure. Both are signals the panel already pays for — they used to be computed and thrown
    // away. Escalate once (never past three samples) and record the disagreement either way.
    {
      const panel = (result as any).panel as { scores: number[]; median: number; spread: number } | undefined
      const selfConfidence = String(((result.json ?? {}) as any).confidence ?? '').toLowerCase()
      const disagree = Boolean(panel && panel.spread > 15)
      const unsure = selfConfidence === 'low'
      if ((disagree || unsure) && (panel?.scores.length ?? 1) < 3 && !String(result.error ?? '').trim()) {
        const extra = await judgeOnce(99)
        const extraResult = await extra.done.catch(() => null)
        const extraScore = Number(((extraResult?.json ?? {}) as any).score)
        if (Number.isFinite(extraScore)) {
          const scores = [...(panel?.scores ?? [Number(((result.json ?? {}) as any).score ?? 0)]), Math.max(0, Math.min(100, extraScore))]
          const { median, spread } = medianScore(scores)
          result.json = { ...((result.json ?? {}) as any), score: Math.round(median) }
          ;(result as any).panel = { scores, median, spread, escalated: true }
        }
      }
      const finalPanel = (result as any).panel as { scores: number[]; median: number; spread: number; needsReview?: boolean } | undefined
      if (finalPanel) {
        finalPanel.needsReview = finalPanel.spread > 15
        if (finalPanel.needsReview) {
          deps.store.appendEvent({
            sessionId,
            audience: 'debug',
            type: 'judge.disagreement',
            data: { questionId: q.id, scores: finalPanel.scores, spread: finalPanel.spread },
          })
        }
      }
    }
    // A failed run (budget, outage) is not "the model judged badly" — it means there is no
    // judgment at all, and presenting a neutral 50 as a score would be a fabrication.
    const runError = String(result.error ?? '').trim()
    const failedRun = Boolean(runError) && !result.json
    let parsed = (result.json ?? {}) as any
    let judgeIssues = validateJudgeScore(parsed)
    let { fatal: fatalIssues, cosmetic: cosmeticIssues } = judgeScoreIssues(parsed)

    // A real model occasionally answers in prose or omits keyPoints. Rather than replacing
    // its judgment with a neutral 50, ask once more with an explicit repair instruction.
    if (fatalIssues.length && !failedRun) {
      try {
        const repair = await deps.kernel.start({
          agent: 'judge',
          sessionId,
          state,
          input: {
            task: {
              question: { id: q.id, type: q.type, topic: q.topic, stem: q.stem, keyPoints: q.keyPoints, referenceAnswer: q.referenceAnswer },
              answer,
              repair: { previousOutput: JSON.stringify(parsed).slice(0, 1500), problems: fatalIssues },
              rubric: { version: 'backend-p6 v1.4' },
            },
            taskLabel: '逐题评分（修正输出格式）',
            answer,
          },
          defOverride: {
            systemPrompt: `${AGENTS.judge.systemPrompt}\n\n上一次输出不合法（${fatalIssues.join('、')}）。不要解释，不要调用工具，只输出一个完整的 JSON 对象。`,
          },
        })
        const repaired = await repair.done
        const candidate = (repaired.json ?? {}) as any
        const candidateFatal = judgeScoreIssues(candidate).fatal
        if (!candidateFatal.length) {
          parsed = candidate
          judgeIssues = validateJudgeScore(parsed)
          ;({ fatal: fatalIssues, cosmetic: cosmeticIssues } = judgeScoreIssues(parsed))
          deps.store.appendEvent({ sessionId, audience: 'debug', type: 'judge.repaired', data: { questionId: q.id, previous: fatalIssues } })
        }
      } catch (err: any) {
        deps.store.appendEvent({ sessionId, audience: 'debug', type: 'error', data: { code: 'judge_repair_failed', message: String(err?.message ?? err).slice(0, 200), retryable: true } })
      }
    }
    deps.noteValidation(sessionId, 'judge', judgeIssues)
    // Only a genuinely unusable score falls back; a malformed optional field is dropped
    // so the model's real judgment survives.
    const cleaned = cosmeticIssues.length
      ? {
          ...parsed,
          ...(cosmeticIssues.some((i: string) => i.startsWith('invalid confidence')) ? { confidence: 'low' as const } : {}),
          ...(cosmeticIssues.some((i: string) => i.startsWith('dimensions')) ? { dimensions: [] } : {}),
          ...(cosmeticIssues.some((i: string) => i.startsWith('codeReview')) ? { codeReview: undefined } : {}),
        }
      : parsed
    const raw = fatalIssues.length
      ? {
          score: 0,
          confidence: 'low' as const,
          keyPoints: q.keyPoints.map((kp) => ({ point: kp.point, verdict: 'partial' as const, evidence: '评分输出不完整，按部分命中处理', basis: kp.sources })),
          dimensions: [],
        }
      : cleaned
    const keyPoints = (raw.keyPoints ?? []).map((k: any) => {
      const sources = (k.basis ?? k.sources ?? q.sources ?? []) as SourceRef[]
      return {
        point: k.point ?? '要点',
        verdict: k.verdict ?? 'partial',
        evidence: k.evidence ?? '（未提供证据）',
        basis: sources,
      }
    })
    const score: QuestionScore = {
      questionId: q.id,
      score: Math.max(0, Math.min(100, Number(raw.score ?? 60))),
      confidence: raw.confidence ?? 'low',
      keyPoints: keyPoints.length
        ? keyPoints
        : q.keyPoints.map((kp) => ({ point: kp.point, verdict: 'miss' as const, evidence: '（未作答）', basis: kp.sources })),
      dimensions: raw.dimensions ?? [],
      objective: codeRun
        ? { testsPassed: codeRun.passed, testsTotal: codeRun.total, hintsUsed: state.hints.filter((h) => h.questionId === q.id).length, durationSec: 0 }
        : undefined,
      codeReview: (raw as any).codeReview ?? undefined,
      review: failedRun ? `评分不可用：${runError.slice(0, 120)}` : ((raw as any).review ?? undefined),
      unavailable: failedRun ? { reason: runError.slice(0, 160) } : undefined,
      meta: {
        judgeEngine: result.callIds[0] ?? 'judge',
        promptVersion: 'judge.v1',
        rubricVersion: 'backend-p6 v1.4',
        panel: (result as any).panel ?? undefined,
      },
    }
    const callId = result.callIds[0]
    if (callId) {
      const artifactId = deps.ledger.recordArtifact({
        sessionId,
        callId,
        id: `score:${q.id}${artifactSuffix}`,
        type: 'QuestionScore',
        label: `评分 · ${q.topic}`,
        meta: { score: score.score, confidence: score.confidence },
      })
      for (const kp of score.keyPoints) {
        const { invalid } = deps.ledger.validateSources(kp.basis, result.manifest)
        const status = invalid.length
          ? ('invalid' as const)
          : kp.verdict === 'hit'
            ? ('verified' as const)
            : kp.verdict === 'partial'
              ? ('partial' as const)
              : ('unverified' as const)
        deps.ledger.recordClaim({
          sessionId,
          artifactId,
          text: `${kp.verdict} · ${kp.point} · ${kp.evidence}`,
          status,
          sources: kp.basis,
          questionId: q.id,
        })
      }
    }
    deps.updateSessionCost(sessionId, state)
    return score
  }
