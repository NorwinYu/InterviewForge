import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Brain,
  CalendarClock,
  Check,
  ChevronRight,
  AlertTriangle,
  Fingerprint,
  GitBranch,
  Layers,
  Pencil,
  Plus,
  Quote,
  Shield,
  Sparkles,
  Target,
  Trash2,
  TrendingUp } from 'lucide-react'
import { navigate, useApp } from '../state'
import { __date, __t, __tf } from '../i18n'
import { api } from '../api/client'
import { Button, Callout, Chip, Modal, Progress, Tabs, useToast } from '../components/ui'
import { useConfirm } from '../components/confirm'
import { LineChart, Radar } from '../components/charts'

import type { MemoryBlock, Reflection } from '../data/types'

type Tab = 'overview' | 'memory' | 'facts' | 'reflections' | 'queue' | 'wrong'

export default function ProfilePage() {
  const { profile } = useApp()
  const toast = useToast()
  const confirm = useConfirm()
  const [tab, setTab] = useState<Tab>('overview')
  const [blocks, setBlocks] = useState<MemoryBlock[]>([])
  const [editBlock, setEditBlock] = useState<MemoryBlock | null>(null)
  const [draft, setDraft] = useState('')
  const [reflections, setReflections] = useState<Reflection[]>([])
  const [newReflection, setNewReflection] = useState('')
  const [factsCurrentOnly, setFactsCurrentOnly] = useState(false)
  const [queueDone, setQueueDone] = useState<Set<string>>(new Set())
  const [factsAll, setFactsAll] = useState<any[]>([])
  const [queueItems, setQueueItems] = useState<any[]>([])
  const [liveMetrics, setLiveMetrics] = useState<any>(null)
  const [liveMemory, setLiveMemory] = useState(false)
  const [overview, setOverview] = useState<any>(null)
  const [heat, setHeat] = useState<any>(null)
  const [recent, setRecent] = useState<any[]>([])
  useEffect(() => {
    api.overview().then(setOverview).catch(() => setOverview(null))
    api.heatmap().then(setHeat).catch(() => setHeat(null))
    api.sessions().then((d) => setRecent(d.sessions ?? [])).catch(() => setRecent([]))
  }, [])
  const radarDims = (overview?.radar ?? []) as { name: string; value: number }[]
  const heatSeries = (heat?.snapshots ?? []) as any[]
  const practised = Number(heat?.metrics?.practised ?? 0) > 0
  // Both blocks below are derived from the learner model, so they only mean something once
  // the candidate has actually answered questions.
  const practisedRows = useMemo(() => {
    const rows = (heat?.themes ?? []).flatMap((t: any) => t.points ?? []).filter((p: any) => Number(p.attempts ?? 0) > 0)
    return rows as any[]
  }, [heat])
  const distribution = useMemo(() => {
    const buckets = [
      { label: '熟练 · 80 分以上', test: (m: number) => m >= 0.8, tone: 'ok' },
      { label: '基本掌握 · 60–80', test: (m: number) => m >= 0.6 && m < 0.8, tone: 'ok' },
      { label: '薄弱 · 40–60', test: (m: number) => m >= 0.4 && m < 0.6, tone: 'warn' },
      { label: '高风险 · 40 以下', test: (m: number) => m < 0.4, tone: 'bad' },
    ]
    const total = practisedRows.length || 1
    return buckets.map((b) => {
      const count = practisedRows.filter((p) => b.test(Number(p.mastery ?? 0))).length
      return { label: b.label, tone: b.tone, count, pct: Math.round((count / total) * 100) }
    })
  }, [practisedRows])
  const priority = useMemo(
    () =>
      [...practisedRows]
        .sort((a, b) => Number(a.mastery ?? 0) * Number(b.importance ?? 1) - Number(b.mastery ?? 0) * Number(a.importance ?? 1))
        .slice(0, 4)
        .map((p) => ({ kp: p.name ?? p.id, mastery: Math.round(Number(p.mastery ?? 0) * 100), weight: Math.round(Number(p.importance ?? 0.6) * 5), due: '今天' })),
    [practisedRows],
  )
  const [reviewLogs, setReviewLogs] = useState<any[]>([])
  const [reviewStats, setReviewStats] = useState<any>(null)
  const [_reviewTotal, setReviewTotal] = useState(0)
  const [logTotal, setLogTotal] = useState(0)
  const [logLimit, setLogLimit] = useState(20)
  const [reviewFilter, setReviewFilter] = useState<'all' | 'again' | 'hard' | 'good' | 'easy'>('all')
  const [wrongBook, setWrongBook] = useState<any[]>([])

  useEffect(() => {
    api
      .memory({ limit: logLimit })
      .then((m) => {
        if (Array.isArray(m.blocks) && m.blocks.length) {
          setBlocks(
            m.blocks.map((b: any) => ({
              id: b.id,
              title: b.title,
              body: b.body,
              tokens: b.tokens ?? Math.round(String(b.body).length / 3),
              updated: 'Agent Host',
              pinned: Boolean(b.pinned),
            })),
          )
        }
        if (Array.isArray(m.facts)) {
          setFactsAll(
            m.facts.map((f: any) => ({
              id: f.id,
              text: f.text,
              validFrom: f.valid_from,
              validTo: f.valid_to ?? undefined,
              confidence: f.confidence,
              source: f.source,
            })),
          )
        }
        if (Array.isArray(m.reflections)) {
          setReflections(
            m.reflections.map((r: any) => ({
              id: r.id,
              text: r.text,
              session: r.session_id,
              date: new Date(r.created_at).toLocaleDateString('zh-CN'),
              tags: (() => {
                try {
                  return JSON.parse(r.tags ?? '[]')
                } catch {
                  return []
                }
              })(),
            })),
          )
        }
        if (Array.isArray(m.review) && m.review.length) {
          setQueueItems(
            m.review.map((r: any) => {
              const kp = (m.learner ?? []).find((x: any) => x.kp_id === r.kp_id)
              const due = new Date(r.due_at)
              const days = Math.round((due.getTime() - Date.now()) / 86400000)
              return {
                id: r.id,
                kp: r.kp_id,
                reason: r.reason,
                due: days <= 0 ? '今天' : days === 1 ? '明天' : `${days} 天后`,
                dueTone: days <= 0 ? 'now' : days <= 1 ? 'soon' : 'later',
                mastery: kp ? Math.round(kp.mastery * 100) : 50,
                sessionId: r.session_id ?? null,
              }
            }),
          )
        }
        if (Array.isArray(m.reviewLog)) setReviewLogs(m.reviewLog)
        if (m.reviewStats) setReviewStats(m.reviewStats)
        api.wrongBook(75).then((w) => setWrongBook(w.items ?? [])).catch(() => {})
        if (typeof m.reviewTotal === 'number') setReviewTotal(m.reviewTotal)
        if (typeof m.reviewLogTotal === 'number') setLogTotal(m.reviewLogTotal)
        setLiveMemory(true)
      })
      .catch(() => {})
    api
      .heatmap()
      .then((h) => setLiveMetrics(h.metrics))
      .catch(() => {})
  }, [])

  const latest = (heat?.snapshots ?? []).at(-1)
  const facts = useMemo(
    () => (factsCurrentOnly ? factsAll.filter((f) => !f.validTo) : factsAll),
    [factsCurrentOnly, factsAll],
  )

  const completeReviewItem = async (q: any) => {
    if (queueDone.has(q.id)) {
      setQueueDone((prev) => {
        const n = new Set(prev)
        n.delete(q.id)
        return n
      })
      return
    }
    setQueueDone((prev) => new Set(prev).add(q.id))
    if (!liveMemory) return
    try {
      const before = Number(q.mastery ?? 0)
      const out = await api.completeReview(q.id, 'good')
      const days = out.review.intervalDays
      const mastery = typeof out.review.mastery === 'number' ? Math.round(out.review.mastery * 100) : null
      setQueueItems((prev) =>
        prev.map((x: any) =>
          x.id === q.id
            ? { ...x, due: days <= 0 ? '今天' : days === 1 ? '明天' : `${days} 天后`, dueTone: days <= 1 ? 'soon' : 'later', mastery: mastery ?? x.mastery }
            : x,
        ),
      )
      // A completed review is a new observation: reload so the headline mastery is not stale.
      api.heatmap().then(setHeat).catch(() => {})
      api.overview().then(setOverview).catch(() => {})
      toast({
        title: '复习已记录',
        desc:
          mastery == null
            ? `下次复习：${new Date(out.review.dueAt).toLocaleDateString('zh-CN')}`
            : `掌握度 ${before}% → ${mastery}% · 下次复习 ${new Date(out.review.dueAt).toLocaleDateString('zh-CN')}`,
        tone: 'ok',
      })
    } catch (err: any) {
      toast({ title: '复习记录失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const saveBlock = async () => {
    if (!editBlock) return
    setBlocks((prev) => prev.map((b) => (b.id === editBlock.id ? { ...b, body: draft, updated: '刚刚' } : b)))
    setEditBlock(null)
    try {
      if (liveMemory) await api.updateMemoryBlock(editBlock.id, draft)
      toast({ title: '核心记忆已更新', desc: liveMemory ? '已写入当前 Profile 的 SQLite 记忆块。' : '未连接 Agent Host，仅更新前端状态。', tone: liveMemory ? 'ok' : 'default' })
    } catch (err: any) {
      toast({ title: '核心记忆保存失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const addReflection = async () => {
    if (!newReflection.trim()) return
    const text = newReflection.trim()
    setNewReflection('')
    try {
      if (liveMemory) await api.addReflection(text)
      setReflections((prev) => [
        {
          id: `r-${Date.now()}`,
          text,
          session: '手动记录',
          date: new Date().toISOString().slice(0, 10),
          tags: ['手动'],
        },
        ...prev,
      ])
      toast({ title: '反思已记录', desc: liveMemory ? '已写入当前 Profile 的反思表。' : '会后抽取会把它归入对应的考点与训练建议。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '反思保存失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">学习者模型 · {liveMemory ? __t('Agent Host 记忆') : __t('暂无会后记忆')}</div>
          <h1 className="page-title">能力画像</h1>
          <p className="page-sub">
            {profile.name} · {__t('后端工程师')} · {__t('目标 P6')}。{__t('掌握度以考点为单位按贝叶斯知识追踪更新，记忆只在会后抽取与合并。')}
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Layers size={14} />} onClick={() => navigate('heatmap')}>
            查看热点图
          </Button>
          <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => navigate('assistant')}>
            让教练制定计划
          </Button>
        </div>
      </div>

      <div className="profile-hero">
        <div className="profile-hero-main">
          <div className="row gap-2">
            <Chip tone="brass">P6 · 社招</Chip>
            {liveMemory && practised ? (
              <Chip tone="ok" dot>
                {__t('画像已同步')}
              </Chip>
            ) : (
              <Chip>{__t('仅有先验值')}</Chip>
            )}
            {heat?.metrics?.practised ? <Chip>{__tf('已练 {n} 个考点', { n: heat.metrics.practised })}</Chip> : null}
          </div>
          <h2 className="display" style={{ fontSize: 28, marginTop: 12 }}>
            {practised
              ? __tf('已练 {a} 个考点，{b} 个仍是空白。', { a: heat?.metrics?.practised ?? 0, b: Math.max(0, (heat?.metrics?.total ?? 0) - (heat?.metrics?.practised ?? 0)) })
              : __t('还没有练习记录。')}
          </h2>
          <p style={{ fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.7, marginTop: 8, maxWidth: 620 }}>
            {practised
              ? __t('掌握度按考点重要度加权，只统计真正作答过的考点。完成更多面试后，这里的判断会更可靠。')
              : __t('完成一场面试后，这里会按考点给出掌握度、薄弱点与复习建议。种子数据只是先验值，不代表你的水平，因此不计入统计。')}
          </p>
          <div className="profile-kpis">
            <div className="profile-kpi">
              <div className="stat-value">
                {(((liveMetrics?.coverage ?? latest?.metrics?.coverage ?? 0) as number) * 100).toFixed(0)}
                <span className="unit">%</span>
              </div>
              <div className="stat-label">考点覆盖率</div>
            </div>
            <div className="profile-kpi">
              <div className="stat-value">
                {(() => {
                  const m = liveMetrics?.mastery ?? latest?.metrics?.mastery ?? heat?.metrics?.mastery
                  return m == null ? '—' : (Number(m) * 100).toFixed(0)
                })()}
                {liveMetrics?.mastery != null || latest?.metrics?.mastery != null || heat?.metrics?.mastery != null ? <span className="unit">%</span> : null}
              </div>
              <div className="stat-label">平均掌握度</div>
            </div>
            <div className="profile-kpi">
              <div className="stat-value">{heat?.metrics?.highConfidence ?? 0}</div>
              <div className="stat-label">高置信度考点</div>
            </div>
            <div className="profile-kpi">
              <div className="stat-value">{queueItems.filter((q) => q.dueTone === 'now').length || queueItems.length}</div>
              <div className="stat-label">今日到期复习</div>
            </div>
          </div>
        </div>
        <div className="profile-radar">
          <Radar
            size={300}
            dimensions={radarDims.length ? radarDims.map((d) => d.name) : ['暂无数据']}
            series={[
              { name: '当前', color: 'var(--brass)', values: radarDims.length ? radarDims.map((d) => Number(d.value)) : [0], area: true },
              { name: '目标 P6', color: 'var(--ok)', values: radarDims.map(() => 85), dashed: true },
            ]}
          />
        </div>
      </div>

      <div className="report-tabs">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { key: 'overview', label: '概览', icon: <TrendingUp size={13} /> },
            { key: 'memory', label: '核心记忆', count: blocks.length, icon: <Brain size={13} /> },
            { key: 'facts', label: '语义事实', count: factsAll.length, icon: <Fingerprint size={13} /> },
            { key: 'reflections', label: '反思', count: reflections.length, icon: <Quote size={13} /> },
            { key: 'queue', label: '复习队列', count: queueItems.length, icon: <CalendarClock size={13} /> },
            { key: 'wrong', label: '错题本', count: wrongBook.length, icon: <AlertTriangle size={13} /> },
          ]}
        />
      </div>

      {tab === 'overview' && (
        <div className="grid grid-12">
          <div className="card span-7">
            <div className="card-head">
              <div>
                <div className="card-title">掌握度分布</div>
                <div className="card-sub">按考点重要度加权 · 高权重考点单独标注</div>
              </div>
              <Chip tone="brass">{__tf('{n} 个考点', { n: heat?.metrics?.total ?? 0 })}</Chip>
            </div>
            <div className="card-body">
              {!practised && (
                <div className="tiny" style={{ color: 'var(--ink-3)', lineHeight: 1.8, padding: '8px 0' }}>
                  {__t('还没有作答记录，无法给出掌握度分布。种子考点只有先验值，不参与统计。')}
                </div>
              )}
              {practised && distribution.map((row) => (
                <div key={__t(row.label)} className="storage-row" style={{ marginBottom: 12 }}>
                  <div className="storage-head">
                    <span className="k">{__t(row.label)}</span>
                    <span className="v">
                      {row.count} · {row.pct}%
                    </span>
                  </div>
                  <div className="progress sm">
                    <div
                      className="progress-bar"
                      style={{
                        width: `${row.pct * 2.4}%`,
                        background:
                          row.tone === 'warn' ? 'var(--warn)' : row.tone === 'bad' ? 'var(--bad)' : row.tone === 'neutral' ? 'var(--ink-4)' : undefined,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card span-5">
            <div className="card-head">
              <div>
                <div className="card-title">提分优先级</div>
                <div className="card-sub">低掌握度 × 高重要度 × 久未复习</div>
              </div>
            </div>
            <div className="card-body" style={{ paddingTop: 4 }}>
              {priority.map((x) => (
                <div key={x.kp} className="queue-row">
                  <div className="grow">
                    <div className="queue-name">{__t(x.kp)}</div>
                    <div className="queue-meta">{__tf('重要度 {i}/7 · 建议 {d}', { i: x.weight, d: __t(x.due) })}</div>
                  </div>
                  <div className="queue-bar">
                    <span className="mono" style={{ fontSize: 9.5, color: 'var(--ink-3)' }}>{x.mastery}%</span>
                    <div className="progress sm">
                      <div className="progress-bar" style={{ width: `${x.mastery}%`, background: 'var(--bad)' }} />
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => navigate('new')}>
                    练 <ChevronRight size={12} />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <div className="card span-8">
            <div className="card-head">
              <div>
                <div className="card-title">掌握度与覆盖率走势</div>
                <div className="card-sub">近 15 场 · 数据来自考点状态快照</div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => navigate('heatmap')}>
                热点图回放 <ArrowUpRight size={12} />
              </Button>
            </div>
            <div className="card-body" style={{ paddingTop: 6 }}>
              <LineChart
                height={210}
                labels={heatSeries.length ? heatSeries.map((s: any) => String(s.session)) : ['—']}
                series={[
                  { name: '覆盖率', color: 'var(--info)', area: true, values: heatSeries.length ? heatSeries.map((s: any) => Math.round((s.metrics?.coverage ?? 0) * 100)) : [0] },
                  { name: '掌握度', color: 'var(--ok)', values: heatSeries.length ? heatSeries.map((s: any) => Math.round((s.metrics?.mastery ?? 0) * 100)) : [0] },
                ]}
              />
            </div>
          </div>

          <div className="card span-4">
            <div className="card-head">
              <div>
                <div className="card-title">最近场次</div>
                <div className="card-sub">点击进入报告</div>
              </div>
            </div>
            <div className="card-body" style={{ paddingTop: 8 }}>
              {recent.slice(0, 5).map((s: any) => (
                <button
                  key={s.id}
                  className="mini-session"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => navigate(`live-report/${s.id}`)}
                >
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="mini-session-title" style={{ fontSize: 11.5 }}>
                      {__t(s.title)}
                    </div>
                    <div className="mini-session-meta">
                      {__date(s.startedAt ? new Date(s.startedAt).toISOString().slice(0, 10) : '')} ·{' '}
                      {s.durationSec ? __tf('{n} 分钟', { n: Math.max(1, Math.round(s.durationSec / 60)) }) : __t('进行中')}
                    </div>
                  </div>
                  <div className="mini-score" style={{ fontSize: 19 }}>
                    {s.score}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'memory' && (
        <>
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div className="row gap-2">
              <Chip tone="brass">面试中只读</Chip>
              <Chip>会后由 Memory Curator 抽取合并</Chip>
              <Chip tone="ok">
                <Shield size={10} /> 仅本 Profile
              </Chip>
            </div>
            <span className="tiny">估算 {blocks.reduce((a, b) => a + b.tokens, 0)} tokens · 每次调用只注入相关块</span>
          </div>
          <div className="memory-grid">
            {blocks.map((b) => (
              <div className="memory-block" key={b.id}>
                <div className="mb-head">
                  <Brain size={13} style={{ color: 'var(--brass)' }} />
                  <span className="mb-title">{b.title}</span>
                  {b.pinned && <Chip tone="brass">固定</Chip>}
                  <span className="mb-tokens">{b.tokens} tok</span>
                </div>
                <div className="mb-body">{b.body}</div>
                <div className="mb-foot">
                  <span>更新于 {b.updated}</span>
                  <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                    <button
                      className="dock-tool-btn"
                      onClick={() => {
                        setEditBlock(b)
                        setDraft(b.body)
                      }}
                    >
                      <Pencil size={11} /> 编辑
                    </button>
                    <button className="dock-tool-btn" onClick={() => toast({ title: '已置顶记忆块', desc: '置顶的块在每次会话中优先注入。' })}>
                      <Target size={11} /> 置顶
                    </button>
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="card" style={{ marginTop: 16 }}>
            <div className="card-head">
              <div>
                <div className="card-title">记忆操作日志</div>
                <div className="card-sub">所有写入都可撤销，撤销会生成新的操作记录</div>
              </div>
              <Chip>最近 30 天</Chip>
            </div>
            <div className="card-body" style={{ paddingTop: 4 }}>
              {reflections.slice(0, 6).map((op: any) => (
                <div className="op-row" key={op.id}>
                  <span className="op-time">{op.createdAt ? new Date(op.createdAt).toLocaleDateString('zh-CN') : '—'}</span>
                  <span>{op.text?.slice(0, 60) ?? '—'}</span>
                  <span className="tiny">新增反思</span>
                </div>
              ))}
              {reflections.length === 0 && <div className="tiny">还没有记忆操作记录。</div>}
            </div>
          </div>
        </>
      )}

      {tab === 'facts' && (
        <>
          <div className="row-between" style={{ marginBottom: 14 }}>
            <span className="tiny">带时间有效性的语义事实：新事实不会覆盖旧事实，旧事实标记失效并保留。</span>
            <Button size="sm" variant={factsCurrentOnly ? 'primary' : 'outline'} onClick={() => setFactsCurrentOnly((v) => !v)}>
              {factsCurrentOnly ? '只看当前有效' : '显示全部历史'}
            </Button>
          </div>
          <div className="card">
            <div className="card-body" style={{ paddingTop: 6 }}>
              {facts.map((f) => (
                <div className="fact-row" key={f.id}>
                  <span className={`fact-line ${f.validTo ? 'expired' : ''}`} />
                  <div className="fact-main">
                    <div className="fact-text">{f.text}</div>
                    {f.previous && (
                      <div className="fact-text" style={{ marginTop: 3 }}>
                        <del>{f.previous}</del>
                      </div>
                    )}
                    <div className="fact-meta">
                      <span>有效自 {String(f.validFrom).slice(0, 10)}</span>
                      {f.validTo && <span>至 {f.validTo}</span>}
                      <span>置信度 {(f.confidence * 100).toFixed(0)}%</span>
                      <span>{f.source}</span>
                    </div>
                  </div>
                  <div style={{ width: 56, flex: 'none' }} className="col gap-1">
                    <Progress value={f.confidence * 100} size="sm" tone={f.confidence > 0.8 ? 'ok' : undefined} />
                    <span className="tiny" style={{ textAlign: 'right', fontSize: 9 }}>
                      {f.confidence > 0.85 ? '高' : f.confidence > 0.75 ? '中' : '低'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="row gap-2" style={{ marginTop: 14 }}>
            <Button size="sm" variant="outline" icon={<Plus size={12} />} onClick={() => toast({ title: '新增事实', desc: '支持手动添加事实并指定有效期；会后抽取会与现有事实做合并。' })}>
              添加事实
            </Button>
            <Button size="sm" variant="ghost" icon={<GitBranch size={12} />} onClick={() => navigate('lineage')}>
              查看抽取来源
            </Button>
          </div>
        </>
      )}

      {tab === 'reflections' && (
        <>
          <div className="card card-pad" style={{ marginBottom: 14 }}>
            <div className="panel-head">
              <h3>记录一条反思</h3>
              <span className="tiny" style={{ marginLeft: 'auto' }}>只在本机保存</span>
            </div>
            <textarea
              className="textarea"
              rows={3}
              placeholder="这场面试里，哪一步本可以做得更好？下次具体怎么做？"
              value={newReflection}
              onChange={(e) => setNewReflection(e.target.value)}
            />
            <div className="row-between" style={{ marginTop: 10 }}>
              <span className="tiny">反思会在会后被归入对应考点，并影响下一次出题。</span>
              <Button size="sm" variant="primary" onClick={addReflection} disabled={!newReflection.trim()}>
                保存反思
              </Button>
            </div>
          </div>
          {reflections.map((r) => (
            <div className="reflection-card" key={r.id}>
              <div className="reflection-text">{r.text}</div>
              <div className="reflection-meta">
                <span>{r.session}</span>
                <span>{r.date}</span>
                {r.tags.map((t) => (
                  <span key={t}>#{t}</span>
                ))}
              </div>
            </div>
          ))}
        </>
      )}

      {tab === 'queue' && (
        <div className="grid grid-12">
          <div className="card span-8">
            <div className="card-head">
              <div>
                <div className="card-title">间隔重复队列</div>
                <div className="card-sub">本地复习调度 · 错题与弱考点自动入队</div>
              </div>
              <Chip tone="brass">今日到期 {queueItems.filter((q) => q.dueTone === 'now').length}</Chip>
            </div>
            <div className="card-body" style={{ paddingTop: 4 }}>
              {queueItems.map((q) => {
                const done = queueDone.has(q.id)
                return (
                  <div className="queue-row" key={q.id}>
                    <button
                      className={`practice-check ${done ? 'done' : ''}`}
                      aria-label={`标记完成 ${q.kp ?? ''}`.trim()}
                      onClick={() => completeReviewItem(q)}
                    >
                      <Check />
                    </button>
                    <div className="grow">
                      <div className="queue-name" style={{ textDecoration: done ? 'line-through' : undefined, opacity: done ? 0.5 : 1 }}>
                        {__t(q.kp)}
                      </div>
                      <div className="queue-meta">
                        {q.reason} · <span className={`due ${q.dueTone}`}>{__t(q.due)}</span>
                        {(q as any).sessionId && (
                          <>
                            {' · '}
                            <span className="section-link" style={{ fontSize: 9 }} onClick={() => navigate(`live-report/${(q as any).sessionId}`)}>
                              来源会话
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="queue-bar">
                      <span className="mono" style={{ fontSize: 9, color: 'var(--ink-3)' }}>{q.mastery}%</span>
                      <div className="progress sm">
                        <div className="progress-bar" style={{ width: `${q.mastery}%`, background: q.mastery < 50 ? 'var(--bad)' : undefined }} />
                      </div>
                    </div>
                    <Button size="sm" variant="ghost" onClick={async () => {
                      try {
                        const cfg = overview?.latestConfig ?? {}
                        const out = await api.start({
                          type: 'fundamentals',
                          mode: 'practice',
                          durationMin: 15,
                          difficulty: cfg.difficulty ?? 3,
                          basis: 'kb_first',
                          webTiming: 'off',
                          locale: 'zh-CN',
                          collections: cfg.collections ?? ['backend', 'projects'],
                          resumeId: cfg.resumeId ?? 'R3',
                          focusKp: q.kp,
                          counts: { fundamentals: 1, project: 0, coding: 0 },
                          services: cfg.services,
                          title: `复习 · ${q.kp}`,
                        })
                        navigate(`live/${out.sessionId}`)
                      } catch (err: any) {
                        toast({ title: '启动专项练习失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}>
                      练习 <ChevronRight size={12} />
                    </Button>
                  </div>
                )
              })}
              {reviewLogs.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div className="panel-head">
                    <h3>复习历史</h3>
                    <Chip>{reviewStats?.total ?? reviewLogs.length}</Chip>
                    <div className="row gap-1" style={{ marginLeft: 'auto' }}>
                      {(['all', 'again', 'hard', 'good', 'easy'] as const).map((r) => (
                        <button
                          key={r}
                          className={`chip ${reviewFilter === r ? 'active' : ''}`}
                          style={{ cursor: 'pointer', opacity: reviewFilter === r ? 1 : 0.6 }}
                          onClick={() => setReviewFilter(r)}
                        >
                          {r === 'all' ? '全部' : r}
                          {r !== 'all' && reviewStats?.byRating?.[r] ? ` ${reviewStats.byRating[r]}` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                  {reviewLogs.filter((l: any) => reviewFilter === 'all' || l.rating === reviewFilter).map((l: any) => (
                    <div className="metric-row" key={l.id}>
                      <span className="k">{l.kp_id}</span>
                      <span className="v">
                        {l.rating} · 稳定度 {Number(l.stability).toFixed(2)} · {new Date(l.created_at).toLocaleDateString('zh-CN')}
                      </span>
                    </div>
                  ))}
                  {reviewLogs.length < logTotal && (
                    <div className="row" style={{ justifyContent: 'center', paddingTop: 6 }}>
                      <Button size="sm" variant="ghost" onClick={async () => {
                        const next = logLimit + 20
                        setLogLimit(next)
                        try {
                          const m = await api.memory({ limit: next })
                          if (Array.isArray(m.reviewLog)) setReviewLogs(m.reviewLog)
                        } catch {
                          /* ignore */
                        }
                      }}>加载更多（{reviewLogs.length}/{logTotal}）</Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="card span-4 card-pad">
            <div className="panel-head">
              <h3>调度参数</h3>
              <Chip>Agent Host</Chip>
            </div>
            <div className="metric-row">
              <span className="k">目标记忆保留率</span>
              <span className="v">0.90</span>
            </div>
            <div className="metric-row">
              <span className="k">最大间隔</span>
              <span className="v">21 天</span>
            </div>
            <div className="metric-row">
              <span className="k">每日上限</span>
              <span className="v">6 个考点</span>
            </div>
            <div className="metric-row">
              <span className="k">最近一次重排</span>
              <span className="v">今天 09:12</span>
            </div>
            <Callout tone="info" style={{ marginTop: 12 }}>
              复习结果会作为新的观测更新掌握度；连续两次命中会将间隔延长约 1.8 倍。
            </Callout>
          </div>
        </div>
      )}

          {tab === 'wrong' && (
        <div className="card">
              <div className="card-head">
                <div>
                  <div className="card-title">错题本</div>
                  <div className="card-sub">低于 75 分的题目按分数从低到高排列，可直接重练</div>
                </div>
                <Chip tone={wrongBook.length ? 'warn' : 'ok'}>{wrongBook.length}</Chip>
              </div>
              <div className="card-body" style={{ paddingTop: 4 }}>
                {wrongBook.length === 0 && <div className="empty">暂无错题，继续保持。</div>}
                {wrongBook.map((w) => (
                  <div className="queue-row" key={`${w.sessionId}:${w.questionId}`}>
                    <div className="grow">
                      <div className="queue-name">{w.topic}</div>
                      <div className="queue-meta truncate" style={{ maxWidth: 520 }}>{w.stem}</div>
                      {w.missing?.length > 0 && <div className="tiny">缺：{w.missing.slice(0, 2).join(' / ')}</div>}
                    </div>
                    <span className="mono" style={{ color: 'var(--bad)', fontSize: 11 }}>{w.score}</span>
                    <Button size="sm" variant="ghost" onClick={() => navigate(`live-report/${w.sessionId}`)}>回看</Button>
                    <Button size="sm" variant="ghost" onClick={async () => {
                      try {
                        const cfg = overview?.latestConfig ?? {}
                        const out = await api.start({
                          type: 'fundamentals',
                          mode: 'practice',
                          durationMin: 15,
                          difficulty: cfg.difficulty ?? 3,
                          basis: 'kb_first',
                          webTiming: 'off',
                          locale: 'zh-CN',
                          collections: cfg.collections ?? ['backend', 'projects'],
                          resumeId: cfg.resumeId ?? 'R3',
                          focusKp: w.topic,
                          counts: { fundamentals: 1, project: 0, coding: 0 },
                          services: cfg.services,
                          title: `错题重练 · ${w.topic}`,
                        })
                        navigate(`live/${out.sessionId}`)
                      } catch (err: any) {
                        toast({ title: '重练失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}>重练</Button>
                  </div>
                ))}
              </div>
            </div>
          )}

      <Modal
        open={!!editBlock}
        onClose={() => setEditBlock(null)}
        title={`编辑 · ${editBlock?.title ?? ''}`}
        subtitle="修改会立即生效，并记录一条可撤销的记忆操作。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditBlock(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={saveBlock}>
              保存修改
            </Button>
          </>
        }
      >
        <textarea className="textarea" rows={7} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="row-between" style={{ marginTop: 10 }}>
          <span className="tiny">估算 {Math.round(draft.length / 2.2)} tokens · 会在每次会话中优先注入</span>
          <button
            className="dock-tool-btn"
            style={{ color: 'var(--bad)' }}
            onClick={async () => {
              if (!editBlock) return
              if (!(await confirm({ title: `删除记忆块「${editBlock.title}」？`, desc: '操作会写入管理审计。', danger: true, confirmLabel: '删除' }))) return
              try {
                if (liveMemory) await api.deleteMemoryBlock(editBlock.id)
                setBlocks((prev) => prev.filter((b) => b.id !== editBlock.id))
                setEditBlock(null)
                toast({ title: '记忆块已删除', desc: liveMemory ? '已写入审计。' : '未连接宿主，仅前端移除。', tone: 'ok' })
              } catch (err: any) {
                toast({ title: '删除失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}
          >
            <Trash2 size={11} /> 删除此块
          </button>
        </div>
      </Modal>
    </div>
  )
}
