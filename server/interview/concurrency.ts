/**
 * Where this system runs things in parallel, declared once.
 *
 * Concurrency used to be an accident of how each call site happened to be written: a `runPool`
 * here, a `Promise.all` there, a panel that started N runs in a loop. Naming the three sites and
 * their limits makes the total fan-out answerable without grepping for `Promise.all`.
 */
import { envNum } from '../config'

export const CONCURRENCY = {
  /** Independent question generations; a provider stalls when all nine fire at once. */
  questionPool: () => Math.max(1, envNum('IFG_PREPARE_CONCURRENCY', 3)),
  /** Judge panel samples per question; each sample is an independent provider call. */
  judgePanel: (configured: number | undefined, fallback: number) =>
    Math.max(1, Math.min(3, Number.isFinite(configured) && (configured as number) > 0 ? (configured as number) : fallback)),
  /** Per-answer work that has no dependency between the two: analysis and judgement. */
  answer: ['analysis', 'judge'] as const,
} as const
