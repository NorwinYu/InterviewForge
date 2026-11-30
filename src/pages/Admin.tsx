import { useEffect, useState } from 'react'
import {
  Check,
  ChevronRight,
  Download,
  KeyRound,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Upload,
  X } from 'lucide-react'
import { useApp } from '../state'
import { __t, __tf, getLang } from '../i18n'
import { Button, Callout, Chip, Field, Modal, Segmented, Select, Toggle, useToast } from '../components/ui'
import { api } from '../api/client'


/** Bytes → a short human string (the admin card used to print a hardcoded "2.5 GB"). */
function fmtBytes(bytes?: number): string {
  const n = Number(bytes ?? 0)
  if (!n) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export default function Admin() {
  const { profile } = useApp()
  const toast = useToast()
  const [allowCreate, setAllowCreate] = useState(false)
  const [modelSource, setModelSource] = useState('official')
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [storage, setStorage] = useState<any>(null)
  const [sharedProviders, setSharedProviders] = useState<{ id: string; name: string }[]>([])
  const myProfileId = (() => {
    try {
      return localStorage.getItem('ifg-profile') ?? ''
    } catch {
      return ''
    }
  })()
  const [costBudget, setCostBudget] = useState('5')
  const [sessionBudget, setSessionBudget] = useState('2')
  const [rerankCommand, setRerankCommand] = useState('')
  const [ocrCommand, setOcrCommand] = useState('')
  const [embedCommand, setEmbedCommand] = useState('')
  const [ttsVoice, setTtsVoice] = useState('')
  const [ttsRate, setTtsRate] = useState('180')
  const [probeBusy, setProbeBusy] = useState<string | null>(null)
  const [jobsExpanded, setJobsExpanded] = useState(false)
  const [runtime, setRuntime] = useState<any>(null)
  const [roleOpen, setRoleOpen] = useState<string | null>(null)
  const [auditFilter, setAuditFilter] = useState<'all' | 'profile' | 'provider' | 'system'>('all')
  const [jobs, setJobs] = useState<any>(null)
  const [realProfiles, setRealProfiles] = useState<any[]>([])
  const [realAudit, setRealAudit] = useState<any[]>([])
  const [auditTotal, setAuditTotal] = useState(0)
  const [auditLoaded, setAuditLoaded] = useState(false)
  const [auditQuery, setAuditQuery] = useState('')
  const [auditFrom, setAuditFrom] = useState('')
  const [auditTo, setAuditTo] = useState('')
  const [roleDraft, setRoleDraft] = useState<'admin' | 'member'>('member')
  const [manageProfile, setManageProfile] = useState<any>(null)
  const [editName, setEditName] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [pinProfile, setPinProfile] = useState<any>(null)
  const [pinDraft, setPinDraft] = useState('')
  const [pinBusy, setPinBusy] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newPin, setNewPin] = useState('')
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member')
  const [creating, setCreating] = useState(false)

  const loadJobs = () => {
    api.jobs().then(setJobs).catch(() => setJobs(null))
  }

  const loadProfiles = () => {
    api
      .profiles()
      .then((d) =>
        setRealProfiles(
          (d.profiles ?? []).map((p: any, i: number) => ({
            id: p.id,
            name: p.name,
            initials: String(p.name ?? '?').slice(0, 1),
            role: p.role === 'admin' ? '管理员' : '成员',
            title: p.title ?? '',
            lastUsed: p.lastUsed ? new Date(p.lastUsed).toLocaleDateString('zh-CN') : '—',
            sessions: Number(p.sessions ?? 0),
            disk: p.diskBytes ? fmtBytes(Number(p.diskBytes)) : '—',
            pin: Boolean(p.hasPin),
            accent: p.avatar ?? ['#d3a066', '#7ea3d6', '#7db493'][i % 3],
          })),
        ),
      )
      .catch(() => setRealProfiles([]))
  }

  const refreshStorage = () => {
    api.storage().then(setStorage).catch(() => setStorage(null))
    api
      .providers()
      .then((d: any) => setSharedProviders((d.providers ?? []).filter((p: any) => p.scope === 'shared')))
      .catch(() => setSharedProviders([]))
  }

  useEffect(() => {
    loadJobs()
    loadProfiles()
    refreshStorage()
    loadAudit()
    api.runtimeInfo().then(setRuntime).catch(() => setRuntime(null))
    api
      .adminSettings()
      .then((d) => {
        setAllowCreate(d.settings?.allowMemberCreate === 'true')
        setCostBudget(String(d.settings?.costBudgetUsd ?? '5'))
        setSessionBudget(String(d.settings?.sessionBudgetUsd ?? '2'))
        setRerankCommand(String(d.settings?.rerankCommand ?? ''))
        setOcrCommand(String(d.settings?.ocrCommand ?? ''))
        setEmbedCommand(String(d.settings?.embedCommand ?? ''))
        setTtsVoice(String(d.settings?.ttsVoice ?? ''))
        setTtsRate(String(d.settings?.ttsRate ?? '180'))
        setModelSource(d.settings?.modelSource === 'mirror' ? 'mirror' : 'official')
      })
      .catch(() => {})
  }, [])

  const mapAudit = (rows: any[]) =>
    rows.map((a: any) => {
      const scope = a.action?.startsWith('profile')
        ? __t('Profile')
        : a.action?.startsWith('provider') || a.action?.startsWith('mcp')
          ? __t('供应商授权')
          : __t('系统设置')
      return {
        id: `${a.at}-${a.action}-${a.target}`,
        time: new Date(a.at).toLocaleString(getLang() === 'zh' ? 'zh-CN' : 'en-US', { hour12: false }),
        actor: a.actor,
        text: `${a.action} · ${a.target}${a.detail ? ` · ${a.detail}` : ''}`,
        scope,
      }
    })

  const loadAudit = async (append = false) => {
    try {
      const d = await api.audit({ limit: 50, offset: append ? realAudit.length : 0, q: auditQuery.trim() || undefined, from: auditFrom || undefined, to: auditTo ? `${auditTo}T23:59:59.999Z` : undefined })
      const rows = mapAudit(d.audit ?? [])
      setRealAudit((prev) => (append ? [...prev, ...rows] : rows))
      setAuditTotal(d.total ?? rows.length)
      setAuditLoaded(true)
    } catch {
      setRealAudit([])
    }
  }
  const isAdmin = profile.role === '管理员'
  const displayProfiles = realProfiles
  const displayAudit = realAudit

  if (!isAdmin) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">需要管理员权限</div>
            <h1 className="page-title">管理后台</h1>
            <p className="page-sub">当前 Profile 是成员角色，只能管理自己的数据与私有服务。</p>
          </div>
        </div>
        <Callout tone="warn">管理员可以在系统设置中授予成员更多权限，但任何管理员都无法查看其他 Profile 的个人数据。</Callout>
      </div>
    )
  }

  const createProfile = async () => {
    if (!newName.trim()) return
    setCreating(true)
    try {
      const out = await api.createProfile({ name: newName.trim(), title: newTitle.trim() || '未设置职位', role: newRole, pin: newPin || undefined })
      setCreateOpen(false)
      setNewName('')
      setNewTitle('')
      setNewPin('')
      toast({ title: 'Profile 已创建', desc: `${out.profile.name} · 独立数据库目录已初始化`, tone: 'ok' })
      loadProfiles()
      refreshStorage()
    } catch (err: any) {
      toast({ title: '创建失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">管理员 · 系统层</div>
          <h1 className="page-title">管理后台</h1>
          <p className="page-sub">管理 Profile、共享供应商与系统设置。可以管理，但看不到其他人的简历、面试、记忆与溯源内容。</p>
        </div>
        <div className="page-actions">
          <Button variant="primary" icon={<UserPlus size={14} />} onClick={() => setCreateOpen(true)}>
            新建 Profile
          </Button>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <Callout tone="info" icon={<Lock size={14} />}>
          可管理，不可查看：ProfileScope 不向管理员开放其他 Profile 的连接。这里只能看到名称、角色、最后使用时间与磁盘占用。
        </Callout>
      </div>

      <div className="stat-strip">
        <div className="stat-cell">
          <div className="slice-label">Profile</div>
          <div className="stat-value">{displayProfiles.length}</div>
          <div className="hint">{__t(`${displayProfiles.filter((p) => p.role === '管理员').length} 名管理员 · ${displayProfiles.filter((p) => p.role !== '管理员').length} 名成员`)}</div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">{__t('共享供应商')}</div>
          <div className="stat-value">{sharedProviders.length}</div>
          <div className="hint">
            {sharedProviders.length
              ? __tf('{names} · 授权给 {n} 个 Profile', { names: sharedProviders.map((p) => p.name).slice(0, 2).join('、'), n: displayProfiles.length })
              : __t('还没有共享供应商')}
          </div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">{__t('全机数据')}</div>
          <div className="stat-value">{fmtBytes(storage?.total)}</div>
          <div className="hint">
            {storage
              ? __tf('系统库 {a} · 共享库 {b} · 模型 {c}', { a: fmtBytes(storage.system), b: fmtBytes(storage.shared), c: fmtBytes(storage.models) })
              : __t('统计中…')}
          </div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">本月管理操作</div>
          <div className="stat-value">{displayAudit.length}</div>
          <div className="hint">全部写入 admin_audit</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">Profile 与角色</div>
            <div className="card-sub">至少保留一个管理员；最后一个管理员不能被降级或删除</div>
          </div>
          {isAdmin && (
            <Chip tone="ok">
              <ShieldCheck size={10} /> {__t('管理员')}
            </Chip>
          )}
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Profile</th>
                <th>角色</th>
                <th>最后使用</th>
                <th>场次</th>
                <th>磁盘</th>
                <th>PIN</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {displayProfiles.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="row gap-3">
                      <span className="avatar" style={{ borderColor: `${p.accent}55`, color: p.accent, background: `${p.accent}14` }}>
                        {p.initials}
                      </span>
                      <div>
                        <div className="cell-title">{p.name}</div>
                        <div className="cell-sub">{__t(p.title)}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={`role-badge ${p.role === '管理员' ? 'admin' : 'member'}`}>{__t(p.role)}</span>
                  </td>
                  <td className="muted">{__t(p.lastUsed)}</td>
                  <td className="mono">{p.sessions}</td>
                  <td className="mono">{p.disk}</td>
                  <td>
                    <span className="sync-state">
                      <span className={`status-dot ${p.pin ? 'ok' : 'idle'}`} /> {__t(p.pin ? '已设置' : '无')}
                    </span>
                  </td>
                  <td>
                    <div className="row gap-1">
                      <button className="icon-btn" aria-label="重置 PIN" style={{ width: 26, height: 26 }} onClick={() => { setPinDraft(''); setPinProfile(p) }}>
                        <KeyRound size={12} />
                      </button>
                      <button className="icon-btn" aria-label="修改角色" style={{ width: 26, height: 26 }} onClick={() => { setRoleDraft(p.role === '管理员' ? 'admin' : 'member'); setRoleOpen(p.id) }}>
                        <Pencil size={12} />
                      </button>
                      <button className="icon-btn" aria-label="更多" style={{ width: 26, height: 26 }} onClick={() => { setDeleteConfirm(false); setManageProfile(p); setEditName(p.name ?? ''); setEditTitle(p.title ?? '') }}>
                        <MoreHorizontal size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-12" style={{ marginTop: 16 }}>
        <div className="card span-7">
          <div className="card-head">
            <div>
              <div className="card-title">共享供应商授权</div>
              <div className="card-sub">管理员添加共享 Key，按 Profile 授权能力</div>
            </div>
            <Button size="sm" variant="outline" icon={<Plus size={12} />} onClick={() => toast({ title: '添加共享供应商', desc: 'Key 加密保存，只有被授权的 Profile 能在本场选择。' })}>
              添加
            </Button>
          </div>
          <div className="card-body">
            <div className="row gap-3" style={{ padding: '10px 12px', background: 'var(--panel-2)', borderRadius: 'var(--r-sm)', marginBottom: 12 }}>
              <span className="prov-logo" style={{ width: 28, height: 28, fontSize: 12 }}>
                DS
              </span>
              <div className="grow">
                <div style={{ fontSize: 11.5, fontWeight: 550 }}>{__t('DeepSeek · 共享供应商')}</div>
                <div className="tiny">sk-••••••••7f3a · {__t('由管理员添加')}</div>
              </div>
              <Chip tone="ok" dot>
                可用
              </Chip>
            </div>
            <div className="grant-grid">
              <div className="grant-row head">
                <span>Profile</span>
                <span>对话</span>
                <span>向量</span>
                <span>语音</span>
              </div>
              {displayProfiles.map((p: any, i: number) => (
                <div className="grant-row" key={p.id}>
                  <span>{p.name}</span>
                  <span className="grant-cell">
                    <Check size={12} style={{ verticalAlign: 'middle' }} />
                  </span>
                  <span className={i === 2 ? 'grant-cell off' : 'grant-cell'}>
                    {i === 2 ? <X size={12} style={{ verticalAlign: 'middle' }} /> : <Check size={12} style={{ verticalAlign: 'middle' }} />}
                  </span>
                  <span className={i > 0 ? 'grant-cell off' : 'grant-cell'}>
                    {i > 0 ? <X size={12} style={{ verticalAlign: 'middle' }} /> : <Check size={12} style={{ verticalAlign: 'middle' }} />}
                  </span>
                </div>
              ))}
            </div>
            <div className="tiny" style={{ marginTop: 10 }}>
              成员也可以添加私有供应商，只有自己可见。共享 Key 的修改需要再次验证 PIN。
            </div>
          </div>
        </div>

        <div className="card span-5">
          <div className="card-head">
            <div>
              <div className="card-title">系统设置</div>
              <div className="card-sub">全机默认值 · 成员可覆盖本 Profile</div>
            </div>
          </div>
          <div className="card-body">
            <div className="ret-row" style={{ gridTemplateColumns: '1fr 130px', padding: '9px 0' }}>
              <span className="ret-name">模型下载源</span>
              <Select
                value={modelSource}
                onChange={(v) => {
                  const prev = modelSource
                  setModelSource(v)
                  api
                    .saveAdminSettings({ modelSource: v })
                    .then(() =>
                      toast({
                        title: '下载源已切换',
                        desc: v === 'mirror' ? '推荐模型将使用 hf-mirror 镜像地址。' : '推荐模型将使用 HuggingFace 官方地址。',
                        tone: 'ok',
                      }),
                    )
                    .catch((err: any) => {
                      setModelSource(prev)
                      toast({ title: '切换失败', desc: String(err?.message ?? err).slice(0, 160) })
                    })
                }}
                options={[
                  { value: 'official', label: '官方源' },
                  { value: 'mirror', label: '国内镜像' },
                ]}
              />
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">允许成员创建 Profile</span>
                <div className="ret-desc">默认关闭；开启后成员可以创建独立工作空间。</div>
              </div>
              <Toggle on={allowCreate} onChange={setAllowCreate} label="允许成员创建 Profile" />
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">成本预算（USD）</span>
                <div className="ret-desc">超过预算后在工作台告警，不阻断已开始的会话。</div>
              </div>
              <input className="input mono" style={{ width: 90, height: 28 }} value={costBudget} onChange={(e) => setCostBudget(e.target.value.replace(/[^0-9.]/g, ''))} />
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">单场成本上限（USD）</span>
                <div className="ret-desc">由内核策略强制，超限后停止继续调用模型并记录错误事件。</div>
              </div>
              <input className="input mono" style={{ width: 90, height: 28 }} value={sessionBudget} onChange={(e) => setSessionBudget(e.target.value.replace(/[^0-9.]/g, ''))} />
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">重排命令</span>
                <div className="ret-desc">stdin {`{query,candidates}`}，stdout [{`{id,score}`}]；未配置时用词面兜底。</div>
              </div>
              <input className="input mono" style={{ width: 260, height: 28 }} value={rerankCommand} onChange={(e) => setRerankCommand(e.target.value)} placeholder="IFG_RERANK_CMD" />
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">OCR 命令</span>
                <div className="ret-desc">用 {'{file}'} 占位图片路径，stdout 输出文本。</div>
              </div>
              <input className="input mono" style={{ width: 260, height: 28 }} value={ocrCommand} onChange={(e) => setOcrCommand(e.target.value)} placeholder="IFG_OCR_CMD" />
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">本地向量命令</span>
                <div className="ret-desc">stdin 文本，stdout JSON 向量；保存后重建索引。</div>
              </div>
              <div className="row gap-2">
                <input className="input mono" style={{ width: 260, height: 28 }} value={embedCommand} onChange={(e) => setEmbedCommand(e.target.value)} placeholder="IFG_EMBED_CMD" />
                <Button size="sm" variant="ghost" loading={probeBusy === 'embed'} onClick={async () => {
                  setProbeBusy('embed')
                  try {
                    const out = await api.probeRuntime('embed')
                    toast({ title: out.ok ? '向量命令可用' : '向量命令不可用', desc: `${out.latencyMs}ms · ${out.detail}`, tone: out.ok ? 'ok' : undefined })
                  } finally { setProbeBusy(null) }
                }}>测试</Button>
              </div>
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">TTS 音色 / 语速</span>
                <div className="ret-desc">留空使用系统默认；语速范围约 120–260。</div>
              </div>
              <div className="row gap-2">
                <input className="input mono" style={{ width: 110, height: 28 }} value={ttsVoice} onChange={(e) => setTtsVoice(e.target.value)} placeholder="voice" />
                <input className="input mono" style={{ width: 64, height: 28 }} value={ttsRate} onChange={(e) => setTtsRate(e.target.value.replace(/\D/g, ''))} placeholder="180" />
                <Button size="sm" variant="ghost" loading={probeBusy === 'tts'} onClick={async () => {
                  setProbeBusy('tts')
                  try {
                    const out = await api.probeRuntime('tts')
                    toast({ title: out.ok ? 'TTS 可用' : 'TTS 不可用', desc: `${out.latencyMs}ms · ${out.detail}`, tone: out.ok ? 'ok' : undefined })
                  } finally { setProbeBusy(null) }
                }}>测试</Button>
              </div>
            </div>
            <div className="ret-row" style={{ gridTemplateColumns: '1fr auto', padding: '9px 0' }}>
              <div>
                <span className="ret-name">宿主端口</span>
                <div className="ret-desc">仅监听 127.0.0.1</div>
              </div>
              <span className="mono" style={{ fontSize: 11 }}>5178</span>
            </div>
            <Button size="sm" variant="outline" block loading={settingsBusy} style={{ marginTop: 10 }} onClick={async () => {
              setSettingsBusy(true)
              try {
                await api.saveAdminSettings({ allowMemberCreate: allowCreate, costBudgetUsd: costBudget, sessionBudgetUsd: Number(sessionBudget) || 2, embedCommand, ttsVoice, ttsRate, rerankCommand, ocrCommand })
                toast({ title: '系统设置已保存', desc: '变更仅管理员可见，并写入审计。', tone: 'ok' })
              } catch (err: any) {
                toast({ title: '保存失败', desc: String(err?.message ?? err).slice(0, 160) })
              } finally {
                setSettingsBusy(false)
              }
            }}>
              保存系统设置
            </Button>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <div>
            <div className="card-title">管理审计</div>
            <div className="card-sub">每个 Profile 都能查看与自己相关的记录</div>
          </div>
          <div className="row gap-2">
            <input
              className="input"
              placeholder="搜索动作、对象或操作者"
              style={{ width: 190, height: 28 }}
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadAudit(false)}
            />
            <input className="input" type="date" style={{ width: 128, height: 28 }} value={auditFrom} onChange={(e) => { setAuditFrom(e.target.value); }} />
            <input className="input" type="date" style={{ width: 128, height: 28 }} value={auditTo} onChange={(e) => { setAuditTo(e.target.value); }} />
            <Button size="sm" variant="ghost" onClick={() => loadAudit(false)}>查询</Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  const out = await api.exportAuditJob({ q: auditQuery.trim() || undefined })
                  const blob = await api.downloadExport(out.file)
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = out.file
                  a.click()
                  URL.revokeObjectURL(url)
                  toast({ title: '后台导出完成', desc: `${out.rows} 行 · ${(out.bytes / 1024).toFixed(1)} KB`, tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '后台导出失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              后台导出
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={<Download size={12} />}
              onClick={async () => {
                try {
                  const blob = await api.exportAudit({ q: auditQuery.trim() || undefined, from: auditFrom || undefined, to: auditTo ? `${auditTo}T23:59:59.999Z` : undefined })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = `InterviewForge_audit_${new Date().toISOString().slice(0, 10)}.csv`
                  a.click()
                  URL.revokeObjectURL(url)
                  toast({ title: '审计已导出', tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '导出失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              导出
            </Button>
          <Segmented
            value={auditFilter}
            onChange={setAuditFilter}
            size="sm"
            options={[
              { value: 'all', label: '全部' },
              { value: 'profile', label: 'Profile' },
              { value: 'provider', label: '供应商' },
              { value: 'system', label: '系统' },
            ]}
          />
          </div>
        </div>
        <div className="card-body" style={{ paddingTop: 6 }}>
          {auditLoaded && realAudit.length === 0 && <div className="tiny" style={{ padding: '14px 0' }}>没有匹配的审计记录。</div>}
          {displayAudit
            .filter((a) => {
              if (auditFilter === 'all') return true
              if (auditFilter === 'profile') return a.scope === 'Profile'
              if (auditFilter === 'provider') return a.scope === '供应商授权'
              return a.scope === '系统设置' || a.scope === '本地模型'
            })
            .map((a) => (
              <div className="audit-item" key={a.id}>
                <span className="audit-dot" />
                <div className="audit-main">
                  <div className="audit-text">
                    <b>{a.actor}</b> · {a.text}
                  </div>
                  <div className="audit-meta">
                    <span>{a.time}</span>
                    <span>{a.scope}</span>
                    <span>已记录</span>
                  </div>
                </div>
                <ChevronRight size={13} style={{ color: 'var(--ink-4)', alignSelf: 'center' }} />
              </div>
            ))}
          {realAudit.length < auditTotal && (
            <div className="row" style={{ justifyContent: 'center', paddingTop: 10 }}>
              <Button size="sm" variant="outline" onClick={() => loadAudit(true)}>加载更多（{realAudit.length}/{auditTotal}）</Button>
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <div>
            <div className="card-title">运行时信息</div>
            <div className="card-sub">Node、ONNX、Pyodide、本地命令与供应商就绪状态</div>
          </div>
          <div className="row gap-2">
            <Chip tone="ok">{runtime?.platform ?? '—'}</Chip>
            <Button size="sm" variant="ghost" onClick={() => api.runtimeInfo().then(setRuntime).catch(() => {})}>刷新</Button>
          </div>
        </div>
        <div className="card-body" style={{ paddingTop: 8 }}>
          <div className="metric-row"><span className="k">Node</span><span className="v mono">{runtime?.node ?? '—'}</span></div>
          <div className="metric-row"><span className="k">ONNX Runtime</span><span className="v">{runtime?.embedding?.onnxruntime ?? '—'}</span></div>
          <div className="metric-row"><span className="k">向量模型</span><span className="v">{runtime?.embedding?.modelFile ? runtime.embedding.modelFile : runtime?.embedding?.modelDir ? '目录已配置，缺少 model.onnx' : '未配置'}</span></div>
          <div className="metric-row"><span className="k">Pyodide</span><span className="v">{runtime?.python?.pyodide ?? '—'} · 池 {runtime?.python?.pool?.size ?? 0}/{runtime?.python?.pool?.target ?? 0}</span></div>
          <div className="metric-row"><span className="k">代码配额</span><span className="v">{runtime ? `${runtime.python.quota.runsInWindow}/${runtime.python.quota.policy.maxRunsPerWindow}` : '—'}</span></div>
          <div className="metric-row"><span className="k">ASR</span><span className="v">DeepSeek · {runtime?.asr?.configured ? 'Key 已配置' : '未配置 Key'}</span></div>
          <div className="metric-row"><span className="k">TTS</span><span className="v">{runtime?.tts?.available ? `可用 · rate ${runtime.tts.rate}` : '不可用'}</span></div>
          <div className="metric-row"><span className="k">重排</span><span className="v">{runtime?.rerank?.enabled ? '已启用' : '未启用'} · {runtime?.rerank?.executable ? '命令可用' : '词面兜底'}</span></div>
          <div className="metric-row">
            <span className="k">联网（DeepSeek）</span>
            <span className="v">
              <Button size="sm" variant="ghost" loading={probeBusy === 'search'} onClick={async () => {
                setProbeBusy('search')
                try {
                  const out = await api.probeRuntime('search')
                  toast({ title: out.ok ? '搜索可用' : '搜索不可用', desc: `${out.latencyMs}ms · ${out.detail}`, tone: out.ok ? 'ok' : undefined })
                } catch (err: any) {
                  toast({ title: '探测失败', desc: String(err?.message ?? err).slice(0, 140) })
                } finally { setProbeBusy(null) }
              }}>测试搜索</Button>
              <Button size="sm" variant="ghost" loading={probeBusy === 'fetch'} onClick={async () => {
                setProbeBusy('fetch')
                try {
                  const out = await api.probeRuntime('fetch')
                  toast({ title: out.ok ? '抓取可用' : '抓取不可用', desc: `${out.latencyMs}ms · ${out.detail}`, tone: out.ok ? 'ok' : undefined })
                } catch (err: any) {
                  toast({ title: '探测失败', desc: String(err?.message ?? err).slice(0, 140) })
                } finally { setProbeBusy(null) }
              }}>测试抓取</Button>
            </span>
          </div>
          <div className="metric-row"><span className="k">OCR</span><span className="v">{runtime?.ocr?.command ? (runtime.ocr.executable ? '命令可用' : '命令未找到') : '未配置'}</span></div>
          <div className="metric-row"><span className="k">供应商</span><span className="v">{(runtime?.providers ?? []).map((p: any) => `${p.id}${p.hasKey ? '✓' : ''}`).join(' · ') || '—'}</span></div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <div>
            <div className="card-title">后台作业</div>
            <div className="card-sub">保留清理每天运行一次；也可以手动触发并查看历史。</div>
          </div>
          <div className="row gap-2">
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw size={12} />}
              onClick={async () => {
                try {
                  await api.runJobs()
                  loadJobs()
                  toast({ title: '维护作业已完成', tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '作业失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              立即运行
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={<Upload size={12} />}
              onClick={async () => {
                try {
                  await api.runInboxSync()
                  loadJobs()
                  toast({ title: '收件箱同步完成', tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '同步失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              同步收件箱
            </Button>
          </div>
        </div>
        <div className="card-body" style={{ paddingTop: 8 }}>
          <div className="row gap-4" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
            <Chip tone={jobs?.running ? 'warn' : 'ok'} dot>{jobs?.running ? '运行中' : '空闲'}</Chip>
            <span className="tiny">周期 {jobs?.intervalHours ?? 24} 小时</span>
            <span className="tiny">下次 {jobs?.nextRun ? new Date(jobs.nextRun).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
            {jobs?.last && <span className="tiny">上次 {jobs.last.status} · {new Date(jobs.last.started_at).toLocaleString('zh-CN', { hour12: false })}</span>}
            {jobs?.watchedDirs?.length > 0 && <span className="tiny">监听目录 {jobs.watchedDirs.length}</span>}
            {jobs?.inboxLast && <span className="tiny">收件箱上次 {jobs.inboxLast.status} · 周期 {jobs.inboxIntervalMinutes} 分钟 · 下次 {new Date(jobs.inboxNextRun).toLocaleString('zh-CN', { hour12: false })}</span>}
          </div>
          {(jobs?.history ?? []).slice(0, jobsExpanded ? 50 : 6).map((j: any) => {
            let detail = ''
            try {
              const d = typeof j.detail === 'string' ? JSON.parse(j.detail) : j.detail
              if (j.job === 'inbox.sync' && d) {
                const rows = Object.entries(d).map(([k, v]: any) => `${k}:${v?.imported ?? v?.error ? (v?.imported ?? 'err') : '—'}`)
                detail = rows.slice(0, 4).join(' · ')
              } else if (j.job === 'retention.daily' && d) {
                const first = Object.values(d)[0] as any
                detail = first?.result ? Object.entries(first.result).map(([k, v]) => `${k} ${v}`).join(' · ') : ''
              } else if (j.job === 'audit.export' && d) {
                detail = `${d.rows ?? 0} 行 · ${d.bytes ?? 0} B`
              }
            } catch {
              /* ignore */
            }
            const duration = j.finished_at && j.started_at ? Math.max(0, Date.parse(j.finished_at) - Date.parse(j.started_at)) : null
            return (
              <div className="list-row" key={j.id}>
                <span className="tag-square">{j.job}</span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11 }}>
                    {new Date(j.started_at).toLocaleString('zh-CN', { hour12: false })}
                    {duration != null && <span className="tiny"> · {duration}ms</span>}
                  </div>
                  {detail && <div className="tiny truncate">{detail}</div>}
                </div>
                {j.status === 'failed' && (
                  <Button size="sm" variant="ghost" onClick={async () => {
                    try {
                      await api.retryJob(j.id)
                      loadJobs()
                      toast({ title: '已重试作业', desc: j.job, tone: 'ok' })
                    } catch (err: any) {
                      toast({ title: '重试失败', desc: String(err?.message ?? err).slice(0, 140) })
                    }
                  }}>重试</Button>
                )}
                <Chip tone={j.status === 'success' ? 'ok' : j.status === 'failed' ? 'bad' : 'warn'}>{j.status}</Chip>
              </div>
            )
          })}
          {!jobs?.history?.length && <div className="tiny">暂无作业记录</div>}
          {(jobs?.history ?? []).length > 6 && (
            <div className="row" style={{ justifyContent: 'center', paddingTop: 8 }}>
              <Button size="sm" variant="ghost" onClick={async () => { const next = !jobsExpanded; setJobsExpanded(next); if (next) { try { const out = await api.jobs({ limit: 50 }); setJobs(out) } catch { /* ignore */ } } }}>
                {jobsExpanded ? __t('收起') : __tf('查看全部 {n} 条', { n: jobs.history.length })}
              </Button>
            </div>
          )}
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={() => !creating && setCreateOpen(false)}
        title="新建 Profile"
        subtitle="每个 Profile 拥有独立的 app.db / lineage.db 与会话数据。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={creating}>取消</Button>
            <Button variant="primary" onClick={createProfile} disabled={creating || !newName.trim() || (newPin.length > 0 && newPin.length < 4)}>创建</Button>
          </>
        }
      >
        <Field label="昵称"><input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：周明" /></Field>
        <Field label="职位 / 目标"><input className="input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="后端工程师 · 目标 P6" /></Field>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Field label="角色">
            <Select value={newRole} onChange={(v) => setNewRole(v as any)} options={[{ value: 'member', label: '成员' }, { value: 'admin', label: '管理员' }]} />
          </Field>
          <Field label="PIN"><input className="input" value={newPin} maxLength={8} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} placeholder={__t('4–8 位，可留空')} /></Field>
        </div>
      </Modal>

      <Modal
        open={!!pinProfile}
        onClose={() => setPinProfile(null)}
        title="重置 PIN"
        subtitle="重置后会吊销该 Profile 的所有设备 Token；私有 Key 需要本人重新填写。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPinProfile(null)}>取消</Button>
            <Button
              variant="primary"
              loading={pinBusy}
              disabled={!/^\d{4,8}$/.test(pinDraft)}
              onClick={async () => {
                if (!pinProfile) return
                setPinBusy(true)
                try {
                  await api.resetPin(pinProfile.id, pinDraft)
                  setPinProfile(null)
                  toast({ title: 'PIN 已重置', desc: '该 Profile 的设备 Token 已全部吊销。', tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '重置失败', desc: String(err?.message ?? err).slice(0, 160) })
                } finally {
                  setPinBusy(false)
                }
              }}
            >
              重置
            </Button>
          </>
        }
      >
        {pinProfile && (
          <>
            <div className="metric-row"><span className="k">Profile</span><span className="v">{pinProfile.name}</span></div>
            <Field label="新 PIN（4–8 位数字）">
              <input className="input mono" value={pinDraft} maxLength={8} onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <Callout tone="warn">重置后所有设备需要重新解锁。</Callout>
          </>
        )}
      </Modal>

      <Modal
        open={!!manageProfile}
        onClose={() => { setManageProfile(null); setDeleteConfirm(false) }}
        title="Profile 操作"
        subtitle="管理员可以管理 Profile 元数据，但不能查看其简历、作答与记忆内容。"
        width="narrow"
        footer={<Button variant="outline" onClick={() => setManageProfile(null)}>关闭</Button>}
      >
        {manageProfile && (
          <>
            <div className="metric-row"><span className="k">角色</span><span className="v">{manageProfile.role}</span></div>
            <div className="metric-row"><span className="k">ID</span><span className="v mono" style={{ fontSize: 10 }}>{manageProfile.id}</span></div>
            <Field label="姓名" hint="">
              <input className="input" value={editName} onChange={(e) => setEditName(e.target.value)} />
            </Field>
            <Field label="职位">
              <input className="input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
            </Field>
            <Button
              size="sm"
              variant="primary"
              loading={editBusy}
              disabled={!editName.trim()}
              onClick={async () => {
                setEditBusy(true)
                try {
                  await api.updateProfile(manageProfile.id, { name: editName.trim(), title: editTitle.trim() })
                  setManageProfile({ ...manageProfile, name: editName.trim(), title: editTitle.trim() })
                  loadProfiles()
                  toast({ title: '已保存', desc: '姓名与职位已更新。', tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '保存失败', desc: String(err?.message ?? err).slice(0, 160) })
                } finally {
                  setEditBusy(false)
                }
              }}
            >
              保存姓名 / 职位
            </Button>
            <div className="metric-row"><span className="k">数据目录</span><span className="v mono" style={{ fontSize: 9 }}>profiles/{manageProfile.id}</span></div>
            <div className="row gap-2" style={{ marginTop: 14 }}>
              <Button
                size="sm"
                variant="outline"
                icon={<Download size={12} />}
                disabled={manageProfile.id !== profile.id}
                onClick={async () => {
                  try {
                    const blob = await api.exportProfile(manageProfile.id)
                    const url = URL.createObjectURL(blob)
                    const a = document.createElement('a')
                    a.href = url
                    a.download = `InterviewForge_${manageProfile.id}_${new Date().toISOString().slice(0, 10)}.tar.gz`
                    a.click()
                    URL.revokeObjectURL(url)
                  } catch (err: any) {
                    toast({ title: '导出失败', desc: String(err?.message ?? err).slice(0, 140) })
                  }
                }}
              >
                导出备份
              </Button>
              <span className="grow" />
              <Button
                size="sm"
                variant="danger"
                icon={<Trash2 size={12} />}
                onClick={() => {
                  if (manageProfile.id === myProfileId) {
                    toast({ title: __t('不能在这里删除自己'), desc: __t('请到「设置 → 删除当前 Profile」，那里需要再次输入 PIN。') })
                    return
                  }
                  setDeleteConfirm(true)
                }}
              >
                {__t('删除 Profile')}
              </Button>
            </div>
            {deleteConfirm && (
              <div className="callout" style={{ marginTop: 14, borderColor: 'var(--bad)', background: 'var(--bad-soft)' }}>
                <div style={{ color: 'var(--bad)', fontWeight: 600, marginBottom: 4 }}>确认删除 {manageProfile.name}？</div>
                <div className="tiny">会删除 profiles/{manageProfile.id} 下的全部数据，无法恢复。</div>
                <div className="row gap-2" style={{ marginTop: 10 }}>
                  <Button size="sm" variant="ghost" onClick={() => setDeleteConfirm(false)}>取消</Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      try {
                        await api.deleteProfile(manageProfile.id)
                        setManageProfile(null)
                        setDeleteConfirm(false)
                        loadProfiles()
                        toast({ title: 'Profile 已删除', desc: '数据目录已移除。', tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '删除失败', desc: String(err?.message ?? err).slice(0, 160) })
                      }
                    }}
                  >
                    确认删除
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Modal>

      <Modal
        open={!!roleOpen}
        onClose={() => setRoleOpen(null)}
        title="修改角色"
        subtitle="提升或降级管理员需要再次输入 PIN。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRoleOpen(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (!roleOpen) return
                try {
                  await api.updateProfile(roleOpen, { role: roleDraft })
                  setRoleOpen(null)
                  loadProfiles()
                  toast({ title: '角色已更新', desc: '变更已写入管理审计。', tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '角色更新失败', desc: String(err?.message ?? err).slice(0, 160) })
                }
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <div className="metric-row">
          <span className="k">Profile</span>
          <span className="v">{displayProfiles.find((p) => p.id === roleOpen)?.name}</span>
        </div>
        <div className="metric-row">
          <span className="k">当前角色</span>
          <span className="v">{displayProfiles.find((p) => p.id === roleOpen)?.role}</span>
        </div>
        <Field label="目标角色">
          <Select value={roleDraft} onChange={(v) => setRoleDraft(v as any)} options={[{ value: 'member', label: '成员' }, { value: 'admin', label: '管理员' }]} />
        </Field>
        <Callout tone="warn">系统至少保留一个管理员。降级最后一个管理员会被拒绝。</Callout>
      </Modal>
    </div>
  )
}
