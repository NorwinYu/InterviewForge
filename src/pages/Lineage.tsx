import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  BarChart3,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Layers,
  Network,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Waves,
} from 'lucide-react'
import { navigate, useRoute } from '../state'
import { __t, __tf } from '../i18n'
import { Button, Callout, Chip, Drawer, Segmented, Select, Tabs, useToast } from '../components/ui'
import { Donut, LineageDag, LineChart } from '../components/charts'
import type { DagEdge, DagNode } from '../components/charts'
import { api } from '../api/client'
import type { LineageCall } from '../data/types'

const kindLabel: Record<LineageCall['kind'], string> = {
  llm: '模型调用',
  tool: '工具调用',
  capability: '能力调用',
}

const formatSec = (ms: number) => (ms >= 60000 ? `${Math.round(ms / 60000)}m` : ms >= 10000 ? `${Math.round(ms / 1000)}s` : `${(ms / 1000).toFixed(1)}s`)
const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

type TabKey = 'waterfall' | 'graph' | 'citations' | 'stats' | 'search'

const GROUP_MAP: Record<string, string> = {
  director: 'Director · 总控',
  planner: 'Planner · 规划',
  'question-smith': 'Question Smith · 出题',
  interviewer: 'Interviewer · 面试官',
  'turn-analyst': 'Turn Analyst · 分析',
  judge: 'Judge · 评分',
  coach: 'Coach · 总评',
  'memory-curator': 'Memory Curator · 记忆',
}

function localizeGroup(group: string) {
  // Both halves must be translated: the English half is literal, the Chinese half is a
  // dictionary key. Untranslated it left "INTERVIEWER · 面试官" in the English UI.
  return __t(GROUP_MAP[group] ?? group)
}

export default function Lineage() {
  const toast = useToast()
  const route = useRoute()
  // `?focus=K7` comes from a citation chip; `param` is the session id.
  const focusNode = route.query.get('focus')
  const [tab, setTab] = useState<TabKey>('waterfall')
  const [live, setLive] = useState<{ calls: any[]; claims: any[]; stats: any; sessions: any[] } | null>(null)
  const [graph, setGraph] = useState<{ nodes: DagNode[]; edges: DagEdge[] }>({ nodes: [], edges: [] })
  const [graphMeta] = useState<{ shown: number; total: number; truncated: boolean }>({ shown: 0, total: 0, truncated: false })
  const [dagTruncated, setDagTruncated] = useState(0)
  // Re-fetch around the selection so a deep-linked node is always present. The cap only
  // applies to the unfocused graph, where it keeps the diagram readable.
  useEffect(() => {
    if (!focusNode) return
    api
      .lineageGraph(focusNode, 3)
      .then((g) => {
        const layerOf = (type: string) => (type === 'LlmCall' || type === 'ToolCall' ? 0 : type === 'Artifact' ? 1 : type === 'Claim' ? 2 : 3)
        const kindOf = (type: string) =>
          type === 'LlmCall' || type === 'ToolCall' ? 'call' : type === 'Artifact' ? 'artifact' : type === 'Claim' ? 'claim' : 'source'
        const rows: Record<number, number> = {}
        // Keep the focused node and its direct neighbours first: a citation deep-link is
        // useless if the cap drops the claims that cite it.
        const rawEdges = g.edges ?? []
        const neighbours = new Set<string>()
        for (const e of rawEdges) {
          if (e.from_id === focusNode) neighbours.add(e.to_id)
          if (e.to_id === focusNode) neighbours.add(e.from_id)
        }
        // A source with 59 citations turns into a hairball; show the focus plus a legible
        // sample of its neighbours and say how many were left out.
        const NEIGHBOUR_CAP = 12
        let seen = 0
        const rank = (id: string) => {
          if (id === focusNode) return 0
          if (neighbours.has(id)) {
            seen += 1
            return seen <= NEIGHBOUR_CAP ? 1 : 3
          }
          return 2
        }
        const all = [...(g.nodes ?? [])].sort((a: any, b: any) => rank(a.id) - rank(b.id))
        const shown = all.slice(0, focusNode ? 24 : 24)
        const hidden = focusNode ? Math.max(0, neighbours.size - NEIGHBOUR_CAP) : 0
        setDagTruncated(hidden)
        const nodes: DagNode[] = shown.map((n: any) => {
          const layer = layerOf(n.type)
          const row = rows[layer] ?? 0
          rows[layer] = row + 1
          return { id: n.id, label: n.label ?? n.id, sub: n.type, layer, row, kind: kindOf(n.type) as any }
        })
        const ids = new Set(nodes.map((n) => n.id))
        setGraph({
          nodes,
          edges: (g.edges ?? []).filter((e: any) => ids.has(e.from_id) && ids.has(e.to_id)).map((e: any) => ({ from: e.from_id, to: e.to_id })),
        })
      })
      .catch(() => {})
  }, [focusNode])

  useEffect(() => {
    // Skip when a deep link is active: the focused fetch below owns the graph, and the two
    // racing would let the 24-node default overwrite the focused subgraph.
    if (focusNode) return
    api
      .lineageGraph(undefined, 2)
      .then((g) => {
        const layerOf = (type: string) => (type === 'LlmCall' || type === 'ToolCall' ? 0 : type === 'Artifact' ? 1 : type === 'Claim' ? 2 : 3)
        const kindOf = (type: string) =>
          type === 'LlmCall' || type === 'ToolCall' ? 'call' : type === 'Artifact' ? 'artifact' : type === 'Claim' ? 'claim' : 'source'
        const rows: Record<number, number> = {}
        const nodes: DagNode[] = (g.nodes ?? []).slice(0, 24).map((n: any) => {
          const layer = layerOf(n.type)
          const row = rows[layer] ?? 0
          rows[layer] = row + 1
          return { id: n.id, label: n.label ?? n.id, sub: n.type, layer, row, kind: kindOf(n.type) as any }
        })
        const ids = new Set(nodes.map((n) => n.id))
        const edges: DagEdge[] = (g.edges ?? [])
          .filter((e: any) => ids.has(e.from_id) && ids.has(e.to_id))
          .map((e: any) => ({ from: e.from_id, to: e.to_id }))
        setGraph({ nodes, edges })
      })
      .catch(() => setGraph({ nodes: [], edges: [] }))
  }, [focusNode])
  const dagNodes = graph.nodes
  const dagEdges = graph.edges
  useEffect(() => {
    Promise.all([api.calls(), api.claims(), api.lineageStats(), api.sessions()])
      .then(([c, cl, st, ss]) => setLive({ calls: c.calls ?? [], claims: cl.claims ?? [], stats: st, sessions: ss.sessions ?? [] }))
      .catch(() => setLive(null))
  }, [])

  const lineageCalls = useMemo<LineageCall[]>(() => {
    const rows = live?.calls ?? []
    if (!rows.length) return []
    const t0 = Date.parse(rows[0].started_at ?? rows[0].startedAt ?? new Date().toISOString())
    return rows.map((c: any, i: number) => ({
      id: c.id,
      group: c.agent,
      name: `${c.agent} · ${c.model ?? c.engine ?? ''}`.trim(),
      kind: 'llm' as const,
      agent: c.agent,
      start: Math.max(0, Date.parse(c.started_at ?? new Date().toISOString()) - t0),
      dur: Number(c.duration_ms ?? 0),
      tokens: Number(c.input_tokens ?? 0) + Number(c.output_tokens ?? 0),
      inTokens: Number(c.input_tokens ?? 0),
      outTokens: Number(c.output_tokens ?? 0),
      cost: Number(c.cost ?? 0),
      model: c.model,
      outbound: c.engine,
      prompt: '',
      output: '',
      context: (() => {
        try {
          const ctx = typeof c.context === 'string' ? JSON.parse(c.context) : c.context
          if (!Array.isArray(ctx)) return []
          return ctx
            .map((x: any) => (typeof x === 'string' ? x : x?.label ?? x?.name ?? x?.id ?? ''))
            .filter(Boolean)
            .slice(0, 8)
        } catch {
          return []
        }
      })(),
      ok: !c.error,
      seq: i + 1,
      promptVersion: c.prompt_version ?? undefined,
      error: c.error ? String(c.error) : undefined,
      _i: i,
    }))
  }, [live])

  const lineageClaims = useMemo(() => {
    return (live?.claims ?? []).map((c: any) => ({
      id: c.id,
      artifact: c.artifact_id ?? c.artifact ?? '',
      claim: c.text ?? c.claim ?? '',
      source: (c.source_ids ?? []).join(', ') || '—',
      sourceType: (c.source_ids ?? []).length ? 'kb' : 'model',
      status: c.status === 'verified' ? '已验证' : c.status === 'partial' ? '部分支持' : c.status === 'invalid' ? '引用无效' : '不支持',
    }))
  }, [live])

  const sourceTypeStats = useMemo(() => {
    const rows: any[] = live?.stats?.nodes ?? []
    const label: Record<string, string> = { kb: '知识库', web: '联网', resume: '简历', model: '模型知识', answer: '作答 / 代码', claim: '结论' }
    const color: Record<string, string> = { kb: 'var(--info)', web: 'var(--ok)', resume: 'var(--brass)', model: 'var(--violet)', answer: 'var(--ink-3)', claim: 'var(--warn)' }
    return rows.map((r) => ({ label: label[r.type] ?? r.type, value: Number(r.n ?? 0), color: color[r.type] ?? 'var(--ink-3)' }))
  }, [live])

  const topSources = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of live?.claims ?? []) {
      const key = String(c.artifact_id ?? c.claim_id ?? 'claim')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, hits]) => ({ name, hits }))
  }, [live])

  const sessions = useMemo(
    () => (live?.sessions ?? []).map((s: any) => ({ id: s.id, title: s.title, dateLabel: s.startedAt ? new Date(s.startedAt).toLocaleDateString('zh-CN') : '' })),
    [live],
  )

  const [selected, setSelected] = useState<LineageCall | null>(null)
  const [payload, setPayload] = useState<{ request: string; response: string; thinking: string } | null>(null)
  const [payloadState, setPayloadState] = useState<'idle' | 'loading' | 'ok' | 'missing'>('idle')
  const [payloadFull, setPayloadFull] = useState(false)
  const selectedId = selected?.id ?? null
  useEffect(() => {
    if (!selectedId) {
      setPayload(null)
      setPayloadState('idle')
      return
    }
    let alive = true
    setPayloadState('loading')
    setPayloadFull(false)
    api
      .lineagePayload(selectedId)
      .then((p) => {
        if (!alive) return
        setPayload(p)
        setPayloadState('ok')
      })
      .catch(() => {
        if (!alive) return
        setPayload(null)
        setPayloadState('missing')
      })
    return () => {
      alive = false
    }
  }, [selectedId])
  const [dagSelected, setDagSelected] = useState<string | null>(null)
  const [citeFilter, setCiteFilter] = useState<'all' | 'bad' | 'unverified'>('all')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setSearchHits([])
      setSearchMs(0)
      return
    }
    const t = window.setTimeout(async () => {
      setSearching(true)
      try {
        const out = await api.lineageSearch(q)
        setSearchHits(out.hits ?? [])
        setSearchMs(out.tookMs ?? 0)
      } catch {
        setSearchHits([])
      } finally {
        setSearching(false)
      }
    }, 260)
    return () => window.clearTimeout(t)
  }, [query])


  const [searchHits, setSearchHits] = useState<{ call: string; type: string; text: string; id: string }[]>([])
  const [searchMs, setSearchMs] = useState(0)
  const [searching, setSearching] = useState(false)
  const [callKind, setCallKind] = useState<'all' | 'llm' | 'tool' | 'capability'>('all')
  const [session, setSession] = useState(route.param ?? '')
  const [dagOpen, setDagOpen] = useState(false)

  useEffect(() => {
    if (!lineageCalls.length) return
    setSelected((cur) => cur ?? lineageCalls[Math.min(6, lineageCalls.length - 1)] ?? lineageCalls[0])
  }, [lineageCalls])

  useEffect(() => {
    if (!sessions.length || session) return
    setSession(sessions[0].id)
  }, [sessions, session])
  // A deep link from a citation selects that source in the graph and opens the panel.
  useEffect(() => {
    if (!focusNode) return
    setTab('graph')
    setDagSelected(focusNode)
    setDagOpen(true)
  }, [focusNode])

  useEffect(() => {
    if (dagSelected || !lineageClaims.length) return
    setDagSelected(lineageClaims[0].id)
  }, [lineageClaims, dagSelected])

  const calls = useMemo(
    () => (callKind === 'all' ? lineageCalls : lineageCalls.filter((c) => c.kind === callKind)),
    [callKind, lineageCalls],
  )

  // The axis used to be pinned to 36s, so a longer run squeezed every bar against the left
  // edge while the scale claimed otherwise. Derive the span from what is actually shown.
  const spanMs = useMemo(() => calls.reduce((m, c) => Math.max(m, c.start + c.dur), 1000), [calls])

  // Consecutive runs of one agent are a stage of the chain: planner, then N question-smith
  // calls, then interviewer… The strip makes the hand-off order readable at a glance.
  const stages = useMemo(() => {
    const out: { agent: string; count: number; dur: number; cost: number; tokens: number }[] = []
    for (const c of calls) {
      const last = out[out.length - 1]
      if (last && last.agent === c.agent) {
        last.count += 1
        last.dur += c.dur
        last.cost += c.cost
        last.tokens += c.tokens
      } else out.push({ agent: c.agent, count: 1, dur: c.dur, cost: c.cost, tokens: c.tokens })
    }
    return out
  }, [calls])

  const groupAgg = useMemo(() => {
    const m = new Map<string, { n: number; dur: number; cost: number; tokens: number }>()
    for (const c of calls) {
      const g = m.get(c.group) ?? { n: 0, dur: 0, cost: 0, tokens: 0 }
      g.n += 1
      g.dur += c.dur
      g.cost += c.cost
      g.tokens += c.tokens
      m.set(c.group, g)
    }
    return m
  }, [calls])

  const claims = useMemo(() => {
    if (citeFilter === 'bad') return lineageClaims.filter((c) => c.status === '不支持' || c.status === '引用无效')
    if (citeFilter === 'unverified') return lineageClaims.filter((c) => c.status === '未验证' || c.status === '部分支持')
    return lineageClaims
  }, [citeFilter])

  const dagNode = dagNodes.find((n) => n.id === dagSelected)

  // Headline metrics come from the real ledger. They used to be hardcoded (15 calls,
  // ¥0.086, 13/18 verified), which is the opposite of what this page is for.
  const headline = useMemo(() => {
    const rows = live?.calls ?? []
    const byKind = { llm: 0, tool: 0, capability: 0 } as Record<string, number>
    let cost = 0
    let tokens = 0
    const models = new Set<string>()
    for (const c of rows as any[]) {
      // The ledger returns snake_case for the raw columns; older payloads used camelCase.
      const k = c.kind ?? (c.model ? 'llm' : 'tool')
      byKind[k] = (byKind[k] ?? 0) + 1
      cost += Number(c.cost ?? 0)
      tokens += Number(c.input_tokens ?? c.inputTokens ?? 0) + Number(c.output_tokens ?? c.outputTokens ?? 0)
      if (c.model) models.add(String(c.model))
    }
    const claims = live?.claims ?? []
    const verified = claims.filter((c: any) => c.status === 'verified' || c.status === '支持').length
    const invalid = Number(live?.stats?.invalid?.n ?? 0)
    const durations = (rows as any[]).map((c) => Number(c.duration_ms ?? 0)).filter((d) => d > 0)
    return {
      avgMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
      calls: rows.length,
      byKind,
      cost,
      tokens,
      models: models.size,
      claimsTotal: claims.length || Number(live?.stats?.claims?.n ?? 0),
      verified,
      invalid,
      pendingOutbox: Number(live?.stats?.pendingOutbox?.n ?? 0),
      empty: rows.length === 0 && claims.length === 0,
    }
  }, [live])

  return (
    <div className="page page-wide">
      {focusNode && (
        <div className="focus-banner">
          <span className="focus-dot" />
          <span className="focus-text">
            {__t('已定位到来源')} <b className="mono">{focusNode}</b>
            {dagNode?.label ? ` · ${dagNode.label}` : ''}
          </span>
          <button
            className="focus-clear"
            onClick={() => navigate(`lineage/${session}`)}
          >
            {__t('显示全部')}
          </button>
        </div>
      )}
      <div className="page-head">
        <div>
          <div className="eyebrow">可观测性 · lineage.db</div>
          <h1 className="page-title">溯源调试台</h1>
          <p className="page-sub">
            面向独立的溯源库：调用链、谱系图、引用校验与来源统计。回顾页的任意依据都可以一键定位到这里。
          </p>
        </div>
        <div className="page-actions">
          <Select
            value={session}
            onChange={setSession}
            width={250}
            options={sessions.slice(0, 12).map((s) => ({
              value: s.id,
              // Sessions share a default title, so the date and id tail are what tell them apart.
              label: `${s.title ?? s.id} · ${s.dateLabel}`,
              meta: String(s.id).slice(-6),
            }))}
          />
          <Button
            variant="outline"
            icon={<Download size={14} />}
            onClick={async () => {
              try {
                const out = await api.lineageExport()
                const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url
                a.download = `interviewforge-lineage-${new Date().toISOString().slice(0, 10)}.json`
                a.click()
                URL.revokeObjectURL(url)
                toast({ title: '溯源已导出', desc: '脱敏 JSON：只含调用链、引用与来源，不含提示词与作答原文。', tone: 'ok' })
              } catch (err: any) {
                toast({ title: '导出失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}
          >
            导出
          </Button>
        </div>
      </div>

      <div className="metric-strip">
        <div className="metric-cell">
          <span className="quick-icon" style={{ width: 34, height: 34 }}>
            <Waves size={15} />
          </span>
          <div className="metric-info">
            <div className="k">{__t('调用总数')}</div>
            <div className="v">{headline.calls}</div>
            <div className="delta flat">
              {headline.avgMs ? __tf('{a} 次模型调用 · 平均 {b}ms', { a: headline.byKind.llm ?? 0, b: headline.avgMs }) : __t('暂无调用')}
            </div>
          </div>
        </div>
        <div className="metric-cell">
          <span className="quick-icon" style={{ width: 34, height: 34 }}>
            <Sparkles size={15} />
          </span>
          <div className="metric-info">
            <div className="k">{__t('模型用量')}</div>
            <div className="v">¥{headline.cost.toFixed(3)}</div>
            <div className="delta flat">
              {__tf('{n} tokens · {m} 个模型', { n: (headline.tokens / 1000).toFixed(1) + 'k', m: headline.models })}
            </div>
          </div>
        </div>
        <div className="metric-cell">
          <span className="quick-icon" style={{ width: 34, height: 34 }}>
            <ShieldCheck size={15} />
          </span>
          <div className="metric-info">
            <div className="k">{__t('引用校验')}</div>
            <div className="v">
              {headline.verified}
              <small>{__tf('/{n} 已验证', { n: headline.claimsTotal })}</small>
            </div>
            <div className="delta flat">
              {headline.invalid ? __tf('{n} 条引用无效', { n: headline.invalid }) : __t('暂无无效引用')}
            </div>
          </div>
        </div>
        <div className="metric-cell">
          <span className="quick-icon" style={{ width: 34, height: 34 }}>
            <GitBranch size={15} />
          </span>
          <div className="metric-info">
            <div className="k">{__t('待投影事件')}</div>
            <div className="v">{headline.pendingOutbox}</div>
            <div className="delta flat">{__t('业务库 → 溯源库 · 幂等')}</div>
          </div>
        </div>
      </div>

      {headline.empty && (
        <div className="callout info" style={{ marginTop: 12 }}>
          {__t('还没有任何调用记录。跑一场面试后，这里会按时间线列出每一次模型与工具调用，并可逐条追溯到原始上下文。')}
        </div>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { key: 'waterfall', label: '调用链瀑布图', icon: <Waves size={13} /> },
          { key: 'graph', label: '谱系图', icon: <Network size={13} /> },
          { key: 'citations', label: '引用校验', count: headline.invalid || undefined, icon: <ShieldCheck size={13} /> },
          { key: 'stats', label: '来源使用统计', icon: <BarChart3 size={13} /> },
          { key: 'search', label: '全文搜索', icon: <Search size={13} /> },
        ]}
      />

      <div style={{ marginTop: 16 }}>
        {tab === 'waterfall' && (
          <>
            <div className="wf-card">
              <div className="wf-toolbar">
                <Segmented
                  value={callKind}
                  onChange={(v) => setCallKind(v)}
                  size="sm"
                  options={[
                    { value: 'all', label: '全部' },
                    { value: 'llm', label: '模型' },
                    { value: 'tool', label: '工具' },
                    { value: 'capability', label: '能力' },
                  ]}
                />
                <span className="tiny">
                  {headline.calls
                    ? __tf('{n} 条调用 · 按开始时间排列', { n: headline.calls })
                    : __t('暂无调用记录')}
                </span>
                <div className="wf-legend">
                  <span>
                    <i style={{ background: 'var(--violet)' }} /> 模型
                  </span>
                  <span>
                    <i style={{ background: 'var(--info)' }} /> 工具
                  </span>
                  <span>
                    <i style={{ background: 'var(--ok)' }} /> 能力
                  </span>
                </div>
              </div>

              {stages.length > 0 && (
                <div className="chain-strip" title={__t('调用链概览')}>
                  {stages.map((s, i) => (
                    <span className="chain-stage" key={`${s.agent}-${i}`}>
                      {i > 0 && <ChevronRight size={11} />}
                      <span className="chain-name">{localizeGroup(s.agent)}</span>
                      {s.count > 1 && <span className="chain-x">×{s.count}</span>}
                      <span className="chain-meta">
                        {formatSec(s.dur)}
                        {s.cost > 0 ? ` · ¥${s.cost.toFixed(3)}` : ''}
                      </span>
                    </span>
                  ))}
                </div>
              )}

              <div className="wf-scale">
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} style={{ left: `${(i / 4) * 100}%` }}>
                    {formatSec((spanMs * i) / 4)}
                  </span>
                ))}
              </div>

              <div className="wf-body">
                {calls.map((c, i) => {
                  const prevGroup = i > 0 ? calls[i - 1].group : null
                  const showGroup = c.group !== prevGroup
                  const agg = groupAgg.get(c.group)
                  return (
                    <div key={c.id}>
                      {showGroup && (
                        <div className="wf-group">
                          <span>{localizeGroup(c.group)}</span>
                          {agg && (
                            <span className="wf-group-agg">
                              {__tf('{n} 次调用 · {s} · {t} tokens', { n: agg.n, s: formatSec(agg.dur), t: fmtK(agg.tokens) })}
                            </span>
                          )}
                        </div>
                      )}
                      <div
                        className={`wf-row ${selected?.id === c.id ? 'selected' : ''}`}
                        onClick={() => setSelected(c)}
                      >
                        <div className="wf-label">
                          <span className="wf-seq">#{c.seq}</span>
                          <span className={`wf-icon ${c.kind}`}>
                            {c.kind === 'llm' ? <Sparkles size={10} /> : c.kind === 'tool' ? <Terminal size={10} /> : <Layers size={10} />}
                          </span>
                          <span className="wf-name">{c.name}</span>
                          {!c.ok && <span className="wf-err">{__t('失败')}</span>}
                        </div>
                        <div className="wf-track">
                          <span
                            className={`wf-bar ${c.kind === 'tool' ? 'tool' : c.kind === 'capability' ? 'cap' : ''}`}
                            style={{
                              left: `${Math.min(99, (c.start / spanMs) * 100)}%`,
                              width: `${Math.max(0.6, (c.dur / spanMs) * 100)}%`,
                            }}
                          />
                        </div>
                        <div className="wf-meta">
                          <span className="ms">{(c.dur / 1000).toFixed(2)}s</span>
                          <span>{c.tokens > 0 ? `${fmtK(c.inTokens)}→${fmtK(c.outTokens)}` : c.cost > 0 ? `¥${c.cost.toFixed(3)}` : __t('本地')}</span>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {selected && (
              <div className="wf-detail">
                <div className="wf-detail-head">
                  <div className="grow">
                    <div className="row gap-2 wrap">
                      <span className={`wf-icon ${selected.kind}`} style={{ width: 22, height: 22 }}>
                        {selected.kind === 'llm' ? <Sparkles size={11} /> : <Terminal size={11} />}
                      </span>
                      <span className="t">{selected.name}</span>
                      <Chip tone={selected.kind === 'llm' ? 'violet' : selected.kind === 'tool' ? 'info' : 'ok'}>
                        {kindLabel[selected.kind]}
                      </Chip>
                      <Chip>{selected.agent}</Chip>
                      {selected.model && <Chip tone="violet">{selected.model}</Chip>}
                      {selected.outbound && <Chip tone="warn">外发 · {selected.outbound}</Chip>}
                    </div>
                    <div className="row gap-4" style={{ marginTop: 7, fontFamily: 'var(--font-mono)', fontSize: 9.5, color: 'var(--ink-3)' }}>
                      <span>duration {(selected.dur / 1000).toFixed(2)}s</span>
                      <span>tokens {selected.tokens || '—'}</span>
                      <span>cost {selected.cost > 0 ? `¥${selected.cost.toFixed(3)}` : '¥0.000'}</span>
                      <span>start {selected.start}ms</span>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant={payloadFull ? 'primary' : 'outline'}
                    onClick={() => {
                      if (payloadState === 'missing') {
                        toast({ title: '完整负载不可用', desc: '当前后端进程还没有负载接口，重启后端后即可加载。' })
                        return
                      }
                      setPayloadFull((v) => !v)
                    }}
                  >
                    {payloadFull ? __t('收起完整负载') : __t('展开完整负载')}
                  </Button>
                </div>
                <div className="wf-detail-body">
                  <div className="wf-pane">
                    <div className="wf-pane-title">
                      输入与上下文 <span className="n">{selected.context.length} 个引用</span>
                    </div>
                    <div className="prompt-box" style={payloadFull ? { maxHeight: 520 } : undefined}>
                      {payloadState === 'loading'
                        ? __t('加载完整负载…')
                        : payloadState === 'missing'
                          ? __t('完整负载未取到：重启后端后可查看。')
                          : payload?.request || __t('该调用未记录提示词负载')}
                    </div>
                    <div className="ctx-chips" style={{ marginTop: 10 }}>
                      {selected.context.map((c, i) => (
                        <span className="src" key={`${c}-${i}`}>
                          <span className="src-dot" style={{ background: c.startsWith('K') ? 'var(--info)' : c.startsWith('W') ? 'var(--ok)' : c.startsWith('A') ? 'var(--ink-3)' : 'var(--brass)' }} />
                          {c}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="wf-pane">
                    <div className="wf-pane-title">
                      输出 <span className="n">已脱敏</span>
                    </div>
                    <div className="prompt-box" style={payloadFull ? { maxHeight: 520 } : undefined}>
                      {payloadState === 'loading'
                        ? __t('加载完整负载…')
                        : payloadState === 'missing'
                          ? __t('完整负载未取到：重启后端后可查看。')
                          : payload?.response || __t('该调用未记录输出负载')}
                    </div>
                    <div className="row gap-2" style={{ marginTop: 10 }}>
                      <Chip tone="ok">已写入溯源库</Chip>
                      <Chip>节点 {selected.id}</Chip>
                      <button className="section-link" style={{ marginLeft: 'auto' }} onClick={() => setTab('graph')}>
                        在谱系图中查看 <ChevronRight size={11} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'graph' && (
          <>
            <div className="card" style={{ marginBottom: 14 }}>
              <div className="card-head">
                <div>
                  <div className="card-title">谱系图</div>
                  <div className="card-sub">从模型调用出发，追溯生成物、结论与原文来源 · 点击节点高亮路径</div>
                </div>
                <div className="row gap-2">
                  <Chip tone="violet">LlmCall</Chip>
                  <Chip tone="brass">Artifact</Chip>
                  <Chip tone="info">Claim</Chip>
                  <Chip tone="ok">Source</Chip>
                </div>
              </div>
              {focusNode && (
                <div className="tiny" style={{ padding: '6px 2px 0', color: 'var(--ink-4)' }}>
                  {__tf('聚焦 {id}：显示 1 个节点与最多 12 条连接', { id: focusNode })}
                  {dagTruncated > 0 ? ` · ${__tf('另有 {n} 条连接未显示', { n: dagTruncated })}` : ''}
                </div>
              )}
              {graphMeta.truncated && (
                <div className="callout warn" style={{ marginBottom: 8, fontSize: 10.5 }}>
                  {__tf('图谱较大：显示 {shown} / {total} 个节点。输入节点 ID 定位可以看更完整的子图。', { shown: graphMeta.shown, total: graphMeta.total })}
                </div>
              )}
              <LineageDag
                nodes={dagNodes}
                edges={dagEdges}
                selected={dagSelected}
                onSelect={(id) => {
                  setDagSelected(id)
                  setDagOpen(true)
                }}
              />
            </div>

            <div className="grid grid-12">
              <div className="card span-7 card-pad">
                <div className="panel-head">
                  <h3>路径摘要</h3>
                  <span className="tag-square">递归 CTE</span>
                </div>
                <div className="col gap-2">
                  {[
                    '评分 · 第 2 题（QuestionScore）',
                    '└ 结论：大内存 fork 延迟 → 部分支持',
                    '  └ 来源：L01 · 模型知识（deepseek-v4-pro）',
                    '    └ 调用：judge.score · 2026-11-17 21:58',
                  ].map((l) => (
                    <div key={l} className="mono" style={{ fontSize: 10.5, color: l.startsWith('└') ? 'var(--ink-2)' : 'var(--ink-1)', paddingLeft: l.startsWith('  └') ? 16 : 0 }}>
                      {l}
                    </div>
                  ))}
                </div>
                <Callout tone="warn" style={{ marginTop: 14 }}>
                  这条路径终止于模型知识，知识库中没有对应原文。报告里会显示「未经资料验证」。
                </Callout>
              </div>
              <div className="card span-5 card-pad">
                <div className="panel-head">
                  <h3>节点详情</h3>
                </div>
                {dagNode ? (
                  <>
                    <div className="metric-row">
                      <span className="k">节点</span>
                      <span className="v">{dagNode.id}</span>
                    </div>
                    <div className="metric-row">
                      <span className="k">类型</span>
                      <span className="v">{dagNode.kind}</span>
                    </div>
                    <div className="metric-row">
                      <span className="k">标签</span>
                      <span className="v">{dagNode.label}</span>
                    </div>
                    <div className="metric-row">
                      <span className="k">元数据</span>
                      <span className="v">{dagNode.sub}</span>
                    </div>
                    <Button size="sm" variant="outline" block style={{ marginTop: 12 }} onClick={() => setTab('waterfall')}>
                      跳到对应调用
                    </Button>
                  </>
                ) : (
                  <div className="empty">点击图谱中的节点查看详情</div>
                )}
              </div>
            </div>
          </>
        )}

        {tab === 'citations' && (
          <>
            <div className="filter-bar">
              <Segmented
                value={citeFilter}
                onChange={(v) => setCiteFilter(v)}
                size="sm"
                options={[
                  { value: 'all', label: __tf('全部 {n}', { n: lineageClaims.length }) },
                  {
                    value: 'bad',
                    label: __tf('无效 / 不支持 {n}', { n: lineageClaims.filter((x) => x.status === '不支持' || x.status === '引用无效').length }),
                  },
                  {
                    value: 'unverified',
                    label: __tf('未验证 {n}', { n: lineageClaims.filter((x) => x.status === '未验证' || x.status === '部分支持').length }),
                  },
                ]}
              />
              <div className="filter-spacer" />
              <span className="tiny">按智能体、提示词版本筛选 · 用于调优</span>
              <Button size="sm" variant="outline" onClick={() => toast({ title: '已补做蕴含校验', desc: '结果作为新版本写入溯源库，不覆盖原记录。' })}>
                补做校验
              </Button>
            </div>

            <div className="card">
              <div className="card-head">
                <div>
                  <div className="card-title">引用校验结果</div>
                  <div className="card-sub">代码校验上下文清单 + 可选蕴含校验</div>
                </div>
                <div className="row gap-2">
                  <Chip tone="warn">未开启蕴含校验</Chip>
                  <Chip tone="ok">片段级校验已执行</Chip>
                </div>
              </div>
              <div className="card-body" style={{ paddingTop: 4 }}>
                {claims.map((c) => (
                  <div className="cite-row" key={c.id}>
                    <div className="cite-main">
                      <div className="row gap-2" style={{ marginBottom: 4 }}>
                        <span className={`tag-square`} style={{ minWidth: 42 }}>
                          {c.artifact}
                        </span>
                        <Chip
                          tone={
                            c.status === '已验证'
                              ? 'ok'
                              : c.status === '部分支持'
                                ? 'warn'
                                : c.status === '未验证'
                                  ? 'violet'
                                  : 'bad'
                          }
                        >
                          {c.status}
                        </Chip>
                      </div>
                      <div className="cite-claim">{c.claim}</div>
                      <div className="cite-ref">{c.source}</div>
                    </div>
                    <div className="row gap-2" style={{ alignSelf: 'center' }}>
                      <button
                        className="section-link"
                        onClick={() => {
                          setTab('graph')
                          setDagSelected(c.id)
                        }}
                      >
                        查看谱系 <ChevronRight size={11} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-2" style={{ marginTop: 16 }}>
              <div className="card card-pad">
                <div className="panel-head">
                  <h3>无效引用的原因</h3>
                  <Chip tone="bad">1 条</Chip>
                </div>
                <div className="tiny" style={{ lineHeight: 1.7 }}>
                  引用 ID <span className="mono">K99</span> 不在该次调用的上下文清单中。代码判定为无效引用，结论降级为模型知识并标记「引用无效」。
                </div>
                <div className="prompt-box" style={{ marginTop: 12, maxHeight: 100 }}>
                  {`{ "claim": "线程池应当暴露活跃线程数与拒绝次数", "sources": ["K99"], "context": ["K07","K09","K12"] }`}
                </div>
              </div>
              <div className="card card-pad">
                <div className="panel-head">
                  <h3>建议</h3>
                </div>
                <div className="col gap-2 tiny" style={{ lineHeight: 1.7 }}>
                  <div>· 在评分提示词中要求「每个结论至少一个上下文内引用」。</div>
                  <div>· 对「未验证」的模型知识结论，在报告中保留显式标注。</div>
                  <div>· 开启蕴含校验可以进一步识别「引用了但不支持」的情况。</div>
                </div>
              </div>
            </div>
          </>
        )}

        {tab === 'stats' && (
          <div className="grid grid-12">
            <div className="card span-5">
              <div className="card-head">
                <div>
                  <div className="card-title">来源类型占比</div>
                  <div className="card-sub">全部 {live?.stats?.claims?.n ?? 0} 条结论 · 近 30 天</div>
                </div>
              </div>
              <div className="card-body">
                <div className="donut-wrap">
                  <Donut data={sourceTypeStats} centerTop={String(live?.stats?.claims?.n ?? 0)} centerBottom="条结论" size={132} />
                  <div className="donut-legend">
                    {sourceTypeStats.map((s) => (
                      <div className="donut-leg-item" key={s.label}>
                        <span className="sq" style={{ background: s.color }} />
                        {s.label}
                        <span className="v">{s.value}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="card span-7">
              <div className="card-head">
                <div>
                  <div className="card-title">模型知识占比趋势</div>
                  <div className="card-sub">越低越好：说明结论更多来自可验证资料</div>
                </div>
                <Chip tone="ok">-6.2%</Chip>
              </div>
              <div className="card-body" style={{ paddingBottom: 12 }}>
                <LineChart
                  height={188}
                  labels={['1', '3', '5', '7', '9', '11', '13', '15']}
                  series={[
                    { name: '模型知识占比', color: 'var(--violet)', area: true, values: [46, 43, 41, 38, 34, 31, 27, 22] },
                    { name: '知识库引用', color: 'var(--info)', values: [38, 41, 44, 47, 51, 54, 56, 58] },
                  ]}
                />
              </div>
            </div>

            <div className="card span-7">
              <div className="card-head">
                <div>
                  <div className="card-title">被引用最多的片段</div>
                  <div className="card-sub">按引用次数排序 · 可下钻到原文</div>
                </div>
              </div>
              <div className="card-body" style={{ paddingTop: 4 }}>
                {topSources.map((s, i) => (
                  <div className="top-source" key={s.name}>
                    <span className="n">{i + 1}</span>
                    <span className="name">{s.name}</span>
                    <div style={{ width: 120 }}>
                      <div className="progress sm">
                        <div className="progress-bar" style={{ width: `${(s.hits / Math.max(1, topSources[0]?.hits ?? 1)) * 100}%` }} />
                      </div>
                    </div>
                    <span className="hits">{s.hits}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="card span-5 card-pad">
              <div className="panel-head">
                <h3>检索健康度</h3>
                <Chip tone="ok">良好</Chip>
              </div>
              <div className="metric-row">
                <span className="k">从未被召回的片段</span>
                <span className="v">1,842 / 10,900</span>
              </div>
              <div className="metric-row">
                <span className="k">检索不足率</span>
                <span className="v">6.4%</span>
              </div>
              <div className="metric-row">
                <span className="k">引用回跳成功率</span>
                <span className="v" style={{ color: 'var(--ok)' }}>100%</span>
              </div>
              <div className="metric-row">
                <span className="k">网页来源站点</span>
                <span className="v">redis.io · 71%</span>
              </div>
              <Button size="sm" variant="outline" block style={{ marginTop: 12 }} icon={<BarChart3 size={12} />} onClick={() => toast({ title: 'kb eval', desc: '用 42 条标注查询评测检索质量：NDCG@5 0.81，MRR 0.76。' })}>
                运行检索评测
              </Button>
            </div>
          </div>
        )}

        {tab === 'search' && (
          <>
            <div className="console-query" style={{ marginBottom: 14 }}>
              <Search size={15} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="全文搜索提示词、输出、调用 ID、引用 ID…"
              />
              <span className="kbd">↵</span>
            </div>
            <div className="filter-bar">
              <Chip tone="brass">FTS5</Chip>
              <span className="tiny">在 lineage.db 的大文本字段上建立全文索引</span>
              <div className="filter-spacer" />
              <span className="tiny">{searching ? '搜索中…' : `命中 ${searchHits.length} 条 · ${searchMs}ms`}</span>
            </div>
            <div className="card">
              <div className="card-body" style={{ paddingTop: 4 }}>
                {searchHits.map((r) => (
                  <button
                    key={`${r.id}-${r.type}`}
                    className="cite-row"
                    style={{ width: '100%', textAlign: 'left' }}
                    onClick={() => {
                      setTab('waterfall')
                      const target = lineageCalls.find((c) => c.id === r.id)
                      if (target) setSelected(target)
                    }}
                  >
                    <div className="cite-main">
                      <div className="row gap-2" style={{ marginBottom: 4 }}>
                        <span className="tag-square">{r.type}</span>
                        <span className="mono" style={{ fontSize: 10, color: 'var(--ink-2)' }}>{r.call}</span>
                        <span className="mono" style={{ fontSize: 9, color: 'var(--ink-4)', marginLeft: 'auto' }}>{r.id}</span>
                      </div>
                      <div className="cite-claim">{r.text}</div>
                    </div>
                    <ChevronRight size={14} style={{ color: 'var(--ink-4)', alignSelf: 'center' }} />
                  </button>
                ))}
              </div>
            </div>
            <div className="callout info" style={{ marginTop: 14 }}>
              所有负载在落盘前做密钥脱敏。保留期限到期后只保留节点、边与上下文清单，依据标注不受影响。
            </div>
          </>
        )}
      </div>

      <div style={{ marginTop: 16 }} className="row-between">
        <span className="tiny">
          溯源骨架永久保留 · 完整负载保留 90 天 · 投影器正常运行
        </span>
        <button className="section-link" onClick={() => navigate('settings')}>
          调整保留策略 <ArrowUpRight size={12} />
        </button>
      </div>

      <Drawer open={dagOpen} onClose={() => setDagOpen(false)} title={dagNode?.label ?? '节点详情'} subtitle={dagNode?.sub}>
        <div className="metric-row">
          <span className="k">节点 ID</span>
          <span className="v">{dagNode?.id}</span>
        </div>
        <div className="metric-row">
          <span className="k">节点类型</span>
          <span className="v">{dagNode?.kind}</span>
        </div>
        <div className="metric-row">
          <span className="k">{__t('入边')} · {__t('被引用')}</span>
          <span className="v">{dagEdges.filter((e) => e.to === dagNode?.id).length}</span>
        </div>
        <div className="metric-row">
          <span className="k">{__t('出边')} · {__t('引用了')}</span>
          <span className="v">{dagEdges.filter((e) => e.from === dagNode?.id).length}</span>
        </div>
        <div className="callout info" style={{ marginTop: 14 }}>
          谱系查询使用递归 CTE，从当前节点向上追溯到全部来源，向下展开所有派生物。
        </div>
        <div className="row gap-2" style={{ marginTop: 14 }}>
          <Button size="sm" variant="outline" block icon={<Copy size={12} />} onClick={() => toast({ title: '已复制节点 ID', desc: dagNode?.id })}>
            复制 ID
          </Button>
          <Button size="sm" variant="outline" block icon={<ExternalLink size={12} />} onClick={() => setDagOpen(false)}>
            在图中定位
          </Button>
        </div>
      </Drawer>
    </div>
  )
}
