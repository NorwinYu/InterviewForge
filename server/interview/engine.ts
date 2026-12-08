import type { ProfileStore } from '../store/profile-store'
import type { ProviderGateway } from '../providers/gateway'
import type { AgentKernel } from '../kernel/kernel'
import type { ProvenanceLedger } from '../kernel/provenance'
import type {
  AnswerRecord,
  InterviewPlan,
  Question,
  QuestionScore,
  SessionConfig,
  SessionReport,
  SessionState,
  SourceRef,
} from '../kernel/types'
import { nowIso, shortId, envFlag, envNum } from '../config'

/** Run async tasks with a bounded number in flight, preserving result order. */
async function runPool<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results = new Array<T>(tasks.length)
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), tasks.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= tasks.length) return
      results[i] = await tasks[i]()
    }
  })
  await Promise.all(workers)
  return results
}

import { json } from '../db'
import { searchKb, kbRef } from '../capabilities/kb'
import { consolidateSession, reindexMemory, snapshotLearner, updateLearnerModel } from '../capabilities/memory'
import { runPython } from '../capabilities/code'
import { defaultTimeLimitMs, languageAvailability } from '../capabilities/code-multi'
import { analyzeJd } from '../capabilities/jd'
import { verifySessionCitations } from '../capabilities/citation'
import { pickCodingQuestion } from '../providers/mock-data'
import { transition } from './graph'
import { shortenTopic } from './validate'
import { judgeQuestion, medianScore } from './scoring'
import { runStep } from './run-step'
import { runPhase } from './phase'
import { CONCURRENCY } from './concurrency'
import { softError } from '../log'
import { reportHash } from './report-hash'
import { signReportHash } from './report-signature'
import {
  assertPlan,
  assertQuestion,
  normalizeQuestion,
  normalizeAnalystOutput,
  normalizeCoachReport,
  normaliseSubject,
  normalizeCuratorOutput,
  validateCoachReport,
  validateCuratorOutput,
  validatePlan,
  validateQuestion } from './validate'
import type { SharedKbService } from '../capabilities/shared-kb'
import { assembleAndSave, degradedStepCount } from './report-builder'

const DEFAULT_CONFIG: SessionConfig = {
  type: 'mixed',
  mode: 'practice',
  durationMin: 45,
  difficulty: 3,
  style: 'standard',
  basis: 'kb_first',
  webTiming: 'off',
  locale: 'zh-CN',
  jd: '',
  focusKp: '',
  collections: ['backend', 'projects'],
  resumeId: 'R3',
  counts: { fundamentals: 2, project: 1, coding: 1 },
  services: {
    chatFast: 'mock-fast',
    chatStrong: 'mock-strong',
    asr: 'localsensevoice',
    embedding: 'local',
    record: false,
    debug: true,
    verifyCitations: true,
    judgePanel: 1,
    reasoningEffort: 'auto',
  },
}

export function normalizeConfig(partial: Partial<SessionConfig> = {}): SessionConfig {
  const type = partial.type ?? DEFAULT_CONFIG.type
  const counts =
    partial.counts ??
    (type === 'project'
      ? { fundamentals: 0, project: 3, coding: 0 }
      : type === 'coding'
        ? { fundamentals: 0, project: 0, coding: 2 }
        : type === 'fundamentals'
          ? { fundamentals: 4, project: 0, coding: 0 }
          : DEFAULT_CONFIG.counts)
  return {
    ...DEFAULT_CONFIG,
    ...partial,
    type,
    counts,
    difficulty: Math.min(5, Math.max(1, Number(partial.difficulty ?? DEFAULT_CONFIG.difficulty) || DEFAULT_CONFIG.difficulty)),
    style: partial.style === 'calm' || partial.style === 'sharp' ? partial.style : 'standard',
    services: { ...DEFAULT_CONFIG.services, ...(partial.services ?? {}) },
  }
}

/** How hard a round pushes before it may close: style tunes the coverage bar and follow-up cap. */
export function roundPolicy(style?: string): { coverageNext: number; maxFollowUps: number } {
  if (style === 'sharp') return { coverageNext: 0.75, maxFollowUps: 3 }
  if (style === 'calm') return { coverageNext: 0.55, maxFollowUps: 2 }
  return { coverageNext: 0.62, maxFollowUps: 2 }
}

export interface StartInterviewInput {
  config?: Partial<SessionConfig>
  title?: string
  company?: string
  role?: string
}


export function withJdImprovements(store: ProfileStore, config: SessionConfig, improvements: string[]) {
  const jd = config.jd ? analyzeJd(store, config.jd, config.resumeId) : null
  return [...new Set([...(improvements ?? []), ...(jd?.suggestions ?? [])])].slice(0, 8)
}

export { medianScore }

export class InterviewEngine {
  /**
   * One long-running action per session at a time. Two tabs submitting an answer
   * concurrently used to both return 200 while only one answer was stored — the other
   * was silently lost, and the question index never advanced.
   */
  private busy = new Set<string>()

  /**
   * Background question generation keeps running after the session is answered. When the host
   * shuts down (tests, `ifg doctor`) it must stop touching the closed databases, otherwise the
   * process never exits.
   */
  private disposed = false

  dispose() {
    this.disposed = true
  }

  /** Run `fn` under the session lock, or fail fast with 409 when another action holds it. */
  private async exclusive<T>(sessionId: string, label: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(sessionId)) {
      // The client may have already given up (answer timeout) while this run keeps going.
      // Saying "wait a few seconds" then is misleading; say the work is still finishing.
      const since = this.busySince.get(sessionId)
      const waited = since ? Math.round((Date.now() - since) / 1000) : 0
      const message =
        waited > 20
          ? `上一条作答仍在后台评分（已 ${waited} 秒），完成后会出现在记录里；请稍候再试。`
          : `这场面试正在${label}，请等几秒再操作`
      throw Object.assign(new Error(message), { status: 409, code: 'session_busy', waitedSec: waited })
    }
    // A cap across sessions, not just within one: each running session can spend money and
    // hold a provider request open, so fan-out needs a ceiling that per-session locking
    // cannot express.
    const cap = envNum('IFG_MAX_CONCURRENT_SESSIONS', 4)
    if (Number.isFinite(cap) && cap > 0 && this.busy.size >= cap) {
      // A burst of requests used to fail immediately even when a slot was about to free up.
      // Waiting briefly is what a caller actually wants; only a real queue is a refusal.
      const queueMs = envNum('IFG_SESSION_QUEUE_MS', 8_000)
      const queuedAt = Date.now()
      while (this.busy.size >= cap && Date.now() - queuedAt < queueMs) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (this.busy.size >= cap) {
        throw Object.assign(
          new Error(
            `同时进行的面试已达上限（${cap} 场），排队 ${Math.round((Date.now() - queuedAt) / 1000)} 秒后仍无空位。等其中一场完成后再试，或调高 IFG_MAX_CONCURRENT_SESSIONS。`,
          ),
          { status: 429, code: 'too_many_sessions', cap, waitedSec: Math.round((Date.now() - queuedAt) / 1000) },
        )
      }
    }
    this.busy.add(sessionId)
    this.busySince.set(sessionId, Date.now())
    try {
      return await fn()
    } finally {
      this.busy.delete(sessionId)
      this.busySince.delete(sessionId)
    }
  }

  /** When the current exclusive task started, so a 409 can say how long it has been running. */
  private busySince = new Map<string, number>()

  constructor(
    private store: ProfileStore,
    private kernel: AgentKernel,
    private gateway: ProviderGateway,
    private ledger: ProvenanceLedger,
    private sharedKb?: SharedKbService,
  ) {}


  /** Re-run the same questions from a previous session in a fresh session. */
  async retry(sourceSessionId: string, opts: { sameQuestions?: boolean } = {}) {
    const source = this.store.getSession(sourceSessionId)
    if (!source) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const sourceState = JSON.parse(source.state) as SessionState
    if (!sourceState.questions?.length) throw new Error('source session has no questions')
    const config = normalizeConfig({ ...sourceState.config, jd: sourceState.config.jd })
    const explicit = opts.sameQuestions !== false
    const questions: Question[] = explicit
      ? JSON.parse(JSON.stringify(sourceState.questions))
      : []
    const state: SessionState = {
      phase: explicit ? 'round' : 'planning',
      config,
      questions,
      index: 0,
      followUps: 0,
      answers: [],
      hints: [],
      codeRuns: [],
      notes: [],
      scores: [],
      plan: explicit && sourceState.plan ? JSON.parse(JSON.stringify(sourceState.plan)) : undefined,
      startedAt: nowIso(),
      updatedAt: nowIso(),
      counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    }
    const title = `${source.title} · 同题重答`
    const sessionId = this.store.createSession({
      title,
      role: source.role ?? undefined,
      type: source.type ?? config.type,
      config,
      state,
      retryOf: sourceSessionId,
    })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'SessionConfigured', data: { sessionId, title, config, retryOf: sourceSessionId } })
    if (!explicit) {
      // Same as creating a fresh session: generate in the background so the request returns
      // immediately and the UI can show the preparation panel.
      this.prepareInBackground(sessionId, state, config, title, { config, title }, [])
      return { sessionId, state, firstQuestion: undefined, retryOf: sourceSessionId }
    }
    await this.askCurrent(sessionId, state, { first: true })
    state.updatedAt = nowIso()
    this.store.setSessionState(sessionId, state)
    return { sessionId, state, firstQuestion: state.questions[0], retryOf: sourceSessionId }
  }

  /** Blocking variant used by the CLI, evals and tests: create, prepare, then return the first question. */
  async start(input: StartInterviewInput = {}) {
    const { sessionId, state, config, title, jdFocus } = this.createSession(input)
    await this.prepare(sessionId, state, config, title, input, jdFocus)
    return { sessionId, state, firstQuestion: state.questions[state.index], plan: state.plan }
  }

  /**
   * Reconcile sessions that were mid-flight when the host stopped.
   *
   * Question preparation and judging run in the background; if the process dies the row
   * stays in `planning` / `judging` forever and the UI waits on a panel that will never
   * finish. Called once at boot, before any request can start a new run.
   */
  reconcileInterrupted(): { paused: number; finished: number } {
    const rows = this.store.db
      .prepare("SELECT id, status, phase, state FROM sessions WHERE status IN ('preparing','active','paused','completed')")
      .all() as any[]
    let paused = 0
    let finished = 0
    for (const row of rows) {
      const state = json<SessionState>(row.state, {} as SessionState)
      const phase = String(state.phase ?? row.phase ?? '')
      // Only phases that depend on a background run that no longer exists.
      if (!['planning', 'warmup', 'judging', 'coaching', 'consolidating'].includes(phase)) continue
      // Only skip sessions that still have a live run; one unrelated run must not disable
      // reconciliation for every other stuck session.
      if (this.kernel.activeRunSessions().includes(row.id)) continue
      if (phase === 'planning' || phase === 'warmup') {
        state.phase = 'paused'
        state.notes = [...(state.notes ?? []), 'host restarted during preparation']
        this.store.setSessionState(row.id, state)
        this.store.updateSession(row.id, { status: 'paused' })
        this.store.appendEvent({
          sessionId: row.id,
          audience: 'candidate',
          type: 'PrepareInterrupted',
          data: { message: 'Host 在准备阶段重启，本场已暂停，可以重新开始。' },
        })
        paused += 1
        continue
      }
      // Judging / coaching / consolidating: the scores are already stored, so the report can
      // be rebuilt from them. Ending again would re-run the judge, so just settle the phase.
      // But if the report never landed (crash mid-judge), marking the session ended leaves
      // the UI waiting on a report that does not exist — pause it so the candidate can
      // resume and end again, which rebuilds the report from the stored scores.
      if (!state.report) {
        state.phase = 'paused'
        state.pauseReason = 'recovered'
        state.pausedAt = nowIso()
        state.notes = [...(state.notes ?? []), `host restarted during ${phase}; resume and end to rebuild the report`]
        this.store.setSessionState(row.id, state)
        this.store.updateSession(row.id, { status: 'paused', phase: 'paused' })
        this.store.appendEvent({
          sessionId: row.id,
          audience: 'candidate',
          type: 'SessionRecovered',
          data: { from: phase, message: 'Host 在评分阶段重启，本场已暂停；继续后重新结束即可生成报告。' },
        })
        paused += 1
        continue
      }
      state.phase = 'ended'
      this.store.setSessionState(row.id, state)
      this.store.updateSession(row.id, { status: 'completed' })
      this.store.appendEvent({
        sessionId: row.id,
        audience: 'debug',
        type: 'SessionRecovered',
        data: { from: phase, message: 'Host 在收尾阶段重启，已按已有评分收尾。' },
      })
      finished += 1
    }
    return { paused, finished }
  }

  /**
   * Detect answers that were recorded but never scored because the host stopped mid-turn.
   *
   * `answerUnlocked` appends the answer in memory and only persists the state after the
   * analyst and judge finish, so a crash in that window loses the score but keeps the
   * `AnswerSubmitted` event. Surface it instead of silently dropping a round.
   */
  reconcileUnscoredAnswers(): { interrupted: number } {
    const rows = this.store.db
      .prepare("SELECT id, state FROM sessions WHERE status IN ('active','paused')")
      .all() as any[]
    let interrupted = 0
    for (const row of rows) {
      const state = json<SessionState>(row.state, {} as SessionState)
      const events = this.store.eventsSince(row.id, 0, ['candidate', 'debug']) as any[]
      const submitted = [...events].reverse().find((e) => e.type === 'AnswerSubmitted')
      if (!submitted) continue
      const questionId = String((submitted as any).questionId ?? '')
      const scoredAfter = events.some(
        (e) => e.type === 'ScoreSubmitted' && String((e as any).questionId ?? '') === questionId && e.seq > submitted.seq,
      )
      if (scoredAfter) continue
      if (events.some((e) => e.type === 'AnswerInterrupted' && e.seq > submitted.seq)) continue
      state.notes = [...(state.notes ?? []), `answer interrupted: ${questionId}`]
      this.store.setSessionState(row.id, state)
      this.store.appendEvent({
        sessionId: row.id,
        audience: 'candidate',
        type: 'AnswerInterrupted',
        data: {
          questionId,
          message: '上一次作答已收到，但评分过程被中断，这一轮没有计入。可以重新作答。',
        },
      })
      interrupted += 1
    }
    return { interrupted }
  }

  /** Create the session row and start preparing in the background, so the UI can show progress. */
  async startAsync(input: StartInterviewInput = {}) {
    const { sessionId, state, config, title, jdFocus } = this.createSession(input)
    this.prepareInBackground(sessionId, state, config, title, input, jdFocus)
    return { sessionId, state }
  }

  /** Kick off preparation without blocking the request; failures are recorded on the session. */
  private prepareInBackground(
    sessionId: string,
    state: SessionState,
    config: SessionState['config'],
    title: string,
    input: StartInterviewInput,
    jdFocus: string[],
  ) {
    void this.prepare(sessionId, state, config, title, input, jdFocus).catch((err: any) => {
      const message = String(err?.message ?? err).slice(0, 400)
      console.error('[engine] prepare failed', sessionId, message)
      try {
        // Only a session that is still preparing should be paused. Shutdown aborts propagate
        // here too, and a session already in `round` was fine — labelling it "prepare failed"
        // and pausing it lost a live interview for no reason.
        const current = this.store.getSession(sessionId)
        const currentPhase = current ? (json<SessionState>(current.state, {} as SessionState).phase ?? '') : ''
        const aborted = /abort/i.test(message)
        if (aborted || !['planning', 'warmup', 'setup'].includes(String(currentPhase))) {
          this.store.appendEvent({ sessionId, audience: 'debug', type: 'PrepareAborted', data: { message, phase: currentPhase } })
          return
        }
        state.phase = 'paused'
        state.notes = [...(state.notes ?? []), `prepare failed: ${message}`]
        const saved = this.store.setSessionState(sessionId, state)
        // The user may have deleted the session while it was preparing: nothing to record.
        if (saved) this.store.appendEvent({ sessionId, audience: 'candidate', type: 'PrepareFailed', data: { message } })
      } catch (inner: any) {
        console.error('[engine] could not record prepare failure', sessionId, String(inner?.message ?? inner))
      }
    })
  }

  private createSession(input: StartInterviewInput) {
    const config = normalizeConfig(input.config)
    const title = input.title ?? `${input.company ?? '示例科技'} · ${input.role ?? '后端开发（P6）'}`
    const state: SessionState = {
      phase: 'planning',
      config,
      questions: [],
      index: 0,
      followUps: 0,
      answers: [],
      hints: [],
      codeRuns: [],
      notes: [],
      scores: [],
      startedAt: nowIso(),
      updatedAt: nowIso(),
      counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    }
    const jdAnalysis = config.jd ? analyzeJd(this.store, config.jd, config.resumeId) : null
    const jdFocus = jdAnalysis?.missing.slice(0, 3) ?? []
    const sessionId = this.store.createSession({ title, role: input.role, type: config.type, config, state })
    this.store.appendEvent({
      sessionId,
      audience: 'candidate',
      type: 'SessionConfigured',
      data: { sessionId, title, config },
    })
    return { sessionId, state, config, title, jdFocus }
  }

  private async prepare(
    sessionId: string,
    state: SessionState,
    config: SessionState['config'],
    title: string,
    input: StartInterviewInput,
    jdFocus: string[],
  ) {
    // The whole preparation pipeline, declared: what runs, in what order, and what a failure
    // means. Steps share `state`, which is how they did before — the difference is that the
    // sequence and its policies are readable in one place.
    let interrupted = false
    const phase = await runPhase<unknown>('prepare', [
      {
        name: 'plan',
        policy: 'abort',
        run: async () => {
          const planned = await this.planPhase(sessionId, state, config, title, input, jdFocus)
          state.plan = planned
          transition(state, 'round')
          this.store.appendEvent({ sessionId, audience: 'debug', type: 'PlanGenerated', data: { plan: planned } })
          return planned
        },
      },
      {
        name: 'first-question',
        policy: 'abort',
        run: async () => {
          const out = await this.firstQuestionPhase(sessionId, state, config, state.plan!)
          interrupted = out.interrupted
          return out
        },
      },
      {
        // A paused or ended session gets its first question but no more work in the background.
        name: 'ask',
        policy: 'abort',
        when: () => !interrupted,
        run: () => this.askCurrent(sessionId, state, { first: true }),
      },
      {
        name: 'remainder',
        policy: 'background',
        when: () => !interrupted && (state.plan?.items.length ?? 0) > 1,
        run: () => {
          void this.prepareRemaining(sessionId, config, state.plan!).catch((err) => softError('engine.prepareRemaining', err))
        },
      },
      {
        // A single-question session has nothing to prepare in the background.
        name: 'settle',
        policy: 'degrade',
        when: () => !interrupted && (state.plan?.items.length ?? 0) <= 1,
        run: () => {
          delete state.prepare
          this.store.setSessionState(sessionId, state)
        },
      },
    ])
    const plan = state.plan!
    if (interrupted) {
      // The candidate paused or ended while Q1 was generating; the resume path picks up the rest.
      if (state.phase === 'paused' && plan.items.length > 1) {
        void this.prepareRemaining(sessionId, config, plan).catch((err) => softError('engine.prepareRemaining', err))
      }
      const first = (phase.values['first-question'] as { first: Question[] } | undefined)?.first ?? state.questions
      return { sessionId, state, firstQuestion: first[0], plan }
    }
    const asked = phase.values.ask as Awaited<ReturnType<typeof this.askCurrent>>
    return { sessionId, state, firstQuestion: asked.question, plan }
  }

  /**
   * Planning phase: ask the Director (opt-in) or the planner, validate, and fall back to a
   * deterministic plan. Extracted from prepare() so the pipeline is a list of named stages
   * instead of one 200-line method.
   */
  private async planPhase(
    sessionId: string,
    state: SessionState,
    config: SessionState['config'],
    title: string,
    input: StartInterviewInput,
    jdFocus: string[],
  ): Promise<InterviewPlan> {
    /* Planning: Director-visible Planner with memory/retrieval tools. */
    // Time to the first question is what the candidate feels. The planner is one long
    // round-trip (~30 s with a real provider) and its output rarely changes a session whose
    // topics were chosen by hand, so that case skips it entirely; otherwise it gets a deadline
    // and the deterministic plan below takes over.
    const curated = Boolean(config.focusKps?.length)
    // 实测 planner 成功运行 p50 13.0s / p90 16.8s，原来的 12s 截止会把一半以上的计划杀掉，
    // 然后静默回落到确定性计划——看起来像「planner 没用」，实际是被自己的截止时间砍掉的。
    const planDeadlineMs = Math.max(4_000, envNum('IFG_PLAN_DEADLINE_MS', 20_000))
    let planResult: { json?: unknown } = { json: null }
    if (curated) {
      this.store.appendEvent({ sessionId, audience: 'debug', type: 'PlanSkipped', data: { reason: 'focusKps 已指定考点' } })
    } else if (envFlag('IFG_DIRECTOR')) {
      // Director-first planning: the total controller decides what to do and delegates to the
      // planner through the `delegate` tool. It is opt-in because it adds a round-trip before the
      // first question, and the deterministic path below is already good enough — this is for
      // callers who want the orchestration itself to be observable.
      const dir = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
        agent: 'director',
        task: {
          goal: 'plan-interview',
          instruction: '请委派 planner 生成面试计划，并原样返回它的 JSON 计划。不要自己出题或评分。',
          config: { ...config, title, recruiterRole: input.role, jdFocus },
        },
        taskLabel: '总控编排',
        timeoutMs: Math.max(10_000, envNum('IFG_DIRECTOR_TIMEOUT_MS', 40_000)),
        code: 'director_failed',
      })
      if (dir.ok && dir.json) {
        planResult = { json: dir.json }
        this.store.appendEvent({ sessionId, audience: 'debug', type: 'DirectorPlanned', data: { runId: dir.runId, durationMs: dir.durationMs } })
      } else if (dir.ok) {
        // The Director answered in prose: keep it for the record, fall back to the planner.
        this.store.appendEvent({ sessionId, audience: 'debug', type: 'DirectorFallback', data: { reason: 'no json plan', text: dir.text.slice(0, 200) } })
      }
    } else {
      const planStep = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
        agent: 'planner',
        task: { config: { ...config, title, recruiterRole: input.role, jdFocus, focusKps: config.focusKps ?? [] } },
        taskLabel: '生成面试计划',
        timeoutMs: planDeadlineMs,
        code: 'plan_deadline',
      })
      if (planStep.ok) planResult = { json: planStep.json }
      // A deadline is expected here (the deterministic plan takes over), so it is not an error
      // the caller should act on — but it is recorded, and the run is already cancelled.
      else this.store.appendEvent({ sessionId, audience: 'debug', type: 'PlanDeadline', data: { reason: planStep.reason, message: planStep.message.slice(0, 120) } })
      // When the Director was tried and produced nothing, fall back to the planner rather than
      // letting an empty plan reach the deterministic fallback.
      if (!planResult.json && envFlag('IFG_DIRECTOR')) {
        const plannerStep = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
          agent: 'planner',
          task: { config: { ...config, title, recruiterRole: input.role, jdFocus, focusKps: config.focusKps ?? [] } },
          taskLabel: '生成面试计划',
          timeoutMs: planDeadlineMs,
          code: 'plan_deadline',
        })
        if (plannerStep.ok) planResult = { json: plannerStep.json }
      }
    }
    let plan: InterviewPlan
    const planIssues = validatePlan(planResult.json)
    this.noteValidation(sessionId, 'planner', planIssues)
    // The configured difficulty applies to plan items too. It used to be a literal 3 in the
    // deterministic plan, so a session configured at difficulty 4 produced 3-level questions
    // whenever the planner was skipped (for example with focusKps set).
    const planDifficulty = Math.max(1, Math.min(5, Number(config.difficulty ?? 3)))
    try {
      if (planIssues.length) throw new Error(planIssues.join(','))
      plan = assertPlan(planResult.json) as InterviewPlan
      if (!plan?.items?.length) throw new Error('empty plan')
    } catch {
      plan = {
        title,
        role: input.role ?? '后端工程师',
        durationMin: config.durationMin,
        items: [
          ...Array.from({ length: config.counts.project }, () => ({
            type: 'project' as const,
            topic: '数据迁移',
            knowledgePointId: '项目经历 · 数据迁移',
            difficulty: planDifficulty,
          })),
          ...Array.from({ length: config.counts.fundamentals }, (_, i) => {
            const chosen = config.focusKps?.length ? config.focusKps : config.focusKp ? [config.focusKp] : []
            const topic = chosen.length
              ? chosen[i % chosen.length]
              : (jdFocus[i % Math.max(1, jdFocus.length)] ?? 'Redis AOF')
            return {
              type: 'fundamentals' as const,
              topic,
              knowledgePointId: jdFocus.length ? `JD · ${topic}` : 'Redis · AOF 重写',
              difficulty: planDifficulty,
            }
          }),
          ...Array.from({ length: config.counts.coding }, (_, i) => ({
            type: 'coding' as const,
            topic: ['两数之和', '区间求和', 'LRU 缓存', '排序输出'][i % 4],
            knowledgePointId: ['算法 · 哈希表', '算法 · 前缀和', '算法 · LRU', '算法 · 排序'][i % 4],
            difficulty: planDifficulty,
          })),
        ],
        rationale: 'fallback plan',
      }
    }
    // The planner sometimes repeats a topic ("Redis AOF 重写" twice). Asking the same thing
    // twice wastes a slot, so dedupe here, before generation, and top up from the topics the
    // candidate picked when that leaves the plan short.
    {
      const key = (value: unknown) => String(value ?? '').toLowerCase().replace(/[\s\p{P}]/gu, '')
      const unique: InterviewPlan['items'] = []
      for (const item of plan.items) {
        const k = key(item.topic)
        const clash = unique.some((existing) => {
          const seen = key(existing.topic)
          return Boolean(seen && k) && (seen === k || (seen.length >= 4 && k.length >= 4 && (seen.startsWith(k) || k.startsWith(seen))))
        })
        if (!clash) unique.push(item)
      }
      if (unique.length < plan.items.length) {
        const used = new Set(unique.map((item) => key(item.topic)))
        for (const topic of [...(config.focusKps ?? []), ...jdFocus]) {
          if (unique.length >= plan.items.length) break
          const k = key(topic)
          if (!k || used.has(k)) continue
          used.add(k)
          unique.push({ type: 'fundamentals', topic, knowledgePointId: `KB · ${topic}`, difficulty: planDifficulty })
        }
        this.store.appendEvent({
          sessionId,
          audience: 'debug',
          type: 'PlanDeduped',
          data: { before: plan.items.length, after: unique.length },
        })
        plan = { ...plan, items: unique }
      }
    }

    return plan
  }

  /**
   * First-question phase: generate Q1 and commit it under the session lock, adopting the live
   * phase if the candidate paused or ended while it was generating.
   */
  private async firstQuestionPhase(
    sessionId: string,
    state: SessionState,
    config: SessionState['config'],
    plan: InterviewPlan,
  ): Promise<{ first: Question[]; interrupted: boolean }> {
    this.store.appendEvent({ sessionId, audience: 'debug', type: 'PlanGenerated', data: { plan } })

    /* Question Smith: one isolated generation per question, with KB tool access.
       They are independent, but firing all nine at once made the provider stall and every
       one of them time out (a real 9-question session sat in `planning` for 32 minutes).
       Bounded concurrency plus a per-question deadline keeps preparation predictable. */
    // Persist progress as questions land so the room can show "已完成 3 / 9 题" instead of
    // sitting on 0 for the whole run.
    state.prepare = { done: 0, total: plan.items.length, startedAt: nowIso() }
    this.store.setSessionState(sessionId, state)
    const countersBefore = { ...state.counters }
    const first = await this.generateQuestions(sessionId, state, config, plan, [{ item: plan.items[0], i: 0 }])
    state.questions = first
    state.prepare.done = 1
    state.updatedAt = nowIso()
    // The persisted phase is already `round` while the first question generates, so the
    // candidate can pause or end mid-generation. Commit under the session lock and adopt the
    // live phase instead of resurrecting a paused/ended session with a whole-state write.
    const spent = {
      steps: state.counters.steps - countersBefore.steps,
      toolCalls: state.counters.toolCalls - countersBefore.toolCalls,
      tokens: state.counters.tokens - countersBefore.tokens,
      costUsd: state.counters.costUsd - countersBefore.costUsd,
    }
    let interrupted = false
    await this.withSessionLock(sessionId, '首题就绪', () => {
      const row = this.store.getSession(sessionId)
      if (!row) return
      const live = JSON.parse(row.state) as SessionState
      if (live.phase === 'paused' || live.phase === 'ended') {
        interrupted = true
        live.plan = plan
        live.questions = first
        live.counters = {
          steps: Math.max(state.counters.steps, live.counters.steps + spent.steps),
          toolCalls: Math.max(state.counters.toolCalls, live.counters.toolCalls + spent.toolCalls),
          tokens: Math.max(state.counters.tokens, live.counters.tokens + spent.tokens),
          costUsd: Math.max(state.counters.costUsd, live.counters.costUsd + spent.costUsd),
        }
        if (live.phase === 'paused') live.prepare = state.prepare
        else delete live.prepare
        live.updatedAt = nowIso()
        this.store.updateSession(sessionId, { state: live })
        state.phase = live.phase
        state.counters = live.counters
        if (live.phase === 'ended') state.report = live.report
        return
      }
      this.store.setSessionState(sessionId, state)
      this.store.updateSession(sessionId, { state, status: 'active', phase: 'round' })
    })
    return { first, interrupted }
  }

  /**
   * Generate the rest of the questions while the interview runs. Each one is appended under the
   * session lock, so the write never races with an answer that is being scored.
   */
  private async prepareRemaining(sessionId: string, config: SessionConfig, plan: InterviewPlan) {
    if (this.preparing.has(sessionId)) return
    this.preparing.add(sessionId)
    try {
      await this.prepareRemainingUnlocked(sessionId, config, plan)
    } finally {
      this.preparing.delete(sessionId)
    }
  }

  private async prepareRemainingUnlocked(sessionId: string, config: SessionConfig, plan: InterviewPlan) {
    const pending = plan.items.slice(1).map((item, offset) => ({ item, i: offset + 1 }))
    const batchSize = Math.max(1, envNum('IFG_PREPARE_CONCURRENCY', 3))
    for (let cursor = 0; cursor < pending.length; cursor += batchSize) {
      if (this.disposed) return
      const batch = pending.slice(cursor, cursor + batchSize)
      const row = this.store.getSession(sessionId)
      if (!row) return
      const latest = JSON.parse(row.state) as SessionState
      if (!latest.prepare) return // cancelled or already complete
      const baseline = { ...latest.counters }
      let fresh: Question[] = []
      // 一次失败不值得让整场少一道题：真实数据里 5/118 场的计划没兑现，多是一次性生成错误。
      // 重试只针对没生成出来的条目，且只重试一次。
      for (let attempt = 0; attempt < 2 && fresh.length < batch.length; attempt += 1) {
        const missing = batch.filter((b) => !fresh.some((q) => String(q.topic ?? '').trim() === String(b.item.topic ?? '').trim()))
        if (!missing.length) break
        try {
          const got = await this.generateQuestions(sessionId, latest, config, plan, missing)
          fresh = [...fresh, ...got]
          if (got.length) {
            this.store.appendEvent({ sessionId, audience: 'debug', type: 'PrepareRetry', data: { attempt: attempt + 1, wanted: missing.length, got: got.length } })
          }
        } catch (err) {
          softError('engine.prepareQuestion', err)
        }
      }
      if (this.busy.has(sessionId)) {
        // Someone is answering; hand the questions to them and let them persist.
        const queued = this.handedOff.get(sessionId) ?? []
        this.handedOff.set(sessionId, [...queued, ...fresh])
        this.store.appendEvent({ sessionId, audience: 'debug', type: 'PrepareHandoff', data: { count: fresh.length } })
        continue
      }
      await this.withSessionLock(sessionId, '出题', () => {
        const currentRow = this.store.getSession(sessionId)
        if (!currentRow) return
        const current = JSON.parse(currentRow.state) as SessionState
        // Generation ran against `latest`, a detached copy: carry its spend onto the live
        // state, otherwise background preparation is invisible to the session budget.
        current.counters.steps += latest.counters.steps - baseline.steps
        current.counters.toolCalls += latest.counters.toolCalls - baseline.toolCalls
        current.counters.tokens += latest.counters.tokens - baseline.tokens
        current.counters.costUsd += latest.counters.costUsd - baseline.costUsd
        if (current.prepare) {
          const key = (value: unknown) => String(value ?? '').toLowerCase().replace(/[\s\p{P}]/gu, '')
          for (const question of fresh) {
            const wanted = key(question.topic)
            const clash = current.questions.some((existing) => {
              const seen = key(existing.topic)
              return Boolean(seen && wanted) && (seen === wanted || (seen.length >= 4 && wanted.length >= 4 && (seen.startsWith(wanted) || wanted.startsWith(seen))))
            })
            if (clash) continue
            current.questions.push(question)
            current.prepare!.done = Math.min(current.prepare!.total, current.prepare!.done + 1)
          }
          if (current.prepare!.done >= current.prepare!.total) delete current.prepare
        }
        current.updatedAt = nowIso()
        this.store.updateSession(sessionId, { state: current })
      })
    }

    // Every planned item was attempted. If the plan still owes questions, say so instead of
    // leaving `prepare` pending forever: the room would either wait out the deadline or end
    // short with no explanation. A real run ended with plan=2 and one question, and nothing
    // recorded why.
    if (this.busy.has(sessionId)) return
    await this.withSessionLock(sessionId, '出题结算', () => {
      const row = this.store.getSession(sessionId)
      if (!row) return
      const current = JSON.parse(row.state) as SessionState
      if (!current.prepare) return
      if (current.prepare.done >= current.prepare.total) {
        delete current.prepare
      } else {
        this.store.appendEvent({
          sessionId,
          audience: 'debug',
          type: 'PrepareIncomplete',
          data: {
            planned: current.prepare.total,
            generated: current.questions.length,
            reason: '部分题目未能生成，报告会按实际题数标注为不完整',
          },
        })
        // Settle the marker so nothing waits on it; the report's progress block already knows
        // how to say "planned 3, scored 1".
        delete current.prepare
      }
      current.updatedAt = nowIso()
      this.store.updateSession(sessionId, { state: current })
    })
  }

  /**
   * Questions generated while an answer holds the session lock.
   *
   * The lock serialises state writes, so background preparation cannot write while an answer is
   * in flight — but the answer is exactly what is waiting for those questions. Writing through an
   * in-memory hand-off breaks the cycle: preparation drops them here, the waiting answer adopts
   * them, and the next lock holder persists them.
   */
  private handedOff = new Map<string, Question[]>()

  /** Sessions whose background preparation is currently running in this process. */
  private preparing = new Set<string>()

  /**
   * Resume background question generation for sessions a crash left half-prepared.
   *
   * A session keeps `state.plan` and `state.prepare` once the first question exists, so the
   * remaining questions can be generated again. Before this, a crash during background
   * preparation left the session usable but permanently short of questions — the plan said nine,
   * the room had three, and nothing ever noticed.
   */
  resumeInterruptedPreparation(): number {
    const rows = this.store.db
      .prepare("SELECT id, state FROM sessions WHERE status IN ('active','paused')")
      .all() as any[]
    let resumed = 0
    for (const row of rows) {
      let state: SessionState
      try {
        state = JSON.parse(row.state) as SessionState
      } catch {
        continue
      }
      const plan = state.plan
      const prepare = state.prepare
      if (!plan?.items?.length || !prepare) continue
      // Nothing to resume when the plan is already fulfilled or the session has no first question.
      if (!state.questions?.length) continue
      if (state.questions.length >= plan.items.length) {
        // Stale progress marker from an older build: settle it instead of regenerating.
        if (prepare.done !== state.questions.length) {
          state.prepare = { ...prepare, done: state.questions.length }
          if (state.prepare.done >= state.prepare.total) delete state.prepare
          this.store.setSessionState(row.id, state)
        }
        continue
      }
      // Adopt the count that is actually persisted, so "done" cannot drift from reality.
      state.prepare = { ...prepare, done: state.questions.length }
      this.store.setSessionState(row.id, state)
      this.store.appendEvent({
        sessionId: row.id,
        audience: 'debug',
        type: 'PrepareResumed',
        data: { have: state.questions.length, total: plan.items.length },
      })
      void this.prepareRemaining(row.id, state.config, plan).catch((err) => softError('engine.resumePrepare', err))
      resumed += 1
    }
    return resumed
  }

  /** Run under the session lock, waiting for a long answer instead of failing with 409. */
  private async withSessionLock(sessionId: string, label: string, fn: () => void, budgetMs = 120_000) {
    const deadline = Date.now() + budgetMs
    for (;;) {
      if (this.disposed) return
      if (!this.busy.has(sessionId)) {
        await this.exclusive(sessionId, label, async () => fn())
        return
      }
      if (Date.now() > deadline) {
        softError('engine.withSessionLock', new Error(`gave up waiting for ${label}`))
        return
      }
      // Background preparation must never hold the process open (tests and `ifg doctor` rely
      // on the host exiting when work is done).
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000)
        timer.unref?.()
      })
    }
  }

  /**
   * Generate questions for `items` with bounded concurrency and a per-question deadline.
   * Extracted from `prepare` so the first question can be produced on its own and the rest can
   * keep generating while the candidate is already answering.
   */
  private async generateQuestions(
    sessionId: string,
    state: SessionState,
    config: SessionConfig,
    plan: InterviewPlan,
    items: { item: InterviewPlan['items'][number]; i: number }[],
  ): Promise<Question[]> {
    const genConcurrency = CONCURRENCY.questionPool()
    const perQuestionMs = Math.max(30_000, envNum('IFG_PREPARE_QUESTION_TIMEOUT_MS', 240_000))
    const generated = await runPool(
      items.map(({ item, i }) => async () => {
      // One stalled or failed generation must not throw away the whole preparation: the
      // fallback below already knows how to build a usable question from the plan item.
      const step = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
        agent: 'question-smith',
        task: { item, config, index: i, languages: languageAvailability() },
        taskLabel: `出题 ${i + 1}`,
        timeoutMs: perQuestionMs,
        code: 'question_failed',
      })
      const result = step.ok ? { json: step.json, manifest: step.manifest, callIds: step.callIds } : null
      let q: Question
      let normalizedQ = normalizeQuestion(result?.json, item)
      let qIssues = validateQuestion(normalizedQ)
      this.noteValidation(sessionId, 'question-smith', qIssues)
      // One repair attempt before falling back. The real model regularly returns a question
      // without key points or a reference answer; asking again *with the validation errors* is
      // what turns that into a usable question instead of "请谈谈 X。".
      if (qIssues.length && result) {
        {
          const repair = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
            agent: 'question-smith',
            task: { item, config, index: i, languages: languageAvailability(), previous: result.json, issues: qIssues, repair: true },
            taskLabel: `修复题目 ${i + 1}`,
            timeoutMs: Math.min(perQuestionMs, 90_000),
            code: 'question_repair_failed',
          })
          if (!repair.ok) {
            // The fallback below still produces a usable question; the failure is already logged.
            softError('engine.questionRepair', new Error(repair.message))
          }
          const candidate = normalizeQuestion(repair.ok ? repair.json : null, item)
          const candidateIssues = validateQuestion(candidate)
          if (!candidateIssues.length && repair.ok) {
            normalizedQ = candidate
            qIssues = []
            this.store.appendEvent({ sessionId, audience: 'debug', type: 'judge.repaired', data: { questionId: `q${i + 1}`, previous: validateQuestion(normalizeQuestion(result.json, item)) } })
          } else {
            this.noteValidation(sessionId, 'question-smith', candidateIssues)
          }
        }
      }
      try {
        if (qIssues.length) throw new Error(qIssues.join(','))
        q = assertQuestion(normalizedQ)
      } catch {
        if (item.type === 'coding') {
          // A coding question without a runnable spec is useless: fall back to a built-in
          // problem that ships with signature/starter and test cases.
          const bank = pickCodingQuestion(item.topic, i, item.difficulty)
          q = { ...bank, id: `q${i + 1}` } as Question
        } else {
          q = {
            id: `q${i + 1}`,
            type: item.type,
            topic: item.topic,
            knowledgePointIds: [item.knowledgePointId],
            difficulty: (item.difficulty || 3) as any,
            stem: `请谈谈 ${item.topic}。`,
            keyPoints: [],
            referenceAnswer: { text: '', sources: [] },
            commonMistakes: [],
            sources: [],
          }
        }
      }
      if (item.type === 'coding' && (!q.coding || !q.coding.tests?.length)) {
        q = { ...pickCodingQuestion(item.topic, i, item.difficulty), id: `q${i + 1}` } as Question
      }
      q.id = `q${i + 1}`
      q.type = item.type
      // When the candidate picked specific knowledge points, the plan item topic wins: the
      // generator used to drift back to whatever the KB retrieval surfaced.
      q.topic = config.focusKps?.length && item.type === 'fundamentals' ? item.topic : (q.topic ?? item.topic)
      // A planner topic can be a whole requirement sentence too; the label stays short either way.
      q.topic = shortenTopic(q.topic, q.stem)
      q.knowledgePointIds = q.knowledgePointIds?.length ? q.knowledgePointIds : [item.knowledgePointId]
      q.difficulty = (Math.min(5, Math.max(1, q.difficulty ?? item.difficulty ?? 3)) as any) || 3
      return { q, result }
      }),
      genConcurrency,
    )

    const questions: Question[] = []
    // Two generated questions on the same topic waste a slot and make the session repetitive:
    // the previous run produced "Redis AOF 重写" twice. Demote a duplicate to a different topic
    // from the plan, or drop it when everything else is already taken.
    const seenTopics: string[] = []
    const topicKey = (value: string) => String(value ?? '').toLowerCase().replace(/[\s\p{P}]/gu, '')
    // "Redis AOF" and "Redis · AOF 重写" are the same topic; a prefix match catches the
    // generator's habit of lengthening the label on a second attempt.
    const isDuplicate = (key: string) =>
      seenTopics.some((seen) => seen === key || (seen.length >= 4 && key.length >= 4 && (seen.startsWith(key) || key.startsWith(seen))))
    for (const { q, result } of generated) {
      const key = topicKey(q.topic)
      if (key && isDuplicate(key)) {
        const spare = plan.items.find((item) => !isDuplicate(topicKey(item.topic)) && item.type === q.type)
        if (spare) {
          q.topic = spare.topic
          q.knowledgePointIds = [spare.knowledgePointId]
          seenTopics.push(topicKey(spare.topic))
        } else {
          // Nothing distinct left to ask: keep the question but make the repetition explicit
          // instead of pretending it is a new topic.
          q.topic = `${q.topic}（追问）`
        }
      } else if (key) {
        seenTopics.push(key)
      }
      // A generation that failed has no manifest/callIds; record the question without provenance
      // rather than dropping it or crashing.
      if (!result) {
        questions.push(q)
        continue
      }
      this.hydrateSources(q, q.topic ?? '', result.manifest.filter((m) => m.kind === 'kb').map((m) => ({ id: m.id, kind: 'kb' as const, label: m.label })))
      const callId = result.callIds.at(-1)
      if (callId) {
        const artifactId = this.ledger.recordArtifact({
          sessionId,
          callId,
          id: `question:${q.id}`,
          type: 'Question',
          label: q.stem.slice(0, 60),
          meta: { topic: q.topic, type: q.type, difficulty: q.difficulty },
        })
        for (const kp of q.keyPoints) {
          const { invalid } = this.ledger.validateSources(kp.sources, result.manifest)
          this.ledger.recordClaim({
            sessionId,
            artifactId,
            text: kp.point,
            status: invalid.length ? 'invalid' : 'verified',
            sources: kp.sources,
            questionId: q.id,
          })
        }
      }
      questions.push(q)
      this.store.appendEvent({
        sessionId,
        audience: 'debug',
        type: 'QuestionPrepared',
        data: { questionId: q.id, topic: q.topic, sources: q.sources },
      })
    }
    return questions
  }

  private hydrateSources(q: Question, topic: string, preferred: SourceRef[] = []) {
    const query = `${topic} ${q.stem}`.slice(0, 120)
    const hits = searchKb(this.store, query, { topK: 3, collectionIds: ['backend', 'projects'] })
    const shared = this.sharedKb?.search(this.store.profileId, query, { topK: 2 }) ?? []
    const merged = [...hits, ...shared].sort((a, b) => b.score - a.score)
    const refs = preferred.length ? preferred : merged.map(kbRef)
    if (!refs.length) return
    q.sources = refs.slice(0, 2)
    q.keyPoints = (q.keyPoints ?? []).map((kp) => ({
      ...kp,
      sources: kp.sources?.length ? kp.sources : refs.slice(0, 1),
    }))
    q.referenceAnswer = {
      ...(q.referenceAnswer ?? { text: '', sources: [] }),
      sources: q.referenceAnswer?.sources?.length ? q.referenceAnswer.sources : refs.slice(0, 2),
    }
  }

  private async askCurrent(sessionId: string, state: SessionState, opts: { first?: boolean; followUp?: string } = {}) {
    const q = state.questions[state.index]
    if (!q) throw Object.assign(new Error('no current question'), { status: 409, code: 'no_question' })
    const task = {
      kind: opts.followUp ? 'followup' : 'question',
      first: Boolean(opts.first),
      followUps: state.followUps,
      direction: opts.followUp,
      question: {
        id: q.id,
        type: q.type,
        topic: q.topic,
        stem: q.stem,
        difficulty: q.difficulty,
        sources: q.sources,
      },
      codeRuns: q.type === 'coding' ? state.codeRuns.filter((c) => c.questionId === q.id).map((c) => ({ status: c.status, passed: c.passed, total: c.total })) : [],
      style: state.config.style ?? 'standard',
      allowTool: true,
    }
    const countersBefore = { ...state.counters }
    const step = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
      agent: 'interviewer',
      task,
      taskLabel: opts.followUp ? '追问' : '提问',
      // Asking a question is one provider round-trip; a stalled one used to hang the room until
      // the outer answer deadline, which is much later than the candidate expects.
      timeoutMs: Math.max(15_000, envNum('IFG_ASK_TIMEOUT_MS', 120_000)),
      code: 'ask_failed',
    })
    if (!step.ok) throw Object.assign(new Error(`提问失败：${step.message}`), { status: 504, code: 'ask_failed', retryable: true })
    const result = { runId: step.runId, text: step.text }
    const eventType = opts.followUp ? 'FollowUpAsked' : 'QuestionAsked'
    this.store.appendEvent({
      sessionId,
      runId: result.runId,
      audience: 'candidate',
      type: eventType,
      data: { questionId: q.id, index: state.index, stem: q.stem, text: result.text, followUp: Boolean(opts.followUp), direction: opts.followUp ?? null },
    })
    // Background preparation appends questions under the session lock while this run is in
    // flight. Adopt them so this whole-state write does not drop them; counters merge
    // monotonically so neither side's spend is ever rolled back.
    // Merge against the freshest row and hand its version back as a compare-and-set: if a
    // writer lands between this read and the write, the store rejects instead of silently
    // dropping it, and we merge again on the new base.
    const spent = {
      steps: state.counters.steps - countersBefore.steps,
      toolCalls: state.counters.toolCalls - countersBefore.toolCalls,
      tokens: state.counters.tokens - countersBefore.tokens,
      costUsd: state.counters.costUsd - countersBefore.costUsd,
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = this.store.getSession(sessionId)
      if (!row) break
      const latest = JSON.parse(row.state) as SessionState
      if ((latest.questions?.length ?? 0) > state.questions.length) state.questions = latest.questions
      if (latest.prepare) state.prepare = latest.prepare
      else delete state.prepare
      state.counters = {
        steps: Math.max(state.counters.steps, latest.counters.steps + spent.steps),
        toolCalls: Math.max(state.counters.toolCalls, latest.counters.toolCalls + spent.toolCalls),
        tokens: Math.max(state.counters.tokens, latest.counters.tokens + spent.tokens),
        costUsd: Math.max(state.counters.costUsd, latest.counters.costUsd + spent.costUsd),
      }
      state.updatedAt = nowIso()
      state.pending = undefined
      try {
        this.store.setSessionState(sessionId, state, Number(row.version ?? 0))
        break
      } catch (err: any) {
        if (err?.code !== 'state_conflict' || attempt === 2) throw err
      }
    }
    return { question: q, text: result.text, runId: result.runId }
  }

  /**
   * All answers for one question, in order. Follow-ups continue the same question, so the
   * judge must see the earlier turns — scoring only the last one dropped valid reasoning.
   */
  private answerThread(state: SessionState, questionId: string): string {
    const rows = state.answers.filter((a) => a.questionId === questionId)
    if (rows.length <= 1) return rows[0]?.text ?? ''
    return rows.map((a, i) => `（第 ${i + 1} 轮）${a.text}`).join('\n\n')
  }

  async answer(sessionId: string, input: { text: string; inputMode?: 'text' | 'voice'; rawTranscript?: string; durationSec?: number; questionId?: string }) {
    // Each step is bounded, but an answer runs several of them (analyst, judge, coach, follow-up).
    // When the provider stalled, a single answer sat for 30+ minutes with the client waiting.
    const deadlineMs = Math.max(20_000, envNum('IFG_ANSWER_TIMEOUT_MS', 180_000))
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Rejecting alone left the run generating: the client was gone, the provider was still
        // being billed, and the session kept receiving writes for a request nobody awaited.
        const cancelled = this.kernel.cancelSession(sessionId)
        if (cancelled) {
          this.store.appendEvent({
            sessionId,
            audience: 'debug',
            type: 'error',
            data: { code: 'answer_timeout', message: `作答超时，已中止 ${cancelled} 个运行`, retryable: true },
          })
        }
        reject(Object.assign(new Error(`作答超时：${Math.round(deadlineMs / 1000)} 秒内没有完成评分，请重试。`), { status: 504, code: 'answer_timeout', retryable: true }))
      }, deadlineMs)
    })
    try {
      return await Promise.race([this.exclusive(sessionId, '处理上一条作答', () => this.answerUnlocked(sessionId, input)), deadline])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async answerUnlocked(sessionId: string, input: { text: string; inputMode?: 'text' | 'voice'; rawTranscript?: string; durationSec?: number; questionId?: string }) {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    // A stale tab submitting after the session ended used to get `done: true` with no report,
    // so the room switched to "finished" and showed nothing. Hand back the stored report.
    if (state.phase === 'ended') return { state, done: true, report: state.report }
    const q = state.questions[state.index]
    if (!q) throw Object.assign(new Error('no current question'), { status: 409, code: 'no_question' })
    if (!input.text.trim()) throw Object.assign(new Error('answer is empty'), { status: 400, code: 'bad_request' })
    // A stale tab replaying the previous question must not overwrite the current answer.
    if (input.questionId && input.questionId !== q.id) {
      throw Object.assign(new Error(`题目已切换（当前是 ${q.id}），请刷新后重试`), { status: 409, code: 'question_moved' })
    }
    const answer: AnswerRecord = {
      questionId: q.id,
      text: input.text.trim(),
      rawTranscript: input.rawTranscript,
      inputMode: input.inputMode ?? 'text',
      at: nowIso(),
      durationSec: input.durationSec,
    }
    state.answers.push(answer)
    state.phase = 'round'
    state.updatedAt = nowIso()
    this.store.appendEvent({
      sessionId,
      audience: 'candidate',
      type: 'AnswerSubmitted',
      data: { questionId: q.id, text: answer.text, inputMode: answer.inputMode, rawTranscript: answer.rawTranscript ?? null },
    })
    const pending = this.store.pendingInterrupts(sessionId)
    for (const p of pending) this.store.resolveInterrupt(p.id, { kind: 'answer', text: answer.text })

    // Analysis and scoring are independent (both read the question and the answer only),
    // so run them together: sequentially this took ~20 s per answer.
    const [analystStep, score] = await Promise.all([
      // Degrade, do not fail: the analyst only decides whether to follow up, and a provider
      // hiccup must not cost the candidate their answer. runStep still gives it a deadline and
      // cancels the run, which the hand-rolled catch this replaces did not.
      runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
        agent: 'turn-analyst',
        task: {
          question: { id: q.id, stem: q.stem, topic: q.topic, type: q.type, keyPoints: q.keyPoints },
          answer: answer.text,
          followUps: state.followUps,
          style: state.config.style ?? 'standard',
        },
        taskLabel: '分析作答',
        answer: answer.text,
        timeoutMs: Math.max(15_000, envNum('IFG_ANALYST_TIMEOUT_MS', 60_000)),
        code: 'analyst_unavailable',
      }),
      this.judgeQuestion(sessionId, state, q, this.answerThread(state, q.id)),
    ])
    const analysis = {
      json: analystStep.ok
        ? analystStep.json
        : { action: 'followup', summary: `分析不可用：${analystStep.message.slice(0, 80)}` },
    }
    const a = normalizeAnalystOutput((analysis.json ?? {}) as any, q, state.followUps, roundPolicy(state.config.style))
    this.noteValidation(sessionId, 'turn-analyst', a.issues ?? [])
    this.store.appendEvent({
      sessionId,
      audience: 'debug',
      type: 'decision',
      data: {
        by: 'turn-analyst',
        action: a.action ?? 'followup',
        reason: a.summary ?? '',
        coverage: a.coverage ?? 0,
        direction: a.direction ?? '',
      },
    })

    state.scores = state.scores.filter((s) => s.questionId !== q.id).concat(score)
    this.store.appendEvent({
      sessionId,
      audience: 'debug',
      type: 'ScoreSubmitted',
      data: { questionId: q.id, score, evidenceCount: score.keyPoints.length },
    })

    // Coding rounds must produce actual code: verbal answers alone used to reach the
    // coverage threshold and close the round without the editor ever being touched.
    const ranCode = q.type !== 'coding' || state.codeRuns.some((c) => c.questionId === q.id)
    const forceCode = !ranCode && state.followUps < 3
    const policy = roundPolicy(state.config.style)
    const action = forceCode ? 'followup' : a.action === 'next' || (a.coverage ?? 0) >= policy.coverageNext ? 'next' : state.followUps >= policy.maxFollowUps ? 'next' : 'followup'
    if (action === 'followup') {
      state.followUps += 1
      const direction = forceCode
        ? `${a.direction ? `${a.direction}；` : ''}候选人还没有在代码编辑器中运行过任何代码，请明确要求对方在右侧代码编辑器中实现本题并点击「运行代码」，通过样例后再继续讨论思路`
        : (a.direction ?? '失败路径与对账闭环')
      this.store.appendEvent({ sessionId, audience: 'debug', type: 'RoundDecision', data: { action: 'followup', reason: forceCode ? `未运行代码，强制要求编码：${a.summary ?? ''}` : a.summary, followUps: state.followUps, coverage: a.coverage } })
      await this.askCurrent(sessionId, state, { followUp: direction })
      state.updatedAt = nowIso()
      this.store.setSessionState(sessionId, state)
      return { state, done: false, followUp: true, analysis: a, score }
    }

    this.store.appendEvent({ sessionId, audience: 'debug', type: 'RoundClosed', data: { questionId: q.id, reason: 'coverage or follow-up limit', coverage: a.coverage } })
    state.followUps = 0
    // The plan may still owe questions that are being written right now; waiting is the
    // difference between a three-question interview and a one-question interview.
    // 还欠几道题就给几道题的时间：一道 p50 19s、p90 24.8s，固定等 20s 等于没等，早停就是这么来的。
    const owed = Math.max(1, (state.prepare?.total ?? 0) - (state.prepare?.done ?? 0))
    const hasNext = await this.waitForNextQuestion(
      sessionId,
      state,
      Math.max(1_000, envNum('IFG_NEXT_QUESTION_WAIT_MS', Math.min(60_000, owed * 25_000))),
    )
    if (hasNext) {
      state.index += 1
      this.store.setSessionState(sessionId, state)
      await this.askCurrent(sessionId, state, { first: false })
      state.updatedAt = nowIso()
      this.store.setSessionState(sessionId, state)
      return { state, done: false, followUp: false, analysis: a, score }
    }

    await this.finish(sessionId, state)
    return { state, done: true, report: state.report, analysis: a, score }
  }

  /**
   * Wait for the next question to arrive before deciding the interview is over.
   *
   * Questions are generated progressively: the room opens with Q1 while the rest are still being
   * written. Ending is decided against `questions.length`, so a candidate who answers Q1 before
   * Q2 exists ends the session after one question — the plan said three. That happened in real
   * runs, not just in theory: three of six sessions finished with plan=3 and one answer.
   *
   * Returns true when another question is available, false when the plan is genuinely finished.
   */
  private async waitForNextQuestion(sessionId: string, state: SessionState, timeoutMs: number): Promise<boolean> {
    if (state.index + 1 < state.questions.length) return true
    const planned = state.plan?.items.length ?? 0
    // Nothing owed: no plan, no pending preparation, and no more questions than we already have.
    if (!state.prepare && planned <= state.questions.length) return false
    this.store.appendEvent({
      sessionId,
      audience: 'candidate',
      type: 'WaitingForQuestion',
      data: { have: state.questions.length, planned },
    })
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && !this.disposed) {
      const handed = this.handedOff.get(sessionId)
      if (handed?.length) {
        this.handedOff.delete(sessionId)
        state.questions = [...state.questions, ...handed]
        if (state.index + 1 < state.questions.length) return true
      }
      const row = this.store.getSession(sessionId)
      if (!row) return false
      let live: SessionState
      try {
        live = JSON.parse(row.state) as SessionState
      } catch {
        return false
      }
      if ((live.questions?.length ?? 0) > state.questions.length) {
        state.questions = live.questions
        state.prepare = live.prepare
        if (state.index + 1 < state.questions.length) return true
      }
      // Preparation finished and still no next question: it really is over.
      if (!live.prepare && (live.plan?.items.length ?? 0) <= (live.questions?.length ?? 0)) return false
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return false
  }

  private noteValidation(sessionId: string, agent: string, issues: string[]) {
    if (!issues.length) return
    this.store.appendEvent({ sessionId, audience: 'debug', type: 'agent.validation', data: { agent, issues } })
  }

  /**
   * A report scored from 1 of 9 questions used to present "62 分，未达标" as if the session
   * were complete. When questions were skipped the verdict must lead with that fact.
   */
  private markIncomplete<T extends { verdict: string; summary: string; progress: { planned: number; scored: number } }>(report: T): T {
    const { planned, scored } = report.progress
    if (scored >= planned || planned === 0) return report
    const pct = Math.round((scored / planned) * 100)
    return {
      ...report,
      verdict: `不完整（已完成 ${scored}/${planned} 题，${pct}%）：${report.verdict}`,
      summary: `本场只评估了 ${scored}/${planned} 题，下面的分数与结论只覆盖这部分作答，不代表整场水平。${report.summary}`,
    }
  }

  /**
   * Scoring lives in scoring.ts; the engine only supplies the collaborators. Keeping the thin
   * wrapper means call sites and tests do not change.
   */
  private judgeQuestion(sessionId: string, state: SessionState, q: Question, answer: string, artifactSuffix = ''): Promise<QuestionScore> {
    return judgeQuestion(
      {
        kernel: this.kernel,
        store: this.store,
        ledger: this.ledger,
        noteValidation: (sid, agent, issues) => this.noteValidation(sid, agent, issues),
        updateSessionCost: (sid, st) => this.updateSessionCost(sid, st),
      },
      sessionId,
      state,
      q,
      answer,
      artifactSuffix,
    )
  }

  /**
   * Persist state. `cost`/`tokens` are derived from state.counters by the store in the same
   * UPDATE, so there is nothing to pass and no way for the two to drift apart.
   */
  private updateSessionCost(sessionId: string, state: SessionState) {
    this.store.updateSession(sessionId, { state })
  }

  async hint(sessionId: string) {
    return this.exclusive(sessionId, '生成提示', () => this.hintLocked(sessionId))
  }

  private async hintLocked(sessionId: string) {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    const q = state.questions[state.index]
    if (!q) throw Object.assign(new Error('no current question'), { status: 409, code: 'no_question' })
    const level = Math.min(3, state.hints.filter((h) => h.questionId === q.id).length + 1) as 1 | 2 | 3
    const step = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
      agent: 'interviewer',
      task: { kind: 'hint', level, question: { id: q.id, stem: q.stem, topic: q.topic } },
      taskLabel: `提示 L${level}`,
      timeoutMs: Math.max(15_000, envNum('IFG_HINT_TIMEOUT_MS', 60_000)),
      code: 'hint_failed',
    })
    if (!step.ok) throw Object.assign(new Error(`提示生成失败：${step.message}`), { status: 504, code: 'hint_failed', retryable: true })
    const result = { runId: step.runId, text: step.text }
    state.hints.push({ questionId: q.id, level, text: result.text, at: nowIso() })
    this.store.appendEvent({
      sessionId,
      runId: result.runId,
      audience: 'candidate',
      type: 'HintGiven',
      data: { questionId: q.id, level, text: result.text },
    })
    this.store.setSessionState(sessionId, state)
    return { level, text: result.text, state }
  }

  async runCode(sessionId: string, code: string, language?: 'python' | 'javascript' | 'cpp' | 'java') {
    return this.exclusive(sessionId, '运行代码', () => this.runCodeLocked(sessionId, code, language))
  }

  private async runCodeLocked(sessionId: string, code: string, language?: 'python' | 'javascript' | 'cpp' | 'java') {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    const q = state.questions[state.index]
    if (!q) throw Object.assign(new Error('no current question'), { status: 409, code: 'no_question' })
    const spec = q.coding
    const fnName = spec?.signature?.match(/(?:def|class)\s+(\w+)/)?.[1]
    const report = await runPython({
      code,
      language: language ?? spec?.language ?? 'python',
      mode: spec?.mode ?? (spec?.signature ? 'function' : 'stdin'),
      functionName: fnName,
      tests: spec?.tests?.map((t) => ({ id: t.id, args: t.args as any, ops: t.ops, arguments: t.arguments, input: t.input, expected: t.expected, hidden: t.hidden, perf: t.perf })),
      limits: { timeMs: spec?.timeLimitMs ?? defaultTimeLimitMs(language ?? spec?.language ?? 'python') },
      quotaKey: this.store.profileId,
    })
    const passed = report.cases.filter((c) => c.passed).length
    const record = {
      questionId: q.id,
      code,
      status: report.status,
      passed,
      total: report.cases.length,
      cases: report.cases.map((c) => ({ id: c.id, passed: c.passed, timeMs: c.timeMs, error: c.error })),
      at: nowIso(),
    }
    state.codeRuns.push(record)
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'CodeRun', data: record })
    this.store.setSessionState(sessionId, state)
    return { ...report, passed, total: report.cases.length, record }
  }

  private nextReportVersion(sessionId: string): number {
    const row = this.store.db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM report_versions WHERE session_id = ?').get(sessionId) as any
    return Number(row?.v ?? 0) + 1
  }

  private saveReportVersion(sessionId: string, report: SessionReport, model: string, note: string, extra: Record<string, unknown> = {}): number {
    const version = this.nextReportVersion(sessionId)
    this.store.db
      .prepare('INSERT INTO report_versions(id,session_id,version,score,verdict,report,hash,signature,model,note,meta,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(`rv_${sessionId}_${version}`, sessionId, version, report.score, report.verdict, JSON.stringify(report), reportHash(report), signReportHash(reportHash(report)), model, note, JSON.stringify(extra), nowIso())
    this.store.db.prepare('UPDATE sessions SET active_report_version = ? WHERE id = ?').run(version, sessionId)
    return version
  }

  /**
   * Type scores must describe the questions that were actually asked. The coach returns a
   * fixed 八股/项目/Coding triple, so a session with no project question still showed
   * "项目 84" — a number with nothing behind it.
   */
  private typeScoresFrom(questions: { type: string; score: number }[]): { label: string; value: number }[] {
    const labelOf = (t: string) => (t === 'coding' ? 'Coding' : t === 'project' ? '项目' : '八股文')
    const buckets = new Map<string, number[]>()
    for (const q of questions) {
      const label = labelOf(q.type)
      buckets.set(label, [...(buckets.get(label) ?? []), q.score])
    }
    const order = ['八股文', '项目', 'Coding']
    return [...buckets.entries()]
      .map(([label, scores]) => ({ label, value: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) }))
      .sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label))
  }

  /** The coach task is identical on first scoring and on re-score; only the label differs. */
  private coachTask(state: SessionState, scores: QuestionScore[]) {
    return {
      plan: state.plan,
      scores: scores.map((s) => {
        const q = state.questions.find((x) => x.id === s.questionId)
        return { questionId: s.questionId, topic: q?.topic, type: q?.type, score: s.score, keyPoints: s.keyPoints }
      }),
      answers: state.answers.map((a) => ({ questionId: a.questionId, text: a.text })),
      skill:
        state.config.type === 'coding'
          ? 'coding-interview'
          : state.config.type === 'project'
            ? 'project-deep-dive'
            : 'fundamentals-interview',
    }
  }

  async finish(sessionId: string, stateOr?: SessionState) {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = stateOr ?? (JSON.parse(session.state) as SessionState)
    if (state.phase === 'ended') return state
    transition(state, 'judging')
    this.store.setSessionState(sessionId, state)
    const coachStep = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
      agent: 'coach',
      task: this.coachTask(state, state.scores),
      taskLabel: '生成总评',
      timeoutMs: Math.max(20_000, envNum('IFG_COACH_TIMEOUT_MS', 120_000)),
      code: 'coach_failed',
    })
    if (!coachStep.ok) throw new Error(`总评生成失败：${coachStep.message}`)
    const coach = { json: coachStep.json, text: coachStep.text }
    const questionsDetail = state.scores.map((s) => {
      const q = state.questions.find((x) => x.id === s.questionId)!
      const answer = { text: this.answerThread(state, s.questionId) }
      return {
        questionId: s.questionId,
        stem: q.stem,
        type: q.type,
        topic: q.topic,
        score: s.score,
        confidence: s.confidence,
        answer: answer?.text ?? '',
        keyPoints: s.keyPoints,
        referenceAnswer: q.referenceAnswer,
        improvements: s.keyPoints.filter((k) => k.verdict !== 'hit').map((k) => `补齐「${k.point}」并给出证据。`),
        sources: q.sources,
        meta: s.meta,
        dimensions: s.dimensions,
        // Carried onto the report: the coding card shows tests passed / reviewer verdict, and
        // without these the block rendered nothing at all.
        objective: s.objective,
        codeReview: s.codeReview,
      }
    })
    const coachRaw = (coach.json ?? {}) as any
    this.noteValidation(sessionId, 'coach', validateCoachReport(coachRaw))
    const c = normalizeCoachReport(coachRaw, questionsDetail)
    // Citations are injected into the new version by assembleAndSave; persisting here would
    // UPDATE-and-resign the *previous* version, breaking report-version immutability.
    const citations = verifySessionCitations(this.store, this.ledger, sessionId)
    const report: SessionReport = assembleAndSave({
      store: this.store,
      sessionId,
      state,
      scores: state.scores,
      questionsDetail,
      coach: c,
      typeScores: this.typeScoresFrom(questionsDetail),
      improvements: withJdImprovements(this.store, state.config, c.improvements ?? []),
      markIncomplete: this.markIncomplete.bind(this),
      citations,
      degradedSteps: degradedStepCount(this.store, sessionId),
      save: (r) => this.saveReportVersion(sessionId, r, 'agent-kernel', 'initial report', { services: state.config.services, difficulty: state.config.difficulty, style: state.config.style }),
    })
    state.report = report
    transition(state, 'coaching')
    transition(state, 'consolidating')
    this.store.updateSession(sessionId, { state, status: 'completed', score: report.score, report, endedAt: nowIso() })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'ScoreSubmitted', data: { score: report.score, verdict: report.verdict } })

    // Memory curation is best-effort: the report is already saved, and a curator outage must
    // not leave the session stuck in `consolidating` with no way to reach `ended`. The steps and
    // what happens when each fails are declared here instead of being implied by nesting.
    // 第一步的产出在运行期就要被后面的步骤使用，所以先放在局部变量里——不能引用正在被
    // await 的 `phase`：那会让 `const phase` 在初始化前被读，抛 TDZ（实测 107 次静默失败）。
    let curatorOutput: Record<string, unknown> = {}
    const phase = await runPhase<unknown>('consolidate', [
      {
        name: 'curator',
        policy: 'background',
        run: async () => {
          const curator = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
            agent: 'memory-curator',
            task: curatorTask(report, sessionId),
            taskLabel: '记忆沉淀',
            timeoutMs: Math.max(20_000, envNum('IFG_CURATOR_TIMEOUT_MS', 90_000)),
            code: 'curator_failed',
          })
          if (!curator.ok) throw new Error(curator.message)
          const curatorRaw = (curator.json ?? {}) as any
          this.noteValidation(sessionId, 'memory-curator', validateCuratorOutput(curatorRaw))
          curatorOutput = normalizeCuratorOutput(curatorRaw) as Record<string, unknown>
          return curatorOutput
        },
      },
      {
        name: 'learner-model',
        policy: 'degrade',
        run: () => {
          for (const q of state.questions) {
            const s = state.scores.find((x) => x.questionId === q.id)
            if (s) updateLearnerModel(this.store, sessionId, q, s)
          }
        },
      },
      {
        name: 'consolidate',
        policy: 'degrade',
        run: () =>
          consolidateSession(this.store, sessionId, report, state.config.jd ? analyzeJd(this.store, state.config.jd, state.config.resumeId).missing.slice(0, 2) : []),
      },
      { name: 'snapshot', policy: 'degrade', run: () => snapshotLearner(this.store, sessionId) },
      {
        name: 'memory-writes',
        policy: 'degrade',
        run: () => {
          const cu = curatorOutput as any
          if (cu.episode) {
            this.store.db
              .prepare('INSERT INTO episodes(id,session_id,summary,importance,created_at) VALUES (?,?,?,?,?)')
              .run(shortId('ep'), sessionId, String(cu.episode), Number(cu.importance ?? 0.6), nowIso())
          }
          if (cu.reflection) {
            this.store.db
              .prepare('INSERT INTO reflections(id,text,session_id,tags,created_at) VALUES (?,?,?,?,?)')
              .run(shortId('refl'), String(cu.reflection), sessionId, JSON.stringify(['curator']), nowIso())
          }
          for (const f of cu.facts ?? []) {
            this.store.db
              .prepare('INSERT INTO facts(id,text,entity,valid_from,valid_to,confidence,source,created_at,subject,importance) VALUES (?,?,?,?,?,?,?,?,?,?)')
              .run(shortId('f'), String(f.text), f.entity ?? null, nowIso(), null, Number(f.confidence ?? 0.7), sessionId, nowIso(), normaliseSubject(f.subject, f.text), Number(f.importance ?? 0.5))
          }
          // Keep the memory search index in step with what consolidation wrote.
          reindexMemory(this.store)
        },
      },
    ])
    for (const failure of phase.failed) {
      this.store.appendEvent({
        sessionId,
        audience: 'debug',
        type: 'error',
        data: { code: failure.name === 'curator' ? 'curator_failed' : 'consolidation', step: failure.name, message: failure.message, retryable: true },
      })
    }
    transition(state, 'ended')
    this.store.updateSession(sessionId, { state, status: 'completed', phase: 'ended' })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'ReportReady', data: { report } })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'SessionEnded', data: { sessionId } })
    return state
  }


  async rescore(sessionId: string, note = '重新评分') {
    return this.exclusive(sessionId, '重新评分', () => this.rescoreLocked(sessionId, note))
  }

  private async rescoreLocked(sessionId: string, note = '重新评分') {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    if (!session.report) throw new Error('session has no completed report')
    const previousReport = JSON.parse(session.report) as SessionReport
    const answered = state.questions.filter((q) => state.answers.some((a) => a.questionId === q.id))
    if (!answered.length) throw new Error('no answered questions')
    if (this.nextReportVersion(sessionId) === 1) {
      this.saveReportVersion(sessionId, JSON.parse(session.report) as SessionReport, 'agent-kernel', 'legacy report')
    }
    const version = this.nextReportVersion(sessionId)
    const scores: QuestionScore[] = []
    for (const q of answered) {
      scores.push(await this.judgeQuestion(sessionId, state, q, this.answerThread(state, q.id), `:v${version}`))
    }
    const coachStep = await runStep({ kernel: this.kernel, store: this.store }, sessionId, state, {
      agent: 'coach',
      task: this.coachTask(state, scores),
      taskLabel: '重新生成总评',
      timeoutMs: Math.max(20_000, envNum('IFG_COACH_TIMEOUT_MS', 120_000)),
      code: 'coach_failed',
    })
    if (!coachStep.ok) throw new Error(`总评生成失败：${coachStep.message}`)
    const coach = { json: coachStep.json, text: coachStep.text }
    const questionsDetail = scores.map((s) => {
      const q = state.questions.find((x) => x.id === s.questionId)!
      const answer = { text: this.answerThread(state, s.questionId) }
      return {
        questionId: s.questionId,
        stem: q.stem,
        type: q.type,
        topic: q.topic,
        score: s.score,
        confidence: s.confidence,
        answer: answer?.text ?? '',
        keyPoints: s.keyPoints,
        referenceAnswer: q.referenceAnswer,
        improvements: s.keyPoints.filter((k) => k.verdict !== 'hit').map((k) => `补齐「${k.point}」并给出证据。`),
        sources: q.sources,
        meta: s.meta,
        dimensions: s.dimensions,
        // Carried onto the report: the coding card shows tests passed / reviewer verdict, and
        // without these the block rendered nothing at all.
        objective: s.objective,
        codeReview: s.codeReview,
      }
    })
    const coachRaw = (coach.json ?? {}) as any
    this.noteValidation(sessionId, 'coach', validateCoachReport(coachRaw))
    const c = normalizeCoachReport(coachRaw, questionsDetail)
    state.scores = scores
    const citations = verifySessionCitations(this.store, this.ledger, sessionId, `:v${version}`)
    const report: SessionReport = assembleAndSave({
      store: this.store,
      sessionId,
      state,
      scores,
      questionsDetail,
      coach: c,
      typeScores: this.typeScoresFrom(questionsDetail),
      improvements: withJdImprovements(this.store, state.config, c.improvements ?? []),
      previous: { citationCoverage: previousReport.citationCoverage, citationCounts: previousReport.citationCounts },
      markIncomplete: this.markIncomplete.bind(this),
      citations,
      degradedSteps: degradedStepCount(this.store, sessionId),
      save: (r) => this.saveReportVersion(sessionId, r, 'agent-kernel', note, { services: state.config.services, difficulty: state.config.difficulty, style: state.config.style, rescore: true }),
    })
    state.report = report
    this.store.updateSession(sessionId, { state, score: report.score, report })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'ReportRescored', data: { version, score: report.score, verdict: report.verdict, note } })
    return { version, report, state }
  }

  async pause(sessionId: string, reason = 'user') {
    return this.exclusive(sessionId, '暂停', () => this.pauseLocked(sessionId, reason))
  }

  private async pauseLocked(sessionId: string, reason: string) {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    if (state.phase !== 'round') {
      throw Object.assign(new Error(`当前阶段（${state.phase}）不能暂停，只有答题中可以暂停`), { status: 409, code: 'bad_phase' })
    }
    transition(state, 'paused')
    state.pauseReason = reason
    state.pausedAt = nowIso()
    this.store.setSessionState(sessionId, state)
    this.store.updateSession(sessionId, { state, status: 'paused', phase: 'paused' })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'SessionPaused', data: { reason } })
    return state
  }

  async resume(sessionId: string) {
    return this.exclusive(sessionId, '继续', () => this.resumeLocked(sessionId))
  }

  private async resumeLocked(sessionId: string) {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    // Resuming a planning/ended session used to fall through to `round`, skipping preparation
    // or resurrecting a finished interview.
    if (state.phase !== 'paused') {
      throw Object.assign(new Error(`会话未处于暂停状态（${state.phase}），无法继续`), { status: 409, code: 'bad_phase' })
    }
    // Accumulate the paused window so the timer and every duration report stay honest.
    if (state.pausedAt) {
      const pausedFor = Math.max(0, Date.now() - Date.parse(state.pausedAt))
      state.pausedMs = Number(state.pausedMs ?? 0) + pausedFor
      delete state.pausedAt
    }
    transition(state, 'round')
    this.store.updateSession(sessionId, { state, status: 'active', phase: 'round' })
    this.store.appendEvent({ sessionId, audience: 'candidate', type: 'SessionResumed', data: { pausedMs: state.pausedMs ?? 0 } })
    return state
  }

  async end(sessionId: string) {
    return this.exclusive(sessionId, '结束评分', () => this.endLocked(sessionId))
  }

  private async endLocked(sessionId: string) {
    const session = this.store.getSession(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { status: 404, code: 'not_found' })
    const state = JSON.parse(session.state) as SessionState
    await this.finish(sessionId, state)
    return JSON.parse(this.store.getSession(sessionId)!.state)
  }
}

/**
 * 记忆管理的输入只保留「这场面试发生了什么」，不保留原文。
 *
 * 整份报告（题目原文、作答原文、逐条证据）平均 12k token，而 curator 只做三件事：写一条
 * episode、提炼几条 fact、给一条 reflection。原文对它没有增量，却让这个 agent 成为全系统
 * 输入最大、缓存命中最低（6%）的一个。
 */
export function curatorTask(report: any, sessionId: string) {
  const clip = (text: unknown, n: number) => {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim()
    return t.length > n ? `${t.slice(0, n)}…` : t
  }
  const questions = Array.isArray(report?.questions) ? report.questions.slice(0, 12) : []
  return {
    sessionId,
    report: {
      score: report?.score,
      verdict: clip(report?.verdict, 120),
      summary: clip(report?.summary, 600),
      strengths: (report?.strengths ?? []).slice(0, 3).map((x: string) => clip(x, 120)),
      improvements: (report?.improvements ?? []).slice(0, 3).map((x: string) => clip(x, 120)),
      progress: report?.progress,
      questions: questions.map((q: any) => ({
        topic: clip(q?.topic, 40),
        type: q?.type,
        score: q?.score,
        // 只有「没答到的点」对记忆有价值：答到的点已经在经历了，重复记没有增量。
        missed: (q?.keyPoints ?? [])
          .filter((k: any) => String(k?.verdict ?? '').toLowerCase() !== 'hit')
          .map((k: any) => clip(k?.point, 70))
          .slice(0, 5),
        hitCount: (q?.keyPoints ?? []).filter((k: any) => k?.verdict === 'hit').length,
      })),
    },
  }
}

