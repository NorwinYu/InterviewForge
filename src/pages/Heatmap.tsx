import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  CalendarClock,
  Info,
  Layers,
  Plus,
  Sparkles,
  Target,
  TrendingUp } from 'lucide-react'
import { navigate, useApp } from '../state'
import { __date, __t, __tf } from '../i18n'
import { Button, Chip, Drawer, Segmented } from '../components/ui'
import { HeatTreemap, LineChart, Ring, Sunburst, heatColor } from '../components/charts'

import { api } from '../api/client'
import type { HeatStatePoint } from '../data/types'

type Scope = 'all' | 'backend' | 'distributed' | 'target'
type View = 'treemap' | 'sunburst'

const scopeThemes: Record<Scope, string[] | null> = {
  all: null,
  backend: ['Java 基础', 'JVM', '并发编程', 'MySQL', 'Redis', '操作系统'],
  distributed: ['分布式系统', '消息队列'],
  target: ['分布式系统', 'Redis', 'MySQL', '并发编程', 'JVM', '项目经历'],
}

export default function Heatmap() {
  const { theme } = useApp()
  const [asOf, setAsOf] = useState(1)
  const [scope, setScope] = useState<Scope>('all')
  const [view, setView] = useState<View>('treemap')
  const [selected, setSelected] = useState<HeatStatePoint | null>(null)
  const [hover, setHover] = useState<{ p: HeatStatePoint; x: number; y: number } | null>(null)
  const [live, setLive] = useState<any>(null)

  useEffect(() => {
    api
      .heatmap()
      .then((out) => {
        setLive(out)
        if (out?.snapshots?.length) setAsOf(out.snapshots.length)
      })
      .catch(() => setLive(null))
  }, [])

  const liveModel = useMemo<{ states: HeatStatePoint[][]; snapshots: any[] } | null>(() => {
    if (!live?.snapshots?.length) return null
    const firstLit = new Map<string, number>()
    const states = live.snapshots.map((snap: any) =>
      snap.points.map((p: any) => {
        const lit = (p.exams ?? 0) > 0
        if (lit && !firstLit.has(p.id)) firstLit.set(p.id, snap.session)
        return {
          id: p.id,
          theme: p.theme,
          name: p.name,
          weight: p.importance ?? 3,
          baseMastery: p.mastery ?? 0,
          litAt: firstLit.get(p.id) ?? null,
          outside: Boolean(p.outside),
          inKb: true,
          mastery: lit ? p.mastery : null,
          exams: p.exams ?? 0,
          lastSession: lit ? snap.session : null,
        } as HeatStatePoint
      }),
    )
    return { states, snapshots: live.snapshots }
  }, [live])

  const sessionCount = liveModel?.snapshots.length ?? 0
  const liveSnapshot = liveModel?.snapshots[Math.min(sessionCount, Math.max(1, asOf)) - 1]
  const livePrev = liveModel?.snapshots[Math.min(sessionCount, Math.max(1, asOf)) - 2]

  const inScope = (p: HeatStatePoint) => {
    if (scope === 'target') return p.weight >= 4
    const allowed = scopeThemes[scope]
    return !allowed || allowed.includes(p.theme)
  }
  const state = useMemo<HeatStatePoint[]>(() => (liveModel ? liveModel.states[Math.min(sessionCount, Math.max(1, asOf)) - 1] ?? [] : []).filter(inScope), [asOf, scope, liveModel, sessionCount])
  const prev = livePrev?.metrics ?? null

  const metrics = useMemo(() => {
    const totalW = state.reduce((a, b) => a + b.weight, 0)
    const lit = state.filter((p) => p.mastery !== null)
    const litW = lit.reduce((a, b) => a + b.weight, 0)
    return {
      coverage: litW / Math.max(1, totalW),
      mastery: lit.reduce((a, b) => a + (b.mastery ?? 0) * b.weight, 0) / Math.max(1, litW),
      breadth: new Set(lit.map((p) => p.theme)).size,
      newLit: state.filter((p) => p.litAt === asOf).length,
      lit: lit.length,
      total: state.length,
    }
  }, [state, asOf])

  const columns = useMemo(() => {
    const themes = Array.from(new Set(state.map((p) => p.theme)))
    const weighted = themes
      .map((name) => ({
        name,
        weight: state.filter((p) => p.theme === name).reduce((a, b) => a + b.weight, 0),
      }))
      .sort((a, b) => b.weight - a.weight)
    const cols: string[][] = [[], [], []]
    const sums = [0, 0, 0]
    weighted.forEach((t) => {
      const idx = sums.indexOf(Math.min(...sums))
      cols[idx].push(t.name)
      sums[idx] += t.weight
    })
    return cols.filter((c) => c.length)
  }, [state])

  const trend = useMemo<{ coverage: number; mastery: number }[]>(() => {
    if (liveModel) {
      return liveModel.snapshots.map((s: any) => ({
        coverage: (s.metrics?.coverage ?? 0) * 100,
        mastery: (s.metrics?.mastery ?? 0) * 100,
      }))
    }
    return []
  }, [scope, liveModel])

  const asOfDate: string = liveSnapshot?.at ? __date(String(liveSnapshot.at).slice(0, 10)) : sessionCount ? `#${asOf}` : '—'

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">能力画像 · 知识面</div>
          <h1 className="page-title">知识热点图</h1>
          <p className="page-sub">
            一张图同时回答两件事：在资料范围内哪些考过、考得多深；考过的部分里哪里掌握得好、哪里仍然薄弱。
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Target size={14} />} onClick={() => navigate('new')}>
            针对薄弱考点出题
          </Button>
          <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => navigate('assistant')}>
            让教练解读
          </Button>
        </div>
      </div>

      <div className="heat-toolbar">
        <span className="tb-label">范围</span>
        <Segmented
          value={scope}
          onChange={(v) => setScope(v)}
          size="sm"
          options={[
            { value: 'all', label: '全部考点' },
            { value: 'backend', label: '后端八股' },
            { value: 'distributed', label: '分布式与中间件' },
            { value: 'target', label: '目标岗位 P6' },
          ]}
        />
        <span className="sep" />
        <span className="tb-label">视图</span>
        <Segmented
          value={view}
          onChange={(v) => setView(v)}
          size="sm"
          options={[
            { value: 'treemap', label: '矩形树图' },
            { value: 'sunburst', label: '旭日图' },
          ]}
        />
        <div style={{ marginLeft: 'auto' }} className="row gap-3">
          <div className="legend-grad" />
          <span className="tiny">掌握度 0% → 100%</span>
        </div>
      </div>

      <div className="metric-strip">
        <div className="metric-cell">
          <Ring value={metrics.coverage * 100} size={46} stroke={3} color="var(--info)" />
          <div className="metric-info">
            <div className="k">面试覆盖率</div>
            <div className="v">
              {(metrics.coverage * 100).toFixed(0)}
              <small>%</small>
            </div>
            <div className="delta">{prev ? __tf('较上场 +{n}%', { n: ((metrics.coverage - prev.coverage) * 100).toFixed(0) }) : __t('首场')}</div>
          </div>
        </div>
        <div className="metric-cell">
          <Ring value={metrics.mastery * 100} size={46} stroke={3} color="var(--ok)" />
          <div className="metric-info">
            <div className="k">平均掌握度</div>
            <div className="v">
              {(metrics.mastery * 100).toFixed(0)}
              <small>%</small>
            </div>
            <div className="delta">{prev ? __tf('较上场 +{n}%', { n: ((metrics.mastery - prev.mastery) * 100).toFixed(0) }) : '—'}</div>
          </div>
        </div>
        <div className="metric-cell">
          <Ring value={(metrics.breadth / Math.max(1, new Set(state.map((p) => p.theme)).size)) * 100} size={46} stroke={3} color="var(--brass)" />
          <div className="metric-info">
            <div className="k">知识面广度</div>
            <div className="v">
              {metrics.breadth}
              <small>个主题</small>
            </div>
            <div className="delta flat">{__tf('已考察 {a} / {b} 个考点', { a: metrics.lit, b: metrics.total })}</div>
          </div>
        </div>
        <div className="metric-cell">
          <Ring value={(metrics.newLit / Math.max(1, metrics.total)) * 100} size={46} stroke={3} color="var(--violet)" />
          <div className="metric-info">
            <div className="k">本场新点亮</div>
            <div className="v">
              {metrics.newLit}
              <small>个</small>
            </div>
            <div className="delta flat">
              {sessionCount ? __tf('蓝框标记 · 第 {n} 场', { n: asOf }) : __t('完成面试后开始记录')}
            </div>
          </div>
        </div>
      </div>

      <div className="heat-layout">
        <div className="heat-canvas">
          <div className="heat-head">
            <div>
              <h3>考点覆盖 × 掌握度</h3>
              <div className="sub">
                面积 = 考点重要度 · 颜色 = 掌握度 · 深浅 = 考察充分度 · 蓝框 = 本场新点亮
              </div>
            </div>
            <div className="row gap-2">
              <span className="asof">
                <CalendarClock size={11} />{' '}
                {sessionCount ? __tf('第 {n} 场之后 · {d}', { n: asOf, d: asOfDate }) : __t('尚无场次快照')}
              </span>
            </div>
          </div>

          {view === 'treemap' ? (
            <HeatTreemap
              points={state}
              theme={theme}
              newSession={asOf}
              columns={columns}
              onSelect={(p) => setSelected(p)}
              onHover={(p, e) => {
                if (!p || !e) setHover(null)
                else setHover({ p, x: e.clientX, y: e.clientY })
              }}
            />
          ) : (
            <Sunburst points={state} theme={theme} newSession={asOf} onSelect={(p) => setSelected(p)} />
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              padding: '10px 16px',
              borderTop: '1px solid var(--line)',
              flexWrap: 'wrap',
            }}
          >
            <span className="tiny">共 {metrics.total} 个考点 · {metrics.lit} 个已考察</span>
            <span className="tiny" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="legend-swatch untested" /> 尚未考察
            </span>
            <span className="tiny" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="legend-swatch new" /> 本场新点亮
            </span>
            <span className="tiny" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 10, height: 10, border: '1px solid var(--line-3)', borderRadius: 2, background: 'transparent' }} />
              资料外考点
            </span>
            <span className="tiny" style={{ marginLeft: 'auto' }}>
              数据来自考点状态快照 · 只属于本 Profile
            </span>
          </div>
        </div>

        <aside className="heat-side">
          <div className="heat-card">
            <h4>
              <CalendarClock size={13} /> 场次回放
            </h4>
            {sessionCount < 2 ? (
              <div className="tiny" style={{ color: 'var(--ink-3)', lineHeight: 1.8, padding: '6px 0' }}>
                {__t('至少完成两场面试后，这里才能对比知识面的变化。')}
              </div>
            ) : (
              <>
            <div className="sub">拖动时间轴，看知识面如何逐场被点亮。</div>
            <div className="scrub">
              <input
                type="range"
                className="scrub-range"
                min={1}
                max={sessionCount}
                value={asOf}
                style={{ '--fill': `${((Math.min(asOf, sessionCount) - 1) / Math.max(1, sessionCount - 1)) * 100}%` } as CSSProperties}
                onChange={(e) => setAsOf(Number(e.target.value))}
              />
              <div className="scrub-ticks">
                {Array.from({ length: Math.min(8, sessionCount) }, (_, i) => {
                  const n = Math.round(1 + (i * (sessionCount - 1)) / Math.max(1, Math.min(8, sessionCount) - 1))
                  return (
                    <span key={`${n}-${i}`} className={asOf === n ? 'on' : ''} onClick={() => setAsOf(n)}>
                      {n}
                    </span>
                  )
                })}
              </div>
            </div>
            <div className="scrub-now">
              <div className="k">{__tf('第 {n} 场之后', { n: asOf })}</div>
              <div className="v">
                {__tf('{n} 个新考点被点亮', { n: metrics.newLit })}
              </div>
              <div className="d">
                {__tf('覆盖率 {c}% · 掌握度 {m}%', {
                  c: (metrics.coverage * 100).toFixed(0),
                  m: (metrics.mastery * 100).toFixed(0),
                })}
              </div>
            </div>
            <div className="row gap-2" style={{ marginTop: 12 }}>
              <Button size="sm" variant="outline" block onClick={() => setAsOf(sessionCount)}>
                回到当前
              </Button>
              <Button
                size="sm"
                variant="primary"
                block
                onClick={() => liveSnapshot?.sessionId && navigate(`live-report/${liveSnapshot.sessionId}`)}
                disabled={asOf !== sessionCount || !liveSnapshot?.sessionId}
              >
                查看本场报告
              </Button>
            </div>
              </>
            )}
          </div>

          <div className="heat-card">
            <h4>
              <TrendingUp size={13} /> 逐场趋势
            </h4>
            <div className="sub">覆盖率与平均掌握度按场次累计</div>
            <div style={{ marginTop: 12, marginLeft: -8, marginRight: -4 }}>
              <LineChart
                compact
                height={150}
                labels={liveModel ? trend.map((_, i) => String(i + 1)) : ['1', '', '3', '', '5', '', '7', '', '9', '', '11', '', '13', '', '15']}
                series={[
                  { name: '覆盖率', color: 'var(--info)', values: trend.map((t) => Math.round(t.coverage)), area: true },
                  { name: '掌握度', color: 'var(--ok)', values: trend.map((t) => Math.round(t.mastery)) },
                ]}
                ticks={3}
              />
            </div>
          </div>

          <div className="heat-card">
            <h4>
              <Info size={13} /> 图例
            </h4>
            <div className="legend-block">
              <div className="legend-row">
                <span className="legend-grad" />
                <span>低</span>
                <span style={{ marginLeft: 'auto' }}>掌握度</span>
                <span>高</span>
              </div>
              <div className="legend-row">
                <span className="legend-swatches">
                  <span className="legend-swatch" style={{ background: heatColor(0.6, 1, theme) }} />
                  <span className="legend-swatch" style={{ background: heatColor(0.6, 3, theme) }} />
                </span>
                <span>考过 1 次 → 多次且追问深入</span>
              </div>
              <div className="legend-row">
                <span className="legend-swatch untested" />
                <span>尚未考察 · 显示为灰色斜纹</span>
              </div>
              <div className="legend-row">
                <span className="legend-swatch new" />
                <span>本场新点亮</span>
              </div>
            </div>
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px dashed var(--line)', fontSize: 10, color: 'var(--ink-4)', lineHeight: 1.6 }}>
              考点主要来自知识库抽取；纯模型或联网产生的考点会归并到最近的主题下，并标记为「资料外」。
            </div>
          </div>
        </aside>
      </div>

      {hover && (
        <div
          className="hm-tooltip"
          style={{
            left: Math.min(hover.x + 16, window.innerWidth - 250),
            top: Math.min(hover.y + 16, window.innerHeight - 210),
          }}
        >
          <div className="hm-tt-title">{__t(hover.p.name)}</div>
          <div className="hm-tt-path">
            {__t(hover.p.theme)} · {hover.p.outside ? '资料外考点' : hover.p.inKb ? '资料内' : '资料外'}
          </div>
          <div className="hm-tt-grid">
            <div>
              <div className="hm-tt-k">掌握度</div>
              <div className="hm-tt-v">
                {hover.p.mastery === null ? '未考察' : `${Math.round(hover.p.mastery * 100)}%`}
              </div>
            </div>
            <div>
              <div className="hm-tt-k">考察次数</div>
              <div className="hm-tt-v">{hover.p.exams} 次</div>
            </div>
            <div>
              <div className="hm-tt-k">重要度</div>
              <div className="hm-tt-v">{hover.p.weight} / 7</div>
            </div>
            <div>
              <div className="hm-tt-k">最近考察</div>
              <div className="hm-tt-v">{hover.p.lastSession ? `第 ${hover.p.lastSession} 场` : '—'}</div>
            </div>
          </div>
          <div className="hm-tt-foot">点击查看相关题目与资料来源</div>
        </div>
      )}

      <Drawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.name ?? ''}
        subtitle={selected ? `${selected.theme} · ${selected.outside ? '资料外考点' : '资料内考点'}` : ''}
        footer={
          <div className="row gap-2">
            <Button
              variant="primary"
              block
              icon={<Plus size={14} />}
              onClick={() => {
                setSelected(null)
                navigate('new')
              }}
            >
              针对此考点出题
            </Button>
            <Button
              variant="outline"
              block
              icon={<Layers size={14} />}
              onClick={() => {
                setSelected(null)
                navigate('knowledge')
              }}
            >
              查看原文出处
            </Button>
          </div>
        }
      >
        {selected && (
          <>
            <div className="drill-head-meta">
              <Chip tone="brass">重要度 {selected.weight} / 7</Chip>
              {selected.litAt === asOf && <Chip tone="info">本场新点亮</Chip>}
              <Chip tone={selected.outside ? 'warn' : 'ok'}>{selected.outside ? '资料外' : '知识库有资料'}</Chip>
              <Chip>{selected.theme}</Chip>
            </div>

            <div className="drill-stats">
              <div className="drill-stat">
                <div className="k">掌握度</div>
                <div className="v">{selected.mastery === null ? '未考察' : `${Math.round(selected.mastery * 100)}%`}</div>
              </div>
              <div className="drill-stat">
                <div className="k">考察次数</div>
                <div className="v">{selected.exams} 次</div>
              </div>
              <div className="drill-stat">
                <div className="k">最近考察</div>
                <div className="v">{selected.lastSession ? `第 ${selected.lastSession} 场` : '—'}</div>
              </div>
            </div>

            <div style={{ marginBottom: 18 }}>
              <div className="row-between" style={{ marginBottom: 6 }}>
                <span className="tiny">掌握度</span>
                <span className="mono" style={{ fontSize: 10 }}>
                  {Math.round((selected.mastery ?? 0) * 100)} / 100
                </span>
              </div>
              <div className="progress">
                <div
                  className="progress-bar"
                  style={{
                    width: `${(selected.mastery ?? 0) * 100}%`,
                    background:
                      (selected.mastery ?? 0) < 0.4
                        ? 'var(--bad)'
                        : (selected.mastery ?? 0) < 0.6
                          ? 'var(--warn)'
                          : 'var(--ok)',
                  }}
                />
              </div>
            </div>

            <div className="panel-head">
              <h3>历次考察</h3>
              <span className="tiny" style={{ marginLeft: 'auto' }}>按场次</span>
            </div>
            <div style={{ marginBottom: 18 }}>
              {Array.from({ length: Math.min(4, Math.max(1, selected.exams)) }).map((_, i) => {
                const n = Math.max(1, (selected.lastSession ?? asOf) - i * 2)
                return (
                  <div className="history-row" key={i}>
                    <span className="tag-square">#{n}</span>
                    <span style={{ color: 'var(--ink-2)' }}>第 {n} 场 · 综合面试</span>
                    <Chip tone={i === 0 ? 'warn' : 'neutral'}>{i === 0 ? '部分命中' : '命中'}</Chip>
                    <span className="s">{Math.max(45, Math.round((selected.mastery ?? 0.5) * 100) - i * 6)} 分</span>
                  </div>
                )
              })}
            </div>

            <div className="panel-head">
              <h3>资料来源</h3>
            </div>
            <div className="ref-answer" style={{ marginBottom: 16 }}>
              {selected.inKb && !selected.outside ? (
                <>
                  <div className="ref-item">
                    <span className="rn">1</span>
                    <span className="rt">
                      知识库 · 后端八股 › {selected.theme} › {selected.name}
                    </span>
                    <span className="rs">
                      <span className="src kb">
                        <span className="src-dot" />
                        K12
                      </span>
                    </span>
                  </div>
                  <div className="ref-item">
                    <span className="rn">2</span>
                    <span className="rt">参考解与评分要点已标注出处，引用校验状态为「已验证」。</span>
                  </div>
                </>
              ) : (
                <div className="ref-item">
                  <span className="rn">!</span>
                  <span className="rt">
                    该考点来自模型知识或联网内容，你的知识库中没有对应资料。报告中的结论会标注「未经资料验证」。
                  </span>
                </div>
              )}
            </div>

            <div className="callout info" style={{ fontSize: 10.5 }}>
              掌握度由学习者模型按每次作答的要点命中更新；置信度随考察次数上升。久未复习的考点会按遗忘曲线褪色，并进入复习队列。
            </div>
          </>
        )}
      </Drawer>
    </div>
  )
}
