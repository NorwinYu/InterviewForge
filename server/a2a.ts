/**
 * A2A (Agent2Agent) surface.
 *
 * MCP lets a model call this host as a tool; A2A lets another *agent* discover it and hand it a
 * task. The difference matters for reuse: an ATS that speaks A2A needs a card to discover skills
 * and a task lifecycle it can poll, not a bespoke HTTP API.
 *
 * The task is the interview session. `message/send` starts one or submits an answer; the task
 * state says whether the candidate still owes an answer (`input-required`), the run failed, or
 * the report is ready (`completed`, with the report as an artifact).
 *
 * Scope is deliberately small: JSON-RPC over HTTP, no streaming and no push notifications. Both
 * are declared `false` in the card so a client does not try to use them.
 */
import { nowIso, shortId } from './config'
import { json } from './db'
import type { ProfileStore } from './store/profile-store'

export const A2A_PROTOCOL_VERSION = '0.2.5'

export interface AgentCard {
  name: string
  description: string
  url: string
  version: string
  protocolVersion: string
  capabilities: { streaming: boolean; pushNotifications: boolean }
  defaultInputModes: string[]
  defaultOutputModes: string[]
  skills: { id: string; name: string; description: string; tags: string[] }[]
}

export function agentCard(baseUrl: string, version = '0.6.0'): AgentCard {
  return {
    name: 'InterviewForge',
    description: '本地优先、可溯源的 AI 面试官：出题、追问、评分、生成报告，全过程留痕。',
    url: `${baseUrl.replace(/\/$/, '')}/a2a`,
    version,
    protocolVersion: A2A_PROTOCOL_VERSION,
    // The report is ready when the task completes; a client that wants partial updates polls.
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: 'run-interview',
        name: '开始一场面试',
        description: '按题型、时长与难度开始一场面试，返回第一道题。后续消息视为候选人作答。',
        tags: ['interview', 'hiring'],
      },
      {
        id: 'get-report',
        name: '取回报告',
        description: '面试结束后，任务产物里包含评分报告（总分、逐题得分、改进项）。',
        tags: ['report', 'evaluation'],
      },
    ],
  }
}

/** Cards for the agents a Director may delegate to; the index is what an external caller reads. */
export const DELEGATABLE_CARDS: { id: string; name: string; description: string; tags: string[] }[] = [
  { id: 'planner', name: 'Planner', description: '把面试目标拆成题目计划（题型、考点、难度）。', tags: ['plan'] },
  { id: 'question-smith', name: 'Question Smith', description: '按计划条目生成一道可评分的题。', tags: ['question'] },
  { id: 'interviewer', name: 'Interviewer', description: '生成提问、追问与分级提示。', tags: ['dialogue'] },
  { id: 'coach', name: 'Coach', description: '根据逐题评分生成总评与改进项。', tags: ['report'] },
]

export function agentCardFor(id: string, baseUrl: string, version = '0.6.0'): AgentCard | null {
  const entry = DELEGATABLE_CARDS.find((a) => a.id === id)
  if (!entry) return null
  return {
    name: `InterviewForge · ${entry.name}`,
    description: entry.description,
    url: `${baseUrl.replace(/\/$/, '')}/a2a`,
    version,
    protocolVersion: A2A_PROTOCOL_VERSION,
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['application/json'],
    skills: [{ id: entry.id, name: entry.name, description: entry.description, tags: entry.tags }],
  }
}

export function listAgentCards(baseUrl: string) {
  return DELEGATABLE_CARDS.map((a) => agentCardFor(a.id, baseUrl)!)
}

export type A2ATaskState = 'submitted' | 'working' | 'input-required' | 'completed' | 'failed' | 'canceled'

export interface A2ATaskRow {
  id: string
  context_id: string
  session_id: string | null
  state: A2ATaskState
  input: string | null
  output: string | null
  error: string | null
  created_at: string
  updated_at: string
}

export interface A2AMessage {
  role: 'user' | 'agent'
  parts: { kind: 'text'; text: string }[]
  messageId?: string
}

export function textOf(message: A2AMessage | undefined): string {
  return (message?.parts ?? []).filter((p) => p.kind === 'text').map((p) => p.text).join('\n').trim()
}

export function taskDto(row: A2ATaskRow) {
  return {
    id: row.id,
    contextId: row.context_id,
    status: {
      state: row.state,
      timestamp: row.updated_at,
      ...(row.error ? { message: { role: 'agent', parts: [{ kind: 'text', text: row.error }] } } : {}),
    },
    ...(row.output ? { artifacts: [{ artifactId: `${row.id}-out`, name: 'interview', parts: [{ kind: 'text', text: row.output }] }] } : {}),
  }
}

export class A2AStore {
  constructor(private store: ProfileStore) {}

  create(contextId: string, input: string): A2ATaskRow {
    const at = nowIso()
    const row: A2ATaskRow = {
      id: shortId('task'),
      context_id: contextId,
      session_id: null,
      state: 'submitted',
      input,
      output: null,
      error: null,
      created_at: at,
      updated_at: at,
    }
    this.store.db
      .prepare('INSERT INTO a2a_tasks(id,context_id,session_id,state,input,output,error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(row.id, row.context_id, null, row.state, row.input, null, null, row.created_at, row.updated_at)
    return row
  }

  get(id: string): A2ATaskRow | null {
    return (this.store.db.prepare('SELECT * FROM a2a_tasks WHERE id = ?').get(id) as A2ATaskRow | undefined) ?? null
  }

  latestForContext(contextId: string): A2ATaskRow | null {
    return (
      (this.store.db
        .prepare('SELECT * FROM a2a_tasks WHERE context_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(contextId) as A2ATaskRow | undefined) ?? null
    )
  }

  update(id: string, patch: Partial<Pick<A2ATaskRow, 'state' | 'session_id' | 'output' | 'error'>>): A2ATaskRow | null {
    const current = this.get(id)
    if (!current) return null
    const next = { ...current, ...patch, updated_at: nowIso() }
    this.store.db
      .prepare('UPDATE a2a_tasks SET state = ?, session_id = ?, output = ?, error = ?, updated_at = ? WHERE id = ?')
      .run(next.state, next.session_id, next.output, next.error, next.updated_at, id)
    return next
  }
}

/** The report as a task artifact: enough for a caller to act on, without the whole transcript. */
export function reportArtifact(report: unknown): string {
  const r = report as any
  if (!r) return ''
  return JSON.stringify(
    {
      score: r.score,
      verdict: r.verdict,
      summary: r.summary,
      cases: (r.cases ?? []).map((c: any) => ({ questionId: c.questionId, topic: c.topic, score: c.score })),
      improvements: r.improvements ?? [],
    },
    null,
    2,
  )
}

export function jsonRpcOk(id: unknown, result: unknown) {
  return { jsonrpc: '2.0' as const, id, result }
}

export function jsonRpcError(id: unknown, code: number, message: string, data?: unknown) {
  return { jsonrpc: '2.0' as const, id, error: { code, message, ...(data ? { data } : {}) } }
}

export const A2A_METHODS = ['message/send', 'tasks/get', 'tasks/cancel'] as const

export function isKnownMethod(method: unknown): method is (typeof A2A_METHODS)[number] {
  return typeof method === 'string' && (A2A_METHODS as readonly string[]).includes(method)
}

export { json }
