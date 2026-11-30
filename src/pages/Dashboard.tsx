import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Sparkles,
  CalendarDays,
  Clock,
  Gauge,
  Check,
  BookOpen,
  ChevronRight,
  Flame,
  ShieldCheck,
  Cpu,
  HardDrive,
  ArrowUpRight,
} from 'lucide-react'
import { navigate, useApp } from '../state'
import { __date, __t, __tf, getLang } from '../i18n'
import { Button, Callout, Chip, SectionHead, Stat, useToast } from '../components/ui'
import { LineChart, Radar, Sparkline } from '../components/charts'

import { api } from '../api/client'

/** Server-generated copy arrives as a sentence; translate the known shapes client-side. */
function reasonText(reason: string): string {
  const m = String(reason ?? '').match(/^本场 (\d+|—) 分，安排复习$/)
  if (m) return __tf('本场 {n} 分，安排复习', { n: m[1] })
  return __t(reason)
}

export default function Dashboard() {
  const { profile } = useApp()
  const toast = useToast()
  const [done, setDone] = useState<Set<string>>(new Set())
  const [overview, setOverview] = useState<any>(null)
  const [storage, setStorage] = useState<any>(null)
  const [usage, setUsage] = useState<any>(null)
  const [models, setModels] = useState<any[]>([])
  const [egress, setEgress] = useState<any[]>([])
  const [startingReview, setStartingReview] = useState<string | null>(null)
  const dashSessions = overview?.recent ?? []
  const discard = async (id: string) => {
    try {
      await api.archiveSession(id, true)
      await api.purgeSession(id)
      toast({ title: '已清理', desc: '这场未完成的会话已从列表中移除。', tone: 'ok' })
      api.overview().then(setOverview).catch(() => {})
    } catch (err: any) {
      toast({ title: '清理失败', desc: String(err?.message ?? err).slice(0, 120) })
    }
  }
  const scoreSeries = (overview?.trend ?? []).map((t: any) => t.score)
  const trendLabels = (overview?.trend ?? []).map((t: any) => t.label)
  const radarDims = overview?.radar ?? []
  const dashReviews = overview?.reviews ?? []
  const moving = scoreSeries.map((_: number, i: number) => {
    const slice = scoreSeries.slice(Math.max(0, i - 2), i + 1)
    return Math.round(slice.reduce((a: number, b: number) => a + b, 0) / Math.max(1, slice.length))
  })

  useEffect(() => {
    api.overview().then(setOverview).catch(() => setOverview(null))
    api.storage().then(setStorage).catch(() => setStorage(null))
    api.usage().then(setUsage).catch(() => setUsage(null))
    api.models().then((d) => setModels(d.models ?? [])).catch(() => setModels([]))
    api.egress().then((d) => setEgress(d.egress ?? [])).catch(() => setEgress([]))
  }, [])

  // While a session is still being prepared, refresh so the strip flips to "ready" on its own.
  const preparingAny = (overview?.active ?? []).some((a: any) => a.state !== 'ready')
  useEffect(() => {
    if (!preparingAny) return
    const id = window.setInterval(() => {
      api.overview().then(setOverview).catch(() => {})
    }, 3000)
    return () => window.clearInterval(id)
  }, [preparingAny])

  const startReview = async (item: any) => {
    if (!overview) {
      navigate('new')
      return
    }
    setStartingReview(item.id)
    try {
      const cfg = overview.latestConfig ?? {}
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
        focusKp: item.kp,
        counts: { fundamentals: 1, project: 0, coding: 0 },
        services: cfg.services,
        title: `复习 · ${item.kp}`,
      })
      navigate(`live/${out.sessionId}`)
    } catch (err: any) {
      toast({ title: '启动专项练习失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setStartingReview(null)
    }
  }

  const toggle = (id: string) => {
    setDone((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">{(getLang() === 'zh' ? new Date() : new Date()).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</div>
          <h1 className="page-title">
            {__tf('下午好，{name}', { name: profile.name })}
          </h1>
          <p className="page-sub">
            {overview?.completed
              ? __tf('已完成 {n} 场，上一场 {last} 分，平均掌握度 {m}%。', { n: String(overview.completed), last: String(overview.latestScore ?? '—'), m: String(overview.mastery ?? 0) })
              : '还没有完成过面试。先配置一场，或点击“查看知识热点图”看看现有资料覆盖。'}
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" onClick={() => navigate('heatmap')}>
            查看知识热点图
          </Button>
          <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => navigate('new')}>
            开始今日模拟
          </Button>
        </div>
      </div>

      {(overview?.active ?? []).length > 0 && (
        <div className="card active-strip" style={{ marginBottom: 16 }}>
          <div className="card-head" style={{ paddingBottom: 8 }}>
            <div>
              <div className="card-title">{__t('进行中的面试')}</div>
              <div className="card-sub">{__t('关闭或刷新页面不会丢失，可以随时回到这里继续')}</div>
            </div>
            <Chip tone="warn" dot>
              {(overview?.active ?? []).length} {__t('场')}
            </Chip>
          </div>
          <div className="card-body" style={{ paddingTop: 4, paddingBottom: 10 }}>
            {(overview?.active ?? []).map((a: any) => (
              <div key={a.id} className="active-row">
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="active-title">{__t(a.title ?? '未命名面试')}</div>
                  <div className="active-meta">
                    <span className="mono">{a.id}</span>
                    <span>·</span>
                    <span>
                      {a.state === 'ready'
                        ? __tf('{n} 题已就绪', { n: String(a.questions) })
                        : a.state === 'stale'
                          ? __t('备题中断（可能没有题目）')
                          : __t('正在备题…')}
                    </span>
                    <span>·</span>
                    <span>{a.ageSec < 60 ? __tf('{n} 秒前', { n: String(a.ageSec) }) : __tf('{n} 分钟前', { n: String(Math.round(a.ageSec / 60)) })}</span>
                  </div>
                </div>
                {a.state === 'ready' && (
                  <Button size="sm" variant="primary" onClick={() => navigate(`live/${a.id}`)}>
                    {__t('继续进入')}
                  </Button>
                )}
                {a.state === 'preparing' && (
                  <Button size="sm" variant="outline" onClick={() => navigate(`live/${a.id}`)}>
                    {__t('查看进度')}
                  </Button>
                )}
                {a.state === 'stale' && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => navigate(`live/${a.id}`)}>
                      {__t('打开')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => discard(a.id)}>
                      {__t('清理')}
                    </Button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}


      <div className="hero rise">
        <div className="hero-main">
          <div className="row gap-2">
            <span className="eyebrow" style={{ color: 'var(--ink-3)' }}>
              {__tf('第 {n} 场', { n: String(Number(overview?.completed ?? 0) + 1) })} · {__t('今日推荐')}
            </span>
            <Chip tone="ok" dot>
              状态已就绪
            </Chip>
          </div>
          <h2 className="hero-greet">
            把上一次的 <em>追问</em>
            <br />
            练成下一次的答案。
          </h2>
          <p className="hero-copy">
            {overview?.weakest
              ? __tf('根据最近一场的证据与热点图，今天优先补「{kp}」：失败路径、取舍论证与对账闭环。', { kp: String(overview.weakest) })
              : __t('还没有足够的评分证据。先完成一场面试，之后这里会给出针对性的专项建议。')}
          </p>
          <div className="hero-cta">
            <Button variant="primary" size="lg" icon={<Sparkles size={15} />} onClick={() => navigate('new')}>
              {__t('开始 35 分钟专项')}
            </Button>
            <Button variant="ghost" size="lg" trailing={<ArrowRight size={14} />} onClick={() => navigate(overview?.latestId ? `live-report/${overview.latestId}` : 'review')}>
              先看上一场报告
            </Button>
          </div>
          <div className="hero-stats">
            <div className="hero-stat">
              <Stat value={overview?.streak ?? 0} unit="天" label="连续练习" />
            </div>
            <div className="hero-stat">
              <Stat value={overview?.week ?? 0} unit="场" label="本周完成" delta={overview ? __tf('共 {n} 场', { n: String(overview.completed) }) : __t('暂无记录')} />
            </div>
            <div className="hero-stat">
              <Stat
                value={overview?.mastery ?? 0}
                unit="%"
                label="平均掌握度"
                delta={
                  overview?.mastery == null
                    ? __t('还没有练习记录')
                    : overview?.avgScore != null
                      ? __tf('近 5 场 {n} 分', { n: String(overview.avgScore) })
                      : __t('暂无记录')
                }
              />
            </div>
          </div>
        </div>

        <div className="hero-side">
          <div className="row-between">
            <span className="label">本场配置</span>
            <span className="tag-square">IFG-{Number(overview?.completed ?? 0) + 1}</span>
          </div>
          <div className="plan-card">
            <div className="plan-title">{overview?.latestConfig ? __t(String(overview.latestConfig.type ?? 'mixed')) + ' · ' + __t('继续练习') : __t('还没有配置')}</div>
            <div className="plan-meta">
              <span>
                <Clock size={12} /> {overview?.latestConfig?.durationMin ?? 0} 分钟
              </span>
              <span>
                <BookOpen size={12} /> {overview?.latestConfig ? (Object.values(overview.latestConfig.counts ?? {}) as number[]).reduce((a: number, b: number) => Number(a) + Number(b), 0) : 0} 题
              </span>
              <span>
                <Gauge size={12} /> 难度 {overview?.latestConfig?.difficulty ?? 0}/5
              </span>
            </div>
            <div className="plan-tags">
              <Chip tone="brass">{overview?.latestConfig?.basis === 'kb_strict' ? '严格知识库' : '知识库优先'}</Chip>
              <Chip>{overview?.latestConfig?.mode === 'simulation' ? '模拟模式' : '练习模式'}</Chip>
              <Chip>{__t(overview?.latestConfig?.services?.verifyCitations === false ? '引用关闭' : '引用校验')}</Chip>
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <div className="row-between" style={{ fontSize: 10, color: 'var(--ink-3)', marginBottom: 6 }}>
              <span>本场外发预估</span>
              <span className="mono">{__tf('{n} 次调用', { n: String(overview?.calls ?? 0) })} · ${Number(overview?.costUsd ?? 0).toFixed(3)} / ${Number(overview?.budgetUsd ?? 0).toFixed(2)}</span>
            </div>
            <div className="progress sm">
              <div className="progress-bar" style={{ width: `${Math.min(100, Math.max(2, overview?.budgetUsedPct ?? 0))}%` }} />
            </div>
            <div style={{ marginTop: 8, fontSize: 9.5, color: 'var(--ink-4)', lineHeight: 1.5 }}>
              对话内容会发送至 DeepSeek；语音识别与向量化在本机完成。{overview?.budgetUsedPct >= 80 ? ' 成本预算即将用尽。' : ''}
            </div>
          </div>
          <div style={{ marginTop: 'auto', paddingTop: 16 }}>
            <Button variant="outline" size="sm" block onClick={() => navigate('new')}>
              调整本场配置
            </Button>
          </div>
        </div>
      </div>

      <div className="grid grid-12" style={{ marginTop: 16 }}>
        <div className="card span-7">
          <div className="card-head">
            <div>
              <div className="card-title">今日待练</div>
              <div className="card-sub">{__t('由错题与间隔重复队列生成')} · {overview?.reviewsDue ?? 3} {__t('项')} · {__t('约 24 分钟')}</div>
            </div>
            <Chip tone="brass">
              <Flame size={11} /> {__tf('连续 {n} 天', { n: String(overview?.streak ?? 12) })}
            </Chip>
          </div>
          <div className="card-body" style={{ paddingTop: 16, paddingBottom: 16 }}>
            {dashReviews.map((item: any) => (
              <div className="practice-item" key={item.id}>
                <button
                  className={`practice-check ${done.has(item.id) ? 'done' : ''}`}
                  aria-label="标记完成"
                  onClick={() => toggle(item.id)}
                >
                  <Check />
                </button>
                <div className="practice-body">
                  <div
                    className="practice-q"
                    style={{ textDecoration: done.has(item.id) ? 'line-through' : undefined, opacity: done.has(item.id) ? 0.5 : 1 }}
                  >
                    {item.kp}
                  </div>
                  <div className="practice-meta">
                    <span className={`due ${item.dueTone}`}>{__t(item.due)}</span>
                    <span>{reasonText(item.reason)}</span>
                  </div>
                </div>
                <Button size="sm" variant="ghost" loading={startingReview === item.id} trailing={<ChevronRight size={12} />} onClick={() => startReview(item)}>
                  练习
                </Button>
              </div>
            ))}
            {dashReviews.length === 0 && <div className="tiny" style={{ padding: '6px 0' }}>今天没有到期复习，保持节奏。</div>}
          </div>
          <div className="card-foot" style={{ padding: '12px 20px', borderTop: '1px solid var(--line)' }}>
            <button className="section-link" onClick={() => navigate('profile')}>
              {__t('查看完整复习队列')}（{overview?.reviewsDue ?? 5}）
              <ChevronRight size={12} />
            </button>
          </div>
        </div>

        <div className="card span-5">
          <div className="card-head">
            <div>
              <div className="card-title">最近面试</div>
              <div className="card-sub">{(overview?.completed ?? 0) > 0
                ? `${__tf('共 {n} 场', { n: String(overview?.completed ?? 0) })} · ${overview?.avgScore != null ? __tf('平均 {n} 分', { n: String(overview.avgScore) }) : __t('暂无平均分')}`
                : __t('还没有已完成的面试')}</div>
            </div>
            <button className="section-link" onClick={() => navigate('review')}>
              全部 <ChevronRight size={12} />
            </button>
          </div>
          <div className="card-body" style={{ paddingTop: 12, paddingBottom: 12 }}>
            {dashSessions.map((s: any) => (
              <button
                key={s.id}
                className="mini-session"
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => navigate(s.status === 'active' ? `live/${s.id}` : `live-report/${s.id}`)}
              >
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="mini-session-title">{__t(s.title ?? '未命名面试')}</div>
                  <div className="mini-session-meta">
                    <span>{s.startedAt ? new Date(s.startedAt).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-US') : __date(s.dateLabel)}</span>
                    <span>·</span>
                    <span>{s.status ?? s.duration}</span>
                    <span>·</span>
                    <span className="mono">{s.questions ?? '—'} 题</span>
                  </div>
                </div>
                <div className="mini-score">
                  {s.score ?? '—'}
                  <small>分</small>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-12" style={{ marginTop: 16 }}>
        <div className="card span-8">
          <div className="card-head">
            <div>
              <div className="card-title">知识面走势</div>
              <div className="card-sub">{__t('最近 8 场')} · {__t('得分与 3 场移动平均')}</div>
            </div>
            <div className="row gap-3">
              <span className="row gap-2 tiny">
                <span style={{ width: 10, height: 2, background: 'var(--brass)', borderRadius: 2 }} /> {__t('得分')}
              </span>
              <span className="row gap-2 tiny">
                <span style={{ width: 10, height: 2, background: 'var(--info)', borderRadius: 2 }} /> {__t('移动平均')}
              </span>
            </div>
          </div>
          <div className="card-body" style={{ padding: '8px 16px 12px' }}>
            <LineChart
              height={190}
              labels={trendLabels}
              series={[
                {
                  name: '得分',
                  color: 'var(--brass)',
                  area: true,
                  values: scoreSeries,
                },
                {
                  name: '移动平均',
                  color: 'var(--info)',
                  values: moving,
                },
              ]}
            />
          </div>
        </div>

        <div className="card span-4">
          <div className="card-head">
            <div>
              <div className="card-title">能力雷达</div>
              <div className="card-sub">最近一场 vs 前三场均值</div>
            </div>
            <span className="tag-square">P6</span>
          </div>
          <div style={{ padding: '10px 12px 14px', display: 'flex', justifyContent: 'center' }}>
            <Radar
              size={262}
              compact
              dimensions={radarDims.map((d: any) => d.name)}
              series={[
                {
                  name: '最近一场',
                  color: 'var(--brass)',
                  values: radarDims.map((d: any) => d.value),
                  area: true,
                },
                {
                  name: '前三场',
                  color: 'var(--ink-3)',
                  values: radarDims.map((d: any) => d.previous),
                  dashed: true,
                },
              ]}
            />
          </div>
          <div className="row-between" style={{ padding: '0 20px 16px' }}>
            <span className="row gap-2 tiny">
              <span style={{ width: 8, height: 2, background: 'var(--brass)' }} /> 本场
            </span>
            <span className="row gap-2 tiny">
              <span style={{ width: 8, height: 2, borderTop: '1px dashed var(--ink-3)' }} /> 基线
            </span>
            <span className="tiny" style={{ color: 'var(--ok)' }}>
              权衡意识 +4
            </span>
          </div>
        </div>
      </div>

      <SectionHead title="本机状态" />
      <div className="grid grid-12">
        <div className="card span-3 card-pad">
          <div className="slice-label">
            <ShieldCheck size={12} /> 本月用量
          </div>
          <div className="row-between" style={{ marginTop: 10 }}>
            <div>
              <div className="num" style={{ fontSize: 24 }}>
                ${Number(usage?.summary?.cost ?? 0).toFixed(3)}
              </div>
              <div className="tiny" style={{ marginTop: 3 }}>
                {__tf('{n} 次调用', { n: String(usage?.summary?.calls ?? 0) })} · {__t('预算')} ${Number(usage?.budgetUsd ?? 0).toFixed(2)} · {__t('已用')} {usage?.budgetUsedPct ?? 0}%
              </div>
            </div>
            <Sparkline values={(usage?.byDay ?? []).length ? usage.byDay.map((d: any) => Number(d.tokens ?? 0) / 1000) : [0, 0]} width={100} height={34} />
          </div>
          <div className="progress sm" style={{ marginTop: 12 }}>
            <div className="progress-bar" style={{ width: `${Math.min(100, Math.max(4, overview?.budgetUsedPct ?? 4))}%` }} />
          </div>
        </div>
        <div className="card span-3 card-pad">
          <div className="slice-label">
            <HardDrive size={12} /> 磁盘占用
          </div>
          <div className="row-between" style={{ marginTop: 10 }}>
            <div>
              <div className="num" style={{ fontSize: 24 }}>
                {storage ? `${((Number(storage.total) || 0) / 1024 / 1024).toFixed(1)} MB` : '—'}
              </div>
              <div className="tiny" style={{ marginTop: 3 }}>
                模型 {((Number(storage?.models) || 0) / 1024 / 1024).toFixed(1)} MB · 导出 {((Number(storage?.exports) || 0) / 1024).toFixed(0)} KB
              </div>
            </div>
          </div>
          <div className="progress sm" style={{ marginTop: 12 }}>
            <div className="progress-bar info" style={{ width: `${Math.min(100, Math.max(2, storage ? Math.round(((Number(storage.models) || 0) / Math.max(1, Number(storage.total) || 0)) * 100) : 2))}%` }} />
          </div>
        </div>
        <div className="card span-3 card-pad">
          <div className="slice-label">
            <Cpu size={12} /> 本地模型
          </div>
          <div className="row-between" style={{ marginTop: 10 }}>
            <div>
              <div className="num" style={{ fontSize: 24 }}>
                {models.filter((m: any) => m.status === 'installed').length} / {models.length}
              </div>
              <div className="tiny" style={{ marginTop: 3 }}>
                {models.filter((m: any) => m.status === 'downloading').length
                  ? __tf('{n} 个下载中', { n: String(models.filter((m: any) => m.status === 'downloading').length) })
                  : models.length
                    ? __t('全部就绪')
                    : __t('尚未添加模型')}
              </div>
            </div>
            <Chip tone={models.some((m: any) => m.status === 'downloading') ? 'warn' : models.length ? 'ok' : 'neutral'}>
              {__t(models.some((m: any) => m.status === 'downloading') ? '下载中' : models.length ? '就绪' : '空')}
            </Chip>
          </div>
          <div className="progress sm" style={{ marginTop: 12 }}>
            <div className="progress-bar" style={{ width: `${models.length ? Math.round((models.filter((m: any) => m.status === 'installed').length / models.length) * 100) : 2}%` }} />
          </div>
        </div>
        <button className="card span-3 card-pad card-hover" style={{ textAlign: 'left' }} onClick={() => navigate('providers')}>
          <div className="row-between">
            <div className="slice-label">
              <CalendarDays size={12} /> 外发记录
            </div>
            <ArrowUpRight size={14} style={{ color: 'var(--ink-4)' }} />
          </div>
          <div className="num" style={{ fontSize: 24, marginTop: 10 }}>
            {egress.length}
          </div>
          <div className="tiny" style={{ marginTop: 3 }}>
            {egress.length
              ? `${new Set(egress.map((e: any) => e.data_class ?? e.dataClass)).size} 类数据 · 目的地 ${[...new Set(egress.map((e: any) => e.destination))].slice(0, 2).join(', ')}`
              : '暂无外发记录'}
          </div>
          <div className="row gap-1" style={{ marginTop: 10 }}>
            <Chip>对话</Chip>
            <Chip>搜索</Chip>
            <Chip>网页抓取</Chip>
          </div>
        </button>
      </div>

      <div style={{ marginTop: 16 }}>
        <Callout tone="info">
          提示：按 <span className="mono">⌘K</span> 打开命令面板，可以快速跳转到任一页面或开始一场新面试。
        </Callout>
      </div>
    </div>
  )
}
