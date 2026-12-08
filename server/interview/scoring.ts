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
import { runStep, runSteps } from './run-step'
import { CONCURRENCY } from './concurrency'
import { envNum } from '../config'

/**
 * 面板的 N 个席位发的是同一个 prompt，而 judge 的 temperature 是 0——它们必然给出同一个分数，
 * 只是付 N 倍的钱（实测 judge 命中率 22%，因为并行发起连缓存都共享不到）。默认 1 席，分歧由
 * 「针对弱项的复核」处理：换一个问法才有独立信息。services.judgePanel 仍可显式指定。
 */
export const JUDGE_DEFAULT_PANEL: Record<string, number> = { coding: 1, project: 1, fundamentals: 1 }

/** 复核任务：只把被判 partial/miss 的要点拎出来重判，并要求给出原文证据。 */
export function verifyTaskFor(task: Record<string, unknown>, verdict: unknown) {
  const keyPoints = (verdict as any)?.keyPoints
  const focus = (Array.isArray(keyPoints) ? keyPoints : [])
    .filter((k: any) => String(k?.verdict ?? '').toLowerCase() !== 'hit')
    .map((k: any) => ({ point: k?.point, verdict: k?.verdict, evidence: k?.evidence }))
    .slice(0, 6)
  return {
    ...task,
    mode: 'verify' as const,
    focus,
    previous: { score: Number((verdict as any)?.score ?? 0), confidence: String((verdict as any)?.confidence ?? '').toLowerCase() },
  }
}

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
    const DEFAULT_PANEL = JUDGE_DEFAULT_PANEL
    const configured = Number(state.config.services?.judgePanel)
    const panelSize = CONCURRENCY.judgePanel(configured, DEFAULT_PANEL[q.type] ?? 1)
    const judgeTask = {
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
        }
    // The panel is the same step N times, started together: a serial panel would cost N
    // round-trips of wall-clock for the same money.
    const outcomes = await runSteps({ kernel: deps.kernel, store: deps.store }, sessionId, state,
      Array.from({ length: panelSize }, () => ({
        agent: 'judge' as const,
        task: judgeTask,
        taskLabel: '逐题评分',
        answer,
        timeoutMs: Math.max(30_000, envNum('IFG_JUDGE_TIMEOUT_MS', 180_000)),
        code: 'judge_unavailable',
        retryable: false,
      })),
    )
    const primary = outcomes[0]
    if (!primary.ok) {
      // The step failed (deadline, budget, provider). There is no judgment to report; say so
      // instead of inventing a neutral 50.
      const message = primary.message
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
    const result: { json?: unknown; callIds: string[]; manifest: any[]; panel?: any } = {
      json: primary.json,
      callIds: primary.callIds,
      manifest: primary.manifest,
    }
    if (outcomes.length > 1) {
      // A panel member that failed (budget, outage) must not sink the whole judgment:
      // take the median of whoever actually answered.
      const scored = outcomes
        .map((o) => (o.ok ? Number(((o.json ?? {}) as any).score) : Number.NaN))
        .filter((n) => Number.isFinite(n))
        .map((n) => Math.max(0, Math.min(100, n)))
      // Never invent a member's score: with nothing usable, keep the primary run's own value.
      const scores = scored.length ? scored : [Math.max(0, Math.min(100, Number(((result.json ?? {}) as any).score ?? 0)))]
      const { median, spread } = medianScore(scores)
      result.json = { ...((result.json ?? {}) as any), score: Math.round(median) }
      result.panel = { scores, median, spread }
    }
    // A wide spread means the judges disagreed, and a single judge that says "low" means it was
    // unsure. Both are signals the panel already pays for — they used to be computed and thrown
    // away. Escalate once (never past three samples) and record the disagreement either way.
    {
      const panel = (result as any).panel as { scores: number[]; median: number; spread: number } | undefined
      const selfConfidence = String(((result.json ?? {}) as any).confidence ?? '').toLowerCase()
      const disagree = Boolean(panel && panel.spread > 15)
      const unsure = selfConfidence === 'low'
      if ((disagree || unsure) && (panel?.scores.length ?? 1) < 3) {
        // 复核要换问法：把被判 partial/miss 的要点单独拎出来重判，并要求给出原文证据。
        // 重发同一个 prompt 只是再掷一次骰子，temperature=0 时连骰子都不动。
        const verifyTask = verifyTaskFor(judgeTask as Record<string, unknown>, result.json)
        const extra = await runStep({ kernel: deps.kernel, store: deps.store }, sessionId, state, {
          agent: 'judge',
          task: verifyTask,
          taskLabel: '逐题评分（针对弱项复核）',
          answer,
          timeoutMs: Math.max(30_000, envNum('IFG_JUDGE_TIMEOUT_MS', 180_000)),
          code: 'judge_escalation_failed',
        })
        const extraScore = extra.ok ? Number(((extra.json ?? {}) as any).score) : Number.NaN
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
    // A failed run returns early above (unavailable), so anything reaching here is a real
    // judgment — possibly a malformed one, which the repair path below handles.
    let parsed = (result.json ?? {}) as any
    let judgeIssues = validateJudgeScore(parsed)
    let { fatal: fatalIssues, cosmetic: cosmeticIssues } = judgeScoreIssues(parsed)

    // A real model occasionally answers in prose or omits keyPoints. Rather than replacing
    // its judgment with a neutral 50, ask once more with an explicit repair instruction.
    if (fatalIssues.length) {
      try {
        const repairStep = await runStep({ kernel: deps.kernel, store: deps.store }, sessionId, state, {
          agent: 'judge',
          task: {
            question: { id: q.id, type: q.type, topic: q.topic, stem: q.stem, keyPoints: q.keyPoints, referenceAnswer: q.referenceAnswer },
            answer,
            repair: { previousOutput: JSON.stringify(parsed).slice(0, 1500), problems: fatalIssues },
            rubric: { version: 'backend-p6 v1.4' },
          },
          taskLabel: '逐题评分（修正输出格式）',
          answer,
          timeoutMs: Math.max(30_000, envNum('IFG_JUDGE_TIMEOUT_MS', 180_000)),
          code: 'judge_repair_failed',
          defOverride: {
            systemPrompt: `${AGENTS.judge.systemPrompt}\n\n上一次输出不合法（${fatalIssues.join('、')}）。不要解释，不要调用工具，只输出一个完整的 JSON 对象。`,
          },
        })
        if (!repairStep.ok) throw new Error(repairStep.message)
        const repaired = { json: repairStep.json }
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
      review: (raw as any).review ?? undefined,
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
