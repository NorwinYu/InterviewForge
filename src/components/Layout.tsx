import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Bell,
  ChevronsUpDown,
  CloudDownload,
  Command,
  Cpu,
  Download,
  FileText,
  Fingerprint,
  GitBranch,
  Grid2X2,
  History,
  Languages,
  LayoutDashboard,
  Library,
  Menu,
  MessageSquare,
  Moon,
  Pause,
  Play,
  Plug,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Upload,
  WifiOff,
} from 'lucide-react'
import { useApp, navigate, useRoute } from '../state'
import { subscribeConnection } from '../api/connection'
import { __t, __tf, getLang, useLang } from '../i18n'
import { Button, cn, Drawer, Kbd, StatusDot, useToast } from './ui'

import { api } from '../api/client'

const navGroups = [
  {
    label: '工作台',
    items: [
      { route: 'dashboard', label: '总览', icon: LayoutDashboard },
      { route: 'new', label: '新建面试', icon: Sparkles },
    ],
  },
  {
    label: '训练',
    items: [
      { route: 'review', label: '回顾中心', icon: History, badge: '15' },
      { route: 'heatmap', label: '知识热点图', icon: Grid2X2 },
      { route: 'knowledge', label: '知识库', icon: Library },
      { route: 'resume', label: '简历', icon: FileText },
      { route: 'profile', label: '能力画像', icon: Fingerprint },
      { route: 'assistant', label: '助手', icon: MessageSquare },
    ],
  },
  {
    label: '系统',
    items: [
      { route: 'lineage', label: '溯源调试台', icon: GitBranch },
      { route: 'kernel', label: 'Agent 内核', icon: Cpu },
      { route: 'providers', label: '服务与密钥', icon: Plug },
      { route: 'settings', label: '设置', icon: SlidersHorizontal },
      { route: 'admin', label: '管理后台', icon: ShieldCheck, admin: true },
    ],
  },
]

const routeTitles: Record<string, string> = {
  dashboard: '总览',
  new: '新建面试',
  review: '回顾中心',
  heatmap: '知识热点图',
  knowledge: '知识库',
  resume: '简历',
  profile: '能力画像',
  assistant: '助手',
  lineage: '溯源调试台',
  kernel: 'Agent 内核',
  'live-report': '内核报告',
  providers: '服务与密钥',
  settings: '设置',
  admin: '管理后台',
  interview: '面试间',
}

export function Layout({ children }: { children: ReactNode }) {
  const { route } = useRoute()
  const { theme, toggleTheme, profile } = useApp()
  const { lang, setLang } = useLang()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [mobileNav, setMobileNav] = useState(false)
  const [online, setOnline] = useState(true)
  const [liveCount, setLiveCount] = useState<number | null>(null)
  const toast = useToast()
  const [downloading, setDownloading] = useState<{ name: string; progress: number; speed: string } | null>(null)
  useEffect(() => subscribeConnection(setOnline), [])

  useEffect(() => {
    let prev: { bytes: number; at: number } | null = null
    let timer = 0
    let stopped = false
    let delay = 15_000
    const tick = async () => {
      try {
        const out = await api.models()
        const m = (out.models ?? []).find((x: any) => x.status === 'downloading')
        if (!m) {
          setDownloading(null)
          prev = null
          // Nothing is downloading: there is no reason to ask again 1.5s later. The list used to
          // be polled forever, one request every 1.5 seconds for the whole session.
          delay = 15_000
          return
        }
        delay = 1500
        const bytes = Number(m.downloaded_bytes ?? 0)
        const now = Date.now()
        let speed = ''
        if (prev && now > prev.at && bytes > prev.bytes) {
          const bps = ((bytes - prev.bytes) * 1000) / (now - prev.at)
          speed = bps > 1024 * 1024 ? `${(bps / 1024 / 1024).toFixed(1)} MB/s` : `${Math.max(1, Math.round(bps / 1024))} KB/s`
        }
        prev = { bytes, at: now }
        setDownloading({
          name: m.name,
          progress: Number(m.progress ?? 0),
          speed: speed || (m.size_bytes ? `${(Number(m.size_bytes) / 1024 / 1024).toFixed(0)} MB` : ''),
        })
      } catch {
        setDownloading(null)
      }
    }
    const loop = () => {
      if (stopped) return
      timer = window.setTimeout(async () => {
        await tick()
        loop()
      }, delay)
    }
    void tick().then(loop)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    api
      .sessions()
      .then((d) => setLiveCount((d.sessions ?? []).length))
      .catch(() => setLiveCount(null))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="shell">
      <aside className="sidebar">
        <button
          className="brand"
          style={{ background: 'none', textAlign: 'left' }}
          onClick={() => navigate('dashboard')}
        >
          <span className="brand-mark">IF</span>
          <span>
            <div className="brand-name">InterviewForge</div>
            <div className="brand-sub">Local · Traceable</div>
          </span>
        </button>

        <nav className="nav">
          {navGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-label">{__t(group.label)}</div>
              {group.items
                .filter((item) => !('admin' in item && item.admin) || profile.role === '管理员')
                .map((item) => {
                  const Icon = item.icon
                  const active =
                    route === item.route ||
                    (item.route === 'review' && route === 'review') ||
                    (item.route === 'dashboard' && route === 'dashboard')
                  return (
                    <button
                      key={item.route}
                      className={cn('nav-item', active && 'active')}
                      onClick={() => navigate(item.route)}
                    >
                      <Icon />
                      {__t(item.label)}
                      {((item.route === 'review' && liveCount !== null ? liveCount : 'badge' in item ? item.badge : null) as any) ? (
                        <span className="nav-badge warm">
                          {item.route === 'review' && liveCount !== null ? liveCount : (item as any).badge}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          {downloading && (
            <button className="download-mini" onClick={() => navigate('settings')}>
              <div className="row-between">
                <span className="label" style={{ color: 'var(--ink-2)' }}>
                  本地模型下载
                </span>
                <span className="mono" style={{ fontSize: 9.5, color: 'var(--brass)' }}>
                  {downloading.progress}%
                </span>
              </div>
              <div className="progress sm">
                <div className="progress-bar" style={{ width: `${downloading.progress}%` }} />
              </div>
              <div className="row-between" style={{ marginTop: 6 }}>
                <span style={{ fontSize: 9, color: 'var(--ink-4)' }}>{downloading.name}</span>
                <span className="mono" style={{ fontSize: 9, color: 'var(--ink-4)' }}>
                  {downloading.speed}
                </span>
              </div>
            </button>
          )}
          <button className="profile-chip" onClick={() => navigate('profiles')}>
            <span
              className="avatar brass"
              style={{ borderColor: `${profile.accent}55`, color: profile.accent, background: `${profile.accent}14` }}
            >
              {profile.initials}
            </span>
            <span className="grow" style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11.5, fontWeight: 550 }}>{profile.name}</div>
              <div style={{ fontSize: 9, color: 'var(--ink-4)', marginTop: 1 }}>
                {__t(profile.role)}
                {typeof profile.sessions === 'number' ? ` · ${__tf('第 {n} 场', { n: profile.sessions })}` : ''}
              </div>
            </span>
            <ChevronsUpDown size={13} style={{ color: 'var(--ink-4)' }} />
          </button>
        </div>
      </aside>

      <div className="main">
        {!online && (
          <div className="offline-bar" role="status">
            <WifiOff size={13} />
            <span>
              {__t('Agent Host 未连接——数据仍在本地，只是暂时读不到。')}
            </span>
            <button className="offline-retry" onClick={() => window.location.reload()}>
              {__t('重新连接')}
            </button>
          </div>
        )}
        <header className="topbar">
          <button className="icon-btn mobile-only" aria-label="菜单" onClick={() => setMobileNav(true)}>
            <Menu />
          </button>
          <div className="crumb">
            <span>工作台</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 18l6-6-6-6" />
            </svg>
            <b>{__t(routeTitles[route] ?? '总览')}</b>
          </div>

          <div className="top-actions">
            <button className="search-trigger" onClick={() => setPaletteOpen(true)}>
              <Search />
              <span className="search-label">搜索页面、题目、引用…</span>
              <span className="kbd-group">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>

            <button className="btn btn-primary btn-sm" onClick={() => navigate('new')}>
              <Plus size={13} />
              新建面试
            </button>

            <div style={{ position: 'relative' }}>
              <button
                className="icon-btn"
                aria-label="下载中心"
                onClick={() => setDownloadOpen((v) => !v)}
              >
                <CloudDownload />
                {downloading && <span className="dot-badge" />}
              </button>
              {downloadOpen && (
                <>
                  <div
                    style={{ position: 'fixed', inset: 0, zIndex: 40 }}
                    onClick={() => setDownloadOpen(false)}
                  />
                  <div
                    className="card"
                    style={{
                      position: 'absolute',
                      right: 0,
                      top: 40,
                      width: 320,
                      zIndex: 50,
                      boxShadow: 'var(--shadow-lg)',
                      background: 'var(--panel-2)',
                    }}
                  >
                    <div className="card-head" style={{ padding: '13px 15px' }}>
                      <div>
                        <div className="card-title">下载中心</div>
                        <div className="card-sub">系统级任务 · 切换 Profile 不中断</div>
                      </div>
                      <span className="mono" style={{ fontSize: 9.5, color: 'var(--brass)' }}>
                        {downloading ? `${downloading.progress}%` : '空闲'}
                      </span>
                    </div>
                    <div style={{ padding: '12px 15px' }}>
                      {downloading ? (
                        <div style={{ marginBottom: 12 }}>
                          <div className="row-between" style={{ marginBottom: 5 }}>
                            <span style={{ fontSize: 10.5 }}>{downloading.name}</span>
                            <span className="mono" style={{ fontSize: 9, color: 'var(--ink-4)' }}>
                              {downloading.progress}%{downloading.speed ? ` · ${downloading.speed}` : ''}
                            </span>
                          </div>
                          <div className="progress sm">
                            <div className="progress-bar" style={{ width: `${downloading.progress}%` }} />
                          </div>
                        </div>
                      ) : (
                        <div className="tiny" style={{ marginBottom: 10 }}>当前没有进行中的下载任务。</div>
                      )}
                    </div>
                    <div style={{ padding: '0 15px 12px' }}>
                      <button className="btn btn-outline btn-sm btn-block" onClick={() => { setDownloadOpen(false); navigate('settings') }}>
                        打开设置中的本地模型
                        <ArrowUpRight size={12} />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            <button className="icon-btn" aria-label="通知" onClick={() => toast({ title: '回顾已生成', desc: '「示例科技 · 后端开发（P6）」的报告可以查看了。', tone: 'ok' })}>
              <Bell />
              <span className="dot-badge" />
            </button>

            <button
              className="lang-toggle"
              aria-label={lang === 'zh' ? 'Switch to English' : '切换到中文'}
              title={lang === 'zh' ? 'Switch to English' : '切换到中文'}
              onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            >
              <Languages size={13} />
              <span>{lang === 'zh' ? 'EN' : '中'}</span>
            </button>

            <button className="icon-btn" aria-label="切换主题" onClick={toggleTheme}>
              {theme === 'dark' ? <Sun /> : <Moon />}
            </button>

            <button
              aria-label="切换 Profile"
              onClick={() => navigate('profiles')}
              style={{ display: 'flex', alignItems: 'center', gap: 7, marginLeft: 2 }}
            >
              <span
                className="avatar"
                style={{
                  borderColor: `${profile.accent}55`,
                  color: profile.accent,
                  background: `${profile.accent}12`,
                }}
              >
                {profile.initials}
              </span>
              <ChevronsUpDown size={12} style={{ color: 'var(--ink-4)' }} />
            </button>
          </div>
        </header>

        <main style={{ flex: 1, minWidth: 0 }}>{children}</main>
      </div>

      <Drawer
        open={mobileNav}
        onClose={() => setMobileNav(false)}
        title="导航"
        subtitle="InterviewForge · 本地运行"
        footer={
          <div className="row gap-2">
            <Button variant="outline" block onClick={toggleTheme}>
              {theme === 'dark' ? '浅色' : '深色'}
            </Button>
            <Button variant="outline" block onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
              {lang === 'zh' ? 'English' : '中文'}
            </Button>
          </div>
        }
      >
        <div className="col gap-4">
          {navGroups.map((group) => (
            <div key={group.label}>
              <div className="nav-label" style={{ padding: '0 4px 6px' }}>
                {__t(group.label)}
              </div>
              <div className="col gap-1">
                {group.items
                  .filter((item) => !('admin' in item && item.admin) || profile.role === '管理员')
                  .map((item) => {
                    const Icon = item.icon
                    return (
                      <button
                        key={item.route}
                        className="nav-item"
                        style={{ height: 40 }}
                        onClick={() => {
                          setMobileNav(false)
                          navigate(item.route)
                        }}
                      >
                        <Icon />
                        {__t(item.label)}
                      </button>
                    )
                  })}
              </div>
            </div>
          ))}
        </div>
      </Drawer>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  )
}

/* ---------------- command palette ---------------- */

interface CmdItem {
  id: string
  label: string
  hint?: string
  icon: ReactNode
  group: string
  run: () => void
  remote?: boolean
}

function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [sessionItems, setSessionItems] = useState<CmdItem[]>([])
  const [kbItems, setKbItems] = useState<CmdItem[]>([])
  const { toggleTheme } = useApp()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open || !query.trim()) {
      setKbItems([])
      return
    }
    let alive = true
    api
      .kbSearch(query.trim(), 5)
      .then((d) => {
        if (!alive) return
        setKbItems(
          (d.hits ?? []).map((h: any) => ({
            id: `kb-${h.id}`,
            label: h.heading || h.path || h.id,
            hint: String(h.text ?? '').slice(0, 80),
            icon: <Library size={13} />,
            group: '知识库',
            remote: true,
            run: () => {
              sessionStorage.setItem('ifg-kb-query', query.trim())
              navigate('knowledge')
            },
          })),
        )
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, query])

  useEffect(() => {
    if (!open) return
    let alive = true
    api
      .searchSessions(query.trim())
      .then((d) => {
        if (!alive) return
        setSessionItems(
          (d.sessions ?? []).filter((s: any) => !query.trim() || `${s.title ?? ''}`.toLowerCase().includes(query.toLowerCase())).map((s: any) => ({
            id: `session-${s.id}`,
            label: s.title ?? s.id,
            hint: s.score != null ? `${s.score} 分 · ${s.startedAt ?? ''}` : s.id,
            icon: <Search size={13} />,
            group: '面试记录',
            remote: true,
            run: () => navigate(`live-report/${s.id}`),
          })),
        )
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, query])

  const items = useMemo<CmdItem[]>(() => {
    const navItems: CmdItem[] = navGroups.flatMap((g) =>
      g.items.map((i) => ({
        id: `nav-${i.route}`,
        label: i.label,
        hint: g.label,
        icon: <i.icon size={15} />,
        group: '前往',
        run: () => navigate(i.route),
      })),
    )
    return [
      ...navItems,
      ...sessionItems,
      ...kbItems,
      {
        id: 'act-new',
        label: '新建一场面试',
        hint: '⌘ N',
        icon: <Sparkles size={15} />,
        group: '快捷操作',
        run: () => navigate('new'),
      },
      {
        id: 'act-theme',
        label: '切换深浅色主题',
        icon: <Sun size={15} />,
        group: '快捷操作',
        run: toggleTheme,
      },
      {
        id: 'act-profile',
        label: '切换 Profile',
        icon: <Command size={15} />,
        group: '快捷操作',
        run: () => navigate('profiles'),
      },
    ]
  }, [toggleTheme, sessionItems, kbItems])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((i) => i.remote || `${i.label}${i.hint ?? ''}`.toLowerCase().includes(q))
  }, [items, query])

  useEffect(() => {
    if (open) {
      setQuery('')
      setIndex(0)
      window.setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [open])

  if (!open) return null

  const grouped = filtered.reduce<Record<string, CmdItem[]>>((acc, item) => {
    acc[item.group] = acc[item.group] ?? []
    acc[item.group].push(item)
    return acc
  }, {})

  const execute = (item: CmdItem) => {
    onClose()
    item.run()
  }

  return (
    <div className="cmd-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmd" role="dialog" aria-modal="true">
        <div className="cmd-input-wrap">
          <Search />
          <input
            ref={inputRef}
            className="cmd-input"
            placeholder="搜索页面、操作…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIndex((i) => Math.min(filtered.length - 1, i + 1))
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIndex((i) => Math.max(0, i - 1))
              }
              if (e.key === 'Enter' && filtered[index]) execute(filtered[index])
            }}
          />
          <Kbd>ESC</Kbd>
        </div>
        <div className="cmd-list">
          {filtered.length === 0 && (
            <div className="empty" style={{ padding: 32 }}>
              没有匹配的页面或操作
            </div>
          )}
          {Object.entries(grouped).map(([group, groupItems]) => (
            <div key={group}>
              <div className="cmd-group-label">{__t(group)}</div>
              {groupItems.map((item) => {
                const globalIndex = filtered.indexOf(item)
                return (
                  <button
                    key={item.id}
                    className={cn('cmd-item', globalIndex === index && 'active')}
                    onMouseEnter={() => setIndex(globalIndex)}
                    onClick={() => execute(item)}
                  >
                    {item.icon}
                    {__t(item.label)}
                    {item.hint && <span className="cmd-hint">{item.hint}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <div className="cmd-foot">
          <span className="row">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> 选择
          </span>
          <span className="row">
            <Kbd>↵</Kbd> 打开
          </span>
          <span style={{ marginLeft: 'auto' }}>InterviewForge · 本地运行</span>
        </div>
      </div>
    </div>
  )
}

/* ---------------- Profiles page (gate) ---------------- */

export function ProfilesPage() {
  const { profile, setProfile, theme, toggleTheme } = useApp()
  const { lang, setLang } = useLang()
  const [selected, setSelected] = useState(profile.id)
  const [available, setAvailable] = useState<any[]>([])
  const [, setOnboardingDone] = useState(true)
  // The gate used to print a hardcoded version, port and profile count.
  const [hostInfo, setHostInfo] = useState<{ host?: string; port?: number; version?: string; embedding?: string } | null>(null)
  useEffect(() => {
    api.profiles().then((d) => { setAvailable(d.profiles ?? []); setOnboardingDone(d.onboardingDone !== false) }).catch(() => setAvailable([]))
    api
      .health()
      .then((h: any) => setHostInfo({ host: h?.host, port: h?.port, version: h?.version, embedding: h?.embedding }))
      .catch(() => setHostInfo(null))
  }, [])
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [oName, setOName] = useState('')
  const [oTitle, setOTitle] = useState('')
  const [oPin, setOPin] = useState('')
  const [oPin2, setOPin2] = useState('')
  const [restoring, setRestoring] = useState(false)
  const restoreRef = useRef<HTMLInputElement | null>(null)
  const toast = useToast()
  const candidate = available.find((p) => p.id === selected) ?? available[0]

  useEffect(() => {
    api
      .profiles()
      .then((d) => {
        const rows = (d.profiles ?? []).map((p: any, i: number) => ({
          id: p.id,
          name: p.name,
          initials: String(p.name ?? '?').slice(0, 1),
          role: p.role === 'admin' ? '管理员' : '成员',
          title: p.title ?? '',
          pin: Boolean(p.hasPin),
          lastUsed: p.lastUsed ?? '—',
          sessions: 0,
          disk: '—',
          accent: p.avatar ?? ['#d3a066', '#7ea3d6', '#7db493'][i % 3],
        }))
        if (rows.length) setAvailable(rows)
      })
      .catch(() => setAvailable([]))
  }, [])

  const unlock = async () => {
    setBusy(true)
    try {
      const out = await api.unlock(candidate.id, pin)
      setProfile(candidate)
      toast({
        title: __tf('已进入 {name} 的 Profile', { name: candidate.name }),
        desc: __tf('签名 Token 已签发 · 有效期至 {time}', {
          time: new Date(out.expiresAt).toLocaleTimeString(getLang() === 'zh' ? 'zh-CN' : 'en-US', { hour12: false }),
        }),
        tone: 'ok',
      })
      const ret = sessionStorage.getItem('ifg-return')
      sessionStorage.removeItem('ifg-return')
      const target = ret && ret !== '#/profiles' ? ret.replace(/^#\//, '') : 'dashboard'
      navigate(target)
    } catch (err: any) {
      if (err?.status === 401) {
        toast({ title: 'PIN 不正确', desc: '请重新输入；连续输错会暂时锁定。' })
      } else if (err?.status === 429) {
        toast({ title: '尝试次数过多', desc: String(err?.message ?? '请稍后再试').slice(0, 120) })
      } else {
        toast({ title: '无法连接 Agent Host', desc: '请先运行 pnpm server，再刷新页面重试。' })
      }
    } finally {
      setBusy(false)
    }
  }

  const onboarding = async () => {
    if (!oName.trim()) return
    if (oPin && oPin !== oPin2) {
      toast({ title: '两次 PIN 不一致', desc: '请重新输入。' })
      return
    }
    setBusy(true)
    try {
      const out = await api.onboarding({ name: oName.trim(), title: oTitle.trim() || undefined, pin: oPin || undefined })
      setProfile({ ...profile, id: out.profile.id, name: out.profile.name, title: out.profile.title } as any)
      setOnboardingDone(true)
      setAvailable((rows) => rows.map((r) => (r.id === out.profile.id ? { ...r, name: out.profile.name, title: out.profile.title } : r)))
      toast({ title: __tf('欢迎，{name}', { name: out.profile.name }), desc: '已创建你的工作空间，进入总览。', tone: 'ok' })
      const ret = sessionStorage.getItem('ifg-return')
      sessionStorage.removeItem('ifg-return')
      navigate(ret && ret !== '#/profiles' ? ret.replace(/^#\//, '') : 'dashboard')
    } catch (err: any) {
      toast({ title: '初始化失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="gate" style={{ minHeight: '100vh' }}>
      <div className="gate-brand">
        <div className="gate-wordmark">
          <span className="brand-mark">IF</span>
          <div>
            <div className="brand-name">InterviewForge</div>
            <div className="brand-sub">Local-first Interview Studio</div>
          </div>
        </div>

        <div className="gate-hero">
          <div className="eyebrow">本地优先 · 全程可追溯</div>
          <h1 className="gate-title">
            把面试练成
            <br />
            <em>可复用的能力</em>。
          </h1>
          <p className="gate-copy">
            导入你的资料与简历，让一个了解你项目细节的面试官追问到底。每一道题、每一条评分、每一个结论，都能追回原文。
          </p>
          <div className="gate-points">
            <div className="gate-point">
              <ShieldCheck size={13} /> 数据只留在本机，外发范围逐项可见
            </div>
            <div className="gate-point">
              <GitBranch size={13} /> 调用链与知识溯源独立存库，可回放
            </div>
            <div className="gate-point">
              <Fingerprint size={13} /> 每个 Profile 独立存储，互不可见
            </div>
          </div>
        </div>

        <div className="gate-foot">
          <span>{`InterviewForge v${hostInfo?.version ?? '—'}`}</span>
          <span>127.0.0.1 · 仅本机</span>
          <div className="row gap-2" style={{ marginLeft: 'auto' }}>
            <button
              className="row gap-1"
              style={{ color: 'inherit', fontSize: 9.5 }}
              onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            >
              <Languages size={12} />
              {lang === 'zh' ? 'English' : '中文'}
            </button>
            <button onClick={toggleTheme} className="row gap-1" style={{ color: 'inherit' }}>
              {theme === 'dark' ? <Sun size={12} /> : <Moon size={12} />}
              {__t(theme === 'dark' ? '浅色' : '深色')}
            </button>
          </div>
        </div>
      </div>

      <div className="gate-panel">
        <div className="gate-panel-inner">
          {available.length === 0 ? (
            <>
              <div className="eyebrow" style={{ marginBottom: 12 }}>首次设置</div>
              <h2>创建你的工作空间</h2>
              <p className="gate-sub">数据只存本机。设置一个姓名（如「王小明」）与可选 PIN，之后可在管理后台修改。</p>
              <div className="col gap-2" style={{ marginTop: 6 }}>
                <input className="input" placeholder="姓名" value={oName} onChange={(e) => setOName(e.target.value)} autoFocus />
                <input className="input" placeholder="职位（可选）· 如 后端工程师 · 目标 P6" value={oTitle} onChange={(e) => setOTitle(e.target.value)} />
                <input className="input" type="password" placeholder="设置 PIN（4–8 位，可选）" value={oPin} onChange={(e) => setOPin(e.target.value)} />
                {oPin && <input className="input" type="password" placeholder="再次输入 PIN" value={oPin2} onChange={(e) => setOPin2(e.target.value)} />}
                <Button variant="primary" block onClick={onboarding} disabled={busy || !oName.trim()} loading={busy}>
                  进入 InterviewForge
                </Button>
                <div className="tiny" style={{ color: 'var(--ink-3)' }}>不设置 PIN 则每次直接进入；数据目录位于 ~/.interviewforge，永不上传。</div>
                <button
                  type="button"
                  className="gate-restore"
                  onClick={() => restoreRef.current?.click()}
                  disabled={restoring}
                >
                  <Upload size={12} /> {restoring ? __t('正在恢复…') : __t('已有备份？从 .tar.gz 恢复')}
                </button>
                <input
                  ref={restoreRef}
                  type="file"
                  accept=".tar.gz,.tgz,application/gzip"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) return
                    setRestoring(true)
                    try {
                      await api.restoreProfile('bootstrap', f)
                      toast({ title: __t('备份已恢复'), desc: __t('正在重新载入…'), tone: 'ok' })
                      setTimeout(() => window.location.reload(), 800)
                    } catch (err: any) {
                      toast({ title: __t('恢复失败'), desc: String(err?.message ?? err).slice(0, 160) })
                    } finally {
                      setRestoring(false)
                      if (restoreRef.current) restoreRef.current.value = ''
                    }
                  }}
                />
              </div>
            </>
          ) : (
            <>
          <div className="eyebrow" style={{ marginBottom: 12 }}>
            选择工作空间
          </div>
          <h2>谁在使用这台机器？</h2>
          <p className="gate-sub">简历、面试、记忆与溯源按 Profile 分库隔离。</p>

          <div className="gate-profiles">
            {available.map((p) => (
              <button
                key={p.id}
                className={cn('gate-profile', selected === p.id && 'selected')}
                onClick={() => {
                  setSelected(p.id)
                  setPin('')
                }}
              >
                <span
                  className="avatar lg"
                  style={{ borderColor: `${p.accent}55`, color: p.accent, background: `${p.accent}14` }}
                >
                  {p.initials}
                </span>
                <span style={{ minWidth: 0 }}>
                  <div className="gp-name">{p.name}</div>
                  <div className="gp-meta">{p.title}</div>
                </span>
                <span className={cn('role-badge gp-role', p.role === '管理员' ? 'admin' : 'member')}>
                  {__t(p.role)}
                </span>
              </button>
            ))}
          </div>

          <div className="gate-add" style={{ cursor: 'default', opacity: 0.75 }}>
            <Plus size={13} /> 创建 / 删除 Profile：进入后到「管理后台 → Profile」
          </div>


          {candidate && candidate.pin && (
            <div className="pin-field">
              <input
                type="password"
                inputMode="numeric"
                placeholder="输入 4 位 PIN"
                value={pin}
                maxLength={4}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && unlock()}
              />
              <button className="btn btn-primary" onClick={unlock} disabled={busy}>
                {busy ? __t('正在解锁…') : __t('进入')}
              </button>
            </div>
          )}
          {candidate && !candidate.pin && (
            <button className="btn btn-primary btn-block" style={{ marginTop: 14 }} onClick={unlock} disabled={busy}>
              {busy ? __t('正在进入…') : __t('进入 Profile')}
            </button>
          )}
          <div className="gate-hint">
            解锁后 Host 会签发绑定该 Profile 的签名 Token，API 与 SSE 都会携带它。忘记 PIN 可由管理员在「管理后台 → 重置 PIN」处理。
          </div>
          </>)}

          <div className="gate-divider">本机状态</div>
          <div className="col gap-2">
            <div className="row-between tiny">
              <span className="row gap-2">
                <StatusDot tone="ok" /> 宿主进程
              </span>
              <span className="mono" style={{ color: 'var(--ink-3)' }}>
                {hostInfo?.host && hostInfo?.port ? `${hostInfo.host}:${hostInfo.port}` : '未连接'}
              </span>
            </div>
            <div className="row-between tiny">
              <span className="row gap-2">
                <StatusDot tone="ok" /> 业务库 / 溯源库
              </span>
              <span className="mono" style={{ color: 'var(--ink-3)' }}>
                {__tf('{n} 个 Profile · 独立库', { n: available.length })}
              </span>
            </div>
            <div className="row-between tiny">
              <span className="row gap-2">
                <StatusDot tone={hostInfo?.embedding ? 'ok' : 'warn'} /> 本地向量模型
              </span>
              <span className="mono" style={{ color: 'var(--ink-3)', maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {hostInfo?.embedding ?? '未连接'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------------- small download row (settings) ---------------- */

export function DownloadRowActions({ status }: { status: string }) {
  return (
    <div className="row gap-1">
      {status === 'downloading' ? (
        <>
          <button className="icon-btn" aria-label="暂停" style={{ width: 26, height: 26 }}>
            <Pause size={12} />
          </button>
          <button className="icon-btn" aria-label="继续" style={{ width: 26, height: 26 }}>
            <Play size={12} />
          </button>
        </>
      ) : (
        <button className="icon-btn" aria-label="下载" style={{ width: 26, height: 26 }}>
          <Download size={12} />
        </button>
      )}
    </div>
  )
}
