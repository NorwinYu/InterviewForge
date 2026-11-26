import crypto from 'node:crypto'
import zlib from 'node:zlib'
import type { ProfileStore } from '../store/profile-store'
import { nowIso, shortId } from '../config'
import type { ContextManifestItem, SourceRef } from './types'

interface CallInput {
  sessionId: string
  runId: string
  agent: string
  engine: string
  model: string
  protocol: string
  promptVersion: string
  startedAt: string
  durationMs: number
  usage: { input: number; output: number }
  cost: number
  manifest: ContextManifestItem[]
  request: unknown
  response: unknown
  thinking?: string
  error?: string
}

export class ProvenanceLedger {
  constructor(private store: ProfileStore) {}

  private payload(value: unknown): { hash: string; data: Buffer } {
    const raw = JSON.stringify(value)
    const clipped = raw.length > 240_000 ? JSON.stringify({ truncated: true, head: raw.slice(0, 240_000) }) : raw
    const compressed = zlib.deflateSync(Buffer.from(clipped, 'utf8'))
    const hash = crypto.createHash('sha256').update(compressed).digest('hex')
    return { hash, data: compressed }
  }

  private node(sessionId: string, node: { id: string; type: string; label: string; meta?: unknown }) {
    this.store.enqueueLineage(sessionId, 'node', node)
  }

  private edge(sessionId: string, edge: { from: string; to: string; type: string; meta?: unknown }) {
    this.store.enqueueLineage(sessionId, 'edge', edge)
  }

  ensureSource(sessionId: string, ref: SourceRef) {
    this.node(sessionId, {
      id: ref.id,
      type: 'Source',
      label: ref.label,
      meta: { kind: ref.kind, detail: ref.detail ?? null },
    })
  }

  recordToolCall(input: {
    sessionId: string
    runId: string
    agent: string
    callId: string
    name: string
    ok: boolean
    summary?: string
    refs?: SourceRef[]
  }) {
    const id = `ToolCall:${input.callId}`
    this.node(input.sessionId, { id, type: 'ToolCall', label: `${input.agent} · ${input.name}`, meta: { runId: input.runId, ok: input.ok, summary: input.summary ?? '' } })
    for (const ref of input.refs ?? []) {
      this.ensureSource(input.sessionId, ref)
      this.edge(input.sessionId, { from: id, to: ref.id, type: 'USED' })
    }
  }

  recordCall(input: CallInput): string {
    const callId = shortId('call')
    const req = this.payload(input.request)
    const res = this.payload({ text: input.response, thinking: input.thinking ?? null, error: input.error ?? null })
    this.store.enqueueLineage(input.sessionId, 'payload', { hash: req.hash, mime: 'application/json', data: req.data.toString('base64') })
    this.store.enqueueLineage(input.sessionId, 'payload', { hash: res.hash, mime: 'application/json', data: res.data.toString('base64') })
    const callNode = `LlmCall:${callId}`
    this.node(input.sessionId, {
      id: callNode,
      type: 'LlmCall',
      label: `${input.agent} · ${input.engine}/${input.model}`,
      meta: { runId: input.runId, agent: input.agent, protocol: input.protocol, promptVersion: input.promptVersion },
    })
    for (const m of input.manifest) {
      this.ensureSource(input.sessionId, { id: m.id, kind: m.kind, label: m.label })
      this.edge(input.sessionId, {
        from: callNode,
        to: m.id,
        type: 'SAW',
        meta: { layer: m.layer, tokens: m.tokens },
      })
    }
    this.store.enqueueLineage(input.sessionId, 'call', {
      id: callId,
      runId: input.runId,
      sessionId: input.sessionId,
      agent: input.agent,
      engine: input.engine,
      model: input.model,
      protocol: input.protocol,
      promptVersion: input.promptVersion,
      startedAt: input.startedAt,
      durationMs: input.durationMs,
      inputTokens: input.usage.input,
      outputTokens: input.usage.output,
      cost: input.cost,
      context: input.manifest,
      saw: input.manifest.map((m) => m.id),
      requestRef: req.hash,
      responseRef: res.hash,
      thinking: input.thinking ?? null,
      error: input.error ?? null,
    })
    return callId
  }

  recordArtifact(input: { sessionId: string; callId: string; id: string; type: string; label: string; meta?: unknown }) {
    const nodeId = `Artifact:${input.id}`
    this.node(input.sessionId, {
      id: nodeId,
      type: 'Artifact',
      label: input.label,
      meta: { artifactType: input.type, ...(input.meta as object) },
    })
    this.edge(input.sessionId, { from: `LlmCall:${input.callId}`, to: nodeId, type: 'PRODUCED' })
    return nodeId
  }

  recordClaim(input: {
    sessionId: string
    artifactId: string
    id?: string
    text: string
    status: 'verified' | 'partial' | 'unsupported' | 'unverified' | 'invalid'
    sources: SourceRef[]
    questionId?: string
  }) {
    const id = input.id ?? shortId('claim')
    const claimNode = `Claim:${id}`
    this.node(input.sessionId, {
      id: claimNode,
      type: 'Claim',
      label: input.text.slice(0, 80),
      meta: { status: input.status, questionId: input.questionId ?? null },
    })
    this.edge(input.sessionId, { from: input.artifactId, to: claimNode, type: 'CONTAINS' })
    for (const s of input.sources) {
      this.ensureSource(input.sessionId, s)
      this.edge(input.sessionId, { from: claimNode, to: s.id, type: 'CITES', meta: { status: input.status } })
    }
    this.store.enqueueLineage(input.sessionId, 'claim', {
      id,
      sessionId: input.sessionId,
      artifactId: input.artifactId,
      questionId: input.questionId ?? null,
      text: input.text,
      status: input.status,
      sourceIds: input.sources.map((s) => s.id),
      verification: input.status,
      createdAt: nowIso(),
    })
    return id
  }

  validateSources(sources: SourceRef[], manifest: ContextManifestItem[]): { valid: SourceRef[]; invalid: SourceRef[] } {
    const ids = new Set(manifest.map((m) => m.id))
    const valid: SourceRef[] = []
    const invalid: SourceRef[] = []
    for (const s of sources) {
      if (s.kind === 'llm' || ids.has(s.id)) valid.push(s)
      else invalid.push(s)
    }
    return { valid, invalid }
  }

  /** Simple entailment check used when citation verification is on. */
  entailment(sourceText: string, claim: string): 'verified' | 'partial' | 'unsupported' {
    const tokens = (s: string) => {
      const out = new Set<string>()
      for (const word of s.toLowerCase().matchAll(/[a-z0-9_]{2,}|[\u4e00-\u9fff]+/g)) {
        const t = word[0]
        if (/^[a-z0-9]/.test(t)) out.add(t)
        else {
          for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2))
          out.add(t)
        }
      }
      return out
    }
    const a = tokens(sourceText)
    const b = tokens(claim)
    let hit = 0
    for (const t of b) if (a.has(t)) hit += 1
    const ratio = hit / Math.max(1, b.size)
    if (ratio >= 0.35) return 'verified'
    if (ratio >= 0.15) return 'partial'
    return 'unsupported'
  }

  flush(): number {
    const rows = this.store.pendingLineage(500)
    if (!rows.length) return 0
    const line = this.store.lineage
    const apply = line.transaction(() => {
      for (const row of rows) {
        const p = JSON.parse(row.payload)
        switch (row.op) {
          case 'node':
            line
              .prepare('INSERT INTO nodes(id,type,label,meta,created_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label, meta=excluded.meta')
              .run(p.id, p.type, p.label, JSON.stringify(p.meta ?? {}), nowIso())
            break
          case 'edge':
            // Skip edges whose endpoints were never materialised (e.g. a source ref that
            // the model invented or a payload dropped by retention) instead of crashing the run.
            if (!p.from || !p.to) break
            line
              .prepare('INSERT OR IGNORE INTO edges(from_id,to_id,type,meta,created_at) VALUES (?,?,?,?,?)')
              .run(p.from, p.to, p.type, JSON.stringify(p.meta ?? {}), nowIso())
            break
          case 'call':
            line
              .prepare(
                `INSERT INTO calls(id,run_id,session_id,agent,engine,model,protocol,prompt_version,started_at,duration_ms,input_tokens,output_tokens,cost,context,saw,request_ref,response_ref,thinking,error)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
              )
              .run(
                p.id,
                p.runId,
                p.sessionId,
                p.agent,
                p.engine,
                p.model,
                p.protocol,
                p.promptVersion,
                p.startedAt,
                p.durationMs,
                p.inputTokens,
                p.outputTokens,
                p.cost,
                JSON.stringify(p.context ?? []),
                JSON.stringify(p.saw ?? []),
                p.requestRef,
                p.responseRef,
                p.thinking,
                p.error,
              )
            break
          case 'claim':
            line
              .prepare(
                'INSERT INTO claims(id,session_id,artifact_id,question_id,text,status,source_ids,verification,created_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
              )
              .run(p.id, p.sessionId ?? null, p.artifactId, p.questionId, p.text, p.status, JSON.stringify(p.sourceIds ?? []), p.verification, p.createdAt)
            break
          case 'payload': {
            const data = Buffer.from(p.data, 'base64')
            line
              .prepare('INSERT INTO payloads(hash,mime,data,created_at) VALUES (?,?,?,?) ON CONFLICT(hash) DO NOTHING')
              .run(p.hash, p.mime, data, nowIso())
            break
          }
          default:
            break
        }
      }
    })
    apply()
    this.store.markLineageProjected(rows.map((r) => r.id))
    return rows.length
  }

  summary(sessionId: string) {
    this.flush()
    const calls = this.store.lineage.prepare('SELECT * FROM calls WHERE session_id = ? ORDER BY started_at ASC').all(sessionId) as any[]
    const claims = this.store.lineage.prepare('SELECT * FROM claims WHERE artifact_id IN (SELECT id FROM nodes WHERE type = ?)').all('Artifact') as any[]
    return { calls, claims }
  }
}
