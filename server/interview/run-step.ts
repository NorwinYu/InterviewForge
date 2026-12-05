import type { AgentDef, AgentId, ContextManifestItem, SessionState } from '../kernel/types'
import type { AgentKernel } from '../kernel/kernel'
import type { ProfileStore } from '../store/profile-store'

/**
 * One agent step, with the failure policy in one place.
 *
 * Every call site used to open-code the same three things — start the run, race it against a
 * deadline, and decide what a failure means — and each one decided slightly differently. The
 * result was seven `catch` blocks with seven behaviours: some cancelled the run, some left it
 * generating; some recorded an event, some swallowed it; "timed out" and "the provider died"
 * were both just `Error`.
 *
 * A step now returns a typed outcome, always cancels on timeout, and records exactly one event
 * when it fails. Callers choose what to do with the outcome (degrade, pause, retry) but no longer
 * choose how to detect it.
 */

export type StepFailure = 'timeout' | 'aborted' | 'budget' | 'provider' | 'error'

export interface StepSpec {
  agent: AgentId
  task: Record<string, unknown>
  taskLabel?: string
  answer?: string
  defOverride?: Partial<AgentDef>
  /** Hard deadline for the whole run. A timed-out run is cancelled, not left generating. */
  timeoutMs: number
  /** Event `data.code` recorded on failure; defaults to `<agent>_failed`. */
  code?: string
  retryable?: boolean
}

export type StepOutcome =
  | { ok: true; json?: unknown; text: string; manifest: ContextManifestItem[]; callIds: string[]; durationMs: number; runId: string }
  | { ok: false; reason: StepFailure; message: string; durationMs: number; runId?: string }

export interface StepDeps {
  kernel: AgentKernel
  store: ProfileStore
}

/** Classify a thrown error without string-matching at every call site. */
export function classifyFailure(err: unknown): StepFailure {
  const message = String((err as any)?.message ?? err ?? '').toLowerCase()
  if (/abort|cancel/.test(message)) return 'aborted'
  if (/budget|token/.test(message)) return 'budget'
  if (/timeout|timed out|deadline|exceeded/.test(message)) return 'timeout'
  if (/provider|upstream|econn|socket|http \d/.test(message)) return 'provider'
  return 'error'
}

export async function runSteps(
  deps: StepDeps,
  sessionId: string,
  state: SessionState,
  specs: StepSpec[],
): Promise<StepOutcome[]> {
  return Promise.all(specs.map((spec) => runStep(deps, sessionId, state, spec)))
}

export async function runStep(deps: StepDeps, sessionId: string, state: SessionState, spec: StepSpec): Promise<StepOutcome> {
  const started = Date.now()
  let run: { runId: string; done: Promise<any> } | null = null
  let timer: NodeJS.Timeout | undefined
  try {
    run = await deps.kernel.start({
      agent: spec.agent,
      sessionId,
      state,
      input: { task: spec.task, taskLabel: spec.taskLabel, answer: spec.answer },
      defOverride: spec.defOverride,
    })
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${spec.agent} timed out after ${spec.timeoutMs}ms`)), spec.timeoutMs)
      timer.unref?.()
    })
    const result = await Promise.race([run.done, timeout])
    return {
      ok: true,
      json: result.json,
      text: String(result.text ?? ''),
      manifest: result.manifest ?? [],
      callIds: result.callIds ?? [],
      durationMs: Date.now() - started,
      runId: run.runId,
    }
  } catch (err: any) {
    const reason = classifyFailure(err)
    const message = String(err?.message ?? err).slice(0, 300)
    // A deadline is not a reason to keep spending: the run would otherwise keep generating for
    // a caller that has already moved on.
    if (run) deps.kernel.cancel(run.runId)
    deps.store.appendEvent({
      sessionId,
      audience: 'debug',
      type: 'error',
      data: { code: spec.code ?? `${spec.agent}_failed`, agent: spec.agent, reason, message, retryable: spec.retryable ?? true },
    })
    return { ok: false, reason, message, durationMs: Date.now() - started, runId: run?.runId }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
