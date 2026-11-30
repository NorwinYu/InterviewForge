/**
 * 通用与界面 tab: usage and cost, the monthly budget, the theme/language controls and the
 * Profile token device list. Extracted from Settings.tsx, which had 58 useState hooks.
 */
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { Button, Callout, Chip, Field, Kbd, Progress, Segmented, Select, Toggle, useToast } from '../../components/ui'
import { __t, __tf, useLang } from '../../i18n'
import { navigate, useApp } from '../../state'

const fmtBytes = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)

const TOKEN_PAGE = 8

export default function GeneralTab() {
  const toast = useToast()
  const { theme, setTheme } = useApp()
  const { lang, setLang } = useLang()
  const [usage, setUsage] = useState<any>(null)
  const [budget, setBudget] = useState<any>(null)
  const [budgetInput, setBudgetInput] = useState('')
  const [auth, setAuth] = useState<any>(null)
  const [authTokens, setAuthTokens] = useState<any[]>([])
  const [tokenPage, setTokenPage] = useState(0)
  const [tokenTotal, setTokenTotal] = useState(0)
  const [authBusy, setAuthBusy] = useState(false)
  const [storage, setStorage] = useState<any>(null)
  const [me, setMe] = useState<any>(null)
  // Interface preferences for how an interview starts. They are local to this page (there is
  // no server setting for them yet), so they live with the tab rather than the page.
  const [defaultMode, setDefaultMode] = useState('simulation')
  const [debugDefault, setDebugDefault] = useState(false)

  const apiUsage = () => api.usage().then(setUsage).catch(() => {})

  // Device tokens can number in the hundreds; the list is paged server-side instead of
  // shipping every row and rendering one long scroll.
  const loadTokens = (page: number): Promise<void> =>
    api
      .tokens(TOKEN_PAGE, page * TOKEN_PAGE)
      .then((t: any) => {
        const rows = t.tokens ?? []
        setTokenTotal(Number(t.total ?? rows.length))
        if (!rows.length && page > 0) return loadTokens(page - 1)
        setAuthTokens(rows)
        setTokenPage(page)
      })
      .catch(() => setAuthTokens([]))

  useEffect(() => {
    api.storage().then(setStorage).catch(() => setStorage(null))
    api.budget().then((b: any) => { setBudget(b); setBudgetInput(b.usd == null ? '' : String(b.usd)) }).catch(() => {})
    void apiUsage()
    api
      .me()
      .then((info: any) => {
        setAuth(info)
        setMe(info)
        if (info.authenticated) void loadTokens(0)
      })
      .catch(() => setAuth({ authenticated: false }))
  }, [])

  const rotateToken = async () => {
    setAuthBusy(true)
    try {
      const out = await api.rotateToken()
      setAuth((a: any) => ({ ...a, authenticated: true, expiresAt: out.expiresAt, tokenVersion: out.tokenVersion }))
      void loadTokens(0)
      toast({ title: 'Profile Token 已轮换', desc: '旧 Token 已立即失效；API 与 SSE 会使用新 Token。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '轮换失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setAuthBusy(false)
    }
  }

  const revokeDevice = async (jti: string, current: boolean) => {
    try {
      await api.revokeDevice(jti)
      if (current) {
        try {
          window.localStorage.removeItem('ifg-profile-token')
        } catch {
          /* ignore */
        }
        setAuth({ authenticated: false })
        setAuthTokens([])
        toast({ title: '当前设备已吊销', desc: '需要重新解锁 Profile。' })
      } else {
        void loadTokens(tokenPage)
        toast({ title: '设备已吊销', desc: '该 Token 已立即失效。', tone: 'ok' })
      }
    } catch (err: any) {
      toast({ title: '吊销失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const revokeToken = async () => {
    setAuthBusy(true)
    try {
      await api.revokeToken()
      setAuth({ authenticated: false })
      setAuthTokens([])
      toast({ title: 'Token 已全部吊销', desc: '需要重新解锁 Profile 才能继续访问受保护数据。' })
    } catch (err: any) {
      toast({ title: '吊销失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setAuthBusy(false)
    }
  }

  return (
        <div className="set-grid">
          <div className="set-main">
            <div className="set-card">
              <div className="set-head">
                <h3>用量与成本</h3>
                <p>最近 30 天的模型调用、token 与成本，按 Agent 与日期聚合。</p>
              </div>
              <div className="set-body">
                <div className="row gap-4" style={{ marginBottom: 10 }}>
                  <div>
                    <div className="tiny">调用</div>
                    <div className="stat-value" style={{ fontSize: 22 }}>{usage?.summary?.calls ?? 0}</div>
                  </div>
                  <div>
                    <div className="tiny">Tokens</div>
                    <div className="stat-value" style={{ fontSize: 22 }}>{(usage?.summary?.tokens ?? 0).toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="tiny">成本</div>
                    <div className="stat-value" style={{ fontSize: 22 }}>${(usage?.summary?.cost ?? 0).toFixed(3)}</div>
                  </div>
                  <div>
                    <div className="tiny">缓存命中</div>
                    <div className="stat-value" style={{ fontSize: 22 }}>
                      {usage?.cache?.hitRate != null ? `${Math.round(usage.cache.hitRate * 100)}%` : '—'}
                    </div>
                    <div className="tiny">
                      hit {Number(usage?.cache?.hit ?? 0).toLocaleString()} · miss {Number(usage?.cache?.miss ?? 0).toLocaleString()}
                    </div>
                  </div>
                  <div className="grow">
                    <div className="tiny">
                      预算 {usage?.budget?.usedPct ?? usage?.budgetUsedPct ?? 0}% · $
                      {Number(usage?.budget?.spent ?? 0).toFixed(2)} / ${usage?.budgetUsd ?? 5}
                      {usage?.budget?.exceeded && <Chip tone="bad" style={{ marginLeft: 6 }}>已用尽</Chip>}
                    </div>
                    <Progress value={usage?.budget?.usedPct ?? usage?.budgetUsedPct ?? 0} />
                    {usage?.budget?.exceeded && (
                      <div className="tiny" style={{ color: 'var(--bad)', marginTop: 4 }}>
                        已达预算上限，新的面试与评分会被阻止；可在下方「预算上限」调整。
                      </div>
                    )}
                  </div>
                </div>
                {(usage?.byAgent ?? []).map((a: any) => (
                  <div className="metric-row" key={a.agent}>
                    <span className="k">{a.agent}</span>
                    <span className="v">{a.calls} 次 · {Number(a.tokens).toLocaleString()} tok · ${Number(a.cost ?? 0).toFixed(3)}</span>
                  </div>
                ))}
                <Field label="本 Profile 预算（USD，留空沿用系统默认）" hint={budget ? __tf('系统默认 {a} · 当前生效 {b}', { a: budget.systemDefault, b: budget.effective }) : ''}>
                  <div className="row gap-2">
                    <input className="input mono" value={budgetInput} onChange={(e) => setBudgetInput(e.target.value)} placeholder={String(budget?.systemDefault ?? 5)} />
                    <Button size="sm" variant="outline" onClick={async () => {
                      try {
                        const usd = budgetInput.trim() ? Number(budgetInput) : null
                        if (usd !== null && (!Number.isFinite(usd) || usd <= 0)) throw new Error('预算必须为正数')
                        await api.saveBudget(usd)
                        const b = await api.budget()
                        setBudget(b)
                        await apiUsage()
                        toast({ title: '预算已更新', desc: `$${b.effective}`, tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '更新失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}>保存预算</Button>
                  </div>
                </Field>
                <div className="row" style={{ marginTop: 8 }}>
                  <Button size="sm" variant="ghost" onClick={apiUsage}>刷新用量</Button>
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>界面主题</h3>
                <p>深色适合长时间面试与阅读；浅色更适合打印与截屏。</p>
              </div>
              <div className="set-body" style={{ padding: '16px 18px' }}>
                <div className="theme-preview-grid">
                  <button
                    className={`theme-preview ${theme === 'dark' ? 'active' : ''}`}
                    onClick={() => setTheme('dark')}
                    style={{ background: '#0e1013' }}
                  >
                    <div className="swatches">
                      <i style={{ background: '#0a0b0d' }} />
                      <i style={{ background: '#171a1e' }} />
                      <i style={{ background: '#d3a066' }} />
                      <i style={{ background: '#ece9e2' }} />
                    </div>
                    <div className="name" style={{ color: '#ece9e2' }}>
                      深色 · 石墨
                    </div>
                    <div className="desc" style={{ color: '#73767c' }}>
                      默认 · 低亮度环境
                    </div>
                  </button>
                  <button
                    className={`theme-preview ${theme === 'light' ? 'active' : ''}`}
                    onClick={() => setTheme('light')}
                    style={{ background: '#f7f4ec' }}
                  >
                    <div className="swatches">
                      <i style={{ background: '#f1eee5' }} />
                      <i style={{ background: '#fbf9f3' }} />
                      <i style={{ background: '#94642c' }} />
                      <i style={{ background: '#191a1c' }} />
                    </div>
                    <div className="name" style={{ color: '#191a1c' }}>
                      浅色 · 宣纸
                    </div>
                    <div className="desc" style={{ color: '#85878b' }}>
                      高亮度环境 · 便于导出
                    </div>
                  </button>
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>界面语言</h3>
                <p>界面支持中文与英文；面试内容语言在新建面试时单独选择。</p>
              </div>
              <div className="set-body">
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">语言</div>
                    <div className="ret-desc">切换后立即生效，不会丢失当前页面的选择。</div>
                  </div>
                  <Segmented
                    full
                    value={lang}
                    onChange={(v) => setLang(v)}
                    options={[
                      { value: 'zh', label: '中文' },
                      { value: 'en', label: 'English' },
                    ]}
                  />
                </div>
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">面试语言</div>
                    <div className="ret-desc">第一阶段支持中文，英文接口已预留。</div>
                  </div>
                  <Select
                    value="zh"
                    onChange={() => {}}
                    options={[
                      { value: 'zh', label: '中文（zh-CN）' },
                      { value: 'en', label: 'English（预留）', meta: 'phase 2' },
                    ]}
                  />
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>默认行为</h3>
                <p>这些默认值可以在每次新建面试时覆盖。</p>
              </div>
              <div className="set-body">
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">默认模式</div>
                    <div className="ret-desc">模拟模式不给即时反馈，更接近真实面试。</div>
                  </div>
                  <Segmented
                    full
                    value={defaultMode}
                    onChange={setDefaultMode}
                    options={[
                      { value: 'simulation', label: '模拟模式' },
                      { value: 'practice', label: '练习模式' },
                    ]}
                  />
                </div>
                <div className="switch-row">
                  <div className="grow">
                    <div className="switch-title">默认开启调试模式</div>
                    <div className="switch-desc">实时显示工具调用、检索命中与成本。普通模式完全不显示过程信息。</div>
                  </div>
                  <Toggle on={debugDefault} onChange={setDebugDefault} label="默认调试模式" />
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>Profile Token 与安全</h3>
                <p>Token 绑定当前 Profile，轮换或吊销会立即使旧 Token 失效。</p>
              </div>
              <div className="set-body">
                {auth?.authenticated ? (
                  <>
                    <div className="ret-row" style={{ gridTemplateColumns: '1fr auto' }}>
                      <div>
                        <div className="ret-name">当前 Profile</div>
                        <div className="ret-desc">{auth.profileId} · Token 版本 v{auth.tokenVersion ?? 0}</div>
                      </div>
                      <Chip tone="ok" dot>已认证</Chip>
                    </div>
                    <div className="ret-row" style={{ gridTemplateColumns: '1fr auto' }}>
                      <div>
                        <div className="ret-name">有效期</div>
                        <div className="ret-desc">{auth.expiresAt ? new Date(auth.expiresAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</div>
                      </div>
                      <Chip>{auth.required ? '严格模式' : '本地模式'}</Chip>
                    </div>
                    <div className="row gap-2" style={{ marginTop: 12 }}>
                      <Button size="sm" variant="outline" disabled={authBusy} onClick={rotateToken}>轮换 Token</Button>
                      <Button size="sm" variant="danger" disabled={authBusy} onClick={revokeToken}>吊销全部 Token</Button>
                    </div>
                    <div className="panel-head" style={{ marginTop: 18 }}>
                      <h3 style={{ fontSize: 11 }}>设备与会话</h3>
                      <Chip style={{ marginLeft: 'auto' }}>{tokenTotal}</Chip>
                    </div>
                    {authTokens.map((t) => (
                      <div className="row gap-2" key={t.jti} style={{ padding: '8px 0', borderBottom: '1px dashed var(--line)' }}>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 10.5, fontWeight: 550 }}>
                            <cite>{__tf('{kind} · {ua}', { kind: __t(t.current ? '当前设备' : '其他设备'), ua: String(t.user_agent ?? 'unknown').slice(0, 42) })}</cite>
                          </div>
                          <div className="tiny">
                            {t.ip ?? '—'} · 签发 {new Date(t.issued_at).toLocaleString('zh-CN', { hour12: false })}
                            {t.revoked_at ? ' · 已吊销' : ''}
                          </div>
                        </div>
                        {t.active ? (
                          <Button size="sm" variant="ghost" onClick={() => revokeDevice(t.jti, t.current)}>吊销</Button>
                        ) : (
                          <Chip tone="warn">{t.revoked_at ? '已吊销' : '已过期'}</Chip>
                        )}
                      </div>
                    ))}
                    {tokenTotal > TOKEN_PAGE && (
                      <div className="row gap-2" style={{ justifyContent: 'flex-end', paddingTop: 10 }}>
                        <Button size="sm" variant="ghost" disabled={tokenPage === 0} onClick={() => void loadTokens(tokenPage - 1)}>
                          {__t('上一页')}
                        </Button>
                        <span className="tiny">
                          {__tf('第 {p} / {n} 页 · 共 {t} 条', {
                            p: tokenPage + 1,
                            n: Math.max(1, Math.ceil(tokenTotal / TOKEN_PAGE)),
                            t: tokenTotal,
                          })}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={(tokenPage + 1) * TOKEN_PAGE >= tokenTotal}
                          onClick={() => void loadTokens(tokenPage + 1)}
                        >
                          {__t('下一页')}
                        </Button>
                      </div>
                    )}
                    {authTokens.length === 0 && <div className="tiny" style={{ paddingTop: 8 }}>暂无已登记的设备 Token。</div>}
                  </>
                ) : (
                  <>
                    <Callout tone="warn">当前浏览器没有有效的 Profile Token。若宿主开启了严格模式，需要重新解锁 Profile。</Callout>
                    <Button size="sm" variant="primary" style={{ marginTop: 12 }} onClick={() => navigate('profiles')}>前往解锁</Button>
                  </>
                )}
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>快捷键</h3>
              </div>
              <div className="set-body">
                {[
                  { k: ['⌘', 'K'], label: '打开命令面板' },
                  { k: ['⌘', '↵'], label: '提交作答' },
                  { k: ['⌘', 'N'], label: '新建面试' },
                ].map((x) => (
                  <div className="ret-row" key={x.label} style={{ gridTemplateColumns: '1fr auto' }}>
                    <span className="ret-name">{__t(x.label)}</span>
                    <span className="row gap-1">
                      {x.k.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <aside className="set-side">
            <div className="card card-pad">
              <div className="panel-head">
                <h3>本机</h3>
                <Chip tone="ok" dot>
                  运行中
                </Chip>
              </div>
              <div className="metric-row">
                <span className="k">Agent Host</span>
                <span className="v mono">{storage?.host?.url ?? '—'}</span>
              </div>
              <div className="metric-row">
                <span className="k">界面地址</span>
                <span className="v mono">{typeof window !== 'undefined' ? window.location.host : '—'}</span>
              </div>
              <div className="metric-row">
                <span className="k">Profile</span>
                <span className="v">
                  {me?.profile?.name ?? '—'} · {me?.profile?.role === 'admin' ? __t('管理员') : __t('成员')}
                </span>
              </div>
              <div className="metric-row">
                <span className="k">版本</span>
                <span className="v">InterviewForge {storage?.version ?? '—'} · Node {storage?.node ?? '—'}</span>
              </div>
              <div className="metric-row">
                <span className="k">数据目录</span>
                <span className="v" style={{ fontSize: 9, wordBreak: 'break-all' }}>
                  {storage?.dataDir ?? '—'}
                </span>
              </div>
              <Callout tone="info" style={{ marginTop: 12 }}>
                只监听 127.0.0.1，校验 Host 与 Origin，启动令牌随机会话。
              </Callout>
            </div>
            <div className="card card-pad">
              <div className="panel-head">
                <h3>存储</h3>
                <span className="tag-square">DISK</span>
              </div>
              {[
                { label: __t('业务库 app.db'), bytes: storage ? storage.profiles.reduce((a: number, p: any) => a + p.app, 0) : 0, tone: '' },
                { label: __t('溯源库 lineage.db'), bytes: storage ? storage.profiles.reduce((a: number, p: any) => a + p.lineage, 0) : 0, tone: 'info' },
                { label: __t('本地模型'), bytes: storage?.models ?? 0, tone: 'ok' },
                { label: __t('共享库与系统库'), bytes: (storage?.shared ?? 0) + (storage?.system ?? 0), tone: 'info' },
                { label: __t('导出文件'), bytes: storage?.exports ?? 0, tone: '' },
              ].map((row, _i, arr) => {
                const total = Math.max(1, arr.reduce((a, b) => a + b.bytes, 0))
                return { ...row, size: fmtBytes(row.bytes), pct: Math.round((row.bytes / total) * 100) }
              }).map((row) => (
                <div className="storage-row" key={row.label}>
                  <div className="storage-head">
                    <span className="k">{row.label}</span>
                    <span className="v">{row.size}</span>
                  </div>
                  <div className="progress sm">
                    <div className={`progress-bar ${row.tone}`} style={{ width: `${Math.max(2, row.pct)}%` }} />
                  </div>
                </div>
              ))}
              <div className="tiny" style={{ marginTop: 8 }}>
                数据目录合计 {storage ? fmtBytes(storage.total) : '—'}
              </div>
            </div>
          </aside>
        </div>
  )
}
