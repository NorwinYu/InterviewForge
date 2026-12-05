/**
 * Declarative phase execution.
 *
 * The engine's multi-step phases were written as nested `try`/`catch` blocks, which meant the
 * question "what happens when step 3 fails?" could only be answered by reading the indentation.
 * A phase is now a list of named steps, each with the policy that applies when it fails:
 *
 *   abort      — the phase cannot continue; the error propagates
 *   degrade    — record it and continue (the phase still produces something useful)
 *   background — record it and continue; it was best-effort to begin with
 *
 * The runner does not hide anything: steps still run in the order given, and a step that throws
 * with `policy: 'abort'` still throws. What changes is that the policy is declared next to the
 * step instead of being implied by nesting depth.
 */

export type StepPolicy = 'abort' | 'degrade' | 'background'

export interface PhaseStep<T = unknown> {
  name: string
  run: () => Promise<T> | T
  policy?: StepPolicy
  /** Skip the step when this returns false. A skipped step is recorded, not silently dropped. */
  when?: () => boolean
}

export interface PhaseResult<T = unknown> {
  /** Steps that completed, in order. */
  completed: string[]
  /** Steps whose `when` said no. */
  skipped: string[]
  /** Steps that failed, with the message and the policy that was applied. */
  failed: { name: string; message: string; policy: StepPolicy }[]
  /** Values from steps that produced one, keyed by step name. */
  values: Record<string, T>
}

export class PhaseAborted extends Error {
  constructor(
    readonly step: string,
    readonly cause: unknown,
    readonly phase: PhaseResult,
  ) {
    super(`${step}: ${String((cause as any)?.message ?? cause)}`)
    this.name = 'PhaseAborted'
  }
}

/**
 * Run steps in order, applying each step's failure policy.
 *
 * A failing step never stops the phase unless its policy is `abort`. Every failure is returned
 * rather than swallowed, so the caller can record one event per failure without re-deriving what
 * happened.
 */
export async function runPhase<T = unknown>(name: string, steps: PhaseStep<T>[]): Promise<PhaseResult<T>> {
  const result: PhaseResult<T> = { completed: [], skipped: [], failed: [], values: {} }
  for (const step of steps) {
    if (step.when && !step.when()) {
      result.skipped.push(step.name)
      continue
    }
    const policy = step.policy ?? 'abort'
    try {
      const value = await step.run()
      result.values[step.name] = value as T
      result.completed.push(step.name)
    } catch (err) {
      const message = String((err as any)?.message ?? err).slice(0, 300)
      result.failed.push({ name: step.name, message, policy })
      if (policy === 'abort') throw new PhaseAborted(`${name}.${step.name}`, err, result)
    }
  }
  return result
}
