/**
 * A2A over HTTP: the card for discovery, JSON-RPC for the task lifecycle.
 *
 * One task is one interview. The first `message/send` starts a session and answers with
 * `input-required` plus the first question; every later message on the same contextId is treated
 * as the candidate's answer, until the session ends and the task completes with the report.
 */
import type { Context } from 'hono'
import type { Runtime } from '../runtime'
import { profileOf, readJson } from '../http'
import {
  A2AStore,
  agentCard,
  isKnownMethod,
  jsonRpcError,
  jsonRpcOk,
  reportArtifact,
  taskDto,
  textOf,
} from '../a2a'
import type { A2AMessage } from '../a2a'
import { z } from 'zod'

const a2aRequestSchema = z.object({
  jsonrpc: z.string().optional(),
  id: z.unknown().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
})

export function registerA2A(app: any, rt: Runtime) {
  // Discovery. Public by design: an agent card says what this host can do, not who may call it —
  // the RPC below still requires a profile token.
  app.get('/.well-known/agent-card.json', (c: Context) => {
    const url = new URL(c.req.url)
    return c.json(agentCard(`${url.protocol}//${url.host}`, '0.6.0'))
  })

  app.post('/a2a', async (c: Context) => {
    const body = await readJson<{ jsonrpc?: string; id?: unknown; method?: string; params?: any }>(c, a2aRequestSchema)
    if (body?.jsonrpc !== '2.0') return c.json(jsonRpcError(body?.id ?? null, -32600, 'jsonrpc must be "2.0"'))
    if (!isKnownMethod(body.method)) return c.json(jsonRpcError(body.id ?? null, -32601, `Unknown method: ${String(body.method)}`))

    const p = profileOf(c)
    const tasks = new A2AStore(p.store)

    if (body.method === 'tasks/get') {
      const task = tasks.get(String(body.params?.id ?? ''))
      if (!task) return c.json(jsonRpcError(body.id ?? null, -32001, 'Task not found'))
      return c.json(jsonRpcOk(body.id ?? null, taskDto(task)))
    }

    if (body.method === 'tasks/cancel') {
      const task = tasks.get(String(body.params?.id ?? ''))
      if (!task) return c.json(jsonRpcError(body.id ?? null, -32001, 'Task not found'))
      if (task.state === 'completed' || task.state === 'failed') {
        return c.json(jsonRpcError(body.id ?? null, -32002, `Task is already ${task.state}`))
      }
      if (task.session_id) {
        // Stop whatever is running for that session; a finished session has nothing to stop.
        try {
          p.kernel.cancelSession(task.session_id)
        } catch {
          /* nothing in flight is not an error for the caller */
        }
      }
      return c.json(jsonRpcOk(body.id ?? null, taskDto(tasks.update(task.id, { state: 'canceled' })!)))
    }

    /* message/send */
    const message = body.params?.message as A2AMessage | undefined
    const text = textOf(message)
    if (!text) return c.json(jsonRpcError(body.id ?? null, -32602, 'message must contain a text part'))
    const contextId = String(body.params?.contextId ?? body.params?.message?.contextId ?? `ctx_${Date.now()}`)

    const previous = tasks.latestForContext(contextId)
    // Continue an interview that is waiting for the candidate, otherwise start a new task.
    if (previous && previous.state === 'input-required' && previous.session_id) {
      try {
        const result = await p.engine.answer(previous.session_id, { text })
        const session = p.store.getSession(previous.session_id)
        const state = session ? (JSON.parse(session.state) as any) : null
        if (result.done || state?.phase === 'ended') {
          const report = state?.report ?? (session?.report ? JSON.parse(session.report) : null)
          const done = tasks.update(previous.id, { state: 'completed', output: reportArtifact(report) })!
          return c.json(jsonRpcOk(body.id ?? null, taskDto(done)))
        }
        const question = state?.questions?.[state.index]
        const next = tasks.update(previous.id, {
          state: 'input-required',
          output: JSON.stringify({ question: question?.stem ?? null, index: state?.index ?? 0 }),
        })!
        return c.json(jsonRpcOk(body.id ?? null, taskDto(next)))
      } catch (err: any) {
        const failed = tasks.update(previous.id, { state: 'failed', error: String(err?.message ?? err).slice(0, 300) })!
        return c.json(jsonRpcOk(body.id ?? null, taskDto(failed)))
      }
    }

    const task = tasks.create(contextId, text)
    tasks.update(task.id, { state: 'working' })
    try {
      // A2A callers do not get to pick our internals; they ask for an interview and the host
      // chooses the configuration. Anything more would be a private API with extra steps.
      const started = await p.engine.start({
        config: { type: 'mixed', mode: 'practice', durationMin: 30, counts: { fundamentals: 2, project: 1, coding: 0 } } as any,
        title: `A2A · ${text.slice(0, 40)}`,
      })
      const session = p.store.getSession(started.sessionId)
      const state = session ? (JSON.parse(session.state) as any) : null
      const question = state?.questions?.[state.index]
      const next = tasks.update(task.id, {
        state: 'input-required',
        session_id: started.sessionId,
        output: JSON.stringify({ question: question?.stem ?? null, index: state?.index ?? 0 }),
      })!
      return c.json(jsonRpcOk(body.id ?? null, taskDto(next)))
    } catch (err: any) {
      const failed = tasks.update(task.id, { state: 'failed', error: String(err?.message ?? err).slice(0, 300) })!
      return c.json(jsonRpcOk(body.id ?? null, taskDto(failed)))
    }
  })
}
