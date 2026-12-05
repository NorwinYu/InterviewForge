/**
 * A2A transport, in-process.
 *
 * The Director delegating to a sub-agent is an A2A call: same method name, same message parts,
 * same task lifecycle. It runs against `handleA2A` directly rather than over HTTP because both
 * live in the same process — the protocol is the contract, the socket is an implementation detail
 * of the public surface.
 *
 * A network transport can be dropped in later without touching callers: `send()` is the only
 * thing they use.
 */
import { handleA2A } from './a2a-handler'
import type { A2ADeps, DelegatableAgent } from './a2a-handler'
import { shortId } from './config'

export interface A2AClient {
  send(input: { agent: DelegatableAgent; task: Record<string, unknown>; sessionId: string; contextId?: string }): Promise<{ ok: boolean; summary: string; data?: unknown; taskId?: string }>
}

export function inProcessA2A(deps: A2ADeps): A2AClient {
  return {
    async send({ agent, task, sessionId, contextId }) {
      const taskIdHint = `ctx_${sessionId}_${agent}`
      const response = (await handleA2A(deps, {
        jsonrpc: '2.0',
        id: shortId('rpc'),
        method: 'message/send',
        params: {
          contextId: contextId ?? taskIdHint,
          message: { role: 'user', parts: [{ kind: 'text', text: JSON.stringify(task) }] },
          metadata: { agent, sessionId },
        },
      })) as any
      if (response.error) return { ok: false, summary: `A2A 错误：${response.error.message}` }
      const result = response.result
      const state = result?.status?.state
      const text = result?.artifacts?.[0]?.parts?.[0]?.text ?? ''
      if (state !== 'completed') {
        return {
          ok: false,
          summary: `委派给 ${agent} 未完成（${state ?? 'unknown'}）：${result?.status?.message?.parts?.[0]?.text ?? ''}`,
          taskId: result?.id,
        }
      }
      let parsed: any = null
      try {
        parsed = JSON.parse(text)
      } catch {
        /* the artifact is not always JSON (prose answers are wrapped, but be tolerant) */
      }
      return {
        ok: true,
        summary: `委派给 ${agent} 完成`,
        data: parsed?.json ?? parsed ?? text,
        taskId: result?.id,
      }
    },
  }
}
