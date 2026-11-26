import type { ProfileStore } from '../store/profile-store'
import type { SystemStore } from '../store/system-store'

export interface BudgetState {
  /** Effective monthly/period cap in USD (Profile override, else system default). */
  limit: number
  /** Cost recorded in the usage table so far. */
  spent: number
  remaining: number
  usedPct: number
  exceeded: boolean
  source: 'profile' | 'system'
}

/** Resolve the effective budget for a Profile (Profile setting wins over the system default). */
export function budgetState(store: ProfileStore, system: SystemStore): BudgetState {
  const own = (store.db.prepare("SELECT value FROM settings WHERE key = 'budget.usd'").get() as any)?.value
  const systemDefault = Number(system.settings().costBudgetUsd ?? 5)
  const limit = Math.max(0.01, Number(own ?? systemDefault))
  const spent = Number((store.db.prepare('SELECT COALESCE(SUM(cost),0) AS c FROM usage').get() as any)?.c ?? 0)
  const remaining = Math.max(0, limit - spent)
  return {
    limit,
    spent,
    remaining,
    usedPct: Math.min(100, Math.round((spent / limit) * 100)),
    exceeded: spent >= limit,
    source: own == null ? 'system' : 'profile',
  }
}

/** Guard used before starting/continuing work that will spend money. */
export function assertBudget(store: ProfileStore, system: SystemStore) {
  const b = budgetState(store, system)
  if (b.exceeded) {
    throw Object.assign(new Error(`已用尽预算：$${b.spent.toFixed(2)} / $${b.limit.toFixed(2)}。请在「设置 → 用量」中调整预算后再开始。`), {
      status: 402,
      code: 'budget_exceeded',
    })
  }
}
