import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Download,
  GitBranch,
  Lightbulb,
  ListChecks,
  Loader2,
  MessageCircle,
  Minus,
  RefreshCw,
  Sparkles,
  Target,
  X,
} from 'lucide-react'
import { navigate } from '../state'
import type { SessionReport } from '../api/types'
import { Button, Callout, Chip, Modal, Select, Tabs, useToast } from '../components/ui'
import { useConfirm } from '../components/confirm'
import { Radar, Ring } from '../components/charts'
import { CiteText } from '../components/cite-text'
import { api } from '../api/client'
import { __t, __tf } from '../i18n'

const pad = (n: number) => String(n).padStart(2, '0')
const fmt = (s: number) => `${pad(Math.floor(s / 60))}:${pad(s % 60)}`

function SourceChip({
  source,
  onOpen,
  sessionId,
}: {
  source: any
  onOpen?: (source: any) => void
  sessionId?: string
}) {
  const kind = source.kind ?? 'kb'
  const label = source.label ?? source.id
  const toLineage = () => sessionId && source.id && navigate(`lineage/${sessionId}?focus=${encodeURIComponent(source.id)}`)
  return (
    <span
      className={`src ${kind}`}
      title={kind === 'web' ? `${label} · ${__t('点击查看本地快照')}` : sessionId ? `${label} · ${__t('点击在溯源调试台定位')}` : label}
      style={{ cursor: 'pointer' }}
      role="link"
      tabIndex={0}
      onClick={kind === 'web' ? () => onOpen?.(source) : toLineage}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (kind === 'web') onOpen?.(source)
        else toLineage()
      }}
    >
      <span className="src-dot" />
      {label}
    </span>
  )
}

export default function LiveReport({ sessionId }: { sessionId: string }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [session, setSession] = useState<any>(null)
  const [webSnap, setWebSnap] = useState<any>(null)
  const [report, setReport] = useState<SessionReport | null>(null)
  const [jdAnalysis, setJdAnalysis] = useState<any>(null)
  const [events, setEvents] = useState<any[]>([])
  const [calls, setCalls] = useState<any[]>([])
  const [claims, setClaims] = useState<any[]>([])
  const [tab, setTab] = useState<'summary' | 'questions' | 'timeline' | 'trace'>('summary')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [versions, setVersions] = useState<any[]>([])
  const [activeVersion, setActiveVersion] = useState(1)
  const [currentVersion, setCurrentVersion] = useState(1)
  const [rescoring, setRescoring] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [comparison, setComparison] = useState<any>(null)
  const [retryCompare, setRetryCompare] = useState<any>(null)
  const [calibOpen, setCalibOpen] = useState(false)
  const [calibText, setCalibText] = useState('')
  const [calibOut, setCalibOut] = useState<any>(null)
  const [calibBusy, setCalibBusy] = useState(false)
  const [coachFor, setCoachFor] = useState<string | null>(null)
  const [coachInput, setCoachInput] = useState('')
  const [coachThread, setCoachThread] = useState<{ role: 'user' | 'coach'; text: string }[]>([])
  const [coachBusy, setCoachBusy] = useState(false)
  const [cmpFrom, setCmpFrom] = useState(1)
  const [cmpTo, setCmpTo] = useState(1)
  const [verifying, setVerifying] = useState(false)
  const [citationCoverage, setCitationCoverage] = useState<number | null>(null)
  const [validationStats, setValidationStats] = useState<any>(null)
  const [recordings, setRecordings] = useState<{ id: string; url: string; bytes: number; createdAt: string; questionId?: string }[]>([])

  /**
   * Id → label map for inline citations. `report.citations` never existed on the wire, so the
   * chip renderer always received undefined and silently printed raw ids. The per-question
   * sources carry the labels, so the index is built from data already on screen.
   */
  const citeIndex = useMemo(() => {
    const index: Record<string, { id: string; kind?: string; label?: string }> = {}
    for (const q of report?.questions ?? []) {
      for (const src of q.sources ?? []) {
        if (src?.id) index[src.id] = { id: src.id, kind: src.kind, label: src.label }
      }
    }
    return index
  }, [report])

  /**
   * Prose cites ids the report itself does not carry (a summary claim may reference a chunk
   * that no single question's `sources` list includes). Those are resolved through the KB ref
   * endpoint, bounded, so every id in the text becomes a readable chip instead of a bare code.
   */
  const [refLabels, setRefLabels] = useState<Record<string, { id: string; kind?: string; label?: string }>>({})
  /** Everything the renderer knows: what the report carried plus what the KB resolved. */
  const mergedIndex = useMemo(() => ({ ...citeIndex, ...refLabels }), [citeIndex, refLabels])
  useEffect(() => {
    if (!report) return
    let alive = true
    const text = [
      report.summary ?? '',
      ...(report.strengths ?? []),
      ...(report.improvements ?? []),
      ...(report.questions ?? []).flatMap((q) => [q.answer ?? '', q.referenceAnswer?.text ?? '']),
    ].join('\n')
    const ids = [...new Set(text.match(/\b([KSL]\d{1,5}|S[0-9a-f]{8,12})\b/gi) ?? [])]
    const missing = ids.filter((id) => !citeIndex[id] && !refLabels[id.toUpperCase()]).slice(0, 24)
    if (!missing.length) return
    Promise.all(
      missing.map((id) =>
        api
          .kbRef(id)
          .then((r) => [id, { id, kind: 'kb' as const, label: (r.chunk as any)?.heading ?? id }] as const)
          .catch(() => null),
      ),
    ).then((pairs) => {
      if (!alive) return
      const next: Record<string, { id: string; kind?: string; label?: string }> = {}
      for (const pair of pairs) if (pair) next[pair[0]] = pair[1]
      if (Object.keys(next).length) setRefLabels((prev) => ({ ...prev, ...next }))
    })
    return () => {
      alive = false
    }
    // citeIndex is derived from report, so depending on report alone is enough.
  }, [report])

  useEffect(() => {
    api.validation(sessionId).then(setValidationStats).catch(() => setValidationStats(null))
  }, [sessionId])

  useEffect(() => {
    let alive = true
    ;(async () => {
      setLoading(true)
      try {
        const [s, r, t, c, cl, vs] = await Promise.all([
          api.session(sessionId),
          api.report(sessionId),
          api.timeline(sessionId, 'debug'),
          api.calls(sessionId),
          api.claims(),
          api.versions(sessionId),
        ])
        if (!alive) return
        setSession(s.session)
        setReport(r.report ?? s.session?.report ?? null)
        setCitationCoverage(r.report?.citationCoverage ?? s.session?.report?.citationCoverage ?? null)
        setJdAnalysis(r.jd ?? null)
        setVersions(vs.versions ?? [])
        setActiveVersion(vs.current || 1)
        setCurrentVersion(vs.current || 1)
        setEvents(t.events ?? [])
        setCalls(c.calls ?? [])
        setClaims(cl.claims ?? [])
        const first = r.report?.questions?.[0]?.questionId
        if (first) setOpen({ [first]: true })
      } catch (err: any) {
        toast({ title: '报告加载失败', desc: String(err?.message ?? err).slice(0, 160) })
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [sessionId, toast])

  useEffect(() => {
    let alive = true
    const urls: string[] = []
    api
      .recordings(sessionId)
      .then(async (d) => {
        const out: { id: string; url: string; bytes: number; createdAt: string; questionId?: string }[] = []
        for (const r of d.recordings ?? []) {
          // Unmounted mid-download: cleanup already ran, so any URL created now would leak.
          if (!alive) break
          try {
            const blob = await api.recordingAudio(r.id)
            const url = URL.createObjectURL(blob)
            if (!alive) {
              URL.revokeObjectURL(url)
              break
            }
            urls.push(url)
            out.push({ id: r.id, url, bytes: r.bytes, createdAt: r.created_at, questionId: r.question_id ?? undefined })
          } catch {
            /* skip */
          }
        }
        if (alive) setRecordings(out)
      })
      .catch(() => {})
    return () => {
      alive = false
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [sessionId])

  const scopedClaims = useMemo(() => {
    const ids = new Set((report?.questions ?? []).map((q: any) => q.questionId))
    return claims.filter((c) => ids.has(c.question_id))
  }, [claims, report])

  const claimByQuestion = useMemo(() => {
    const map = new Map<string, any[]>()
    for (const c of scopedClaims) {
      if (!c.question_id) continue
      if (!map.has(c.question_id)) map.set(c.question_id, [])
      map.get(c.question_id)!.push(c)
    }
    return map
  }, [scopedClaims])

  const viewReq = useRef(0)
  const viewVersion = async (version: number) => {
    if (version === activeVersion) return
    const req = ++viewReq.current
    try {
      const out = await api.versionReport(sessionId, version)
      // A newer click already won: applying this stale response would mismatch report/version.
      if (req !== viewReq.current) return
      setReport(out.report)
      setCitationCoverage(out.report?.citationCoverage ?? null)
      setRetryCompare(null)
      setComparison(null)
      setActiveVersion(version)
    } catch (err: any) {
      if (req !== viewReq.current) return
      toast({ title: '版本加载失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const rescore = async () => {
    setRescoring(true)
    try {
      const out = await api.rescore(sessionId, '重新评分')
      setReport(out.report)
      setSession(out.session)
      setCitationCoverage(out.report?.citationCoverage ?? null)
      setActiveVersion(out.version)
      setCurrentVersion(out.version)
      const vs = await api.versions(sessionId)
      setVersions(vs.versions ?? [])
      toast({ title: `报告 v${out.version} 已生成`, desc: `新总分 ${out.report.score}；旧版本保留可对比。`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '重新评分失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setRescoring(false)
    }
  }

  const openSnapshot = async (source: any) => {
    try {
      const out = await api.webSnapshot(source.id)
      setWebSnap(out.snapshot)
    } catch (err: any) {
      toast({ title: '快照读取失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const verifyCitations = async () => {
    setVerifying(true)
    try {
      const out = await api.verifyCitations(sessionId)
      setCitationCoverage(out.coverage)
      const cl = await api.claims()
      setClaims(cl.claims ?? [])
      toast({ title: '引用校验完成', desc: `覆盖 ${out.coverage}% · verified ${out.verified} · partial ${out.partial} · unsupported ${out.unsupported}`, tone: out.unsupported ? undefined : 'ok' })
    } catch (err: any) {
      toast({ title: '引用校验失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setVerifying(false)
    }
  }

  const compare = async (from: number, to: number) => {
    try {
      setComparison(await api.compareVersions(sessionId, from, to))
    } catch (err: any) {
      toast({ title: '版本对比失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const openCompare = () => {
    if (versions.length < 2) return
    const to = versions[0].version
    const from = versions[1]?.version ?? versions[0].version
    setCmpFrom(from)
    setCmpTo(to)
    setCompareOpen(true)
    compare(from, to)
  }

  const activeVersionHash = versions.find((v) => v.version === activeVersion)?.hash ?? null
  const activeVersionSignature = versions.find((v) => v.version === activeVersion)?.signature ?? null
  const activeVersionMeta = versions.find((v) => v.version === activeVersion)?.meta ?? null

  const exportMd = () => {
    if (!report) return
    const lines = [
      `# ${session?.title ?? '面试报告'}`,
      '',
      `- 日期：${session?.startedAt ?? ''}`,
      `- 总分：${report.score}`,
      `- 建议：${report.verdict}`,
      `- 模型调用：${report.tokens ?? 0} tokens · $${(report.costUsd ?? 0).toFixed(4)}`,
      report.citationCoverage != null ? `- 引用覆盖：${report.citationCoverage}%` : '',
      activeVersionHash ? `- 报告指纹：${activeVersionHash}` : '',
      activeVersionMeta?.services ? `- 服务档位：${activeVersionMeta.services.chatFast} / ${activeVersionMeta.services.chatStrong} · 难度 ${activeVersionMeta.difficulty ?? '—'}` : '',
      activeVersionSignature ? `- 报告签名：${activeVersionSignature.slice(0, 16)}…` : '',
      '',
      '## 总评',
      report.summary,
      '',
      '## 亮点',
      ...(report.strengths ?? []).map((x: string) => `- ${x}`),
      '',
      '## 改进',
      ...(report.improvements ?? []).map((x: string) => `- ${x}`),
      '',
      '## 逐题回顾',
    ]
    for (const q of report.questions ?? []) {
      lines.push('', `### ${q.topic} · ${q.score} 分`, '', q.stem, '', '作答：', q.answer, '', '要点：')
      for (const k of q.keyPoints ?? []) lines.push(`- [${k.verdict}] ${k.point} · ${k.evidence}`)
      lines.push('', '参考答案：', q.referenceAnswer?.text ?? '')
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `InterviewForge_kernel_${sessionId}.md`
    a.click()
    URL.revokeObjectURL(url)
    toast({ title: '报告已导出', desc: 'Markdown 包含逐题证据与参考答案。', tone: 'ok' })
  }

  const exportJson = () => {
    if (!report) return
    const blob = new Blob([JSON.stringify({ session, report, version: activeVersion, hash: activeVersionHash, signature: activeVersionSignature, meta: activeVersionMeta }, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `InterviewForge_report_${sessionId}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast({ title: 'JSON 已导出', tone: 'ok' })
  }

  if (loading) {
    return (
      <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <div className="col gap-3" style={{ alignItems: 'center' }}>
          <Loader2 className="spin" size={20} />
          <span className="tiny">加载内核报告…</span>
        </div>
      </div>
    )
  }

  if (!report) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <button className="row gap-2 tiny" onClick={() => navigate('review')}>
              <ArrowLeft size={13} /> 回顾中心
            </button>
            <h1 className="page-title">本场还没有报告</h1>
            <p className="page-sub">会话尚未结束，或者 Judge 与 Coach 还在运行。</p>
          </div>
        </div>
        <Callout tone="warn">回到面试间结束本场，或稍后刷新。</Callout>
        <div className="row gap-2" style={{ marginTop: 14 }}>
          <Button variant="primary" onClick={() => navigate(`live/${sessionId}`)}>回到面试间</Button>
          <Button variant="outline" onClick={() => window.location.reload()}>刷新</Button>
        </div>
      </div>
    )
  }

  const dimensions = report.dimensions ?? []
  const radarLabels = dimensions.map((d: any) => d.name)
  // Server-computed and pause-aware; falls back to the raw span for older payloads.
  const totalSec =
    typeof session?.durationSec === 'number'
      ? session.durationSec
      : session?.startedAt && session?.endedAt
        ? Math.max(0, Math.floor((Date.parse(session.endedAt) - Date.parse(session.startedAt)) / 1000))
        : 0

  return (
    <div className="page">
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div>
          <button className="row gap-2 tiny" onClick={() => navigate('kernel')} style={{ marginBottom: 10 }}>
            <ArrowLeft size={13} /> Agent 内核
          </button>
          <div className="eyebrow">Agent Kernel · {session?.title ?? '真实会话'} · {new Date(session?.startedAt ?? Date.now()).toLocaleDateString('zh-CN')}</div>
          <h1 className="page-title">{session?.title ?? '面试报告'}</h1>
          <p className="page-sub">报告由 Judge 与 Coach 生成 · 评分证据与调用链已写入 lineage.db。</p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Download size={14} />} onClick={exportMd}>导出</Button>
          <Button variant="outline" icon={<RefreshCw size={14} />} loading={rescoring} onClick={rescore} disabled={rescoring}>重新评分</Button>
          <Button variant="outline" icon={<GitBranch size={14} />} onClick={openCompare} disabled={versions.length < 2}>对比版本</Button>
          <Button variant="outline" icon={<RefreshCw size={14} />} onClick={() => window.location.reload()}>刷新</Button>
          <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => navigate('new')}>再练一场</Button>
        </div>
      </div>

      <div className="report-hero">
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Ring value={report.score} size={132} stroke={7} sub="总分" />
        </div>
        <div className="report-hero-main">
          <span className="report-verdict"><CheckCircle2 size={11} /> {report.verdict}</span>
          <h2 className="report-title">{session?.config?.type === 'coding' ? 'Coding 面试' : session?.config?.type === 'project' ? '项目面试' : '综合面试'} · 真实内核</h2>
          <div className="report-meta">
            <span><Clock size={11} /> {fmt(totalSec)}</span>
            <span>
              <ListChecks size={11} />{' '}
              {report.progress
                ? __tf('完成 {done} / {planned} 题', { done: report.progress.scored, planned: report.progress.planned })
                : `${report.questions?.length ?? 0} 题`}
            </span>
            <span><Code2 size={11} /> {report.tokens} tokens · ${(report.costUsd ?? 0).toFixed(4)}</span>
            <span><Target size={11} /> 受控上下文</span>
            <span><RefreshCw size={11} /> v{activeVersion}</span>
          </div>
          {(report.progress?.skipped ?? []).length > 0 && (
            <div className="callout warn" style={{ marginBottom: 10, fontSize: 11 }}>
              {__tf('本场有 {n} 题未作答，未计入总分：', { n: (report.progress?.skipped ?? []).length })}
              {(report.progress?.skipped ?? []).map((k: any) => k.topic || k.questionId).join('、')}
            </div>
          )}
          {session?.retryOf && (
            <div className="tiny" style={{ marginBottom: 8 }}>
              本场为同题重答 · 源会话{' '}
              <span className="section-link" onClick={() => navigate(`live-report/${session.retryOf}`)}>{session.retryOf}</span>
              {' · '}
              <span
                className="section-link"
                onClick={async () => {
                  try {
                    setRetryCompare(await api.compareSessions(session.retryOf, sessionId))
                  } catch (err: any) {
                    toast({ title: '跨会话对比失败', desc: String(err?.message ?? err).slice(0, 160) })
                  }
                }}
              >
                与源会话对比
              </span>
            </div>
          )}

          <p className="report-summary">
            <CiteText text={report.summary ?? ''} index={mergedIndex} sessionId={sessionId} />
          </p>
          {report.degraded && (
            <Callout tone="warn" style={{ marginTop: 10 }}>
              {__tf('本场有 {n} 次模型调用失败，相关结论由本地规则生成，分数仅供参考。', { n: report.degraded.steps })}
            </Callout>
          )}
          {report.citationCoverage != null && report.citationCoverage < 60 && (
            (report.citationCounts?.verified ?? 0) + (report.citationCounts?.partial ?? 0) === 0 ? (
              // A Profile with no knowledge base cannot have local evidence: say that plainly
              // instead of warning about something the user has not done wrong.
              <Callout tone="info" style={{ marginTop: 10 }}>
                {__t('这一场没有可引用的本地资料，结论全部来自模型自身知识，未做引用校验。导入知识库后再练，结论就能逐条追回原文。')}
              </Callout>
            ) : (
              <Callout tone="warn" style={{ marginTop: 10 }}>
                {__tf('引用覆盖率仅 {n}%：部分结论缺少可验证的本地证据，建议在溯源页重新校验后再引用。', { n: report.citationCoverage })}
              </Callout>
            )
          )}
        </div>
        <div className="report-hero-side">
          <div className="score-big">{report.score}<small>/ 100</small></div>
          <div className="score-cap">{calls.filter((c) => c.agent === 'judge').length} {__t('次独立评委调用')}</div>
          <div className="type-scores">
            {(report.typeScores ?? []).map((t: any) => (
              <div className="type-score" key={t.label}>
                <span>{__t(t.label)}</span>
                <span className="bar"><i style={{ width: `${t.value}%` }} /></span>
                <span className="v">{t.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="report-tabs">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { key: 'summary', label: '总评', icon: <FileIcon /> },
            { key: 'questions', label: '逐题回顾', count: report.questions?.length ?? 0, icon: <ListChecks size={13} /> },
            { key: 'timeline', label: '时间线回放', icon: <Clock size={13} /> },
            { key: 'trace', label: '知识溯源', count: calls.length, icon: <GitBranch size={13} /> },
          ]}
        />
      </div>

      <div className="print-only print-report-head">
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 18 }}>InterviewForge · 面试报告</div>
        <div style={{ fontSize: 11, marginTop: 4 }}>
          {session?.title ?? sessionId} · v{activeVersion} · {report.score} 分 · 指纹 {activeVersionHash?.slice(0, 16) ?? '—'}
          {activeVersionMeta?.services ? ` · ${activeVersionMeta.services.chatFast}/${activeVersionMeta.services.chatStrong} · 难度 ${activeVersionMeta.difficulty ?? '—'}` : ''}
        </div>
      </div>

      <div className="report-layout">
        <div className="report-main">
          {tab === 'summary' && (
            <>
              {jdAnalysis && (
                <div className="card" style={{ marginBottom: 16 }}>
                  <div className="card-head">
                    <div>
                      <div className="card-title">JD 对齐</div>
                      <div className="card-sub">本场目标岗位关键词与简历覆盖情况</div>
                    </div>
                    <Chip tone={jdAnalysis.score >= 60 ? 'ok' : 'warn'}>匹配度 {jdAnalysis.score}%</Chip>
                  </div>
                  <div className="card-body" style={{ paddingTop: 8 }}>
                    <div className="row gap-1 wrap" style={{ marginBottom: 8 }}>
                      {jdAnalysis.matched.map((k: string) => <Chip key={k} tone="ok">{k}</Chip>)}
                      {jdAnalysis.missing.map((k: string) => <Chip key={k} tone="warn">{k}</Chip>)}
                    </div>
                    {jdAnalysis.suggestions.slice(0, 2).map((x: string) => <div key={x} className="tiny">· {x}</div>)}
                  </div>
                </div>
              )}
              <div className="summary-cols">
                <div className="summary-col good">
                  <h4><CheckCircle2 size={13} /> 三条亮点</h4>
                  {(report.strengths ?? []).map((s: string, i: number) => (
                    <div className="summary-item" key={s}><span className="idx">0{i + 1}</span><span><CiteText text={s} index={mergedIndex} sessionId={sessionId} /></span></div>
                  ))}
                </div>
                <div className="summary-col improve">
                  <h4><Lightbulb size={13} /> 三条改进</h4>
                  {(report.improvements ?? []).map((s: string, i: number) => (
                    <div className="summary-item" key={s}><span className="idx">0{i + 1}</span><span><CiteText text={s} index={mergedIndex} sessionId={sessionId} /></span></div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <div>
                    <div className="card-title">本题评分明细</div>
                    <div className="card-sub">逐题由独立 Judge 生成，证据必须来自作答原文</div>
                  </div>
                  <Chip tone="brass">rubric backend-p6</Chip>
                </div>
                <div className="card-body" style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
                  {(report.questions ?? []).map((q) => (
                    <div key={q.questionId} className="row gap-3">
                      <Ring value={q.score} size={58} stroke={4} />
                      <div>
                        <div style={{ fontSize: 11.5, fontWeight: 550 }}>{q.topic}</div>
                        <div className="tiny" style={{ marginTop: 2 }}>
                          {q.unavailable
                            ? __tf('评分不可用：{r}', { r: String(q.unavailable.reason).slice(0, 60) })
                            : `${q.confidence} 置信度 · ${q.keyPoints?.filter((k: any) => k.verdict === 'hit').length}/${q.keyPoints?.length} 要点`}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <div>
                    <div className="card-title">下一步练习建议</div>
                    <div className="card-sub">基于 Judge 证据与本场薄弱点</div>
                  </div>
                </div>
                <div className="card-body">
                  {(report.improvements ?? []).slice(0, 3).map((x: string, i: number) => (
                    <div className="list-row" key={x} style={{ alignItems: 'flex-start' }}>
                      <span className="quick-icon" style={{ width: 28, height: 28 }}><Target size={13} /></span>
                      <div className="grow">
                        <div style={{ fontSize: 12, fontWeight: 550 }}>练习 {i + 1}</div>
                        <div className="tiny" style={{ marginTop: 3, lineHeight: 1.6 }}>{x}</div>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => navigate('new')}>安排 <ChevronRight size={12} /></Button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'questions' && (
            <div className="col gap-3">
              {(report.questions ?? []).map((q) => (
                <div className={`q-card ${open[q.questionId] ? 'open' : ''}`} key={q.questionId}>
                  <div className="q-card-head" onClick={() => setOpen((prev) => ({ ...prev, [q.questionId]: !prev[q.questionId] }))}>
                    <span className="q-index">{Number(q.questionId.replace(/\D/g, '')) || '·'}</span>
                    <div className="q-head-main">
                      <div className="q-stem">{q.stem}</div>
                      <div className="q-head-meta">
                        <Chip tone={q.type === 'coding' ? 'info' : q.type === 'project' ? 'brass' : 'neutral'}>{q.type === 'coding' ? 'Coding' : q.type === 'project' ? '项目' : '八股'}</Chip>
                        <span className="tiny">{q.topic}</span>
                      </div>
                    </div>
                    {(() => {
                      const cover = report?.citationByQuestion?.find((x: any) => x.questionId === q.questionId)
                      return cover ? <Chip tone={cover.verified ? 'ok' : 'warn'}>引用覆盖 {cover.verified}/{cover.total}</Chip> : null
                    })()}
                    <div className="q-score-block">
                      <div className="s">{q.score}<small>分</small></div>
                      <div className="c">置信度 {q.confidence}</div>
                    </div>
                    <span className="q-chevron"><ChevronDown /></span>
                  </div>
                  {open[q.questionId] && (
                    <div className="q-body">
                      <div className="q-section">
                        <div className="q-section-title"><BookOpen size={11} /> 作答原文</div>
                        <div className="answer-quote">{q.answer || '（未作答）'}</div>
                      </div>
                      {recordings.filter((r) => r.questionId === q.questionId).map((r) => (
                        <div className="q-section" key={r.id}>
                          <div className="q-section-title"><Clock size={11} /> 本题录音</div>
                          <audio controls src={r.url} style={{ width: '100%', height: 32 }} />
                        </div>
                      ))}
                      {(() => {
                        const cover = report?.citationByQuestion?.find((x: any) => x.questionId === q.questionId)
                        return cover && cover.verified === 0 ? (
                          <Callout tone="warn">该题没有已验证引用；要点证据可能只来自模型复述。</Callout>
                        ) : null
                      })()}
                      {(q.objective || q.codeReview) && (
                        <div className="q-section">
                          <div className="q-section-title"><Code2 size={11} /> 代码评审</div>
                          {q.objective && (
                            <div className="metric-row">
                              <span className="k">用例通过</span>
                              <span className="v">{q.objective.testsPassed} / {q.objective.testsTotal}</span>
                            </div>
                          )}
                          {q.codeReview && (
                            <div style={{ fontSize: 11.5, lineHeight: 1.7 }}>
                              {q.codeReview.verdict && <div className="row gap-2" style={{ marginBottom: 4 }}><Chip tone={q.codeReview.verdict === '通过' ? 'ok' : q.codeReview.verdict === '部分通过' ? 'warn' : 'bad'}>{q.codeReview.verdict}</Chip></div>}
                              {q.codeReview.style && <div><b>风格</b> · {q.codeReview.style}</div>}
                              {q.codeReview.approach && <div><b>思路</b> · {q.codeReview.approach}</div>}
                              {q.codeReview.edgeCases && <div><b>边界</b> · {q.codeReview.edgeCases}</div>}
                              {(q.codeReview.issues ?? []).length > 0 && (
                                <ul style={{ margin: '4px 0 0 16px' }}>
                                  {(q.codeReview.issues ?? []).map((it: string, i: number) => <li key={i} className="tiny">{it}</li>)}
                                </ul>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      <div className="q-section">
                        <div className="q-section-title"><ListChecks size={11} /> 要点命中</div>
                        <div className="kp-table">
                          <div className="kp-tr head"><span /><span>评分要点与证据</span><span style={{ textAlign: 'right' }}>依据</span></div>
                          {(q.keyPoints ?? []).map((k: any) => (
                            <div className="kp-tr" key={k.point}>
                              <span className={`verdict-icon ${k.verdict}`}>{k.verdict === 'hit' ? <Check /> : k.verdict === 'partial' ? <Minus /> : <X />}</span>
                              <div>
                                <div className="kp-point">{k.point}</div>
                                <div className="kp-evidence">{k.evidence}</div>
                              </div>
                              <div className="kp-basis">
                                {(k.basis ?? []).map((s: any) => (
                                  <SourceChip key={s.id + s.label} source={s} onOpen={openSnapshot} sessionId={sessionId} />
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="q-section">
                        <div className="q-section-title"><BookOpen size={11} /> 参考答案与出处</div>
                        <div className="ref-answer">
                          <div className="ref-item">
                            <span className="rn">1</span>
                            <span className="rt"><CiteText text={q.referenceAnswer?.text || '（无）'} index={mergedIndex} sessionId={sessionId} /></span>
                            <span className="rs">{(q.referenceAnswer?.sources ?? []).map((s: any) => (
                              <SourceChip key={s.id + s.label} source={s} onOpen={openSnapshot} sessionId={sessionId} />
                            ))}</span>
                          </div>
                        </div>
                      </div>
                      {(q.improvements ?? []).length > 0 && (
                        <div className="q-section">
                          <div className="q-section-title"><Lightbulb size={11} /> 改进建议</div>
                          <div className="improve-list">
                            {q.improvements.map((s: string) => (
                              <div className="improve-item" key={s}><span><CiteText text={s} index={mergedIndex} sessionId={sessionId} /></span></div>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="row gap-2" style={{ marginTop: 12 }}>
                        <Button size="sm" variant="ghost" icon={<MessageCircle size={12} />} onClick={() => { setCoachFor(q.questionId); setCoachThread([]); setCoachInput('') }}>
                          问教练
                        </Button>
                        <span className="tiny">
                          该题的 {claimByQuestion.get(q.questionId)?.length ?? 0} 条结论已写入溯源账本
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === 'timeline' && (
            <div className="card card-pad-lg">
              <div className="panel-head">
                <h3>事件时间线</h3>
                <span className="tiny" style={{ marginLeft: 'auto' }}>{events.length} 条事件</span>
              </div>
              <div className="timeline" style={{ marginTop: 16 }}>
                {events
                  .filter((e) => ['SessionConfigured', 'QuestionAsked', 'FollowUpAsked', 'AnswerSubmitted', 'HintGiven', 'tool.finished', 'decision', 'ScoreSubmitted', 'ReportReady', 'SessionEnded'].includes(e.type))
                  .map((e) => (
                    <div className={`tl-item ${e.type === 'AnswerSubmitted' ? 'answer' : e.type.startsWith('tool') ? 'tool' : e.type === 'ScoreSubmitted' ? 'llm' : ''}`} key={e.seq}>
                      <div className="tl-time">{new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false })}</div>
                      <div className="tl-title">{e.type}</div>
                      <div className="tl-desc">
                        {e.type === 'QuestionAsked' || e.type === 'FollowUpAsked' ? String(e.stem ?? e.text ?? '').slice(0, 120)
                          : e.type === 'AnswerSubmitted' ? String(e.text ?? '').slice(0, 120)
                            : e.type === 'tool.finished' ? `${e.name} · ${e.summary ?? ''}`
                              : e.type === 'decision' ? `${e.by} → ${e.action} · ${e.reason ?? ''}`
                                : e.type === 'ScoreSubmitted' ? `score ${e.score?.score ?? e.score ?? ''}`
                                  : e.type === 'SessionConfigured' ? e.title
                                    : ''}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {tab === 'trace' && (
            <>
              {validationStats && validationStats.events > 0 && (
                <div className="card" style={{ marginBottom: 16 }}>
                  <div className="card-head">
                    <div>
                      <div className="card-title">Agent 输出校验</div>
                      <div className="card-sub">结构不合法时自动回退，并记录 issue</div>
                    </div>
                    <Chip tone="warn">{validationStats.events} 次</Chip>
                  </div>
                  <div className="card-body" style={{ paddingTop: 4 }}>
                    {Object.entries(validationStats.byAgent ?? {}).map(([agent, v]: any) => (
                      <div className="metric-row" key={agent}>
                        <span className="k">{agent}</span>
                        <span className="v">{v.count} 次 · {(v.issues ?? []).slice(0, 2).join(' / ')}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-head">
                  <div>
                    <div className="card-title">Judge 校准</div>
                    <div className="card-sub">用人工评分校验模型分数的偏差与排序一致性</div>
                  </div>
                  <div className="row gap-2">
                    {calibOut && <Chip tone={calibOut.mae <= 8 ? 'ok' : 'warn'}>MAE {calibOut.mae.toFixed(1)}</Chip>}
                    {calibOut && <Chip>ρ {calibOut.correlation.toFixed(2)}</Chip>}
                    <Button size="sm" variant="outline" onClick={() => setCalibOpen((v) => !v)}>{calibOpen ? '收起' : '录入标注'}</Button>
                  </div>
                </div>
                {calibOpen && (
                  <div className="card-body" style={{ paddingTop: 6 }}>
                    <textarea
                      className="textarea mono"
                      rows={4}
                      style={{ fontSize: 10 }}
                      placeholder={'{"questionId":"q1","score":80}\n{"questionId":"q2","score":65}'}
                      value={calibText}
                      onChange={(e) => setCalibText(e.target.value)}
                    />
                    <div className="row gap-2" style={{ marginTop: 8 }}>
                      <span className="tiny grow">每行一个 questionId + 人工分数，使用当前会话</span>
                      <Button
                        size="sm"
                        variant="primary"
                        loading={calibBusy}
                        onClick={async () => {
                          setCalibBusy(true)
                          try {
                            const labels = calibText
                              .split('\n')
                              .map((l) => l.trim())
                              .filter(Boolean)
                              .map((l) => {
                                const row = JSON.parse(l)
                                return { sessionId, questionId: String(row.questionId), score: Number(row.score) }
                              })
                            if (!labels.length) throw new Error('至少一条标注')
                            const out = await api.calibrateJudge(labels)
                            setCalibOut(out.calibration)
                            toast({ title: '校准完成', desc: `MAE ${out.calibration.mae.toFixed(1)} · bias ${out.calibration.bias.toFixed(1)} · ρ ${out.calibration.correlation.toFixed(2)}`, tone: 'ok' })
                          } catch (err: any) {
                            toast({ title: '校准失败', desc: String(err?.message ?? err).slice(0, 140) })
                          } finally {
                            setCalibBusy(false)
                          }
                        }}
                      >
                        运行校准
                      </Button>
                    </div>
                    {calibOut && (
                      <div style={{ marginTop: 8 }}>
                        <div className="metric-row"><span className="k">匹配</span><span className="v">{calibOut.matched}/{calibOut.labels}</span></div>
                        <div className="metric-row"><span className="k">MAE / 偏差</span><span className="v">{calibOut.mae.toFixed(2)} / {calibOut.bias > 0 ? '+' : ''}{calibOut.bias.toFixed(2)}</span></div>
                        <div className="metric-row"><span className="k">最大误差</span><span className="v">{calibOut.maxError}</span></div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-head">
                  <div>
                    <div className="card-title">引用校验</div>
                    <div className="card-sub">source 必须出现在产生结论的上下文中</div>
                  </div>
                  <div className="row gap-2">
                    {(report?.citationCoverage ?? citationCoverage) != null && (
                      <Chip tone={(report?.citationCoverage ?? citationCoverage)! >= 60 ? 'ok' : 'warn'}>
                        {/* Coverage is per question: every question has ≥1 verified claim. */}
                        {__tf('题目覆盖 {n}%', { n: report?.citationCoverage ?? citationCoverage ?? 0 })}
                      </Chip>
                    )}
                    {report?.citationCounts && (
                      <Chip
                        tone={
                          report.citationCounts.verified >=
                          (report.citationCounts.claims ?? report.citationCounts.verified + report.citationCounts.partial + report.citationCounts.unsupported) * 0.6
                            ? 'ok'
                            : 'warn'
                        }
                        title={__t('每条结论是否能在本地资料里找到依据')}
                      >
                        {__tf('结论验证 {a}/{b}', {
                          a: report.citationCounts.verified,
                          b: report.citationCounts.claims ?? report.citationCounts.verified + report.citationCounts.partial + report.citationCounts.unsupported,
                        })}
                      </Chip>
                    )}
                    <Button size="sm" variant="outline" loading={verifying} onClick={verifyCitations}>校验引用</Button>
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <div>
                    <div className="card-title">模型调用链</div>
                    <div className="card-sub">上下文清单、引用与用量</div>
                  </div>
                  <Button size="sm" variant="outline" icon={<GitBranch size={12} />} onClick={() => navigate('lineage')}>打开调试台</Button>
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr><th>智能体</th><th>模型</th><th>耗时</th><th>tokens</th><th>费用</th><th>上下文</th></tr>
                    </thead>
                    <tbody>
                      {calls.map((c) => (
                        <tr key={c.id}>
                          <td className="cell-title">{c.agent}</td>
                          <td className="mono" style={{ fontSize: 10 }}>{c.model}</td>
                          <td className="mono">{c.duration_ms}ms</td>
                          <td className="mono">{c.input_tokens}→{c.output_tokens}</td>
                          <td className="mono">${Number(c.cost ?? 0).toFixed(4)}</td>
                          <td className="tiny">{(Array.isArray(c.context) ? c.context : []).map((x: any) => x.id).join(' · ').slice(0, 80)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="card" style={{ marginTop: 16 }}>
                <div className="card-head">
                  <div>
                    <div className="card-title">引用校验</div>
                    <div className="card-sub">source 必须出现在产生结论的上下文清单中</div>
                  </div>
                  <Chip tone={scopedClaims.filter((c) => c.status === 'invalid').length ? 'warn' : 'ok'}>
                    {scopedClaims.filter((c) => c.status === 'verified').length} verified
                  </Chip>
                </div>
                <div className="card-body" style={{ paddingTop: 4 }}>
                  {scopedClaims.slice(0, 20).map((c) => (
                    <div className="cite-row" key={c.id}>
                      <div className="cite-main">
                        <div className="cite-claim">{c.text}</div>
                        <div className="cite-ref">{(c.source_ids ?? []).join(' · ')}</div>
                      </div>
                      <Chip tone={c.status === 'verified' ? 'ok' : c.status === 'invalid' ? 'bad' : 'warn'}>{c.status}</Chip>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <aside className="report-side">
          <div className="card radar-card">
            <div className="radar-card-head">
              <h4>能力维度</h4>
              <Chip>本场 vs 基线</Chip>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0' }}>
              {radarLabels.length > 0 && (
                <Radar
                  size={252}
                  compact
                  dimensions={radarLabels}
                  series={[
                    { name: '本场', color: 'var(--brass)', values: dimensions.map((d: any) => d.value), area: true },
                    { name: '基线', color: 'var(--ink-3)', values: dimensions.map((d: any) => d.previous ?? d.value), dashed: true },
                  ]}
                />
              )}
            </div>
          </div>

          <div className="card card-pad">
            <div className="side-list">
              <button className="side-action" onClick={async () => {
                try {
                  const url = api.reportExportUrl(sessionId, 'pdf')
                  const res = await fetch(url, { headers: { 'x-ifg-profile': sessionId ? (localStorage.getItem('ifg-profile') ?? '') : '', ...(localStorage.getItem('ifg-profile-token') ? { authorization: `Bearer ${localStorage.getItem('ifg-profile-token')}` } : {}) } })
                  if (!res.ok) {
                    const d = await res.json().catch(() => ({}))
                    toast({ title: 'PDF 生成失败', desc: d?.message ?? `HTTP ${res.status}` })
                    return
                  }
                  const blob = await res.blob()
                  const a = document.createElement('a')
                  a.href = URL.createObjectURL(blob)
                  a.download = `${sessionId}.pdf`
                  a.click()
                  URL.revokeObjectURL(a.href)
                } catch (err: any) {
                  toast({ title: 'PDF 生成失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}><Download size={14} /> 下载 PDF <ArrowUpRight className="chev" size={12} /></button>
              <button className="side-action" onClick={() => window.print()}><Download size={14} /> 打印 <ArrowUpRight className="chev" size={12} /></button>
              <button className="side-action" onClick={exportJson}><Download size={14} /> 导出 JSON <ArrowUpRight className="chev" size={12} /></button>
              <button className="side-action" onClick={exportMd}><Download size={14} /> 导出 Markdown <ArrowUpRight className="chev" size={12} /></button>
              <button className="side-action" onClick={() => navigate(`live/${sessionId}`)}><ArrowLeft size={14} /> 返回面试间 <ChevronRight className="chev" size={12} /></button>
              <button className="side-action" onClick={async () => {
                try {
                  const out = await api.retrySession(sessionId, true)
                  toast({ title: '同题重答已开始', desc: '题目与本题集一致，可直接对比两场。', tone: 'ok' })
                  navigate(`live/${out.sessionId}`)
                } catch (err: any) {
                  toast({ title: '同题重答启动失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}><Sparkles size={14} /> 同题重答 <ChevronRight className="chev" size={12} /></button>
              <button className="side-action" onClick={() => navigate('new')}><Sparkles size={14} /> 再练一场 <ChevronRight className="chev" size={12} /></button>
              <button className="side-action" onClick={() => navigate('lineage')}><GitBranch size={14} /> 溯源调试台 <ChevronRight className="chev" size={12} /></button>
              <button className="side-action" onClick={async () => {
                if (!(await confirm({ title: '归档此场面试？', desc: '归档后默认列表不再显示。', confirmLabel: '归档' }))) return
                try {
                  await api.archiveSession(sessionId, true)
                  toast({ title: '已归档', desc: '可在数据库中恢复。', tone: 'ok' })
                  navigate('review')
                } catch (err: any) {
                  toast({ title: '归档失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}><X size={14} /> 归档此场 <ChevronRight className="chev" size={12} /></button>
            </div>
          </div>

          {recordings.length > 0 && (
            <div className="card card-pad">
              <div className="panel-head"><h3>面试录音</h3><Chip>{recordings.length}</Chip></div>
              {recordings.map((r) => (
                <div key={r.id} style={{ marginBottom: 10 }}>
                  <div className="tiny" style={{ marginBottom: 4 }}>{r.questionId ? `${r.questionId} · ` : ''}{new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false })} · {Math.round(r.bytes / 1024)} KB</div>
                  <audio controls src={r.url} style={{ width: '100%', height: 30 }} />
                </div>
              ))}
            </div>
          )}

          <div className="card card-pad">
            <div className="panel-head"><h3>报告版本</h3><div className="row gap-2"><Chip>{versions.length}</Chip>{versions.length > 0 && activeVersion !== currentVersion && (
              <Button size="sm" variant="ghost" onClick={async () => {
                try {
                  const out = await api.activateVersion(sessionId, activeVersion)
                  setReport(out.report)
                  const vs = await api.versions(sessionId)
                  setVersions(vs.versions ?? [])
                  setActiveVersion(out.version)
                  setCurrentVersion(vs.current || out.version)
                  toast({ title: `v${out.version} 已设为当前报告`, tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '设置失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}>设为当前</Button>
            )}</div></div>
            {versions.map((v) => (
              <button
                key={v.version}
                className="mini-session"
                style={{ width: '100%', textAlign: 'left', opacity: activeVersion === v.version ? 1 : 0.62 }}
                onClick={() => viewVersion(v.version)}
              >
                <div className="grow">
                  <div className="mini-session-title">v{v.version} · {v.score} 分</div>
                  <div className="mini-session-meta">
                    <span>{v.note}</span>
                    <span>·</span>
                    <span>{v.model}</span>
                    <span>·</span>
                    <span className="mono" style={{ fontSize: 8.5, cursor: 'pointer' }} onClick={async (e) => {
                      e.stopPropagation()
                      try {
                        const out = await api.verifyVersion(sessionId, v.version)
                        toast({ title: out.valid ? '指纹有效' : '指纹不匹配', desc: out.valid ? `v${v.version} 内容未被修改 · 签名${out.signatureValid ? '有效' : '无效'}` : '报告内容与哈希不一致', tone: out.valid ? 'ok' : undefined })
                      } catch (err: any) {
                        toast({ title: '校验失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}>{v.hash ? v.hash.slice(0, 10) : 'legacy'}</span>
                    <span>·</span>
                    <span>{new Date(v.created_at).toLocaleString('zh-CN', { hour12: false })}</span>
                  </div>
                </div>
                {activeVersion === v.version && <Chip tone="brass">当前</Chip>}
              </button>
            ))}
          </div>

          <div className="card card-pad">
            <div className="panel-head"><h3>会话信息</h3></div>
            <div className="metric-row"><span className="k">Session</span><span className="v mono" style={{ fontSize: 9 }}>{sessionId}</span></div>
            <div className="metric-row"><span className="k">阶段</span><span className="v">{session?.state?.phase}</span></div>
            <div className="metric-row"><span className="k">事件</span><span className="v">{events.length}</span></div>
            <div className="metric-row"><span className="k">模型调用</span><span className="v">{calls.length}</span></div>
            <div className="metric-row"><span className="k">结论</span><span className="v">{scopedClaims.length}</span></div>
            <div className="metric-row"><span className="k">费用</span><span className="v">${(report.costUsd ?? 0).toFixed(4)}</span></div>
          </div>
        </aside>
      </div>

      <div className="print-only print-report-foot">
        <span>InterviewForge · 本地可溯源面试报告</span>
        <span>v{activeVersion} · {report.score} 分</span>
        <span>指纹 {activeVersionHash ?? '—'}</span>
        <span>签名 {(activeVersionSignature ?? '—').slice(0, 24)}</span>
        <span>{new Date().toLocaleString('zh-CN', { hour12: false })}</span>
      </div>

      <Modal
        open={!!webSnap}
        onClose={() => setWebSnap(null)}
        title={webSnap?.title ?? '网页快照'}
        subtitle={webSnap?.url ?? ''}
        width="wide"
        footer={
          <div className="row gap-2">
            {webSnap?.url && (
              <Button variant="outline" onClick={() => window.open(webSnap.url, '_blank', 'noopener')}>打开原网页</Button>
            )}
            <Button variant="outline" onClick={() => setWebSnap(null)}>关闭</Button>
          </div>
        }
      >
        {webSnap && (
          <>
            <div className="row gap-2 wrap" style={{ marginBottom: 14 }}>
              <Chip tone="info">{webSnap.id}</Chip>
              {webSnap.fetched_at && <Chip>{new Date(webSnap.fetched_at).toLocaleString('zh-CN', { hour12: false })}</Chip>}
            </div>
            <div className="prompt-box" style={{ maxHeight: 'none', fontSize: 11.5, lineHeight: 1.8 }}>
              {webSnap.text?.slice(0, 12000)}
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={!!coachFor}
        onClose={() => setCoachFor(null)}
        title="就这一题问教练"
        subtitle="回答基于本题的评分要点、缺失项与参考答案，不会改动报告。"
        width="wide"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCoachFor(null)}>关闭</Button>
            <Button
              variant="primary"
              loading={coachBusy}
              disabled={!coachInput.trim()}
              onClick={async () => {
                if (!coachFor) return
                const message = coachInput.trim()
                setCoachThread((t) => [...t, { role: 'user', text: message }])
                setCoachInput('')
                setCoachBusy(true)
                try {
                  const out = await api.coachQuestion(sessionId, coachFor, message)
                  setCoachThread((t) => [...t, { role: 'coach', text: out.reply }])
                } catch (err: any) {
                  setCoachThread((t) => [...t, { role: 'coach', text: `出错：${String(err?.message ?? err).slice(0, 160)}` }])
                } finally {
                  setCoachBusy(false)
                }
              }}
            >
              发送
            </Button>
          </>
        }
      >
        <div className="col gap-2" style={{ maxHeight: 360, overflowY: 'auto' }}>
          {coachThread.length === 0 && <div className="tiny">可以问：为什么扣分？怎么改进？给个提示。来源在哪？</div>}
          {coachThread.map((m, i) => (
            <div
              key={i}
              className="callout"
              style={{ background: m.role === 'user' ? 'var(--surface-2)' : undefined, whiteSpace: 'pre-wrap' }}
            >
              <strong style={{ marginRight: 6 }}>{m.role === 'user' ? '你' : '教练'}</strong>
              {m.text}
            </div>
          ))}
        </div>
        <input
          className="input"
          style={{ marginTop: 10 }}
          placeholder="为什么这题只得了 50 分？"
          value={coachInput}
          onChange={(e) => setCoachInput(e.target.value)}
        />
      </Modal>

      <Modal
        open={!!retryCompare}
        onClose={() => setRetryCompare(null)}
        title="源会话 vs 同题重答"
        subtitle="同一套题目的两次作答对比：维度、逐题与要点证据"
        width="wide"
        footer={
          <div className="row gap-2">
            <Button variant="outline" onClick={() => setRetryCompare(null)}>关闭</Button>
            <Button
              variant="outline"
              icon={<Download size={13} />}
              onClick={() => {
                if (!retryCompare) return
                const lines = [
                  '# 同题重答对比',
                  '',
                  `- 源会话：${retryCompare.from.title} · ${retryCompare.from.score} 分（${retryCompare.from.id}）`,
                  `- 重答会话：${retryCompare.to.title} · ${retryCompare.to.score} 分（${retryCompare.to.id}）`,
                  `- 总分变化：${retryCompare.deltaScore > 0 ? '+' : ''}${retryCompare.deltaScore}`,
                  '',
                  `> ${retryCompare.summary}`,
                  '',
                  '## 维度变化',
                  ...(retryCompare.dimensions ?? []).map((d: any) => `- ${d.name}：${d.from} → ${d.to}（${d.delta > 0 ? '+' : ''}${d.delta}）`),
                  '',
                  '## 逐题变化',
                  ...(retryCompare.questions ?? []).map((q: any) =>
                    q.comparable === false
                      ? `- ${q.topic}：本次没有同题，无法比较（上次 ${q.fromScore}）`
                      : `- ${q.topic}：${q.fromScore} → ${q.toScore}（${q.delta > 0 ? '+' : ''}${q.delta}）`,
                  ),
                  '',
                  '## 要点证据',
                  ...(retryCompare.questions ?? []).flatMap((q: any) =>
                    (q.keyPoints ?? []).filter((k: any) => k.changed).map((k: any) => `- ${q.topic} · ${k.point}：${k.fromVerdict} → ${k.toVerdict}\n  - 源：${k.fromEvidence || '—'}\n  - 重答：${k.toEvidence || '—'}`),
                  ),
                ]
                const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url
                a.download = `InterviewForge_retry_compare_${retryCompare.to.id}.md`
                a.click()
                URL.revokeObjectURL(url)
                toast({ title: '对比已导出', tone: 'ok' })
              }}
            >
              导出 Markdown
            </Button>
          </div>
        }
      >
        {retryCompare && (
          <>
            <div className="row gap-4" style={{ padding: '14px 16px', background: 'var(--bg-deep)', borderRadius: 8 }}>
              <div>
                <div className="tiny">{retryCompare.from.title}</div>
                <div style={{ fontSize: 28, fontFamily: 'var(--font-display)' }}>{retryCompare.from.score}</div>
              </div>
              <span style={{ fontSize: 18, color: 'var(--ink-4)', alignSelf: 'center' }}>→</span>
              <div>
                <div className="tiny">{retryCompare.to.title}</div>
                <div style={{ fontSize: 28, fontFamily: 'var(--font-display)' }}>{retryCompare.to.score}</div>
              </div>
              <Chip tone={retryCompare.deltaScore > 0 ? 'ok' : retryCompare.deltaScore < 0 ? 'bad' : 'neutral'} style={{ alignSelf: 'center' }}>
                {retryCompare.deltaScore > 0 ? '+' : ''}{retryCompare.deltaScore} 分
              </Chip>
            </div>

            {(retryCompare.dimensions ?? []).length > 0 && (
              <div className="row gap-4" style={{ marginTop: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                <Radar
                  size={220}
                  compact
                  dimensions={retryCompare.dimensions.map((d: any) => d.name)}
                  series={[
                    { name: '源会话', color: 'var(--ink-3)', values: retryCompare.dimensions.map((d: any) => d.from), dashed: true },
                    { name: '重答', color: 'var(--brass)', values: retryCompare.dimensions.map((d: any) => d.to), area: true },
                  ]}
                />
                <div className="grow" style={{ minWidth: 220 }}>
                  {retryCompare.dimensions.map((d: any) => (
                    <div className="metric-row" key={d.name}>
                      <span className="k">{d.name}</span>
                      <span className="v">{d.from} → {d.to} <span style={{ color: d.delta > 0 ? 'var(--ok)' : d.delta < 0 ? 'var(--bad)' : 'var(--ink-4)' }}>({d.delta > 0 ? '+' : ''}{d.delta})</span></span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Callout tone="info" style={{ marginTop: 12 }}>{retryCompare.summary}</Callout>

            {(retryCompare.typeScores ?? []).length > 0 && (
              <>
                <div className="panel-head" style={{ marginTop: 16 }}><h3>类型分变化</h3></div>
                {retryCompare.typeScores.map((t: any) => (
                  <div className="metric-row" key={t.label}>
                    <span className="k">{t.label}</span>
                    <span className="v">{t.from} → {t.to} <span style={{ color: t.delta > 0 ? 'var(--ok)' : t.delta < 0 ? 'var(--bad)' : 'var(--ink-4)' }}>({t.delta > 0 ? '+' : ''}{t.delta})</span></span>
                  </div>
                ))}
              </>
            )}

            <div className="panel-head" style={{ marginTop: 16 }}><h3>逐题变化</h3></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>题目</th><th>源</th><th>重答</th><th>变化</th><th>要点变化</th></tr></thead>
                <tbody>
                  {(retryCompare.questions ?? []).map((q: any) => {
                    const changed = (q.keyPoints ?? []).filter((k: any) => k.changed)
                    return (
                      <tr key={q.questionId}>
                        <td className="cell-title">{q.topic}</td>
                        <td className="mono">{q.fromScore}</td>
                        {q.comparable === false ? (
                          <>
                            <td className="mono" style={{ color: 'var(--ink-4)' }}>—</td>
                            <td className="tiny" style={{ color: 'var(--ink-4)' }}>本次无同题</td>
                            <td className="tiny" style={{ color: 'var(--ink-4)' }}>{__t('两场题目不同，无法逐题比较')}</td>
                          </>
                        ) : (
                          <>
                            <td className="mono">{q.toScore}</td>
                            <td className="mono" style={{ color: q.delta > 0 ? 'var(--ok)' : q.delta < 0 ? 'var(--bad)' : 'var(--ink-4)' }}>
                              {q.delta > 0 ? '+' : ''}
                              {q.delta}
                            </td>
                            <td className="tiny">
                              {changed.length === 0 ? '无变化' : changed.map((k: any) => `${k.point}：${k.fromVerdict} → ${k.toVerdict}`).join('；')}
                            </td>
                          </>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {(retryCompare.questions ?? []).flatMap((q: any) => (q.keyPoints ?? []).filter((k: any) => k.changed).map((k: any) => ({ ...k, topic: q.topic }))).slice(0, 10).map((k: any, i: number) => (
              <div key={`${k.topic}-${k.point}-${i}`} style={{ marginBottom: 10, padding: 10, border: '1px solid var(--line)', borderRadius: 8 }}>
                <div className="row gap-2" style={{ marginBottom: 6 }}>
                  <Chip>{k.topic}</Chip>
                  <span style={{ fontSize: 11, fontWeight: 550 }}>{k.point}</span>
                  <span className="tiny" style={{ marginLeft: 'auto' }}>{k.fromVerdict} → {k.toVerdict}</span>
                </div>
                <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <div className="tiny" style={{ marginBottom: 3 }}>源会话证据</div>
                    <div className="answer-quote" style={{ margin: 0 }}>{k.fromEvidence || '—'}</div>
                  </div>
                  <div>
                    <div className="tiny" style={{ marginBottom: 3 }}>重答证据</div>
                    <div className="answer-quote" style={{ margin: 0 }}>{k.toEvidence || '—'}</div>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}
      </Modal>
      <Modal
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        title="报告版本对比"
        subtitle="对比两次 Judge + Coach 运行的分数、维度与逐题证据变化。"
        width="wide"
        footer={<Button variant="outline" onClick={() => setCompareOpen(false)}>关闭</Button>}
      >
        <div className="row gap-3" style={{ marginBottom: 16 }}>
          <div className="grow">
            <div className="tiny" style={{ marginBottom: 4 }}>基准版本</div>
            <Select
              value={String(cmpFrom)}
              onChange={(v) => { const n = Number(v); setCmpFrom(n); compare(n, cmpTo) }}
              options={versions.map((v) => ({ value: String(v.version), label: `v${v.version} · ${v.score} 分` }))}
            />
          </div>
          <div className="grow">
            <div className="tiny" style={{ marginBottom: 4 }}>对比版本</div>
            <Select
              value={String(cmpTo)}
              onChange={(v) => { const n = Number(v); setCmpTo(n); compare(cmpFrom, n) }}
              options={versions.map((v) => ({ value: String(v.version), label: `v${v.version} · ${v.score} 分` }))}
            />
          </div>
        </div>
        {comparison && (
          <>
            <div className="row gap-4" style={{ padding: '14px 16px', background: 'var(--bg-deep)', borderRadius: 8 }}>
              <div>
                <div className="tiny">v{comparison.from.version} → v{comparison.to.version}</div>
                <div style={{ fontSize: 30, fontFamily: 'var(--font-display)' }}>
                  {comparison.from.score} <span style={{ color: 'var(--ink-4)', fontSize: 18 }}>→</span> {comparison.to.score}
                </div>
              </div>
              <Chip tone={comparison.deltaScore > 0 ? 'ok' : comparison.deltaScore < 0 ? 'bad' : 'neutral'} style={{ alignSelf: 'center' }}>
                {comparison.deltaScore > 0 ? '+' : ''}{comparison.deltaScore} 分
              </Chip>
              <div className="tiny" style={{ marginLeft: 'auto', maxWidth: 360 }}>
                基准备注：{comparison.from.note}<br />
                对比备注：{comparison.to.note}<br />
                模型：{comparison.from.model} → {comparison.to.model}<br />
                快/强档：{comparison.from.meta?.services?.chatFast ?? '—'}/{comparison.from.meta?.services?.chatStrong ?? '—'} → {comparison.to.meta?.services?.chatFast ?? '—'}/{comparison.to.meta?.services?.chatStrong ?? '—'}<br />
                引用覆盖：{comparison.from.citationCoverage ?? '—'}% → {comparison.to.citationCoverage ?? '—'}%
              </div>
            </div>

            {(comparison.dimensions ?? []).length > 0 && (
              <div className="row gap-4" style={{ marginTop: 18, alignItems: 'center', flexWrap: 'wrap' }}>
                <Radar
                  size={220}
                  compact
                  dimensions={comparison.dimensions.map((d: any) => d.name)}
                  series={[
                    { name: `v${comparison.from.version}`, color: 'var(--ink-3)', values: comparison.dimensions.map((d: any) => d.from), dashed: true },
                    { name: `v${comparison.to.version}`, color: 'var(--brass)', values: comparison.dimensions.map((d: any) => d.to), area: true },
                  ]}
                />
                <div className="grow" style={{ minWidth: 220 }}>
                  {comparison.dimensions.map((d: any) => (
                    <div className="metric-row" key={d.name}>
                      <span className="k">{d.name}</span>
                      <span className="v">{d.from} → {d.to} <span style={{ color: d.delta > 0 ? 'var(--ok)' : d.delta < 0 ? 'var(--bad)' : 'var(--ink-4)' }}>({d.delta > 0 ? '+' : ''}{d.delta})</span></span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Callout tone={comparison.deltaScore > 0 ? 'info' : comparison.deltaScore < 0 ? 'warn' : 'info'} style={{ marginTop: 12 }}>
              {comparison.summary}
            </Callout>

            <div className="panel-head" style={{ marginTop: 18 }}><h3>类型分变化</h3></div>
            {comparison.typeScores.map((t: any) => (
              <div className="metric-row" key={t.label}>
                <span className="k">{t.label}</span>
                <span className="v">{t.from} → {t.to} <span style={{ color: t.delta > 0 ? 'var(--ok)' : t.delta < 0 ? 'var(--bad)' : 'var(--ink-4)' }}>({t.delta > 0 ? '+' : ''}{t.delta})</span></span>
              </div>
            ))}

            <div className="panel-head" style={{ marginTop: 18 }}><h3>逐题变化</h3></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>题目</th><th>基准</th><th>对比</th><th>变化</th><th>要点变化</th></tr></thead>
                <tbody>
                  {comparison.questions.map((q: any) => {
                    const changed = q.keyPoints.filter((k: any) => k.changed)
                    return (
                      <tr key={q.questionId}>
                        <td className="cell-title">{q.topic}</td>
                        <td className="mono">{q.fromScore}</td>
                        <td className="mono">{q.toScore}</td>
                        <td className="mono" style={{ color: q.delta > 0 ? 'var(--ok)' : q.delta < 0 ? 'var(--bad)' : 'var(--ink-4)' }}>{q.delta > 0 ? '+' : ''}{q.delta}</td>
                        <td className="tiny">
                          {changed.length === 0 ? '无变化' : changed.map((k: any) => `${k.point}：${k.fromVerdict ?? '—'} → ${k.toVerdict}`).join('；')}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="panel-head" style={{ marginTop: 18 }}>
              <h3>要点证据并排</h3>
              <span className="tiny" style={{ marginLeft: 'auto' }}>只显示判定发生变化的要点</span>
            </div>
            {comparison.questions.flatMap((q: any) => q.keyPoints.filter((k: any) => k.changed).map((k: any) => ({ ...k, topic: q.topic }))).slice(0, 10).map((k: any, i: number) => (
              <div key={`${k.topic}-${k.point}-${i}`} style={{ marginBottom: 10, padding: 10, border: '1px solid var(--line)', borderRadius: 8 }}>
                <div className="row gap-2" style={{ marginBottom: 6 }}>
                  <Chip>{k.topic}</Chip>
                  <span style={{ fontSize: 11, fontWeight: 550 }}>{k.point}</span>
                  <span className="tiny" style={{ marginLeft: 'auto' }}>{k.fromVerdict ?? '—'} → {k.toVerdict}</span>
                </div>
                <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <div className="tiny" style={{ marginBottom: 3 }}>v{comparison.from.version} 证据</div>
                    <div className="answer-quote" style={{ margin: 0 }}>{k.fromEvidence || '—'}</div>
                  </div>
                  <div>
                    <div className="tiny" style={{ marginBottom: 3 }}>v{comparison.to.version} 证据</div>
                    <div className="answer-quote" style={{ margin: 0 }}>{k.toEvidence || '—'}</div>
                  </div>
                </div>
              </div>
            ))}
            {comparison.questions.every((q: any) => q.keyPoints.every((k: any) => !k.changed)) && (
              <div className="tiny" style={{ marginBottom: 10 }}>两次评分的要点判定完全一致。</div>
            )}

            <Callout tone="info" style={{ marginTop: 12 }}>
              当前确定性 MockProvider 下两次评分通常一致；接入真实模型后，这里会显示模型与温度变化带来的分数和证据差异。
            </Callout>
          </>
        )}
      </Modal>

    </div>
  )
}

function FileIcon() {
  return <CheckCircle2 size={13} />
}
