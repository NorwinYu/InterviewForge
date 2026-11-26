/**
 * 保留策略 tab. Extracted from Settings.tsx, which had grown to ~1900 lines with 58 useState
 * hooks; the tab's state now lives with the tab.
 */
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '../../api/client'
import { Button, Callout, Chip, Select, useToast } from '../../components/ui'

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
  const [retention, setRetention] = useState<Record<string, string>>({ payload: '90', debug: '90', snapshot: 'forever', web: 'forever', export: '30', recording: '30' })
  const [stats, setStats] = useState<any>(null)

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
  )
}
