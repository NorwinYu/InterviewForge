/**
 * 本地模型 tab: the download queue, its live progress and the catalog of installable models.
 * Owns its polling so the settings page has one less timer to reason about.
 */
import { useEffect, useRef, useState } from 'react'
import { CloudDownload, Cpu, Mic, Plus } from 'lucide-react'
import { api } from '../../api/client'
import { Button, Callout, Chip, Field, Modal, Select, useToast } from '../../components/ui'
import { __t, __tf } from '../../i18n'

const STATUS_LABEL: Record<string, string> = {
  not_installed: '未安装',
  downloading: '下载中',
  paused: '已暂停',
  installed: '已安装',
  failed: '失败',
}

const fmtBytes = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)

export default function ModelsTab() {
  const toast = useToast()
  const [modelJobs, setModelJobs] = useState<any[]>([])
  const [catalog, setCatalog] = useState<any[]>([])
  const [modelSpeeds, setModelSpeeds] = useState<Record<string, { speed: number; eta: number | null }>>({})
  const modelSample = useRef<Record<string, { bytes: number; at: number }>>({})
  const [modelOpen, setModelOpen] = useState(false)
  const [modelName, setModelName] = useState('')
  const [modelCap, setModelCap] = useState('embedding')
  const [modelUrl, setModelUrl] = useState('')
  const [modelBusy, setModelBusy] = useState(false)
  // Download source and the disk pre-check belong to this tab.
  const [source, setSource] = useState('official')
  const [storage, setStorage] = useState<any>(null)
  const [asrConfigured, setAsrConfigured] = useState(false)
  const [info, setInfo] = useState<any>(null)

  const loadInfo = () =>
    api
      .runtimeInfo()
      .then((r: any) => {
        setInfo(r)
        setAsrConfigured(Boolean(r?.asr?.configured))
      })
      .catch(() => setAsrConfigured(false))

  const applyModelRows = (rows: any[]) => {
    setModelJobs(rows)
    const now = Date.now()
    const next: Record<string, { speed: number; eta: number | null }> = {}
    for (const m of rows) {
      if (m.status !== 'downloading') continue
      const prev = modelSample.current[m.id]
      const bytes = Number(m.downloaded_bytes ?? 0)
      if (prev && now > prev.at) {
        const speed = Math.max(0, ((bytes - prev.bytes) * 1000) / (now - prev.at))
        const remaining = Math.max(0, Number(m.size_bytes ?? 0) - bytes)
        next[m.id] = { speed, eta: speed > 0 ? Math.round(remaining / speed) : null }
      }
      modelSample.current[m.id] = { bytes, at: now }
    }
    setModelSpeeds(next)
  }

  const loadModelJobs = () => {
    api.models().then((d) => applyModelRows(d.models ?? [])).catch(() => setModelJobs([]))
  }

  const addModelJob = async () => {
    if (!modelName.trim() || !modelUrl.trim()) return
    setModelBusy(true)
    try {
      await api.addModel({ name: modelName.trim(), capability: modelCap, url: modelUrl.trim() })
      setModelOpen(false)
      setModelName('')
      setModelUrl('')
      loadModelJobs()
    api.modelCatalog().then((d) => setCatalog(d.items ?? [])).catch(() => setCatalog([]))
      toast({ title: '模型已加入清单', desc: '点击下载开始获取文件。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '添加失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setModelBusy(false)
    }
  }

  const startModelJob = async (id: string) => {
    modelSample.current[id] = { bytes: modelJobs.find((m) => m.id === id)?.downloaded_bytes ?? 0, at: Date.now() }
    try {
      await api.downloadModel(id)
      loadModelJobs()
    api.modelCatalog().then((d) => setCatalog(d.items ?? [])).catch(() => setCatalog([]))
    } catch (err: any) {
      toast({ title: '下载失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  const pauseModelJob = async (id: string) => {
    try {
      await api.pauseModel(id)
      loadModelJobs()
    api.modelCatalog().then((d) => setCatalog(d.items ?? [])).catch(() => setCatalog([]))
    } catch (err: any) {
      toast({ title: '暂停失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  const removeModelJob = async (id: string) => {
    try {
      await api.removeModel(id)
      loadModelJobs()
    api.modelCatalog().then((d) => setCatalog(d.items ?? [])).catch(() => setCatalog([]))
    } catch (err: any) {
      toast({ title: '删除失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  useEffect(() => {
    api.storage().then(setStorage).catch(() => setStorage(null))
    loadInfo()
    loadModelJobs()
    api.modelCatalog().then((d: any) => {
      setCatalog(d.items ?? [])
      if (d.source) setSource(d.source)
    }).catch(() => setCatalog([]))
    // Keep polling for the whole mount: a download started after the first idle tick
    // must still animate its progress bar.
    const t = window.setInterval(() => {
      api
        .models()
        .then((d: any) => applyModelRows(d.models ?? []))
        .catch(() => {})
    }, 1200)
    return () => window.clearInterval(t)
  }, [])

  const activeEmbedDir = String(info?.embedding?.modelDir ?? '')
  const isActive = (m: any) =>
    m.status === 'installed' &&
    /embedding|vector/i.test(String(m.capability)) && activeEmbedDir.endsWith(`/models/${m.id}`)

  const switchSource = async (v: string) => {
    setSource(v)
    try {
      await api.saveAdminSettings({ modelSource: v })
      const d = await api.modelCatalog()
      setCatalog(d.items ?? [])
      toast({ title: '下载源已切换', desc: v === 'mirror' ? '推荐模型将使用 hf-mirror 镜像地址。' : '推荐模型将使用 HuggingFace 官方地址。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '切换失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  return (
    <>
        <div className="set-grid">
          <div className="set-main">
            <div className="set-card">
              <div className="set-head">
                <h3>本地模型</h3>
                <p>可恢复下载；文件落在本机模型目录，所有 Profile 共用。支持暂停与断点续传。</p>
              </div>
              <div className="set-body">
                {modelJobs.map((m) => (
                  <div className="list-row" key={m.id}>
                    <span className="model-icon"><CloudDownload size={14} /></span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="switch-title">{m.name}</div>
                      <div className="switch-desc" style={{ fontSize: 9.5 }}>
                        {m.capability} · {m.size_bytes ? `${(m.size_bytes / 1024 / 1024).toFixed(1)} MB` : '未知大小'} ·{' '}
                        {STATUS_LABEL[m.status] ?? m.status}
                        {m.status === 'downloading' && m.size_bytes
                          ? ` · ${fmtBytes(m.downloaded_bytes ?? 0)} / ${fmtBytes(m.size_bytes)}`
                          : ''}
                        {m.status === 'downloading' && modelSpeeds[m.id]?.speed
                          ? ` · ${fmtBytes(modelSpeeds[m.id].speed)}/s`
                          : ''}
                      </div>
                      {(m.status === 'downloading' || m.status === 'paused') && m.size_bytes > 0 && (
                        <div className="progress sm" style={{ marginTop: 6 }}>
                          <div className="progress-bar" style={{ width: `${m.progress ?? 0}%` }} />
                        </div>
                      )}
                      {m.error && <div className="tiny" style={{ color: 'var(--bad)' }}>{m.error}</div>}
                    </div>
                    {m.status === 'installed' && <Chip tone={isActive(m) ? 'ok' : 'neutral'}>{isActive(m) ? '使用中' : '已安装'}</Chip>}
                    {m.status === 'downloading' ? (
                      <Button size="sm" variant="outline" onClick={() => pauseModelJob(m.id)}>暂停</Button>
                    ) : m.status === 'paused' ? (
                      <Button size="sm" variant="primary" onClick={() => startModelJob(m.id)}>继续</Button>
                    ) : m.status === 'installed' ? (
                      <>
                        <Button size="sm" variant="outline" onClick={async () => {
                          try {
                            const out = await api.activateModel(m.id)
                            toast({
                              title: '模型已注册',
                              desc: out.kind === 'embedding' ? '已设为向量模型，请重建知识库索引。' : out.command ? 'ASR 命令已自动注册。' : out.commandRequired ? 'ASR 模型需在系统设置里配置命令包装（或放入 run.sh）。' : '已注册。',
                              tone: 'ok',
                            })
                            loadInfo()
                          } catch (err: any) {
                            toast({ title: '注册失败', desc: String(err?.message ?? err).slice(0, 160) })
                          }
                        }}>启用</Button>
                        <Button size="sm" variant="ghost" onClick={() => removeModelJob(m.id)}>删除</Button>
                      </>
                    ) : (
                      <Button size="sm" variant="primary" onClick={() => startModelJob(m.id)} disabled={m.status === 'downloading'}>下载</Button>
                    )}
                    {m.status !== 'installed' && m.status !== 'downloading' && (
                      <Button size="sm" variant="ghost" onClick={() => removeModelJob(m.id)}>移除</Button>
                    )}
                  </div>
                ))}
                {modelJobs.length === 0 && <Callout tone="info">还没有下载任务。从下方「推荐模型」一键安装，或手动添加模型 URL。</Callout>}
                <div style={{ padding: '12px 0' }}>
                  <Button size="sm" variant="outline" icon={<Plus size={12} />} onClick={() => setModelOpen(true)}>添加模型 URL</Button>
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>推荐模型</h3>
                <p>一键安装；下载完成后在上方队列点「启用」。向量模型启用后还需在知识库页重建索引。</p>
              </div>
              <div className="set-body">
                {catalog.map((m) => (
                  <div className="list-row" key={m.id}>
                    <span className="model-icon">{m.capability === 'asr' ? <Mic size={14} /> : <Cpu size={14} />}</span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="switch-title">{m.name}</div>
                      <div className="switch-desc" style={{ fontSize: 9.5 }}>{m.note}</div>
                    </div>
                    <Chip tone="neutral">{m.sizeHint}</Chip>
                    {m.installed ? (
                      <Chip tone="ok">已安装</Chip>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={async () => {
                          try {
                            await api.installModel(m.id)
                            toast({ title: '已加入下载队列', desc: `${m.name} · ${m.sizeHint}`, tone: 'ok' })
                            loadModelJobs()
                            setTimeout(() => api.modelCatalog().then((d) => setCatalog(d.items ?? [])).catch(() => {}), 1200)
                          } catch (err: any) {
                            toast({ title: '安装失败', desc: String(err?.message ?? err).slice(0, 160) })
                          }
                        }}
                      >
                        下载
                      </Button>
                    )}
                  </div>
                ))}
                {catalog.length === 0 && <div className="tiny">未加载到模型清单。</div>}
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>下载设置</h3>
              </div>
              <div className="set-body">
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 200px' }}>
                  <div>
                    <div className="ret-name">下载源</div>
                    <div className="ret-desc">官方源或国内镜像。服务端不支持断点续传时会从头下载该文件。</div>
                  </div>
                  <Select
                    value={source}
                    onChange={switchSource}
                    options={[
                      { value: 'official', label: '官方源', meta: 'huggingface' },
                      { value: 'mirror', label: '国内镜像', meta: 'hf-mirror' },
                    ]}
                  />
                </div>
                <div className="ret-row" style={{ gridTemplateColumns: '1fr auto' }}>
                  <div>
                    <div className="ret-name">磁盘预检</div>
                    <div className="ret-desc">模型目录当前 {storage ? fmtBytes(storage.models) : '—'} · 数据目录合计 {storage ? fmtBytes(storage.total) : '—'}</div>
                  </div>
                  <Chip tone="ok">{modelJobs.filter((m: any) => m.status === 'downloading').length ? '下载中' : '空闲'}</Chip>
                </div>
              </div>
            </div>
          </div>

          <aside className="set-side">
            <div className="card card-pad">
              <div className="panel-head">
                <h3>磁盘</h3>
                <span className="tag-square">MODELS</span>
              </div>
              <div className="stat-value" style={{ fontSize: 28 }}>
                {storage ? fmtBytes(storage.models) : '—'}
              </div>
              <div className="tiny" style={{ marginTop: 4 }}>模型目录 · 全部 Profile 共用</div>
              <div className="progress" style={{ marginTop: 12 }}>
                <div className="progress-bar" style={{ width: `${storage && storage.total ? Math.max(2, Math.round((storage.models / storage.total) * 100)) : 2}%` }} />
              </div>
              <div className="row-between tiny" style={{ marginTop: 6 }}>
                <span>数据目录合计 {storage ? fmtBytes(storage.total) : '—'}</span>
                <span>{modelJobs.filter((m: any) => m.status === 'downloading').length} 个下载中</span>
              </div>
              <Callout tone="info" style={{ marginTop: 14 }}>
                下载是系统级后台作业，切换 Profile 不会中断。进度每 1 MiB 或每秒落盘一次。
              </Callout>
            </div>
            <div className="card card-pad">
              <div className="panel-head">
                <h3>离线能力</h3>
              </div>
              <div className="metric-row">
                <span className="k">离线文字面试</span>
                <span className="v" style={{ color: 'var(--ok)' }}>可用</span>
              </div>
              <div className="metric-row">
                <span className="k">{__t('离线语音识别')}</span>
                <span className="v" style={{ color: asrConfigured ? 'var(--ok)' : 'var(--warn)' }}>
                  {asrConfigured ? __t('DeepSeek ASR 已配置') : __t('需要 DeepSeek Key')}
                </span>
              </div>
              <div className="metric-row">
                <span className="k">离线检索</span>
                <span className="v">{info?.embedding?.modelDir ? 'BM25 + 本地向量' : '仅 BM25（未装向量模型）'}</span>
              </div>
              <div className="metric-row">
                <span className="k">本地对话模型</span>
                <span className="v" style={{ color: 'var(--warn)' }}>未配置</span>
              </div>
            </div>
          </aside>
        </div>
      <Modal
        open={modelOpen}
        onClose={() => !modelBusy && setModelOpen(false)}
        title="添加模型下载"
        subtitle="填写可直接下载的文件 URL；下载过程中可暂停，支持 Range 续传。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setModelOpen(false)} disabled={modelBusy}>取消</Button>
            <Button variant="primary" onClick={addModelJob} disabled={modelBusy || !modelName.trim() || !modelUrl.trim()}>添加</Button>
          </>
        }
      >
        <Field label="名称">
          <input className="input" value={modelName} onChange={(e) => setModelName(e.target.value)} placeholder="bge-m3-onnx" />
        </Field>
        <Field label="能力">
          <Select
            value={modelCap}
            onChange={setModelCap}
            options={[
              { value: 'embedding', label: 'Embedding' },
              { value: 'asr', label: 'ASR' },
              { value: 'rerank', label: 'Rerank' },
              { value: 'code', label: 'Code runtime' },
            ]}
          />
        </Field>
        <Field label="下载 URL">
          <input className="input mono" value={modelUrl} onChange={(e) => setModelUrl(e.target.value)} placeholder="https://…/model.onnx" />
        </Field>
      </Modal>

    </>
  )
}
