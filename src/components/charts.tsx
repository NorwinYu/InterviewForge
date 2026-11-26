import { useId, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import type { HeatStatePoint } from '../data/types'
import { __t } from '../i18n'

/* ------------------------------------------------------------
   helpers
   ------------------------------------------------------------ */

function mixHex(a: string, b: string, t: number) {
  const pa = a.replace('#', '')
  const pb = b.replace('#', '')
  const ai = parseInt(pa, 16)
  const bi = parseInt(pb, 16)
  const ar = (ai >> 16) & 255
  const ag = (ai >> 8) & 255
  const ab = ai & 255
  const br = (bi >> 16) & 255
  const bg = (bi >> 8) & 255
  const bb = bi & 255
  const to = (v: number) => Math.round(v).toString(16).padStart(2, '0')
  return `#${to(ar + (br - ar) * t)}${to(ag + (bg - ag) * t)}${to(ab + (bb - ab) * t)}`
}

function lerpStops(stops: [number, string][], t: number) {
  const v = Math.min(1, Math.max(0, t))
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [p0, c0] = stops[i]
    const [p1, c1] = stops[i + 1]
    if (v >= p0 && v <= p1) return mixHex(c0, c1, (v - p0) / (p1 - p0 || 1))
  }
  return stops[stops.length - 1][1]
}

export function heatColor(mastery: number | null, exams: number, theme: 'dark' | 'light') {
  if (mastery === null) return 'transparent'
  const stops: [number, string][] =
    theme === 'light'
      ? [
          [0, '#a9483d'],
          [0.5, '#b08438'],
          [1, '#3f7f5d'],
        ]
      : [
          [0, '#b25a4c'],
          [0.5, '#bd9354'],
          [1, '#5f9877'],
        ]
  const base = lerpStops(stops, mastery)
  const wash = theme === 'light' ? '#efeade' : '#171a1e'
  const t = Math.max(0, 0.4 - exams * 0.11)
  return mixHex(base, wash, t)
}

export function heatTextColor() {
  return 'rgba(14,13,10,.84)'
}

/* ------------------------------------------------------------
   Radar
   ------------------------------------------------------------ */

export interface RadarSeries {
  name: string
  values: number[]
  color: string
  fill?: boolean
  area?: boolean
  dashed?: boolean
}

export function Radar({
  dimensions,
  series,
  size = 280,
  compact = false,
}: {
  dimensions: string[]
  series: RadarSeries[]
  size?: number
  compact?: boolean
}) {
  const cx = size / 2
  const cy = size / 2
  const r = size / 2 - (compact ? 30 : 40)
  const n = dimensions.length
  const angle = (i: number) => -Math.PI / 2 + (i * Math.PI * 2) / n
  const point = (v: number, i: number) => {
    const rad = (Math.max(0, Math.min(100, v)) / 100) * r
    return [cx + Math.cos(angle(i)) * rad, cy + Math.sin(angle(i)) * rad]
  }
  const labelPoint = (i: number) => [cx + Math.cos(angle(i)) * (r + (compact ? 15 : 19)), cy + Math.sin(angle(i)) * (r + (compact ? 15 : 19))]
  const rings = [0.25, 0.5, 0.75, 1]

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ overflow: 'visible' }}>
      {rings.map((ring) => (
        <polygon
          key={ring}
          points={Array.from({ length: n })
            .map((_, i) => {
              const [x, y] = point(ring * 100, i)
              return `${x},${y}`
            })
            .join(' ')}
          fill="none"
          stroke="var(--line)"
          strokeWidth={1}
        />
      ))}
      {dimensions.map((_, i) => {
        const [x, y] = point(100, i)
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="var(--line)" strokeWidth={1} />
      })}
      {series.map((s) => (
        <g key={s.name}>
          <polygon
            points={s.values
              .map((v, i) => {
                const [x, y] = point(v, i)
                return `${x},${y}`
              })
              .join(' ')}
            fill={s.dashed ? 'none' : s.color}
            fillOpacity={s.dashed ? 0 : s.area === false ? 0.045 : 0.1}
            stroke={s.color}
            strokeWidth={1.5}
            strokeDasharray={s.dashed ? '3 3' : undefined}
            strokeLinejoin="round"
          />
          {!s.dashed &&
            s.values.map((v, i) => {
              const [x, y] = point(v, i)
              return (
                <circle
                  key={i}
                  cx={x}
                  cy={y}
                  r={compact ? 2 : 2.4}
                  fill="var(--panel)"
                  stroke={s.color}
                  strokeWidth={1.5}
                />
              )
            })}
        </g>
      ))}
      {dimensions.map((d, i) => {
        const [x, y] = labelPoint(i)
        const cos = Math.cos(angle(i))
        const anchor = Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end'
        // Long labels used to run past the card and overlap the neighbouring column.
        // Wrap into at most two short lines and elide the rest.
        const label = __t(d)
        const perLine = compact ? 6 : 7
        const lines: string[] = []
        for (let k = 0; k < label.length && lines.length < 2; k += perLine) lines.push(label.slice(k, k + perLine))
        if (label.length > perLine * 2) lines[1] = `${lines[1].slice(0, perLine - 1)}…`
        const lineHeight = compact ? 10 : 11
        const startY = y + 3 - ((lines.length - 1) * lineHeight) / 2
        return (
          <text
            key={d}
            x={x}
            y={startY}
            textAnchor={anchor}
            fontSize={compact ? 9 : 9.5}
            fill="var(--ink-3)"
            fontFamily="var(--font-ui)"
          >
            {lines.map((line, li) => (
              <tspan key={li} x={x} dy={li === 0 ? 0 : lineHeight}>
                {line}
              </tspan>
            ))}
          </text>
        )
      })}
    </svg>
  )
}

/* ------------------------------------------------------------
   Ring
   ------------------------------------------------------------ */

export function Ring({
  value,
  size = 72,
  stroke = 5,
  color = 'var(--brass)',
  track = 'var(--line)',
  label,
  sub,
}: {
  value: number
  size?: number
  stroke?: number
  color?: string
  track?: string
  label?: string
  sub?: string
}) {
  const id = useId()
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const dash = (Math.min(100, Math.max(0, value)) / 100) * c
  return (
    <div style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <defs>
          <linearGradient id={`ring-${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.95" />
            <stop offset="100%" stopColor={color} stopOpacity="0.55" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`url(#ring-${id})`}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${c - dash}`}
        />
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          lineHeight: 1.05,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: size * 0.3,
            letterSpacing: '-0.02em',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {label ?? Math.round(value)}
        </span>
        {sub && (
          <span style={{ fontSize: 8, color: 'var(--ink-4)', marginTop: 3, letterSpacing: '0.04em' }}>
            {sub}
          </span>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------
   Sparkline
   ------------------------------------------------------------ */

export function Sparkline({
  values,
  width = 132,
  height = 34,
  color = 'var(--brass)',
  area = true,
}: {
  values: number[]
  width?: number
  height?: number
  color?: string
  area?: boolean
}) {
  const id = useId()
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pad = 3
  const pts = values.map((v, i) => {
    const x = pad + (i / Math.max(1, values.length - 1)) * (width - pad * 2)
    const y = height - pad - ((v - min) / span) * (height - pad * 2)
    return [x, y]
  })
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const areaPath = `${line} L${width - pad},${height} L${pad},${height} Z`
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <defs>
        <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.26" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {area && <path d={areaPath} fill={`url(#spark-${id})`} />}
      <path d={line} fill="none" stroke={color} strokeWidth={1.4} strokeLinecap="round" />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={2} fill={color} />
    </svg>
  )
}

/* ------------------------------------------------------------
   Line chart
   ------------------------------------------------------------ */

export interface LineSeries {
  name: string
  color: string
  values: (number | null)[]
  dashed?: boolean
  area?: boolean
  width?: number
}

export function LineChart({
  series,
  labels,
  height = 200,
  yMax = 100,
  yMin = 0,
  unit = '%',
  ticks = 4,
  compact = false,
}: {
  series: LineSeries[]
  labels: string[]
  height?: number
  yMax?: number
  yMin?: number
  unit?: string
  ticks?: number
  compact?: boolean
}) {
  const id = useId()
  const W = compact ? 330 : 680
  const H = height
  const m = compact ? { l: 34, r: 8, t: 16, b: 20 } : { l: 34, r: 14, t: 14, b: 24 }
  const fs = compact ? 10 : 8.5
  const iw = W - m.l - m.r
  const ih = H - m.t - m.b
  const n = labels.length
  const x = (i: number) => m.l + (i / Math.max(1, n - 1)) * iw
  const y = (v: number) => m.t + (1 - (v - yMin) / (yMax - yMin)) * ih
  const [hover, setHover] = useState<number | null>(null)

  const gridValues = Array.from({ length: ticks + 1 }, (_, i) => yMin + ((yMax - yMin) * i) / ticks)

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        <defs>
          {series.map((s, si) => (
            <linearGradient key={s.name} id={`lc-${id}-${si}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {gridValues.map((v) => (
          <g key={v}>
            <line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeDasharray="2 4" />
            <text x={m.l - 6} y={y(v) + 3} textAnchor="end" fontSize={fs} fill="var(--ink-4)" fontFamily="var(--font-mono)">
              {Math.round(v)}
              {unit}
            </text>
          </g>
        ))}
        {labels.map((l, i) => (
          <text
            key={`${l}-${i}`}
            x={x(i)}
            y={H - 7}
            textAnchor="middle"
            fontSize={fs}
            fill="var(--ink-4)"
            fontFamily="var(--font-mono)"
          >
            {l}
          </text>
        ))}
        {hover !== null && (
          <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} stroke="var(--line-2)" strokeDasharray="3 3" />
        )}
        {series.map((s, si) => {
          let d = ''
          let started = false
          s.values.forEach((v, i) => {
            if (v === null) return
            d += `${started ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `
            started = true
          })
          const areaD =
            s.values.filter((v) => v !== null).length > 1
              ? `${d} L${x(n - 1)},${m.t + ih} L${x(0)},${m.t + ih} Z`
              : ''
          return (
            <g key={s.name}>
              {s.area && <path d={areaD} fill={`url(#lc-${id}-${si})`} />}
              <path
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={1.6}
                strokeDasharray={s.dashed ? '4 4' : undefined}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {s.values.map((v, i) =>
                v === null ? null : (
                  <circle
                    key={i}
                    cx={x(i)}
                    cy={y(v)}
                    r={hover === i ? 3.4 : 2.2}
                    fill="var(--panel)"
                    stroke={s.color}
                    strokeWidth={1.5}
                  />
                ),
              )}
            </g>
          )
        })}
        {hover !== null && (
          <g>
            {series.map((s) => {
              const v = s.values[hover]
              if (v === null || v === undefined) return null
              return (
                <g key={s.name}>
                  <circle cx={x(hover)} cy={y(v)} r={3.2} fill={s.color} />
                  <text
                    x={x(hover)}
                    y={y(v) - 9}
                    textAnchor="middle"
                    fontSize={9}
                    fill={s.color}
                    fontFamily="var(--font-mono)"
                  >
                    {v}
                    {unit}
                  </text>
                </g>
              )
            })}
          </g>
        )}
        <rect
          x={m.l}
          y={m.t}
          width={iw}
          height={ih}
          fill="transparent"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const rect = (e.currentTarget as SVGRectElement).getBoundingClientRect()
            const ratio = (e.clientX - rect.left) / rect.width
            const idx = Math.round(ratio * (n - 1))
            setHover(Math.max(0, Math.min(n - 1, idx)))
          }}
        />
      </svg>
      {series.length > 1 && (
        <div className="row gap-4" style={{ paddingLeft: 8, marginTop: 2 }}>
          {series.map((s) => (
            <span key={s.name} className="row gap-2 tiny">
              <span style={{ width: 10, height: 2, background: s.color, borderRadius: 2 }} />
              {__t(s.name)}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------
   Treemap layout
   ------------------------------------------------------------ */

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function splitTreemap(items: { id: string; weight: number }[], rect: Rect): (Rect & { id: string })[] {
  if (items.length === 0) return []
  if (items.length === 1) return [{ ...rect, id: items[0].id }]
  const total = items.reduce((a, b) => a + b.weight, 0)
  let acc = 0
  let split = 1
  let best = Infinity
  for (let i = 0; i < items.length; i += 1) {
    acc += items[i].weight
    const diff = Math.abs(acc - total / 2)
    if (diff < best) {
      best = diff
      split = i + 1
    }
  }
  const first = items.slice(0, split)
  const second = items.slice(split)
  const firstW = first.reduce((a, b) => a + b.weight, 0)
  const ratio = firstW / total
  if (rect.w >= rect.h) {
    const w1 = rect.w * ratio
    return [
      ...splitTreemap(first, { x: rect.x, y: rect.y, w: w1, h: rect.h }),
      ...splitTreemap(second, { x: rect.x + w1, y: rect.y, w: rect.w - w1, h: rect.h }),
    ]
  }
  const h1 = rect.h * ratio
  return [
    ...splitTreemap(first, { x: rect.x, y: rect.y, w: rect.w, h: h1 }),
    ...splitTreemap(second, { x: rect.x, y: rect.y + h1, w: rect.w, h: rect.h - h1 }),
  ]
}

export const heatColumns = [
  ['算法', 'Java 基础', 'JVM', '项目经历'],
  ['分布式系统', 'Redis', '操作系统'],
  ['并发编程', 'MySQL', '计算机网络', '消息队列'],
]

export function HeatTreemap({
  points,
  theme,
  newSession,
  onSelect,
  onHover,
  columns = heatColumns,
}: {
  points: HeatStatePoint[]
  theme: 'dark' | 'light'
  newSession: number | null
  onSelect: (p: HeatStatePoint) => void
  onHover: (p: HeatStatePoint | null, e?: { clientX: number; clientY: number }) => void
  columns?: string[][]
}) {
  return (
    <div className="hm-grid">
      {columns.map((column, ci) => {
        const themes = column
          .map((name) => {
            const pts = points.filter((p) => p.theme === name).sort((a, b) => b.weight - a.weight)
            return { name, pts, weight: pts.reduce((a, b) => a + b.weight, 0) }
          })
          .filter((t) => t.pts.length)
        return (
          <div className="hm-col" key={ci}>
            {themes.map((t) => {
              const lit = t.pts.filter((p) => p.mastery !== null)
              const layout = splitTreemap(
                t.pts.map((p) => ({ id: p.id, weight: p.weight })),
                { x: 0, y: 0, w: 1, h: 1 },
              )
              const byId = new Map(t.pts.map((p) => [p.id, p]))
              return (
                <div
                  key={t.name}
                  className="hm-theme"
                  style={{ flex: `${Math.max(2, t.weight)} 1 0px`, minHeight: `${58 + t.pts.length * 16}px` }}
                >
                  <div className="hm-theme-head">
                    {__t(t.name)}
                    <span className="pct">
                      {lit.length}/{t.pts.length}
                    </span>
                  </div>
                  <div className="hm-tiles">
                    {layout.map((r) => {
                      const p = byId.get(r.id)!
                      const isNew = p.litAt !== null && p.litAt === newSession && p.mastery !== null
                      const style: CSSProperties = {
                        position: 'absolute',
                        left: `${r.x * 100}%`,
                        top: `${r.y * 100}%`,
                        width: `${r.w * 100}%`,
                        height: `${r.h * 100}%`,
                        background: p.mastery === null ? undefined : heatColor(p.mastery, p.exams, theme),
                      }
                      return (
                        <button
                          key={p.id}
                          className={`hm-tile ${p.mastery === null ? 'untested' : ''} ${isNew ? 'new' : ''} ${p.outside ? 'outside' : ''}`}
                          style={style}
                          onClick={() => onSelect(p)}
                          onMouseEnter={(e) => onHover(p, { clientX: e.clientX, clientY: e.clientY })}
                          onMouseMove={(e) => onHover(p, { clientX: e.clientX, clientY: e.clientY })}
                          onMouseLeave={() => onHover(null)}
                        >
                          <span className="hm-tile-name" style={{ color: p.mastery === null ? undefined : heatTextColor() }}>
                            {__t(p.name)}
                          </span>
                          {p.mastery !== null && r.h > 0.14 && (
                            <span className="hm-tile-mastery">{Math.round(p.mastery * 100)}</span>
                          )}
                          {isNew && <span className="hm-tile-dot" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------
   Sunburst
   ------------------------------------------------------------ */

export function Sunburst({
  points,
  theme,
  newSession,
  onSelect,
}: {
  points: HeatStatePoint[]
  theme: 'dark' | 'light'
  newSession: number | null
  onSelect: (p: HeatStatePoint) => void
}) {
  const themes = useMemo(() => {
    const map = new Map<string, HeatStatePoint[]>()
    points.forEach((p) => {
      if (!map.has(p.theme)) map.set(p.theme, [])
      map.get(p.theme)!.push(p)
    })
    return Array.from(map.entries()).map(([name, pts]) => ({
      name,
      pts,
      weight: pts.reduce((a, b) => a + b.weight, 0),
    }))
  }, [points])

  const total = themes.reduce((a, b) => a + b.weight, 0)
  const cx = 210
  const cy = 210
  const r1 = 76
  const r2 = 108
  const r3 = 190

  const arc = (a0: number, a1: number, inner: number, outer: number) => {
    const large = a1 - a0 > Math.PI ? 1 : 0
    const p = (r: number, a: number) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r]
    const [x0, y0] = p(outer, a0)
    const [x1, y1] = p(outer, a1)
    const [x2, y2] = p(inner, a1)
    const [x3, y3] = p(inner, a0)
    return `M${x0},${y0} A${outer},${outer} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${inner},${inner} 0 ${large} 0 ${x3},${y3} Z`
  }

  let angle = -Math.PI / 2
  const themeArcs = themes.map((t) => {
    const span = (t.weight / total) * Math.PI * 2
    const a0 = angle
    const a1 = angle + span
    angle = a1
    return { ...t, a0, a1 }
  })

  return (
    <div className="sun-wrap">
      <svg viewBox="0 0 420 420" style={{ width: 390, height: 'auto', maxWidth: '100%' }}>
        <circle cx={cx} cy={cy} r={r1 - 2} fill="var(--panel-2)" stroke="var(--line)" />
        {themeArcs.map((t) => {
          const lit = t.pts.filter((p) => p.mastery !== null)
          const avg = lit.length ? lit.reduce((a, b) => a + (b.mastery ?? 0) * b.weight, 0) / lit.reduce((a, b) => a + b.weight, 0) : 0
          return (
            <g key={t.name}>
              <path
                d={arc(t.a0, t.a1, r1, r2)}
                fill={lit.length ? heatColor(avg, 3, theme) : 'var(--tile-untested)'}
                stroke="var(--bg-elev)"
                strokeWidth={1}
              />
              <text
                x={cx + Math.cos((t.a0 + t.a1) / 2) * ((r1 + r2) / 2)}
                y={cy + Math.sin((t.a0 + t.a1) / 2) * ((r1 + r2) / 2) + 3}
                textAnchor="middle"
                fontSize={8}
                fill={lit.length ? 'rgba(12,11,9,.8)' : 'var(--ink-3)'}
              >
                {__t(t.name).length > 6 ? __t(t.name).slice(0, 6) : __t(t.name)}
              </text>
              {(() => {
                let leafAngle = t.a0
                const leafTotal = t.weight || 1
                return t.pts.map((p) => {
                  const span = (p.weight / leafTotal) * (t.a1 - t.a0)
                  const l0 = leafAngle
                  const l1 = leafAngle + span
                  leafAngle = l1
                  const _newLit = p.litAt !== null && p.litAt === newSession && p.mastery !== null
                  return (
                    <path
                      key={p.id}
                      d={arc(l0, l1, r2, r3)}
                      fill={p.mastery === null ? 'var(--tile-untested)' : heatColor(p.mastery, p.exams, theme)}
                      stroke="var(--bg-elev)"
                      strokeWidth={1}
                      opacity={p.mastery === null ? 0.55 : 1}
                      onClick={() => onSelect(p)}
                      style={{ cursor: 'pointer' }}
                    >
                      <title>{`${__t(p.theme)} · ${__t(p.name)}${p.mastery === null ? ' · ' + __t('未考察') : ` · ${Math.round(p.mastery * 100)}%`}`}</title>
                    </path>
                  )
                })
              })()}
            </g>
          )
        })}
        <text x={cx} y={cy - 4} textAnchor="middle" fontSize={11} fill="var(--ink-3)" fontFamily="var(--font-ui)">
          覆盖考点
        </text>
        <text
          x={cx}
          y={cy + 18}
          textAnchor="middle"
          fontSize={22}
          fill="var(--ink)"
          fontFamily="var(--font-display)"
        >
          {points.filter((p) => p.mastery !== null).length}
          <tspan fontSize={10} fill="var(--ink-4)">
            {' '}
            / {points.length}
          </tspan>
        </text>
      </svg>
      <div className="sun-legend">
        {themeArcs.map((t) => {
          const lit = t.pts.filter((p) => p.mastery !== null).length
          return (
            <div className="item" key={t.name}>
              <span className="sw" style={{ background: heatColor(0.7, 4, theme) }} />
              {__t(t.name)}
              <span className="val">
                {lit}/{t.pts.length}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------
   Donut
   ------------------------------------------------------------ */

export function Donut({
  data,
  size = 112,
  stroke = 13,
  centerTop,
  centerBottom,
}: {
  data: { label: string; value: number; color: string }[]
  size?: number
  stroke?: number
  centerTop?: string
  centerBottom?: string
}) {
  const total = data.reduce((a, b) => a + b.value, 0) || 1
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  let offset = 0
  return (
    <div style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        {data.map((d) => {
          const len = (d.value / total) * c
          const el = (
            <circle
              key={d.label}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={d.color}
              strokeWidth={stroke}
              strokeDasharray={`${Math.max(0, len - 2)} ${c - len + 2}`}
              strokeDashoffset={-offset}
              strokeLinecap="butt"
              opacity={0.9}
            />
          )
          offset += len
          return el
        })}
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 22, lineHeight: 1 }}>{centerTop}</span>
        <span style={{ fontSize: 8.5, color: 'var(--ink-4)', marginTop: 3 }}>{centerBottom}</span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------
   Lineage DAG
   ------------------------------------------------------------ */

export interface DagNode {
  id: string
  label: string
  sub?: string
  layer: number
  row: number
  kind: 'call' | 'artifact' | 'claim' | 'source'
}

export interface DagEdge {
  from: string
  to: string
}

export function LineageDag({
  nodes,
  edges,
  width = 980,
  height = 380,
  onSelect,
  selected,
}: {
  nodes: DagNode[]
  edges: DagEdge[]
  width?: number
  height?: number
  onSelect: (id: string) => void
  selected: string | null
}) {
  const layers = Array.from(new Set(nodes.map((n) => n.layer))).sort((a, b) => a - b)
  const layerX = (layer: number) => {
    const idx = layers.indexOf(layer)
    return 70 + (idx / Math.max(1, layers.length - 1)) * (width - 190)
  }
  const rowsByLayer = new Map<number, DagNode[]>()
  nodes.forEach((n) => {
    if (!rowsByLayer.has(n.layer)) rowsByLayer.set(n.layer, [])
    rowsByLayer.get(n.layer)!.push(n)
  })
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>()
  rowsByLayer.forEach((arr, layer) => {
    arr.sort((a, b) => a.row - b.row)
    arr.forEach((n, i) => {
      const gap = (height - 80) / Math.max(1, arr.length)
      pos.set(n.id, { x: layerX(layer) - 72, y: 40 + gap * i + (gap - 46) / 2, w: 144, h: 46 })
    })
  })

  const connected = new Set<string>()
  if (selected) {
    connected.add(selected)
    edges.forEach((e) => {
      if (e.from === selected) connected.add(e.to)
      if (e.to === selected) connected.add(e.from)
    })
  }

  const colors: Record<DagNode['kind'], string> = {
    call: 'var(--violet)',
    artifact: 'var(--brass)',
    claim: 'var(--info)',
    source: 'var(--ok)',
  }

  return (
    <div className="graph-canvas">
      <svg viewBox={`0 0 ${width} ${height}`}>
        <defs>
          <marker id="dag-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill="var(--line-3)" />
          </marker>
        </defs>
        {layers.map((layer, i) => (
          <g key={layer}>
            <text
              x={layerX(layer) - 72}
              y={22}
              fontSize={8}
              letterSpacing="0.1em"
              fill="var(--ink-4)"
              fontFamily="var(--font-mono)"
            >
              {['调用', '生成物', '结论', '来源'][i] ?? `L${layer}`}
            </text>
            <line x1={layerX(layer) - 72} x2={layerX(layer) + 72} y1={32} y2={32} stroke="var(--line)" />
          </g>
        ))}
        {edges.map((e, i) => {
          const a = pos.get(e.from)
          const b = pos.get(e.to)
          if (!a || !b) return null
          const dim = selected && !(connected.has(e.from) && connected.has(e.to))
          const x1 = a.x + a.w
          const y1 = a.y + a.h / 2
          const x2 = b.x
          const y2 = b.y + b.h / 2
          const mx = (x1 + x2) / 2
          return (
            <path
              key={i}
              d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
              fill="none"
              stroke={dim ? 'var(--line)' : 'var(--line-3)'}
              strokeWidth={1}
              opacity={dim ? 0.4 : 1}
              markerEnd="url(#dag-arrow)"
            />
          )
        })}
        {nodes.map((n) => {
          const p = pos.get(n.id)!
          const isSel = selected === n.id
          const dim = selected && !connected.has(n.id)
          return (
            <g
              key={n.id}
              onClick={() => onSelect(n.id)}
              style={{ cursor: 'pointer' }}
              opacity={dim ? 0.42 : 1}
            >
              <rect
                x={p.x}
                y={p.y}
                width={p.w}
                height={p.h}
                rx={6}
                fill={isSel ? 'var(--brass-dim)' : 'var(--panel-2)'}
                stroke={isSel ? 'var(--brass)' : 'var(--line-2)'}
                strokeWidth={isSel ? 1.5 : 1}
              />
              <rect x={p.x + 9} y={p.y + 14} width={3} height={18} rx={1.5} fill={colors[n.kind]} />
              <text x={p.x + 19} y={p.y + 19} fontSize={9.5} fill="var(--ink-1)" fontFamily="var(--font-ui)">
                {n.label.length > 16 ? `${n.label.slice(0, 15)}…` : n.label}
              </text>
              {n.sub && (
                <text x={p.x + 19} y={p.y + 33} fontSize={8} fill="var(--ink-4)" fontFamily="var(--font-mono)">
                  {n.sub.length > 23 ? `${n.sub.slice(0, 22)}…` : n.sub}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      <div className="graph-legend">
        <span>
          <i style={{ background: 'var(--violet)' }} />
          LlmCall
        </span>
        <span>
          <i style={{ background: 'var(--brass)' }} />
          Artifact
        </span>
        <span>
          <i style={{ background: 'var(--info)' }} />
          Claim
        </span>
        <span>
          <i style={{ background: 'var(--ok)' }} />
          Source
        </span>
        <span style={{ marginLeft: 'auto' }}>点击节点查看谱系路径</span>
      </div>
    </div>
  )
}
