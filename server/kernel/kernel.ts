import type {
  AgentDef,
  AgentEvent,
  AgentId,
  ChatMessage,
  ContextManifestItem,
  SourceRef } from './types'
import type { ProfileStore } from '../store/profile-store'
import { AGENTS } from './agents'
import { ContextEngine, type ContextInput } from './context'
import { Policy } from './policy'
import { parseModelJson } from './json'
import { ToolRuntime } from './tools'
import { ProvenanceLedger } from './provenance'
import { HookBus } from './hooks'
import { ProviderGateway } from '../providers/gateway'
import { costOf } from './cost'
import { nowIso, envNum } from '../config'
import type { SessionState } from './types'
import { trimToolPayload } from './tool-payload'
export interface RunResult {
  runId: string
  text: string
  json?: unknown
  manifest: ContextManifestItem[]
  callIds: string[]
  interrupted: boolean
/** Set when a real provider failed and the local mock produced this output instead. */
  degraded?: boolean
  degradedReason?: string
  /** Why this run produced nothing usable (budget exhausted, provider outage, empty output). */
  error?: string
}

export interface KernelDeps {
  store: ProfileStore
  gateway: ProviderGateway
  tools: ToolRuntime
  ledger: ProvenanceLedger
  policy: Policy
  context: ContextEngine
  hooks?: HookBus
  /**
   * Called after each billable call, with the Profile's lifetime spend. Throwing here stops
   * the run. Without it the Profile budget was only checked at HTTP entry points, so a long
   * session kept spending until the *next* request — the limit could be overshot by a whole
   * session's worth of work.
   */
  guardBudget?: (spentUsd: number) => void
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Batch streaming deltas. Model output arrives token by token; persisting one row per
 * token floods the event log (thousands of rows per session) and makes SSE replay slow.
 * Flushing every ~120 ms keeps the stream responsive while cutting rows by ~50x.
 */
function makeCoalescer(emit: (merged: string) => void, windowMs = 120) {
  let buffer = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null }
    if (!buffer) return
    const merged = buffer
    buffer = ''
    emit(merged)
  }
  return {
    push(delta: string) {
      if (!delta) return
      buffer += delta
      if (!timer) timer = setTimeout(flush, windowMs)
    },
    flush,
  }
}

export class AgentKernel {
  private active = new Map<string, { controller: AbortController; done: Promise<RunResult>; sessionId?: string }>()

  constructor(private deps: KernelDeps) {}

  async start(opts: {
    agent: AgentId
    sessionId: string
    state: SessionState
    input: ContextInput
    parentRunId?: string
    defOverride?: Partial<AgentDef>
  }): Promise<{ runId: string; done: Promise<RunResult> }> {
    const def = { ...AGENTS[opts.agent], ...(opts.defOverride ?? {}) }
    const runId = this.deps.store.createRun({
      sessionId: opts.sessionId,
      parentRunId: opts.parentRunId,
      agent: opts.agent,
      input: { task: opts.input.task, taskLabel: opts.input.taskLabel },
    })
    this.deps.store.appendEvent({
      sessionId: opts.sessionId,
      runId,
      audience: 'debug',
      type: 'run.started',
      data: { agent: opts.agent, taskLabel: opts.input.taskLabel ?? '' },
    })
    const controller = new AbortController()
    const done = this.execute(def, runId, opts.sessionId, opts.state, opts.input, controller.signal)
    this.active.set(runId, { controller, done, sessionId: opts.sessionId })
    return { runId, done }
  }

  private async execute(
    def: AgentDef,
    runId: string,
    sessionId: string,
    state: SessionState,
    input: ContextInput,
    signal: AbortSignal,
  ): Promise<RunResult> {
    const { store, gateway, tools, ledger, policy, context } = this.deps
    const hooks = this.deps.hooks ?? new HookBus()
    const callIds: string[] = []
    let manifest: ContextManifestItem[] = []
    let degradedReason: string | undefined
    let runError: string | undefined
    let text = ''
    let step = 0
    const toolMessages: ChatMessage[] = []
    let retrievalRefs: SourceRef[] = [...(((input.task as any).question?.sources ?? []) as SourceRef[])]
    let interrupted = false
    let runTokens = 0
    let stalledSteps = 0
    const toolSeen = new Map<string, number>()
    const messageId = `msg_${runId}`

    try {
      while (step < def.maxSteps) {
        step += 1
        try {
          policy.assertBudget({ config: state.config, state, step, tier: def.tier, agent: def.id, agentMaxSteps: def.maxSteps, runTokens })
        } catch (err: any) {
          runError = String(err?.message ?? err).slice(0, 300)
          store.appendEvent({
            sessionId,
            runId,
            audience: 'debug',
            type: 'error',
            // `limit` names which ceiling fired; without it the event log cannot answer
            // "was it the agent's own cap or the global fallback".
            data: { code: 'budget', message: runError, retryable: false, limit: err?.limit ?? null },
          })
          break
        }
        const assembled = context.assemble(def, state, { ...input, toolMessages, retrievalRefs })
        manifest = assembled.manifest
        store.appendEvent({
          sessionId,
          runId,
          audience: 'debug',
          type: 'context.assembled',
          data: { agent: def.id, tokens: assembled.tokens, layers: assembled.layers, manifest: assembled.manifest.map((m) => m.id) },
        })
        const startedAt = nowIso()
        const started = Date.now()
        // A legitimate step with a large context can take well over a minute; 60 s aborted real
        // question generation and killed the whole preparation.
        const stepTimeoutMs = envNum('IFG_STEP_TIMEOUT_MS', 180_000)
        const stepSignal = typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(stepTimeoutMs)]) : signal
        // One event per token produces thousands of rows per run (measured: ~6k for a
        // single session). Coalesce into ~120 ms batches: same information, ~50x fewer rows.
        const textStream = makeCoalescer((merged) => {
          if (!def.streamText) return
          store.appendEvent({
            sessionId,
            runId,
            audience: def.interactive ? 'candidate' : 'debug',
            type: 'text.delta',
            data: { messageId, delta: merged },
          })
        })
        const reasoningStream = makeCoalescer((merged) => {
          store.appendEvent({ sessionId, runId, audience: 'debug', type: 'reasoning.delta', data: { messageId, delta: merged } })
        })
        const gatewayResult = await gateway.stream(
          {
            agent: def.id,
            tier: def.tier,
            messages: assembled.messages,
            tools: tools.schemas(def.tools),
            json: !def.streamText,
            maxTokens: def.maxTokens,
            temperature: def.temperature,
            meta: { profileId: store.profileId, sessionId, runId, step, streamText: def.streamText, chatService: def.tier === 'strong' ? state.config.services?.chatStrong : state.config.services?.chatFast, reasoningEffort: state.config.services?.reasoningEffort ?? 'auto' },
          },
          {
            onText: (delta) => textStream.push(delta),
            onReasoning: (delta) => reasoningStream.push(delta),
          },
          stepSignal,
        )
        textStream.flush()
        reasoningStream.flush()
        text = gatewayResult.text
        const durationMs = Date.now() - started
        const cost = costOf(gatewayResult.model, gatewayResult.usage)
        const callId = ledger.recordCall({
          sessionId,
          runId,
          agent: def.id,
          engine: gatewayResult.engine,
          model: gatewayResult.model,
          protocol: gatewayResult.protocol,
          promptVersion: def.promptVersion,
          startedAt,
          durationMs,
          usage: gatewayResult.usage,
          cost,
          manifest: assembled.manifest,
          request: { messages: assembled.messages, tools: tools.schemas(def.tools), tier: def.tier },
          response: { text: gatewayResult.text, toolCalls: gatewayResult.toolCalls, finishReason: gatewayResult.finishReason },
          thinking: gatewayResult.reasoning,
        })
        callIds.push(callId)
        runTokens += gatewayResult.usage.input + gatewayResult.usage.output
        state.counters.tokens += gatewayResult.usage.input + gatewayResult.usage.output
        state.counters.costUsd += cost
        state.counters.steps += 1
        store.batch(() => {
        store.recordUsage({
          sessionId,
          runId,
          agent: def.id,
          engine: gatewayResult.engine,
          model: gatewayResult.model,
          inputTokens: gatewayResult.usage.input,
          outputTokens: gatewayResult.usage.output,
          cacheHit: gatewayResult.usage.cacheHit,
          cacheMiss: gatewayResult.usage.cacheMiss,
          cost,
        })
        if (gatewayResult.destination) {
          store.recordEgress({ sessionId, destination: gatewayResult.destination, dataClass: 'chat', bytes: JSON.stringify(assembled.messages).length })
        }
        store.appendEvent({
          sessionId,
          runId,
          audience: 'debug',
          type: 'usage',
          data: {
            capability: 'chat',
            engine: gatewayResult.engine,
            model: gatewayResult.model,
            inputTokens: gatewayResult.usage.input,
            outputTokens: gatewayResult.usage.output,
            cost,
            fallback: gatewayResult.fallback ?? null,
          },
        })
        store.appendEvent({
          sessionId,
          runId,
          audience: 'debug',
          type: 'step.finished',
          data: { step, agent: def.id, durationMs, callId, finishReason: gatewayResult.finishReason },
        })

        if (gatewayResult.fallback) {
          degradedReason = degradedReason ?? String(gatewayResult.fallback).slice(0, 200)
          store.appendEvent({ sessionId, runId, audience: 'debug', type: 'provider.fallback', data: { error: gatewayResult.fallback, provider: gatewayResult.providerId } })
          // Also visible to the user: a score produced by the local mock is not the same thing
          // as a score from the model, and the report has to say so.
          store.appendEvent({ sessionId, runId, audience: 'candidate', type: 'provider.fallback', data: { provider: gatewayResult.providerId } })
        }

        store.saveCheckpoint(runId, store.lastEventSeq(sessionId), { state, messages: assembled.messages, toolMessages, step, text })
        })  // one commit per step

        // Enforce the budget AFTER the cost is booked: throwing before recordUsage dropped the
        // exceeding call from the usage table, so the guard only ever saw spend one call late.
        this.deps.guardBudget?.(cost)

        if (gatewayResult.toolCalls.length === 0) {
          if (def.streamText) {
            store.appendEvent({
              sessionId,
              runId,
              audience: def.interactive ? 'candidate' : 'debug',
              type: 'text.done',
              data: { messageId, text, sources: assembled.manifest.map((m) => ({ id: m.id, kind: m.kind, label: m.label })) },
            })
          }
          break
        }

        toolMessages.push({ role: 'assistant', content: gatewayResult.text, toolCalls: gatewayResult.toolCalls, reasoning: gatewayResult.reasoning })
        // Two passes. The first is synchronous on purpose: allow-lists, web gating and the
        // repeat counter must all be decided before any call runs, or two concurrent calls with
        // the same key would both pass the threshold.
        const decisions: { call: (typeof gatewayResult.toolCalls)[number]; skip?: string }[] = []
        for (const call of gatewayResult.toolCalls) {
          if (signal.aborted) throw new Error('run aborted')
          policy.assertTool(def.id, call.name, def.tools)
          // Web access is gated by session config: `basis` must include kb_web and `webTiming`
          // decides which agents may call it during preparation vs live interview.
          if ((call.name === 'web.search' || call.name === 'web.fetch') && !policy.canUseWeb(state.config, def.id)) {
            store.appendEvent({
              sessionId,
              runId,
              audience: 'debug',
              type: 'decision',
              data: { by: 'policy', action: 'deny_web', agent: def.id, reason: `webTiming=${state.config.webTiming} basis=${state.config.basis}` },
            })
            decisions.push({ call, skip: JSON.stringify({ ok: false, error: '联网能力在本场配置下不可用；请基于知识库或已有资料作答。' }) })
            continue
          }
          const key = `${call.name}:${JSON.stringify(call.args)}`
          const seen = (toolSeen.get(key) ?? 0) + 1
          toolSeen.set(key, seen)
          if (seen > 3) {
            store.appendEvent({ sessionId, runId, audience: 'debug', type: 'decision', data: { by: 'policy', action: 'stop_repeat_tool', reason: `repeated tool call: ${call.name}` } })
            // Every tool_call_id needs a reply. Skipping silently made the next request a 400,
            // which then fell back to the mock and looked like a scoring bug.
            decisions.push({ call, skip: JSON.stringify({ ok: false, error: `重复调用 ${call.name} 已跳过：同样的参数本轮已执行 3 次，请改用其他方法或直接作答。` }) })
            continue
          }
          decisions.push({ call })
        }

        // Only the calls that survived the first pass reach the tool runtime. Read-only tools run
        // concurrently — a round that searches the KB, reads the résumé and queries memory is
        // three independent round-trips, and serialising them added their latency together.
        const runnable = decisions.filter((d) => !d.skip)
        const results = new Map<string, { out: Awaited<ReturnType<typeof tools.execute>> }>()
        const executeOne = async (call: (typeof gatewayResult.toolCalls)[number]) => {
          if (signal.aborted) throw new Error('run aborted')
          store.appendEvent({
            sessionId,
            runId,
            audience: 'debug',
            type: 'tool.started',
            data: { callId: call.id, name: call.name, args: call.args },
          })
          await hooks.preToolUse(call, { sessionId, runId, agent: def.id })
          const out = await tools.execute({ ...call, runId }, {
            profileId: store.profileId,
            sessionId,
            runId,
            agent: def.id,
            signal,
            state,
            services: this.deps,
          })
          await hooks.postToolUse(call, out, { sessionId, runId, agent: def.id })
          return out
        }
        const refsBeforeStep = new Set(retrievalRefs.map((r) => r.id)).size
        const parallel = runnable.filter((d) => tools.isParallelSafe(d.call.name))
        const serial = runnable.filter((d) => !tools.isParallelSafe(d.call.name))
        const parallelOut = await Promise.all(parallel.map(async (d) => ({ call: d.call, out: await executeOne(d.call) })))
        for (const r of parallelOut) results.set(r.call.id, { out: r.out })
        for (const d of serial) results.set(d.call.id, { out: await executeOne(d.call) })

        // Messages are appended in the model's original call order, regardless of completion
        // order: providers match tool results to calls by id, but a stable order keeps the
        // checkpoint and the transcript readable.
        for (const decision of decisions) {
          const { call, skip } = decision
          if (skip) {
            toolMessages.push({ role: 'tool', toolCallId: call.id, content: skip })
            continue
          }
          const { out } = results.get(call.id)!
          state.counters.toolCalls += 1
          store.appendEvent({
            sessionId,
            runId,
            audience: 'debug',
            type: 'tool.finished',
            data: { callId: call.id, name: call.name, ok: out.ok, summary: out.summary, refs: out.refs?.map((r) => r.id) ?? [] },
          })
          this.deps.ledger.recordToolCall({
            sessionId,
            runId,
            agent: def.id,
            callId: call.id,
            name: call.name,
            ok: out.ok,
            summary: out.summary,
            refs: out.refs,
          })
          if (out.refs?.length) retrievalRefs = [...retrievalRefs, ...out.refs]
          toolMessages.push({
            role: 'tool',
            content: trimToolPayload({ summary: out.summary, data: out.data ?? null, refs: out.refs?.map((r) => r.id) ?? [] }),
            toolCallId: call.id,
            toolName: call.name,
          })
        }
        // Progress = new citations or new tool results. The repeat guard only catches an
        // identical (name,args) pair; a model that keeps rephrasing the same search spins until
        // maxSteps and never answers. Three flat steps get one explicit nudge, then a second
        // flat step forces the run to answer with what it has.
        const refsAfterStep = new Set(retrievalRefs.map((r) => r.id)).size
        const gainedRefs = refsAfterStep > refsBeforeStep
        // "Ran a tool" is not progress: a search that returns an empty list is exactly the spin
        // this is meant to catch. Progress means new citations or a non-empty payload.
        const anyNewResult = decisions.some((d) => {
          const r = results.get(d.call.id)
          if (!r || !r.out.ok) return false
          const data = r.out.data
          return data != null && !(Array.isArray(data) && data.length === 0)
        })
        if (!gainedRefs && !anyNewResult) {
          stalledSteps += 1
          store.appendEvent({ sessionId, runId, audience: 'debug', type: 'decision', data: { by: 'policy', action: 'no_progress', steps: stalledSteps } })
          if (stalledSteps >= 2) {
            store.appendEvent({ sessionId, runId, audience: 'debug', type: 'error', data: { code: 'stalled', message: '连续两步没有新信息，强制作答', retryable: false } })
            break
          }
          toolMessages.push({ role: 'user', content: '你已连续没有获得新信息。不要再检索，直接基于现有资料给出最终结果。' })
        } else {
          stalledSteps = 0
        }
        store.saveCheckpoint(runId, store.lastEventSeq(sessionId), { state, messages: assembled.messages, toolMessages, step, text })
      }

      // If every step was spent on tool calls, the run ends with no answer at all and the
      // caller parses `{}` — the judge then looked like it "failed validation" and its score
      // was replaced by a neutral one. Ask once more with tools disabled so the model has to
      // produce the JSON it was asked for. Skipped when the budget already failed: the forced
      // final is a real provider call and must not escape budget or cancellation.
      if (!String(text ?? '').trim() && toolMessages.length && !signal.aborted && !runError) {
        try {
          const assembled = context.assemble(def, state, { ...input, toolMessages, retrievalRefs })
          const final = await gateway.stream(
            {
              agent: def.id,
              tier: def.tier,
              messages: [
                ...assembled.messages,
                { role: 'user', content: '步骤已用尽。不要再调用任何工具，直接给出最终 JSON。' },
              ],
              tools: [],
              json: !def.streamText,
              maxTokens: def.maxTokens,
              temperature: def.temperature,
              meta: { profileId: store.profileId, sessionId, runId, step: step + 1, streamText: false, reasoningEffort: 'auto' },
            },
            {},
            AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
          )
          text = String(final.text ?? '').trim()
          if (text) {
            const cost = costOf(final.model, final.usage)
            runTokens += final.usage.input + final.usage.output
            state.counters.tokens += final.usage.input + final.usage.output
            state.counters.costUsd += cost
            state.counters.steps += 1
            ledger.recordCall({
              sessionId,
              runId,
              agent: def.id,
              engine: final.engine,
              model: final.model,
              protocol: final.protocol ?? 'openai',
              promptVersion: def.promptVersion,
              startedAt: nowIso(),
              durationMs: 0,
              usage: final.usage,
              cost,
              manifest,
              request: { forcedFinal: true },
              response: text,
            })
            store.recordUsage({
              sessionId,
              runId,
              agent: def.id,
              engine: final.engine,
              model: final.model,
              inputTokens: final.usage.input,
              outputTokens: final.usage.output,
              cacheHit: final.usage.cacheHit,
              cacheMiss: final.usage.cacheMiss,
              cost,
            })
            this.deps.guardBudget?.(cost)
            store.appendEvent({ sessionId, runId, audience: 'debug', type: 'step.finished', data: { step: step + 1, agent: def.id, forcedFinal: true } })
          }
        } catch (err: any) {
          store.appendEvent({ sessionId, runId, audience: 'debug', type: 'error', data: { code: 'final_answer_failed', message: String(err?.message ?? err).slice(0, 300), retryable: true } })
        }
      }

      if (def.interactive) {
        interrupted = true
        const interrupt = store.createInterrupt({
          runId,
          sessionId,
          kind: 'await_answer',
          payload: { question: state.questions[state.index]?.stem ?? '' },
        })
        store.appendEvent({
          sessionId,
          runId,
          audience: 'candidate',
          type: 'interrupt.requested',
          data: { interruptId: interrupt.id, kind: 'await_answer', payload: { question: state.questions[state.index]?.stem ?? '' } },
        })
      }
      store.finishRun(runId, { status: 'finished', steps: step, output: { text } })
    } catch (err: any) {
      const aborted = signal.aborted
      // The Profile may have been closed under us (delete/restore cancels every run): a
      // write into the dead store must not mask the original error or leak the active entry.
      try {
        store.appendEvent({
          sessionId,
          runId,
          audience: 'debug',
          type: 'error',
          data: { code: aborted ? 'aborted' : 'agent_error', message: String(err?.message ?? err).slice(0, 500), retryable: false },
        })
        store.finishRun(runId, { status: aborted ? 'interrupted' : 'failed', error: String(err?.message ?? err), steps: step })
      } catch {
        /* store closed */
      }
      this.active.delete(runId)
      throw err
    }
    store.appendEvent({ sessionId, runId, audience: 'debug', type: 'run.finished', data: { runId } })
    this.active.delete(runId)
    let parsed: unknown
    try {
      parsed = parseModelJson(text)
    } catch {
      parsed = undefined
    }
    // An empty answer with no parseable JSON is not a judgment, whatever the reason: say so.
    if (!runError && !text.trim() && !interrupted) runError = 'run produced empty output'
    return { runId, text, json: parsed, manifest, callIds, interrupted, degraded: Boolean(degradedReason), degradedReason, error: runError }
  }

  /**
   * Resolve a pending interrupt on a run.
   *
   * This used to return silently, so `POST /runs/:id/resume` answered `{ok:true}` while
   * doing nothing — a fake endpoint. Now it either resolves the interrupt for real or
   * throws, and the caller maps that to an honest error.
   *
   * A run is never replayed from its checkpoint: re-executing a step would repeat the LLM
   * call and every tool side effect. Recovery after a crash happens at the session level,
   * where the next turn is driven by the session graph.
   */
  async resume(runId: string, resolution: unknown): Promise<{ resolved: string; sessionId: string }> {
    const run = this.deps.store.getRun(runId)
    if (!run) throw Object.assign(new Error('run not found'), { status: 404, code: 'not_found' })
    const pending = this.deps.store.pendingInterrupts(run.session_id) as any[]
    const target = pending.find((i) => i.run_id === runId) ?? pending[0]
    if (!target) {
      throw Object.assign(
        new Error('run has no pending interrupt; continue the session through /sessions/:id/answers'),
        { status: 409, code: 'no_pending_interrupt' },
      )
    }
    this.deps.store.resolveInterrupt(target.id, resolution)
    this.deps.store.appendEvent({
      sessionId: run.session_id,
      runId,
      audience: 'debug',
      type: 'interrupt.resolved',
      data: { interruptId: target.id, kind: target.kind },
    })
    return { resolved: target.id, sessionId: run.session_id }
  }

  /** Run ids currently executing, for graceful shutdown and health reporting. */
  activeRuns(): string[] {
    return [...this.active.keys()]
  }

  /** Session ids with a live run. Used to avoid reconciling a session that is still working. */
  activeRunSessions(): string[] {
    return [...this.active.values()].map((v) => v.sessionId).filter(Boolean) as string[]
  }

  /**
   * Abort every in-flight run belonging to a session.
   *
   * Used when the caller has already given up (an answer timed out): without it the run kept
   * generating, burning tokens and writing rows for a request nobody was waiting for.
   */
  cancelSession(sessionId: string): number {
    let cancelled = 0
    for (const [runId, run] of this.active) {
      if (run.sessionId !== sessionId) continue
      run.controller.abort()
      this.active.delete(runId)
      cancelled += 1
    }
    return cancelled
  }

  /** Wait for in-flight runs to settle, up to `timeoutMs`. Returns how many were still running. */
  async drain(timeoutMs: number): Promise<number> {
    const running = [...this.active.values()].map((v) => v.done.catch(() => undefined))
    if (!running.length) return 0
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, timeoutMs))
    })
    const result = await Promise.race([Promise.all(running).then(() => 'done' as const), timeout])
    if (timer) clearTimeout(timer)
    return result === 'done' ? 0 : this.active.size
  }

  /** Abort every in-flight run (used on shutdown so nothing half-writes). */
  cancelAll(reason = 'host shutting down') {
    for (const [runId, entry] of this.active) {
      entry.controller.abort()
      this.deps.store.appendEvent({
        sessionId: '',
        runId,
        audience: 'debug',
        type: 'run.cancelled',
        data: { reason },
      })
    }
  }

  cancel(runId: string) {
    this.active.get(runId)?.controller.abort()
  }

  async snapshot(runId: string) {
    return {
      run: this.deps.store.getRun(runId),
      checkpoint: this.deps.store.getCheckpoint(runId),
      pending: this.deps.store.pendingInterrupts(),
    }
  }

  async *events(runId: string, fromSeq = 0, audience: ('candidate' | 'debug')[] = ['candidate', 'debug']): AsyncIterable<AgentEvent> {
    let cursor = fromSeq
    for (let i = 0; i < 1200; i += 1) {
      const run = this.deps.store.getRun(runId)
      if (!run) return
      const events = this.deps.store.eventsSince(run.session_id, cursor, audience).filter((e) => e.runId === runId)
      for (const e of events) {
        cursor = e.seq
        yield e
      }
      if (run.status !== 'running' && !events.length) return
      await sleep(120)
    }
  }
}
