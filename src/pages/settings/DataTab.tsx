/**
 * 数据与备份 tab: export, restore, archived sessions, the inbox folder and deleting this
 * Profile. The most destructive screen in the app, so it keeps its own confirmation state.
 */
import { useEffect, useRef, useState } from 'react'
import { Archive, Download, FileText, Lock, ShieldCheck, Trash2, Upload } from 'lucide-react'
import { api } from '../../api/client'
import { Button, Chip, Field, Modal, useToast } from '../../components/ui'
import { __t, __tf } from '../../i18n'
import { useConfirm } from '../../components/confirm'
import { navigate, useApp } from '../../state'

export default function DataTab() {
  const toast = useToast()
  const confirm = useConfirm()
  const { profile } = useApp()
  const [storage, setStorage] = useState<any>(null)
  const [archivedSessions, setArchivedSessions] = useState<any[]>([])
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deletePin, setDeletePin] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [, setRestoreBusy] = useState(false)
  const restoreRef = useRef<HTMLInputElement | null>(null)
  const [inboxPath, setInboxPath] = useState('')
  const [inboxDefault, setInboxDefault] = useState('')
  const [inboxBusy, setInboxBusy] = useState(false)
  const [inboxExclude, setInboxExclude] = useState('')
  const [inboxInclude, setInboxInclude] = useState('')
  const [inboxDirs, setInboxDirs] = useState<string[]>([])

  useEffect(() => {
    api.storage().then(setStorage).catch(() => setStorage(null))
    api
      .sessions(true)
      .then((d: any) => setArchivedSessions(d.sessions ?? []))
      .catch(() => setArchivedSessions([]))
    api
      .settingsInbox()
      .then((d: any) => {
        setInboxPath(d.path ?? '')
        setInboxExclude(d.exclude ?? '')
        setInboxInclude(d.include ?? '')
        setInboxDirs(d.watchedDirs ?? [])
        setInboxDefault(d.defaultPath ?? '')
      })
      .catch(() => {})
  }, [])

  return (
    <>
        <div className="set-grid">
          <div className="set-main">
            <div className="set-card">
              <div className="set-head">
                <h3>备份与导出</h3>
                <p>备份就是拷贝 Profile 目录；恢复时校验 Schema 版本。</p>
              </div>
              <div className="set-body">
                <div className="list-row">
                  <span className="quick-icon" style={{ width: 30, height: 30 }}>
                    <Archive size={14} />
                  </span>
                  <div className="grow">
                    <div className="switch-title">完整备份</div>
                    <div className="switch-desc">
                      {__tf('业务库、溯源库、简历、录音与设置 · 约 {size}', { size: storage?.total ? (storage.total > 1024 * 1024 * 1024 ? `${(storage.total / 1024 / 1024 / 1024).toFixed(2)} GB` : `${(storage.total / 1024 / 1024).toFixed(1)} MB`) : '—' })}
                    </div>
                  </div>
                  <Button size="sm" variant="outline" icon={<Download size={12} />} onClick={async () => {
                    try {
                      const pid = localStorage.getItem('ifg-profile') || 'lin'
                      const blob = await api.exportProfile(pid)
                      const url = URL.createObjectURL(blob)
                      const a = document.createElement('a')
                      a.href = url
                      a.download = `InterviewForge_backup_${new Date().toISOString().slice(0, 10)}.tar.gz`
                      a.click()
                      URL.revokeObjectURL(url)
                      toast({ title: '备份已导出', desc: '包含当前 Profile 的业务库、溯源库与文件目录。', tone: 'ok' })
                    } catch (err: any) {
                      toast({ title: '导出失败', desc: String(err?.message ?? err).slice(0, 140) })
                    }
                  }}>
                    导出
                  </Button>
                </div>
                <div className="list-row">
                  <span className="quick-icon" style={{ width: 30, height: 30 }}>
                    <FileText size={14} />
                  </span>
                  <div className="grow">
                    <div className="switch-title">导出脱敏溯源库</div>
                    <div className="switch-desc">只带调用链、引用与来源，不含简历与作答原文</div>
                  </div>
                  <Button size="sm" variant="outline" icon={<Download size={12} />} onClick={async () => {
                    try {
                      const blob = await api.exportLineage()
                      const url = URL.createObjectURL(blob)
                      const a = document.createElement('a')
                      a.href = url
                      a.download = `InterviewForge_lineage_${new Date().toISOString().slice(0, 10)}.json`
                      a.click()
                      URL.revokeObjectURL(url)
                      toast({ title: '脱敏导出完成', desc: '不含提示词、作答原文与简历正文。', tone: 'ok' })
                    } catch (err: any) {
                      toast({ title: '导出失败', desc: String(err?.message ?? err).slice(0, 140) })
                    }
                  }}>
                    导出
                  </Button>
                </div>
                <div className="list-row">
                  <span className="quick-icon" style={{ width: 30, height: 30 }}>
                    <Upload size={14} />
                  </span>
                  <div className="grow">
                    <div className="switch-title">从备份恢复</div>
                    <div className="switch-desc">会覆盖当前 Profile 的同名文件，恢复前自动备份</div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => restoreRef.current?.click()}>
                    选择文件
                  </Button>
                  <input
                    ref={restoreRef}
                    type="file"
                    accept=".tar.gz,.tgz,application/gzip"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0]
                      if (!f) return
                      setRestoreBusy(true)
                      try {
                        const pid = localStorage.getItem('ifg-profile') || 'lin'
                        await api.restoreProfile(pid, f)
                        toast({ title: '备份已恢复', desc: '页面将重新加载。', tone: 'ok' })
                        setTimeout(() => window.location.reload(), 600)
                      } catch (err: any) {
                        toast({ title: '恢复失败', desc: String(err?.message ?? err).slice(0, 160) })
                      } finally {
                        setRestoreBusy(false)
                        if (restoreRef.current) restoreRef.current.value = ''
                      }
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>收件箱目录</h3>
                <p>监听绝对路径下的 Markdown / TXT，文件落盘后自动增量导入。</p>
              </div>
              <div className="set-body">
                <Field label="Profile 收件箱">
                  <input className="input mono" value={inboxPath} onChange={(e) => setInboxPath(e.target.value)} />
                </Field>
                <Field label="排除规则（逗号分隔）">
                  <input className="input mono" value={inboxExclude} onChange={(e) => setInboxExclude(e.target.value)} placeholder="draft-*.md, **/tmp/**" />
                </Field>
                <div className="tiny" style={{ lineHeight: 1.7, marginTop: 2 }}>
                  语法：<span className="mono">*</span> 匹配任意字符，<span className="mono">**</span> 跨目录，<span className="mono">?</span> 单字符；
                  不含 <span className="mono">/</span> 的规则匹配任意层级同名文件（<span className="mono">draft-*.md</span>），含 <span className="mono">/</span> 的规则匹配相对路径（<span className="mono">**/tmp/**</span>）。
                </div>
                <Field label="包含规则（逗号分隔，留空为全部）">
                  <input className="input mono" value={inboxInclude} onChange={(e) => setInboxInclude(e.target.value)} placeholder="*.md, notes/**" />
                </Field>
                {inboxDirs.length > 0 && (
                  <div className="col gap-1" style={{ marginTop: 8 }}>
                    <div className="tiny">正在监听</div>
                    {inboxDirs.map((d) => (
                      <div key={d} className="tiny mono truncate" style={{ fontSize: 9 }}>· {d}</div>
                    ))}
                  </div>
                )}
                <div className="row gap-2" style={{ marginTop: 8 }}>
                  <span className="tiny grow">默认：{inboxDefault || '—'}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setInboxPath(inboxDefault)}
                    disabled={!inboxDefault}
                  >
                    恢复默认
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={inboxBusy || !inboxPath.trim()}
                    onClick={async () => {
                      setInboxBusy(true)
                      try {
                        const out = await api.saveInbox(inboxPath.trim(), inboxExclude, inboxInclude)
                        setInboxPath(out.path ?? inboxPath.trim())
                        setInboxDirs(out.watchedDirs ?? [])
                        toast({ title: '收件箱已更新', desc: `已监听 ${out.watchedDirs?.length ?? 0} 个目录`, tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '保存失败', desc: String(err?.message ?? err).slice(0, 160) })
                      } finally {
                        setInboxBusy(false)
                      }
                    }}
                  >
                    保存
                  </Button>
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>归档会话</h3>
                <p>归档只从默认列表隐藏，不删除报告、事件或溯源数据。</p>
              </div>
              <div className="set-body">
                {archivedSessions.map((s) => (
                  <div className="list-row" key={s.id}>
                    <span className="quick-icon" style={{ width: 30, height: 30 }}><Archive size={14} /></span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="switch-title truncate">{s.title ?? s.id}</div>
                      <div className="switch-desc">{s.startedAt ? new Date(s.startedAt).toLocaleString('zh-CN', { hour12: false }) : s.id}</div>
                    </div>
                    <Button size="sm" variant="outline" onClick={async () => {
                      try {
                        await api.archiveSession(s.id, false)
                        setArchivedSessions((prev) => prev.filter((x) => x.id !== s.id))
                        toast({ title: '会话已恢复', tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '恢复失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}>恢复</Button>
                    <Button size="sm" variant="ghost" onClick={async () => {
                      if (!(await confirm({ title: `彻底删除「${s.title ?? s.id}」？`, desc: '事件、报告与录音将不可恢复。', danger: true, confirmLabel: '彻底删除' }))) return
                      try {
                        await api.purgeSession(s.id)
                        setArchivedSessions((prev) => prev.filter((x) => x.id !== s.id))
                        toast({ title: '会话已彻底删除', tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '删除失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}>彻底删除</Button>
                  </div>
                ))}
                {archivedSessions.length === 0 && <div className="tiny">没有归档会话。</div>}
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>隐私与隔离</h3>
              </div>
              <div className="set-body">
                <div className="metric-row">
                  <span className="k">监听地址</span>
                  <span className="v">127.0.0.1（仅本机）</span>
                </div>
                <div className="metric-row">
                  <span className="k">Host / Origin 校验</span>
                  <span className="v" style={{ color: 'var(--ok)' }}>已启用</span>
                </div>
                <div className="metric-row">
                  <span className="k">私有 Key 加密</span>
                  <span className="v">Keychain / AES-256-GCM</span>
                </div>
                <div className="metric-row">
                  <span className="k">Profile 数据</span>
                  <span className="v">物理分库 · 结构上不可跨读</span>
                </div>
                <div className="metric-row">
                  <span className="k">个人层数据库加密</span>
                  <span className="v" style={{ color: 'var(--ink-3)' }}>第二阶段 · SQLCipher</span>
                </div>
              </div>
            </div>

            <div className="set-card" style={{ borderColor: 'rgba(207,115,105,.24)' }}>
              <div className="set-head">
                <h3 style={{ color: 'var(--bad)' }}>危险操作</h3>
                <p>删除 Profile 会移除该目录下的全部个人数据，无法恢复。</p>
              </div>
              <div className="set-body">
                <div className="list-row">
                  <div className="grow">
                    <div className="switch-title">删除当前 Profile</div>
                    <div className="switch-desc">删除后共享集合会转交给管理员处理；管理审计保留。</div>
                  </div>
                  <Button size="sm" variant="danger" icon={<Trash2 size={12} />} onClick={() => setDeleteOpen(true)}>
                    删除
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <aside className="set-side">
            <div className="card card-pad">
              <div className="panel-head">
                <h3>个人目录</h3>
                <Chip tone="ok">隔离</Chip>
              </div>
              <div className="prompt-box" style={{ maxHeight: 'none', fontSize: 9.5 }}>
                {'profiles/lin/\n├─ app.db\n├─ lineage.db\n├─ audio/\n├─ files/\n└─ settings.json'}
              </div>
              <div className="tiny" style={{ marginTop: 10, lineHeight: 1.7 }}>
                删除 Profile 等于删除目录；导出等于打包目录。共享资料只存稳定 ID 与版本哈希。
              </div>
            </div>
            <div className="card card-pad">
              <div className="panel-head">
                <h3>管理审计</h3>
              </div>
              <div className="metric-row">
                <span className="k">本月管理操作</span>
                <span className="v">5</span>
              </div>
              <div className="metric-row">
                <span className="k">最近一次</span>
                <span className="v">11-17 21:58</span>
              </div>
              <Button size="sm" variant="outline" block icon={<ShieldCheck size={12} />} onClick={() => navigate('admin')}>
                打开管理后台
              </Button>
            </div>
          </aside>
        </div>

      <Modal
        open={deleteOpen}
        onClose={() => { setDeleteOpen(false); setDeletePin('') }}
        title="删除当前 Profile？"
        subtitle="此操作不可撤销。需要再次输入管理员 PIN。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              loading={deleteBusy}
              disabled={!deletePin || deletePin.length < 4}
              onClick={async () => {
                setDeleteBusy(true)
                try {
                  const selfId = localStorage.getItem('ifg-profile')
                  if (!selfId) throw new Error('未识别当前 Profile')
                  await api.deleteProfile(selfId, deletePin)
                  localStorage.removeItem('ifg-profile-token')
                  localStorage.removeItem('ifg-profile')
                  toast({ title: 'Profile 已删除', desc: '数据目录已移除，管理审计保留。', tone: 'ok' })
                  setDeleteOpen(false)
                  setDeletePin('')
                  navigate('profiles')
                } catch (err: any) {
                  toast({ title: '删除失败', desc: String(err?.message ?? err).slice(0, 160) })
                } finally {
                  setDeleteBusy(false)
                }
              }}
            >
              确认删除
            </Button>
          </>
        }
      >
        <div className="callout warn">
          <Lock size={14} />
          私有 API Key 由该 Profile 口令派生的密钥加密。删除后无法恢复，也无法再解密。
        </div>
        <div className="metric-row" style={{ marginTop: 12 }}>
          <span className="k">Profile</span>
          <span className="v">{profile?.name} · {profile?.id}</span>
        </div>
        <div className="metric-row">
          <span className="k">占用空间</span>
          <span className="v">{storage?.profiles?.find?.((x: any) => x.id === profile?.id)?.bytes ? `${Math.round((storage.profiles.find((x: any) => x.id === profile?.id).bytes / 1024 / 1024) * 10) / 10} MB` : '—'}</span>
        </div>
        <Field label="输入 PIN 确认删除">
          <input className="input" type="password" inputMode="numeric" value={deletePin} onChange={(e) => setDeletePin(e.target.value.replace(/\D/g, ''))} placeholder="当前 Profile 的 PIN" />
        </Field>
      </Modal>
    </>
  )
}
