import type { Phase, SessionState } from '../kernel/types'
import { nowIso } from '../config'

/** Deterministic session graph. Edges are the only legal transitions; the agent has no vote. */
export const SESSION_GRAPH: Record<Phase, Phase[]> = {
  setup: ['planning'],
  planning: ['round', 'failed'],
  warmup: ['round'],
  round: ['round', 'paused', 'wrapup', 'judging', 'failed'],
  // A paused session can be finished: the user may hit 结束 while paused, and refusing it
  // (paused had no edge to judging) made /end throw.
  paused: ['round', 'judging', 'ended'],
  wrapup: ['judging'],
  judging: ['coaching', 'failed'],
  coaching: ['consolidating'],
  consolidating: ['ended'],
  ended: [],
  failed: [],
}

export function transition(state: SessionState, next: Phase): SessionState {
  const allowed = SESSION_GRAPH[state.phase] ?? []
  if (!allowed.includes(next)) throw new Error(`illegal session transition ${state.phase} → ${next}`)
  state.phase = next
  state.updatedAt = nowIso()
  return state
}
