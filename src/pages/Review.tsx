import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  GitBranch,
  Search,
  Sparkles } from 'lucide-react'
import { navigate } from '../state'
import { api } from '../api/client'
import { __date, __t, __tf } from '../i18n'
import { Button, Callout, Chip, Segmented, useToast } from '../components/ui'
import type { SessionSummary } from '../data/types'

/* ============================================================
   Review center
   ============================================================ */

export function ReviewCenter() {
  const toast = useToast()
  const [filter, setFilter] = useState<'all' | 'fundamentals' | 'project' | 'coding' | 'mixed'>('all')
  const [sort, setSort] = useState<'recent' | 'score'>('recent')
  const [query, setQuery] = useState('')
  const [live, setLive] = useState<any[]>([])
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    api
      .sessions()
      .then((d) => {
        const rows = d.sessions ?? []
        setLive(rows)

      })
      .catch(() => {
        setLive([])
        // Never render "you have no interviews" when the host simply could not be reached.
        setLoadFailed(true)
      })
  }, [])

  const liveRows = useMemo<SessionSummary[]>(
    () =>
      live.map((s) => {
        const start = s.startedAt ? new Date(s.startedAt) : new Date()
        const end = s.endedAt ? new Date(s.endedAt) : null
        const mins = end ? Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000)) : 0
        const mode = s.config?.mode === 'simulation' ? '模拟模式' : '练习模式'
        return {
          id: s.id,
          title: s.title,
          role: s.role ?? '后端开发',
          date: start.toISOString().slice(0, 10),
          dateLabel: start.toLocaleDateString('zh-CN'),
          duration: mins ? `${mins} ${__t('分钟')}` : __t('进行中'),
          type: (s.config?.type ?? 'mixed') as any,
          score: s.score ?? 0,
          previous: s.score ?? 0,
          verdict: s.verdict ?? (s.status === 'completed' ? __t('已完成') : __t('进行中')),
          cost: `$${Number(s.costUsd ?? 0).toFixed(4)}`,
          tokens: String(s.tokens ?? 0),
          questions: s.questionCount ?? 0,
          mode,
          locked: Boolean(s.locked),
          tags: [s.config?.type === 'coding' ? 'Coding' : s.config?.type === 'project' ? '项目' : s.config?.type === 'fundamentals' ? '八股' : '综合'],
        } as SessionSummary
      }),
    [live],
  )

  const stats = useMemo(() => {
    if (liveRows.length === 0) {
      return { count: 0, avg: 0, best: 0, bestLabel: '—', hours: '0.0', unit: '小时', hint: '还没有已结束的面试' }
    }
    const completed = liveRows.filter((s) => s.score > 0)
    const avg = Math.round(completed.reduce((a, b) => a + b.score, 0) / Math.max(1, completed.length))
    const best = [...completed].sort((a, b) => b.score - a.score)[0]
    const mins = live.reduce((a, s) => {
      // Paused time must not count as practice; the server already subtracts it.
      if (typeof s.durationSec === 'number') return a + s.durationSec / 60
      if (!s.startedAt || !s.endedAt) return a
      return a + Math.max(0, (Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 60000)
    }, 0)
    return {
      count: liveRows.length,
      avg,
      best: best?.score ?? 0,
      bestLabel: best ? `${best.title} · ${best.date}` : '—',
      // "0.0 小时" for a real two-minute session reads like nothing happened; switch unit.
      hours: mins < 60 ? String(Math.max(1, Math.round(mins))) : (mins / 60).toFixed(1),
      unit: mins < 60 ? '分钟' : '小时',
      hint: `${live.filter((s) => s.status === 'completed').length} ${__t('场已完成')} · ${live.filter((s) => s.status === 'active').length} ${__t('场进行中')}`,
    }
  }, [liveRows, live])

  const filtered = useMemo(() => {
    let list = [...liveRows]
    if (filter !== 'all') list = list.filter((s) => s.type === filter)
    if (query.trim()) {
      const q = query.trim().toLowerCase()
      list = list.filter((s) => `${s.title}${s.role}${s.tags.join('')}`.toLowerCase().includes(q))
    }
    if (sort === 'score') list.sort((a, b) => b.score - a.score)
    return list
  }, [filter, sort, query, liveRows])

  const openSession = (s: SessionSummary) => {
    navigate(`live-report/${s.id}`)
  }

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">{__t('回顾与复盘')} · {stats.count} {__t('场')}</div>
          <h1 className="page-title">回顾中心</h1>
          <p className="page-sub">每场面试都可以逐题回放、查看证据与来源，也可以用新模型重新评分。所有历史版本并存可比。</p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<GitBranch size={14} />} onClick={() => navigate('lineage')}>
            溯源调试台
          </Button>
          <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => navigate('new')}>
            {__t('再来一场')}
          </Button>
        </div>
      </div>

      <div className="stat-strip" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
        <div className="stat-cell">
          <div className="slice-label">累计场次</div>
          <div className="stat-value">{stats.count}</div>
          <div className="hint">{stats.hint}</div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">{__t('平均分')}</div>
          <div className="stat-value">
            {stats.avg}<span className="unit">/100</span>
          </div>
          <div className="hint">{__t('真实会话平均分')}</div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">最佳场次</div>
          <div className="stat-value">
            {stats.best}<span className="unit">分</span>
          </div>
          <div className="hint">{stats.bestLabel}</div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">累计练习时长</div>
          <div className="stat-value">
            {stats.hours}
            <span className="unit">{__t(stats.unit)}</span>
          </div>
          <div className="hint">{__t('所有真实会话累计时长')}</div>
        </div>
      </div>

      <div className="filter-bar">
        <Chip tone="violet" dot>Agent Host{live.length ? ` · ${live.length} ${__t('场')}` : ''}</Chip>
        <div style={{ position: 'relative' }}>
          <Search
            size={13}
            style={{ position: 'absolute', left: 9, top: 9, color: 'var(--ink-4)' }}
          />
          <input
            className="input"
            placeholder="搜索公司、岗位或标签"
            style={{ paddingLeft: 27, width: 230, height: 30 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Segmented
          value={filter}
          onChange={setFilter}
          size="sm"
          options={[
            { value: 'all', label: '全部' },
            { value: 'mixed', label: '综合' },
            { value: 'fundamentals', label: '八股' },
            { value: 'project', label: '项目' },
            { value: 'coding', label: 'Coding' },
          ]}
        />
        <div className="filter-spacer" />
        <Segmented
          value={sort}
          onChange={setSort}
          size="sm"
          options={[
            { value: 'recent', label: '最近' },
            { value: 'score', label: '分数' },
          ]}
        />
      </div>

      <div className="review-table">
        {filtered.map((s) => (
          <button className="review-row" key={s.id} onClick={() => openSession(s)}>
            <div className="review-date">
              <div className="d">{s.date.slice(8)}</div>
              <div className="m">{s.date.slice(0, 7).replace('-', '.')}</div>
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="review-title">{__t(s.title)}</div>
              <div className="review-sub">
                <span className="tag-square">{s.mode === '模拟模式' ? 'SIM' : 'PRAC'}</span>
                {s.tags.map((t) => (
                  <Chip key={t}>{__t(t)}</Chip>
                ))}
              </div>
            </div>
            <div className="review-meta">
              {s.duration}
              <br />
              <span style={{ color: 'var(--ink-4)' }}>{s.tokens} tok · {s.cost}</span>
            </div>
            <button
              className="section-link"
              style={{ fontSize: 9, marginRight: 8, opacity: s.locked ? 1 : 0.55 }}
              title={s.locked ? __t('已锁定：不会被清理，点击解锁') : __t('锁定后不会被清理')}
              onClick={async (e) => {
                e.stopPropagation()
                try {
                  await api.lockSession(s.id, !s.locked)
                  setLive((prev: any[]) => prev.map((x) => (x.id === s.id ? { ...x, locked: !s.locked } : x)))
                } catch (err: any) {
                  toast({ title: __t('锁定失败'), desc: String(err?.message ?? err).slice(0, 120) })
                }
              }}
            >
              {s.locked ? __t('🔒 已锁定') : __t('🔓 未锁定')}
            </button>
            <div className="review-score">
              <div className="s">
                {s.score}
                <small>/100</small>
              </div>
              <div className={`delta ${s.score < s.previous ? 'down' : ''}`}>
                {s.score >= s.previous ? '+' : ''}
                {s.score - s.previous}
              </div>
            </div>
            <div className="review-arrow">
              <ChevronRight />
            </div>
          </button>
        ))}
        {filtered.length === 0 &&
          (loadFailed ? (
            <div className="empty">
              <div style={{ color: 'var(--bad)', marginBottom: 8 }}>{__t('无法加载：Agent Host 未连接')}</div>
              <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
                {__t('重新连接')}
              </Button>
            </div>
          ) : (
            <div className="empty">{__t('没有符合条件的场次')}</div>
          ))}
      </div>

      <div style={{ marginTop: 18 }}>
        <Callout tone="info" icon={<GitBranch size={14} />}>
          每场报告的每一项结论右侧都有一个来源标记。点击它们可以跳到溯源调试台，查看当时的上下文清单、引用校验状态与完整调用链。
        </Callout>
      </div>
    </div>
  )
}
