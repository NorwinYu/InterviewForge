/**
 * A2A RPC, transport-free.
 *
 * The HTTP route and the in-process transport both call `handleA2A`. That is the point: a
 * Director delegating to a sub-agent and an external ATS calling in use the same method names,
 * the same message shape and the same task lifecycle. Only the transport differs, so a bug in
 * delegation shows up in the same code path the public surface exercises.
 */
import type { ProfileStore } from './store/profile-store'
import type { InterviewEngine } from './interview/engine'
import type { AgentKernel } from './kernel/kernel'
import { A2AStore, isKnownMethod, jsonRpcError, jsonRpcOk, reportArtifact, taskDto, textOf } from './a2a'
import type { A2AMessage } from './a2a'

export interface A2ADeps {
  store: ProfileStore
  engine: InterviewEngine
  kernel: AgentKernel
}

export interface A2ARequest {
  jsonrpc?: string
  id?: unknown
  method?: string
  params?: Record<string, any>
}

/** Agents that may be reached through A2A delegation, and nothing else. */
export const DELEGATABLE_AGENTS = ['planner', 'question-smith', 'interviewer', 'coach'] as const
export type DelegatableAgent = (typeof DELEGATABLE_AGENTS)[number]

export function isDelegatable(value: unknown): value is DelegatableAgent {
  return typeof value === 'string' && (DELEGATABLE_AGENTS as readonly string[]).includes(value)
}

export async function handleA2A(deps: A2ADeps, req: A2ARequest): Promise<Record<string, unknown>> {
  const id = req?.id ?? null
  if (req?.jsonrpc !== '2.0') return jsonRpcError(id, -32600, 'jsonrpc must be "2.0"')
  if (!isKnownMethod(req.method)) return jsonRpcError(id, -32601, `Unknown method: ${String(req.method)}`)

  const tasks = new A2AStore(deps.store)

  if (req.method === 'tasks/get') {
    const task = tasks.get(String(req.params?.id ?? ''))
    if (!task) return jsonRpcError(id, -32001, 'Task not found')
    return jsonRpcOk(id, taskDto(task))
  }

  if (req.method === 'tasks/cancel') {
    const task = tasks.get(String(req.params?.id ?? ''))
    if (!task) return jsonRpcError(id, -32001, 'Task not found')
    if (task.state === 'completed' || task.state === 'failed') return jsonRpcError(id, -32002, `Task is already ${task.state}`)
    if (task.session_id) {
      try {
        deps.kernel.cancelSession(task.session_id)
      } catch {
        /* nothing in flight is not an error for the caller */
      }
    }
    return jsonRpcOk(id, taskDto(tasks.update(task.id, { state: 'canceled' })!))
  }

  /* message/send */
  const message = req.params?.message as A2AMessage | undefined
  const text = textOf(message)
  if (!text) return jsonRpcError(id, -32602, 'message must contain a text part')

  const metadata = (req.params?.metadata ?? {}) as Record<string, any>
  const contextId = String(req.params?.contextId ?? metadata.contextId ?? `ctx_${Date.now()}`)

  // Delegation: the caller names an agent and hands it a JSON task. The sub-run completes inside
  // the call, so the task comes back completed with the agent's output as the artifact.
  if (metadata.agent !== undefined) {
    if (!isDelegatable(metadata.agent)) return jsonRpcError(id, -32602, `agent must be one of ${DELEGATABLE_AGENTS.join(', ')}`)
    const sessionId = String(metadata.sessionId ?? '')
    const session = sessionId ? deps.store.getSession(sessionId) : null
    if (!session) return jsonRpcError(id, -32602, 'delegation needs an existing sessionId')
    const task = tasks.create(contextId, text)
    tasks.update(task.id, { state: 'working', session_id: sessionId })
    try {
      const state = JSON.parse(session.state)
      const handle = await deps.kernel.start({
        agent: metadata.agent as any,
        sessionId,
        state,
        input: { task: JSON.parse(text), taskLabel: `委派 · ${metadata.agent}` },
      })
      const result = await handle.done
      const done = tasks.update(task.id, {
        state: 'completed',
        output: JSON.stringify({ json: result.json ?? null, text: String(result.text ?? '').slice(0, 2000) }),
      })!
      return jsonRpcOk(id, taskDto(done))
    } catch (err: any) {
      const failed = tasks.update(task.id, { state: 'failed', error: String(err?.message ?? err).slice(0, 300) })!
      return jsonRpcOk(id, taskDto(failed))
    }
  }

  // Interview: the first message starts a session, later ones are answers.
  const previous = tasks.latestForContext(contextId)
  if (previous && previous.state === 'input-required' && previous.session_id) {
    try {
      const result = await deps.engine.answer(previous.session_id, { text })
      const session = deps.store.getSession(previous.session_id)
      const state = session ? (JSON.parse(session.state) as any) : null
      if (result.done || state?.phase === 'ended') {
        const report = state?.report ?? (session?.report ? JSON.parse(session.report) : null)
        return jsonRpcOk(id, taskDto(tasks.update(previous.id, { state: 'completed', output: reportArtifact(report) })!))
      }
      const question = state?.questions?.[state.index]
      return jsonRpcOk(
        id,
        taskDto(tasks.update(previous.id, { state: 'input-required', output: JSON.stringify({ question: question?.stem ?? null, index: state?.index ?? 0 }) })!),
      )
    } catch (err: any) {
      return jsonRpcOk(id, taskDto(tasks.update(previous.id, { state: 'failed', error: String(err?.message ?? err).slice(0, 300) })!))
    }
  }

  const task = tasks.create(contextId, text)
  tasks.update(task.id, { state: 'working' })
  try {
    // A2A callers do not pick our internals; they ask for an interview and the host chooses the
    // configuration. Anything more would be a private API with extra steps.
    const started = await deps.engine.start({
      config: { type: 'mixed', mode: 'practice', durationMin: 30, counts: { fundamentals: 2, project: 1, coding: 0 } } as any,
      title: `A2A · ${text.slice(0, 40)}`,
    })
    const session = deps.store.getSession(started.sessionId)
    const state = session ? (JSON.parse(session.state) as any) : null
    const question = state?.questions?.[state.index]
    return jsonRpcOk(
      id,
      taskDto(
        tasks.update(task.id, {
          state: 'input-required',
          session_id: started.sessionId,
          output: JSON.stringify({ question: question?.stem ?? null, index: state?.index ?? 0 }),
        })!,
      ),
    )
  } catch (err: any) {
    return jsonRpcOk(id, taskDto(tasks.update(task.id, { state: 'failed', error: String(err?.message ?? err).slice(0, 300) })!))
  }
}
