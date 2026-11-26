import type { ToolCall, ToolResult } from './types'

export interface HookContext {
  sessionId: string
  runId: string
  agent: string
}

type PreToolHook = (call: ToolCall, ctx: HookContext) => Promise<void> | void
type PostToolHook = (call: ToolCall, result: ToolResult, ctx: HookContext) => Promise<void> | void

/** Lifecycle extension points. Hooks must never change the observable result except by throwing. */
export class HookBus {
  private pre: PreToolHook[] = []
  private post: PostToolHook[] = []

  constructor() {
    this.pre.push((call) => {
      if (call.name === 'kb.search' && String(call.args?.query ?? '').length > 4000) {
        throw new Error('tool argument too large')
      }
    })
    this.post.push((_call, result) => {
      if (result.summary.length > 2000) result.summary = `${result.summary.slice(0, 2000)}…`
    })
  }

  onPreToolUse(fn: PreToolHook) {
    this.pre.push(fn)
  }

  onPostToolUse(fn: PostToolHook) {
    this.post.push(fn)
  }

  async preToolUse(call: ToolCall, ctx: HookContext) {
    for (const fn of this.pre) await fn(call, ctx)
  }

  async postToolUse(call: ToolCall, result: ToolResult, ctx: HookContext) {
    for (const fn of this.post) await fn(call, result, ctx)
  }
}
