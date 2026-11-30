import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import type { SystemStore } from './store/system-store'
import { nowIso, shortId } from './config'
import { json } from './db'

interface ServerConfig {
  id: string
  name: string
  url: string
  transport?: string
  command?: string
  token?: string
  enabled: number
  approval_mode: 'auto' | 'confirm'
  created_at: string
}

interface McpTool {
  name: string
  description?: string
  inputSchema?: any
}

/** Client for external MCP servers over streamable HTTP JSON-RPC. */
export class McpClient {
  private cache = new Map<string, McpTool[]>()

  constructor(private system: SystemStore) {}

  list() {
    return (this.system.db.prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC').all() as any[]).map((s) => {
      const tools = this.cache.get(s.id) ?? json<McpTool[]>(s.tools, [])
      const disabled = new Set<string>(json<string[]>(s.disabled_tools, []))
      return {
      id: s.id,
      name: s.name,
      url: s.url,
      transport: s.transport ?? 'http',
      command: s.command ?? '',
      enabled: Boolean(s.enabled),
      approval_mode: s.approval_mode ?? 'auto',
      hasToken: Boolean(s.token_ref),
      created_at: s.created_at,
      tools: tools.map((t) => ({ ...t, enabled: !disabled.has(t.name) })),
      }
    })
  }

  add(input: { name: string; url?: string; command?: string; token?: string; approvalMode?: 'auto' | 'confirm' }) {
    const transport = input.command ? 'stdio' : 'http'
    if (transport === 'http') {
      const url = new URL(input.url ?? '')
      if (!['http:', 'https:'].includes(url.protocol)) throw Object.assign(new Error('MCP URL must be http(s)'), { status: 400 })
    } else if (!input.command?.trim()) {
      throw Object.assign(new Error('stdio MCP requires a command'), { status: 400 })
    }
    const id = shortId('mcp')
    const tokenRef = input.token ? this.system.secrets.encrypt(input.token) : null
    this.system.db
      .prepare('INSERT INTO mcp_servers(id,name,url,transport,command,token_ref,enabled,approval_mode,created_at) VALUES (?,?,?,?,?,?,1,?,?)')
      .run(id, input.name, input.url ?? '', transport, input.command ?? null, tokenRef, input.approvalMode ?? 'auto', nowIso())
    return this.get(id)!
  }

  get(id: string) {
    return this.list().find((s) => s.id === id)
  }

  setApproval(id: string, mode: 'auto' | 'confirm') {
    this.system.db.prepare('UPDATE mcp_servers SET approval_mode = ? WHERE id = ?').run(mode, id)
    return this.get(id)
  }

  approvalMode(id: string): 'auto' | 'confirm' {
    const row = this.system.db.prepare('SELECT approval_mode FROM mcp_servers WHERE id = ?').get(id) as any
    return (row?.approval_mode as any) ?? 'auto'
  }

  remove(id: string) {
    const session = this.sessions.get(id)
    if (session) {
      try {
        session.child.kill()
      } catch {
        /* ignore */
      }
      this.sessions.delete(id)
    }
    this.cache.delete(id)
    return this.system.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id).changes > 0
  }

  private config(id: string): ServerConfig {
    const row = this.system.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as any
    if (!row) throw Object.assign(new Error('MCP server not found'), { status: 404 })
    if (!row.enabled) throw Object.assign(new Error('MCP server disabled'), { status: 400 })
    return { ...row, token: row.token_ref ? this.system.secrets.decrypt(row.token_ref) : undefined }
  }

  private sessions = new Map<
    string,
    {
      child: ReturnType<typeof spawn>
      pending: Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>
      buffer: string
      initialized: boolean
      idle?: NodeJS.Timeout
    }
  >()

  private startSession(server: ServerConfig) {
    const existing = this.sessions.get(server.id)
    if (existing) {
      if (existing.idle) clearTimeout(existing.idle)
      existing.idle = undefined
      return existing
    }
    // detached: the command runs via /bin/sh, so killing only the shell would orphan the
    // actual server process; a process group lets closeAll() take the whole tree down.
    const child = spawn('/bin/sh', ['-c', String(server.command ?? '')], { stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    const session = { child, pending: new Map(), buffer: '', initialized: false, idle: undefined as NodeJS.Timeout | undefined }
    // A write to a dead child's stdin emits EPIPE on the stream; without a listener that is
    // an uncaughtException and takes the whole host down.
    child.stdin?.on('error', () => { /* exit/error handlers reject the pending calls */ })
    const failPending = (message: string) => {
      for (const [, entry] of session.pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error(message))
      }
      session.pending.clear()
      this.sessions.delete(server.id)
    }
    child.stdout?.on('data', (chunk) => {
      session.buffer += String(chunk)
      // A server that spews garbage without newlines must not grow the buffer until OOM.
      if (session.buffer.length > 8 * 1024 * 1024) {
        session.buffer = ''
        try { child.kill('SIGKILL') } catch { /* gone */ }
        return
      }
      const lines = session.buffer.split('\n')
      session.buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) continue
        try {
          const body = JSON.parse(trimmed)
          const entry = session.pending.get(String(body.id))
          if (!entry) continue
          clearTimeout(entry.timer)
          session.pending.delete(String(body.id))
          if (body.error) entry.reject(new Error(body.error.message ?? 'MCP error'))
          else entry.resolve(body.result)
        } catch {
          /* ignore malformed line */
        }
      }
    })
    child.on('exit', () => failPending('MCP stdio process exited'))
    child.on('error', () => failPending('MCP stdio process failed to start'))
    child.unref()
    this.sessions.set(server.id, session)
    return session
  }

  private async stdioRpc(server: ServerConfig, method: string, params: any = {}) {
    const session = this.startSession(server)
    if (method !== 'initialize' && !session.initialized) {
      await this.stdioRpc(server, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'interviewforge-agent-host', version: '0.4.0' },
      }).catch(() => null)
      session.initialized = true
    }
    const id = crypto.randomBytes(6).toString('hex')
    return await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id)
        reject(new Error('MCP stdio timeout'))
      }, 20_000)
      session.pending.set(id, { resolve, reject, timer })
      session.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  /** Liveness of the long-lived stdio session, if any. */
  sessionStatus(id: string) {
    const session = this.sessions.get(id)
    if (!session) return { running: false, pending: 0, initialized: false }
    return { running: !session.child.killed && session.child.exitCode === null, pending: session.pending.size, initialized: session.initialized }
  }

  closeAll() {
    for (const [, session] of this.sessions) {
      const pid = session.child.pid
      try {
        // Kill the whole group: the shell's child (the real server) must not survive.
        if (pid) process.kill(-pid, 'SIGKILL')
        else session.child.kill('SIGKILL')
      } catch {
        try { session.child.kill('SIGKILL') } catch { /* ignore */ }
      }
    }
    this.sessions.clear()
  }

  private async rpc(id: string, method: string, params: any = {}) {
    const server = this.config(id)
    if ((server.transport ?? 'http') === 'stdio') return this.stdioRpc(server, method, params)
    const r = this.system.db.prepare('SELECT token_ref FROM mcp_servers WHERE id = ?').get(id) as any
    const token = r?.token_ref ? this.system.secrets.decrypt(r.token_ref) : undefined
    const res = await fetch(server.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomBytes(6).toString('hex'), method, params }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}`)
    const body = (await res.json()) as any
    if (body.error) throw new Error(body.error.message ?? 'MCP error')
    return body.result
  }

  async probe(id: string): Promise<McpTool[]> {
    await this.rpc(id, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'interviewforge-agent-host', version: '0.4.0' },
    }).catch(() => null)
    const result = await this.rpc(id, 'tools/list', {})
    const tools = (result?.tools ?? []) as McpTool[]
    this.cache.set(id, tools)
    this.system.db.prepare('UPDATE mcp_servers SET tools = ? WHERE id = ?').run(JSON.stringify(tools), id)
    return this.list().find((s) => s.id === id)?.tools ?? tools
  }

  setToolEnabled(id: string, tool: string, enabled: boolean) {
    const row = this.system.db.prepare('SELECT disabled_tools FROM mcp_servers WHERE id = ?').get(id) as any
    if (!row) throw Object.assign(new Error('MCP server not found'), { status: 404 })
    const disabled = new Set<string>(json<string[]>(row.disabled_tools, []))
    if (enabled) disabled.delete(tool)
    else disabled.add(tool)
    this.system.db.prepare('UPDATE mcp_servers SET disabled_tools = ? WHERE id = ?').run(JSON.stringify([...disabled]), id)
    return this.list().find((s) => s.id === id)
  }

  async call(id: string, tool: string, args: Record<string, any> = {}) {
    const row = this.system.db.prepare('SELECT disabled_tools FROM mcp_servers WHERE id = ?').get(id) as any
    if (!row) throw Object.assign(new Error('MCP server not found'), { status: 404 })
    if (json<string[]>(row.disabled_tools, []).includes(tool)) throw Object.assign(new Error(`MCP tool disabled: ${tool}`), { status: 403 })
    const result = await this.rpc(id, 'tools/call', { name: tool, arguments: args })
    return result
  }
}
