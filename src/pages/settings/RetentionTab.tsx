/**
 * 保留策略 tab. Extracted from Settings.tsx, which had grown to ~1900 lines with 58 useState
 * hooks; the tab's state now lives with the tab.
 */
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '../../api/client'
import { __t, __tf } from '../../i18n'
import type { SessionCleanupPlan } from '../../api/types'
import { Button, Callout, Chip, Modal, Select, useToast } from '../../components/ui'

const retentionOptions = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天' },
  { value: '180', label: '180 天' },
  { value: 'forever', label: '永久' },
]

const fmtBytes = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)

export default function RetentionTab() {
  const toast = useToast()
  const [retention, setRetention] = useState<Record<string, string>>({ payload: '90', debug: '90', snapshot: 'forever', web: 'forever', export: '30', recording: '30', session: 'forever' })
  const [stats, setStats] = useState<any>(null)
  // Manual cleanup: preview → confirm. The count shown is the count confirmed, so a plan that
  // changed underneath the user is rejected by the server instead of deleting something else.
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupDays, setCleanupDays] = useState('90')
  const [cleanupPlan, setCleanupPlan] = useState<SessionCleanupPlan | null>(null)
  const [cleanupBusy, setCleanupBusy] = useState(false)

  useEffect(() => {
    api
      .retention()
      .then((d: any) => {
        setStats(d.stats)
        const policy = d.policy ?? {}
        setRetention((prev) => {
          const next = { ...prev }
          for (const [k, v] of Object.entries(policy)) next[k] = v === null || v === undefined ? 'forever' : String(v)
          return next
        })
      })
      .catch(() => setStats(null))
  }, [])

  return (
    <>
        <div className="set-grid">
          <div className="set-main">
            <div className="set-card">
              <div className="set-head">
                <h3>数据保留期限</h3>
                <p>到期由后台作业每天清理。锁定过的场次不受自动清理影响。</p>
              </div>
              <div className="set-body">
                {[
                  { key: 'payload', name: '完整调用负载', desc: '提示词、输出、思考内容 · 溯源库', size: stats ? fmtBytes(stats.payload.bytes) : '—' },
                  { key: 'debug', name: '调试事件', desc: 'audience = debug · 业务库', size: stats ? fmtBytes(stats.debug.bytes) : '—' },
                  { key: 'snapshot', name: '考点状态快照', desc: '热点图与画像的历史重建', size: stats ? fmtBytes(stats.snapshot.bytes) : '—' },
                  { key: 'web', name: '网页快照正文', desc: 'web.fetch 正文 · 保留标题、网址与哈希', size: stats ? fmtBytes(stats.web.bytes) : '—' },
                  { key: 'export', name: '导出文件', desc: '后台审计导出等 CSV 文件', size: stats ? fmtBytes(stats.export?.bytes ?? 0) : '—' },
                  { key: 'recording', name: '录音', desc: 'Ogg Opus · 本地文件目录', size: stats ? fmtBytes(stats.recording.bytes) : '—' },
                  {
                    key: 'session',
                    name: '面试场次',
                    desc: '已完成的场次 · 锁定的场次与进行中的场次永不清理',
                    size: stats?.session ? `${stats.session.rows} 场 · ${fmtBytes(stats.session.bytes)}` : '—',
                  },
                ].map((r) => (
                  <div className="ret-row" key={r.key}>
                    <div>
                      <div className="ret-name">{r.name}</div>
                      <div className="ret-desc">{r.desc}</div>
                    </div>
                    <Select
                      value={retention[r.key]}
                      onChange={async (v) => {
                        setRetention((prev) => ({ ...prev, [r.key]: v }))
                        try {
                          const out = await api.saveRetention({ [r.key]: v === 'forever' ? null : Number(v) })
                          setStats(out.stats)
                        } catch (err: any) {
                          toast({ title: '保留策略保存失败', desc: String(err?.message ?? err).slice(0, 140) })
                        }
                      }}
                      options={retentionOptions}
                    />
                    <span className="ret-size">{r.size}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>永久保留</h3>
                <p>回顾的依据标注与热点图依赖溯源骨架，默认永久保留。</p>
              </div>
              <div className="set-body">
                <div className="ret-row" style={{ gridTemplateColumns: '1fr auto' }}>
                  <div>
                    <div className="ret-name">溯源骨架（节点与边）</div>
                    <div className="ret-desc">可手动清理 · lineage.db 中的图结构</div>
                  </div>
                  <Chip tone="ok">永久</Chip>
                </div>
                <div className="ret-row" style={{ gridTemplateColumns: '1fr auto' }}>
                  <div>
                    <div className="ret-name">考点状态快照</div>
                    <div className="ret-desc">热点图与画像的历史重建</div>
                  </div>
                  <Chip tone="ok">永久</Chip>
                </div>
              </div>
            </div>

            <Callout tone="warn">
              缩短保留期会删除超过期限的完整负载与调试事件，但不会删除节点、边与上下文清单，历史报告的来源标注仍然可用。
            </Callout>
          </div>

          <aside className="set-side">
            <div className="card card-pad">
              <div className="panel-head">
                <h3>空间占用</h3>
                <Chip>{stats ? fmtBytes((stats.payload?.bytes ?? 0) + (stats.debug?.bytes ?? 0) + (stats.snapshot?.bytes ?? 0)) : '—'}</Chip>
              </div>
              {[
                { label: '完整负载', bytes: stats?.payload?.bytes ?? 0 },
                { label: '调试事件', bytes: stats?.debug?.bytes ?? 0 },
                { label: '网页快照', bytes: stats?.web?.bytes ?? 0 },
                { label: '录音', bytes: stats?.recording?.bytes ?? 0 },
                { label: '导出文件', bytes: stats?.export?.bytes ?? 0 },
              ].map((x, _i, arr) => {
                const total = Math.max(1, arr.reduce((a, b) => a + b.bytes, 0))
                const pct = Math.round((x.bytes / total) * 100)
                return { label: x.label, size: fmtBytes(x.bytes), pct }
              }).map((x) => (
                <div className="storage-row" key={x.label}>
                  <div className="storage-head">
                    <span className="k">{x.label}</span>
                    <span className="v">{x.size}</span>
                  </div>
                  <div className="progress sm">
                    <div className="progress-bar" style={{ width: `${x.pct}%` }} />
                  </div>
                </div>
              ))}
              <Button
                size="sm"
                variant="outline"
                block
                style={{ marginBottom: 8 }}
                onClick={async () => {
                  setCleanupOpen(true)
                  setCleanupPlan(null)
                  try {
                    setCleanupPlan((await api.sessionCleanupPlan(Number(cleanupDays))).plan)
                  } catch (err: any) {
                    toast({ title: '无法预览', desc: String(err?.message ?? err).slice(0, 140) })
                  }
                }}
              >
                清理旧面试（先预览）
              </Button>
              <Button size="sm" variant="outline" block icon={<RefreshCw size={12} />} onClick={async () => {
                try {
                  const out = await api.runRetention()
                  setStats(out.stats)
                  toast({ title: '清理完成', desc: `删除负载 ${out.result.payload} · 调试事件 ${out.result.debug} · 快照 ${out.result.snapshot}`, tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '清理失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}>
                立即清理过期数据
              </Button>
            </div>
          </aside>
        </div>

        <Modal
          open={cleanupOpen}
          onClose={() => !cleanupBusy && setCleanupOpen(false)}
          title={__t('清理旧面试')}
          subtitle={__t('只清理已完成的场次；锁定的场次与进行中的场次不在候选里。删除不可恢复。')}
          width="narrow"
          footer={
            <>
              <Button variant="ghost" onClick={() => setCleanupOpen(false)} disabled={cleanupBusy}>
                {__t('取消')}
              </Button>
              <Button
                variant="primary"
                loading={cleanupBusy}
                disabled={!cleanupPlan?.candidates.length}
                onClick={async () => {
                  if (!cleanupPlan) return
                  setCleanupBusy(true)
                  try {
                    const out = await api.applySessionCleanup(Number(cleanupDays), cleanupPlan.candidates.length)
                    if (!out.ok) {
                      setCleanupPlan(out.plan ?? null)
                      toast({ title: '可清理的场次变了', desc: String(out.message ?? '请重新预览后再确认。').slice(0, 160) })
                      return
                    }
                    setCleanupOpen(false)
                    setCleanupPlan(null)
                    toast({ title: '已清理', desc: __tf('删除 {p} 场 · 跳过 {s} 场 · 录音 {r} 个', { p: out.purged, s: out.skipped, r: out.recordings }), tone: 'ok' })
                    try {
                      setStats((await api.retention()) as any)
                    } catch {
                      /* stats refresh is cosmetic */
                    }
                  } catch (err: any) {
                    toast({ title: '清理失败', desc: String(err?.message ?? err).slice(0, 140) })
                  } finally {
                    setCleanupBusy(false)
                  }
                }}
              >
                {cleanupPlan?.candidates.length ? `删除这 ${cleanupPlan.candidates.length} 场` : '没有可清理的场次'}
              </Button>
            </>
          }
        >
          <div className="row gap-2" style={{ marginBottom: 10 }}>
            <span className="tiny">{__t('清理早于')}</span>
            <Select
              value={cleanupDays}
              onChange={async (v) => {
                setCleanupDays(v)
                try {
                  setCleanupPlan((await api.sessionCleanupPlan(Number(v))).plan)
                } catch {
                  setCleanupPlan(null)
                }
              }}
              options={retentionOptions.filter((o) => o.value !== 'forever')}
            />
            <span className="tiny">{__t('的已完成面试')}</span>
          </div>
          {!cleanupPlan ? (
            <div className="tiny">{__t('正在统计…')}</div>
          ) : (
            <>
              <div className="tiny" style={{ marginBottom: 8 }}>
                {__tf('{n} 场 · 约 {mb} MB · 锁定豁免 {locked} 场 · 进行中 {running} 场', {
                  n: cleanupPlan.candidates.length,
                  mb: (cleanupPlan.totalBytes / 1024 / 1024).toFixed(1),
                  locked: cleanupPlan.locked,
                  running: cleanupPlan.running,
                })}
              </div>
              <div className="col gap-1" style={{ maxHeight: 260, overflow: 'auto' }}>
                {cleanupPlan.candidates.slice(0, 40).map((c) => (
                  <div key={c.id} className="row-between tiny">
                    <span>{c.title}</span>
                    <span style={{ color: 'var(--ink-4)' }}>
                      {(c.endedAt ?? c.startedAt ?? '').slice(0, 10)} · {c.score ?? '—'} {__t('分')}
                    </span>
                  </div>
                ))}
                {cleanupPlan.candidates.length > 40 && (
                  <div className="tiny">{__tf('还有 {n} 场', { n: cleanupPlan.candidates.length - 40 })}</div>
                )}
              </div>
            </>
          )}
        </Modal>
    </>
  )
}
