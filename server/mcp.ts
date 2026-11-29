import type { Context } from 'hono'
import { z } from 'zod'
import type { Runtime } from './runtime'
import { config } from './config'
import { json } from './db'
import { searchKb } from './capabilities/kb'
import type {} from './kernel/types'

/**
 * Minimal MCP (Model Context Protocol) server over JSON-RPC 2.0 / HTTP.
 * Tools are deliberately small and map onto the same session graph the UI uses.
 * Transport: POST /mcp with a single JSON-RPC request (batch is not supported).
 */

const PROTOCOL_VERSION = '2024-11-05'

const toolSchemas: Record<string, { description: string; inputSchema: any }> = {
  start_interview: {
    description: 'Create and start a real InterviewForge interview session. Returns the session id and the first question.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['mixed', 'fundamentals', 'project', 'coding'] },
        mode: { type: 'string', enum: ['simulation', 'practice'] },
        durationMin: { type: 'number', minimum: 5, maximum: 180 },
        difficulty: { type: 'number', minimum: 1, maximum: 5 },
        counts: {
          type: 'object',
          properties: {
            fundamentals: { type: 'number', minimum: 0, maximum: 10 },
            project: { type: 'number', minimum: 0, maximum: 10 },
            coding: { type: 'number', minimum: 0, maximum: 10 },
          },
        },
      },
    },
  },
  submit_answer: {
    description: 'Submit a candidate answer to the current question. Returns whether the session is finished.',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string' }, text: { type: 'string' } },
      required: ['sessionId', 'text'],
    },
  },
  get_report: {
    description: 'Get the scored report for a finished session, including per-question evidence.',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'] },
  },
  get_transcript: {
    description: 'Get the candidate-visible transcript (questions and answers) of a session.',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'] },
  },
  search_kb: {
    description: 'Hybrid FTS5 + local-vector search over the Profile knowledge base. Returns K references.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, topK: { type: 'number', minimum: 1, maximum: 20 } },
      required: ['query'],
    },
  },
  list_sessions: {
    description: 'List recent interview sessions for the current Profile.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', minimum: 1, maximum: 50 } } },
  },
}

function text(value: unknown) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

function rpcError(id: any, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function rpcResult(id: any, result: any) {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function profileId(c: Context, rt: Runtime, params?: any) {
  const bound = (c as any).get('ifgProfile') as string | undefined
  if (bound) return bound
  const requested = params?.profile ?? c.req.header('x-ifg-profile') ?? c.req.query('profile')
  // Dev mode must not let an unauthenticated caller name an admin Profile.
  if (requested && rt.system.getProfile(requested)?.role === 'admin') {
    throw Object.assign(new Error('Admin Profile requires an unlocked Profile token'), { status: 403, code: 'forbidden' })
  }
  return requested ?? config.defaultProfile
}

export async function handleMcp(c: Context, rt: Runtime) {
  if (c.req.method === 'GET') {
    return c.json({
      protocol: 'mcp',
      version: PROTOCOL_VERSION,
      transport: 'streamable-http',
      endpoint: '/mcp',
      tools: Object.keys(toolSchemas),
      note: 'Send JSON-RPC 2.0 POST requests. Use tools/list, then tools/call.',
    })
  }
  if (c.req.method !== 'POST') return c.json({ error: 'method not allowed' }, 405)

  let request: any
  try {
    request = await c.req.json()
  } catch {
    return c.json(rpcError(null, -32700, 'Parse error'))
  }
  if (Array.isArray(request)) return c.json(rpcError(null, -32600, 'Batch requests are not supported'))

  const { id, method, params } = request ?? {}
  const isNotification = id === undefined || id === null
  if (isNotification) {
    if (method === 'notifications/initialized') return c.body(null, 202)
    return c.body(null, 202)
  }

  if (method === 'initialize') {
    return c.json(
      rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: { name: 'interviewforge-agent-host', version: '0.4.0' },
        instructions:
          'InterviewForge exposes a local, traceable interview kernel. Start an interview, submit answers one at a time, then fetch the report. All tools are scoped to the selected Profile.',
      }),
    )
  }

  if (method === 'ping') return c.json(rpcResult(id, {}))
  if (method === 'tools/list') {
    return c.json(
      rpcResult(id, {
        tools: Object.entries(toolSchemas).map(([name, value]) => ({
          name,
          description: value.description,
          inputSchema: value.inputSchema,
        })),
      }),
    )
  }

  if (method === 'resources/list') {
    return c.json(
      rpcResult(id, {
        resources: [
          { uri: 'interviewforge://sessions', name: 'Recent sessions', mimeType: 'application/json' },
          { uri: 'interviewforge://kb', name: 'Knowledge base statistics', mimeType: 'application/json' },
        ],
      }),
    )
  }

  if (method === 'resources/read') {
    const uri = String(params?.uri ?? '')
    const p = rt.get(profileId(c, rt, params))
    if (uri === 'interviewforge://sessions') {
      return c.json(
        rpcResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(p.store.listSessions(50), null, 2) }],
        }),
      )
    }
    if (uri === 'interviewforge://kb') {
      const collections = p.store.db.prepare('SELECT * FROM kb_collections').all()
      const chunks = p.store.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get()
      return c.json(rpcResult(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ collections, chunks }, null, 2) }] }))
    }
    return c.json(rpcError(id, -32602, `Unknown resource: ${uri}`))
  }

  if (method !== 'tools/call') return c.json(rpcError(id, -32601, `Unknown method: ${method}`))

  const name = String(params?.name ?? '')
  const args = (params?.arguments ?? {}) as any
  if (!(name in toolSchemas)) return c.json(rpcError(id, -32602, `Unknown tool: ${name}`))

  try {
    const p = rt.get(profileId(c, rt, params))
    switch (name) {
      case 'start_interview': {
        const out = await p.engine.start({
          config: {
            type: args.type ?? 'mixed',
            mode: args.mode ?? 'practice',
            durationMin: args.durationMin ?? 45,
            difficulty: args.difficulty ?? 3,
            counts: args.counts,
          },
        })
        const first = out.firstQuestion
        const safeFirst = first
          ? { id: first.id, topic: first.topic, stem: first.stem, type: first.type, difficulty: first.difficulty }
          : null
        return c.json(
          rpcResult(id, {
            content: text({
              sessionId: out.sessionId,
              phase: out.state.phase,
              questions: out.state.questions.length,
              firstQuestion: safeFirst,
            }),
            structuredContent: { sessionId: out.sessionId, firstQuestion: safeFirst },
          }),
        )
      }
      case 'submit_answer': {
        const session = p.store.getSession(String(args.sessionId))
        if (!session) throw new Error('session not found')
        const out = await p.engine.answer(String(args.sessionId), { text: String(args.text), inputMode: 'text' })
        p.ledger.flush()
        const state = out.state
        const next = state.questions?.[state.index]
        return c.json(
          rpcResult(id, {
            content: text({
              done: Boolean(out.done),
              phase: state.phase,
              index: state.index,
              total: state.questions?.length ?? 0,
              nextQuestion: out.done
                ? null
                : next
                  ? { id: next.id, topic: next.topic, stem: next.stem, type: next.type, difficulty: next.difficulty }
                  : null,
              score: out.score?.score ?? null,
            }),
            structuredContent: {
              done: Boolean(out.done),
              nextQuestion: out.done || !next ? null : { id: next.id, topic: next.topic, stem: next.stem, type: next.type, difficulty: next.difficulty },
              report: out.report ?? null,
            },
          }),
        )
      }
      case 'get_report': {
        const row = p.store.getSession(String(args.sessionId))
        if (!row) throw new Error('session not found')
        p.ledger.flush()
        const report = row.report ? json(row.report, null) : null
        if (!report) throw new Error('session has no report yet')
        return c.json(rpcResult(id, { content: text(report), structuredContent: report }))
      }
      case 'get_transcript': {
        const row = p.store.getSession(String(args.sessionId))
        if (!row) throw new Error('session not found')
        const events = p.store.eventsSince(String(args.sessionId), 0, ['candidate'])
        const lines = events
          .filter((e: any) => e.type === 'QuestionAsked' || e.type === 'FollowUpAsked' || e.type === 'AnswerSubmitted' || e.type === 'HintGiven')
          .map((e: any) => ({ at: e.at, type: e.type, text: e.text ?? e.stem ?? '' }))
        return c.json(rpcResult(id, { content: text(lines), structuredContent: { sessionId: args.sessionId, lines } }))
      }
      case 'search_kb': {
        const topK = Math.min(20, Number(args.topK ?? 5))
        const q = String(args.query ?? '')
        const hits = [
          ...searchKb(p.store, q, { topK }),
          ...rt.sharedKb.search(p.store.profileId, q, { topK }),
        ]
          .sort((a, b) => b.score - a.score)
          .slice(0, topK)
          // eslint-disable-next-line @typescript-eslint/no-unused-vars -- embedding is not exposed to MCP clients
          .map(({ embedding, ...h }: any) => h)
        return c.json(rpcResult(id, { content: text(hits), structuredContent: { hits } }))
      }
      case 'list_sessions': {
        const sessions = p.store.listSessions(Math.min(50, Number(args.limit ?? 20))).map((s) => ({
          id: s.id,
          title: s.title,
          type: s.type,
          status: s.status,
          phase: s.phase,
          score: s.score,
          startedAt: s.started_at,
          endedAt: s.ended_at,
        }))
        return c.json(rpcResult(id, { content: text(sessions), structuredContent: { sessions } }))
      }
      default:
        return c.json(rpcError(id, -32602, `Unknown tool: ${name}`))
    }
  } catch (err: any) {
    return c.json(
      rpcResult(id, {
        content: text(String(err?.message ?? err)),
        isError: true,
      }),
    )
  }
}

/** Kept for schema validation documentation/tests. */
export const mcpConfigSchema = z.object({ profile: z.string().optional() })
