import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  Play,
  RefreshCw,
  Sparkles,
  Terminal,
  Zap } from 'lucide-react'
import { __t } from '../i18n'
import { navigate } from '../state'
import { Button, Callout, Chip, useToast } from '../components/ui'
import { api, streamSessionEvents, type LiveEvent } from '../api/client'

interface Health {
  ok: boolean
  mock: boolean
  dataDir: string
  host?: string
  port?: number
  agents: { id: string; name: string; tier: string; tools: string[]; interactive: boolean }[]
  skills: { name: string; description: string; tools: string[] }[]
  providers: { id: string; name: string; protocol: string; enabled: boolean; hasKey: boolean }[]
}

const eventSummary = (e: LiveEvent) => {
  switch (e.type) {
    case 'text.delta':
      return String(e.delta ?? '').slice(0, 120)
    case 'text.done':
      return String(e.text ?? '').slice(0, 160)
    case 'tool.started':
      return `${e.name} ${JSON.stringify(e.args ?? {}).slice(0, 140)}`
    case 'tool.finished':
      return `${e.name} · ${e.ok ? 'ok' : 'error'} · ${e.summary ?? ''}`
    case 'context.assembled':
      return `${e.agent} · ${e.tokens} tokens · ${Array.isArray(e.manifest) ? e.manifest.length : 0} refs`
    case 'usage':
      return `${e.engine}/${e.model} · ${e.inputTokens}→${e.outputTokens} tok`
    case 'interrupt.requested':
      return `${e.kind} · awaiting candidate`
    case 'decision':
      return `${e.by} → ${e.action} · coverage ${Math.round((e.coverage ?? 0) * 100)}%`
    case 'SessionConfigured':
      return `${e.title}`
    case 'QuestionAsked':
    case 'FollowUpAsked':
      return String(e.text ?? e.stem ?? '').slice(0, 160)
    case 'ScoreSubmitted':
      return `score ${e.score?.score ?? e.score}`
    case 'ReportReady':
      return `report ${e.report?.score ?? ''}`
    default:
      return JSON.stringify(e).slice(0, 150)
  }
}

const typeTone = (type: string) => {
  if (type.startsWith('tool.')) return 'info'
  if (type.startsWith('text.')) return 'ok'
  if (type === 'decision' || type === 'interrupt.requested') return 'brass'
  if (type.includes('error')) return 'bad'
  if (type.startsWith('run.')) return 'violet'
  return 'neutral'
}

export default function Kernel() {
  const toast = useToast()
  const [health, setHealth] = useState<Health | null>(null)
  const [loading, setLoading] = useState(true)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [state, setState] = useState<any>(null)
  const [events, setEvents] = useState<LiveEvent[]>([])
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<any>(null)
  const [calls, setCalls] = useState<any[]>([])
  const [claims, setClaims] = useState<any[]>([])
  const abortRef = useRef<AbortController | null>(null)
  const consoleRef = useRef<HTMLDivElement>(null)
  const lastSeq = useRef(0)
  const [connected, setConnected] = useState(false)

  const loadHealth = useCallback(async () => {
    setLoading(true)
    try {
      const h = await api.health()
      setHealth(h)
    } catch {
      setHealth(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadHealth()
    return () => abortRef.current?.abort()
  }, [loadHealth])

  useEffect(() => {
    const el = consoleRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [events.length])

  const connect = (sid: string) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    let cancelled = false
    controller.signal.addEventListener('abort', () => { cancelled = true })
    // A dropped stream used to freeze the console silently while the status light stayed
    // green. Reconnect with backoff, resuming from the last seq so nothing is lost or duped.
    const loop = async () => {
      let retry = 0
      while (!cancelled) {
        try {
          await streamSessionEvents(
            sid,
            'debug',
            (e) => {
              lastSeq.current = Math.max(lastSeq.current, e.seq)
              setEvents((prev) => (prev.some((x) => x.seq === e.seq) ? prev : [...prev.slice(-400), e]))
              if (e.type === 'ReportReady') setReport(e.report)
            },
            controller.signal,
            lastSeq.current,
            () => setConnected(true),
          )
          setConnected(false)
        } catch (err: any) {
          setConnected(false)
          if (err?.status === 401) break
        }
        if (cancelled) break
        retry += 1
        await new Promise((r) => setTimeout(r, Math.min(4000, 500 * retry)))
      }
    }
    void loop()
  }

  const start = async () => {
    setBusy(true)
    setReport(null)
    setCalls([])
    setClaims([])
    setEvents([])
    lastSeq.current = 0
    try {
      const out = await api.start({
        type: 'fundamentals',
        mode: 'practice',
        durationMin: 20,
        counts: { fundamentals: 2, project: 0, coding: 0 },
        services: { debug: true, verifyCitations: true },
      })
      setSessionId(out.sessionId)
      setState(null)
      connect(out.sessionId)
      toast({ title: '内核运行已启动', desc: '题目准备中，就绪后自动显示', tone: 'ok' })
    } catch (e: any) {
      toast({ title: '内核未连接', desc: String(e?.message ?? e).slice(0, 160) })
    } finally {
      setBusy(false)
    }
  }

  // POST /sessions returns before questions are prepared; poll like LiveInterview does.
  useEffect(() => {
    if (!sessionId || state?.questions?.length || state?.phase === 'paused' || state?.phase === 'failed') return
    const id = window.setInterval(async () => {
      try {
        const out = await api.session(sessionId)
        const st = out.session.state
        if (st?.questions?.length || st?.phase === 'paused' || st?.phase === 'failed') setState(st)
      } catch {
        /* keep polling */
      }
    }, 1200)
    return () => window.clearInterval(id)
  }, [sessionId, state?.questions?.length, state?.phase])

  const submit = async () => {
    if (!sessionId || !answer.trim()) return
    setBusy(true)
    try {
      const out = await api.answer(sessionId, answer)
      setState(out.state)
      setAnswer('')
      if (out.report) setReport(out.report)
      const c = await api.calls(sessionId)
      setCalls(c.calls ?? [])
      setClaims((await api.claims()).claims ?? [])
      if (out.done) toast({ title: '内核评分完成', desc: `总分 ${out.report?.score ?? '-'}`, tone: 'ok' })
    } catch (e: any) {
      toast({ title: '提交失败', desc: String(e?.message ?? e).slice(0, 160) })
    } finally {
      setBusy(false)
    }
  }

  const finish = async () => {
    if (!sessionId) return
    setBusy(true)
    try {
      const out = await api.end(sessionId)
      setState(out.state)
      setReport(out.report)
      const c = await api.calls(sessionId)
      setCalls(c.calls ?? [])
      setClaims((await api.claims()).claims ?? [])
    } finally {
      setBusy(false)
    }
  }

  const current = state ? state.questions?.[state.index] : null
  const summary = useMemo(() => {
    const counts = new Map<string, number>()
    for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1)
    return counts
  }, [events])

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">
            Agent Kernel · {health?.host ? `${health.host}:${health.port}` : 'localhost:8787'}
          </div>
          <h1 className="page-title">Agent 内核</h1>
          <p className="page-sub">
            真实运行的 Agent Kernel：会话图、智能体循环、工具运行时、上下文清单、溯源账本与事件流。所有运行都在本地 Agent Host 中真实执行。
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<RefreshCw size={14} />} onClick={loadHealth} loading={loading}>
            重新连接
          </Button>
          <Button variant="primary" icon={<Play size={14} />} onClick={start} disabled={!health || busy}>
            运行一次内核会话
          </Button>
        </div>
      </div>

      {!health && !loading && (
        <Callout tone="warn" icon={<AlertCircle size={14} />}>
          本地 Agent Host 未连接。在项目目录运行 <span className="mono">pnpm server</span>（默认 http://127.0.0.1:8787），然后点击「重新连接」。
        </Callout>
      )}

      {health && (
        <div className="stat-strip">
          <div className="stat-cell">
            <div className="slice-label">宿主</div>
            <div className="stat-value" style={{ fontSize: 20, color: 'var(--ok)' }}>
              已连接
            </div>
            <div className="hint mono">
              {health?.host ? `${health.host}:${health.port}` : '127.0.0.1:8787'} ·{' '}
              {health.mock ? 'mock provider' : (health.providers ?? []).some((x: any) => x.hasKey) ? '配置供应商' : '尚无可用 Key'}
            </div>
          </div>
          <div className="stat-cell">
            <div className="slice-label">智能体</div>
            <div className="stat-value">{health.agents.length}</div>
            <div className="hint">Planner · Interviewer · Analyst · Judge · Coach</div>
          </div>
          <div className="stat-cell">
            <div className="slice-label">Skill / 工具</div>
            <div className="stat-value">
              {health.skills.length}
              <span className="unit">/ 10</span>
            </div>
            <div className="hint">渐进式加载 · 按会话激活</div>
          </div>
          <div className="stat-cell">
            <div className="slice-label">事件</div>
            <div className="stat-value">{events.length}</div>
            <div className="hint">{summary.get('tool.started') ?? 0} 次工具调用 · {summary.get('usage') ?? 0} 次模型调用</div>
          </div>
        </div>
      )}

      <div className="kernel-layout">
        <div className="col gap-4">
          <div className="card kernel-console">
            <div className="card-head">
              <div>
                <div className="card-title">实时事件流</div>
                <div className="card-sub">
                  {sessionId ? `session ${sessionId} · SSE · Last-Event-ID 可续传` : '尚未启动运行；启动后会在这里显示候选人与调试事件'}
                </div>
              </div>
              <div className="row gap-2">
                <span className={`status-dot ${sessionId && connected ? 'ok live' : 'idle'}`} />
                <span className="tiny">{sessionId ? (connected ? 'streaming' : 'reconnecting') : 'idle'}</span>
              </div>
            </div>
            <div className="kernel-events" ref={consoleRef}>
              {events.length === 0 && (
                <div className="empty" style={{ padding: 40 }}>
                  <Terminal size={20} />
                  <span>运行一次会话，观察 Planner → Question Smith → Interviewer 的循环。</span>
                </div>
              )}
              {events.map((e) => (
                <div className="kernel-event" key={e.seq}>
                  <span className="ke-seq mono">{e.seq}</span>
                  <Chip tone={typeTone(e.type) as any}>{e.type}</Chip>
                  <span className="ke-summary">{eventSummary(e)}</span>
                  <span className="ke-time mono">{new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                </div>
              ))}
            </div>
            <div className="kernel-controls">
              {!sessionId ? (
                <Button variant="primary" icon={<Play size={14} />} onClick={start} disabled={busy}>
                  {busy ? '启动中…' : '启动内核运行'}
                </Button>
              ) : (
                <>
                  <div className="grow">
                    <div className="tiny" style={{ marginBottom: 4 }}>
                      {state?.phase === 'ended' ? '本场已结束' : current ? `当前题 · ${current.topic} · 第 ${state.index + 1}/${state.questions.length} 题` : '等待作答'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-1)', lineHeight: 1.5 }}>
                      {(current?.stem ?? (report ? '报告已生成，可在溯源面板查看调用链。' : '')).slice(0, 180)}
                    </div>
                  </div>
                  {state?.phase !== 'ended' && (
                    <>
                      <input
                        className="input"
                        style={{ width: 280 }}
                        placeholder="输入你的回答…"
                        value={answer}
                        onChange={(e) => setAnswer(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && submit()}
                      />
                      <Button variant="primary" onClick={submit} disabled={busy || !answer.trim()}>
                        {busy ? '分析中…' : '提交作答'}
                      </Button>
                      <Button variant="outline" onClick={finish} disabled={busy}>
                        结束并评分
                      </Button>
                    </>
                  )}
                  {report && (
                    <Button variant="outline" icon={<CheckCircle2 size={14} />} onClick={() => setReport(report)}>
                      报告 {report.score}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <div>
                <div className="card-title">智能体与工具</div>
                <div className="card-sub">每个智能体有独立的上下文与工具白名单</div>
              </div>
              <Chip tone="violet">
                <GitBranch size={10} /> Agent Loop
              </Chip>
            </div>
            <div className="kernel-agents">
              {(health?.agents ?? []).map((a) => (
                <div className="kernel-agent" key={a.id}>
                  <div className="ka-head">
                    <span className="ka-dot" />
                    <span className="ka-name">{a.name}</span>
                    <Chip>{a.tier}</Chip>
                  </div>
                  <div className="ka-tools mono">{a.tools.length ? a.tools.join(' · ') : 'no tools'}</div>
                  <div className="ka-meta">{__t(a.interactive ? '交互式 · 产生 await_answer 中断' : '结构化输出 · 无副作用')}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <aside className="col gap-4">
          <div className="card card-pad">
            <div className="panel-head">
              <h3>内核能力</h3>
              <Chip tone="ok" dot>
                {health?.ok ? 'healthy' : 'offline'}
              </Chip>
            </div>
            <div className="metric-row">
              <span className="k">会话图</span>
              <span className="v">Planning → Round → Judging → Coaching</span>
            </div>
            <div className="metric-row">
              <span className="k">事件存储</span>
              <span className="v">append-only · SQLite</span>
            </div>
            <div className="metric-row">
              <span className="k">检查点</span>
              <span className="v">每一步 · 可恢复</span>
            </div>
            <div className="metric-row">
              <span className="k">溯源</span>
              <span className="v">outbox → lineage.db</span>
            </div>
            <div className="metric-row">
              <span className="k">供应商</span>
              <span className="v">
                {health?.mock
                  ? 'mock（离线确定性）'
                  : (health?.providers ?? []).some((x: any) => x.hasKey)
                    ? __t('已配置')
                    : __t('未配置 Key')}
              </span>
            </div>
            <div className="row gap-2" style={{ marginTop: 12 }}>
              <Button size="sm" variant="outline" block icon={<GitBranch size={12} />} onClick={() => navigate('lineage')}>
                打开溯源调试台
              </Button>
            </div>
          </div>

          <div className="card card-pad">
            <div className="panel-head">
              <h3>Skill</h3>
              <Chip>{health?.skills.length ?? 0}</Chip>
            </div>
            {(health?.skills ?? []).map((s) => (
              <div className="kernel-skill" key={s.name}>
                <Sparkles size={12} style={{ color: 'var(--brass)' }} />
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 550 }}>{s.name}</div>
                  <div className="tiny" style={{ marginTop: 2, lineHeight: 1.5 }}>
                    {s.description}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="card card-pad">
            <div className="panel-head">
              <h3>最近调用</h3>
              <Chip>{calls.length}</Chip>
            </div>
            {calls.length === 0 && <div className="tiny">提交一次作答后显示调用链。</div>}
            {calls.slice(-6).map((c) => (
              <div className="kernel-call" key={c.id}>
                <Chip tone={c.agent === 'judge' ? 'warn' : 'violet'}>{c.agent}</Chip>
                <span className="mono">{c.model}</span>
                <span className="tiny" style={{ marginLeft: 'auto' }}>
                  {c.duration_ms}ms
                </span>
              </div>
            ))}
            <div className="row gap-2" style={{ marginTop: 10 }}>
              <span className="tiny">{claims.filter((c) => c.status === 'verified').length} verified</span>
              <span className="tiny">{claims.filter((c) => c.status === 'invalid').length} invalid</span>
            </div>
          </div>

          {report && (
            <div className="card card-pad">
              <div className="panel-head">
                <h3>本场报告</h3>
                <Chip tone="brass">{report.score}</Chip>
              </div>
              <div className="display" style={{ fontSize: 22, color: 'var(--brass)' }}>
                {report.verdict}
              </div>
              <p className="tiny" style={{ marginTop: 6, lineHeight: 1.6 }}>
                {report.summary}
              </p>
              <div className="callout" style={{ marginTop: 10, fontSize: 10 }}>
                <Zap size={12} /> 报告由 Coach 生成，评分证据已写入 lineage.db。
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
