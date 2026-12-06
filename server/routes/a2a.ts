/**
 * A2A over HTTP: discovery plus a thin wrapper around the shared RPC handler.
 *
 * The handler is transport-free (`handleA2A`), so the in-process delegation path and this public
 * endpoint execute the same code — a change in one is exercised by the other's tests.
 */
import type { Context } from 'hono'
import type { Runtime } from '../runtime'
import { profileOf, readJson } from '../http'
import { agentCard, agentCardFor, listAgentCards } from '../a2a'
import { handleA2A } from '../a2a-handler'
import { z } from 'zod'

const a2aRequestSchema = z.object({
  jsonrpc: z.string().optional(),
  id: z.unknown().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
})

export function registerA2A(app: any, _rt: Runtime) {
  // Discovery is public by design: a card says what this host can do, not who may call it — the
  // RPC below still requires a profile token.
  app.get('/.well-known/agent-card.json', (c: Context) => {
    const url = new URL(c.req.url)
    return c.json(agentCard(`${url.protocol}//${url.host}`, '0.6.0'))
  })

  // The delegatable sub-agents, discoverable one by one and as an index.
  app.get('/.well-known/agents', (c: Context) => {
    const url = new URL(c.req.url)
    return c.json({ agents: listAgentCards(`${url.protocol}//${url.host}`) })
  })

  // A literal suffix after a param (`:id.json`) does not match in Hono, so the extension is
  // stripped here instead — the card stays addressable as `/planner.json`.
  app.get('/.well-known/agents/:file', (c: Context) => {
    const url = new URL(c.req.url)
    const id = String(c.req.param('file') ?? '').replace(/\.json$/, '')
    const card = agentCardFor(id, `${url.protocol}//${url.host}`)
    if (!card) return c.json({ code: 'not_found', message: 'unknown agent', retryable: false }, 404)
    return c.json(card)
  })

  app.post('/a2a', async (c: Context) => {
    const body = await readJson<z.infer<typeof a2aRequestSchema>>(c, a2aRequestSchema)
    const p = profileOf(c)
    return c.json(await handleA2A({ store: p.store, engine: p.engine, kernel: p.kernel }, body as any))
  })
}
