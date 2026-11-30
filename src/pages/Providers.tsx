import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  Cloud,
  Globe2,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  Zap } from 'lucide-react'
import { __t, __tf } from '../i18n'
import { Button, Callout, Chip, Field, Modal, Select, useToast } from '../components/ui'
import { useConfirm } from '../components/confirm'
import { api } from '../api/client'
import type { CapabilityRoute, Provider } from '../data/types'

/** The route table is the same set of capabilities the host registers; labels come from here. */
const ROUTE_SEED: CapabilityRoute[] = [
  { key: 'chat.cheap', label: '便宜档对话', hint: '出题、打标签等高频小请求', engine: 'mock-fast', locality: '本地 · 免费', tone: 'ok' },
  { key: 'chat.fast', label: '快速档对话', hint: '追问、评分、复盘', engine: 'mock-fast', locality: '本地 · 免费', tone: 'ok' },
  { key: 'chat.strong', label: '强推理对话', hint: '规划、报告与复杂推理', engine: 'mock-fast', locality: '本地 · 免费', tone: 'ok' },
  { key: 'embedding', label: '向量化', hint: '知识库检索的语义部分', engine: 'hashed-256', locality: '本地 · 免费', tone: 'ok' },
  { key: 'rerank', label: '重排', hint: '检索结果重新排序', engine: 'lexical-overlap', locality: '本地 · 免费', tone: 'ok' },
  { key: 'asr', label: '语音识别', hint: '录音转写', engine: 'deepseek-asr', locality: '云端 · 计费', tone: 'warn' },
  { key: 'tts', label: '语音合成', hint: '朗读面试官的问题', engine: 'off', locality: '未配置', tone: 'neutral' },
  { key: 'ocr', label: '图片文字识别', hint: '扫描件与截图', engine: 'off', locality: '未配置', tone: 'neutral' },
  { key: 'search', label: '联网搜索', hint: '外部资料检索', engine: 'mock-search', locality: '本地 · 免费', tone: 'ok' },
  { key: 'fetch', label: '网页抓取', hint: '抓取给定 URL 的正文', engine: 'mock-fetch', locality: '本地 · 免费', tone: 'ok' },
]

const engineOptions = [
  { value: 'deepseek-flash', label: 'deepseek-flash', hint: 'DeepSeek · 低延迟' },
  { value: 'deepseek-v4-pro', label: 'deepseek-v4-pro', hint: 'DeepSeek · 强推理' },
  { value: 'qwen3-32b', label: 'qwen3-32b · 内部网关', hint: '私有 · 内网' },
  { value: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5', hint: 'Anthropic · 降级中' },
  { value: 'bge-m3', label: 'bge-m3 · 本地', hint: '本地 · 免费' },
  { value: 'sensevoice', label: 'SenseVoice · 本地', hint: '本地 · 免费' },
  { value: 'deepseek-asr', label: 'DeepSeek ASR', hint: '云端 · 按音频计费' },
  { value: 'off', label: '关闭', hint: '本能力不使用' },
]

export default function Providers() {
  const toast = useToast()
  const confirm = useConfirm()
  const [list, setList] = useState<Provider[]>([])
  const [routes, setRoutes] = useState<CapabilityRoute[]>(ROUTE_SEED)
  /** Model ids the host actually returns; the Select must be able to display them. */
  const [liveModels, setLiveModels] = useState<string[]>([])
  const [egress, setEgress] = useState<any[]>([])
  const fmtBytes = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)
  const [addOpen, setAddOpen] = useState(false)
  const [probing, setProbing] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState('openai')
  const [baseUrl, setBaseUrl] = useState('')
  const [key, setKey] = useState('')
  const [testing, setTesting] = useState(false)
  const [keyProvider, setKeyProvider] = useState<Provider | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  const [keyHistory, setKeyHistory] = useState<any[]>([])

  const load = async () => {
    api.egress().then((d) => setEgress(d.egress ?? [])).catch(() => setEgress([]))
    try {
      const out = await api.providers()
      const mapped: Provider[] = (out.providers ?? []).map((p: any) => ({
        id: p.id,
        name: p.name,
        monogram: String(p.name).slice(0, 2).toUpperCase(),
        protocol: p.protocol === 'openai' ? 'OpenAI Chat Completions' : p.protocol === 'anthropic' ? 'Anthropic Messages' : p.protocol === 'mock' ? 'Mock' : p.protocol,
        baseUrl: p.baseUrl ?? '',
        keyMasked: p.hasKey ? 'sk-••••••••' : '尚未填写 Key',
      defaultModel: p.default_model ?? '',
        status: p.enabled ? (p.hasKey || p.protocol === 'mock' ? 'ok' : 'degraded') : 'offline',
        latency: 0,
        capabilities: (p.capabilities ?? []).map((x: string) => x === 'chat' ? '对话' : x === 'embedding' ? '向量' : x === 'asr' ? '语音' : x),
        scope: p.scope === 'local' ? '本地' : p.scope === 'shared' ? '共享' : '私有',
        note: p.protocol === 'mock' ? '离线确定性模型' : undefined,
      }))
      if (mapped.length) setList(mapped)
      const serverRoutes: any = out.routes ?? {}
      setLiveModels([...new Set(Object.values(serverRoutes).map((r: any) => String(r?.model ?? '')).filter(Boolean))])
      setRoutes((prev) => prev.map((r) => {
        const s = serverRoutes[r.key]
        return s ? { ...r, engine: s.model, locality: s.locality === 'local' ? '本地 · 免费' : '云端 · 计费', tone: s.locality === 'local' ? 'ok' : 'warn' } : r
      }))
    } catch {
      /* fallback to demo */
    }
  }

  useEffect(() => {
    load()
  }, [])

  const providerForEngine = (engine: string): { providerId: string; dbEngine: string; locality: string } => {
    if (engine.startsWith('deepseek')) return { providerId: 'deepseek', dbEngine: 'deepseek', locality: 'cloud' }
    if (engine.startsWith('claude') || engine.startsWith('anthropic')) return { providerId: 'anthropic', dbEngine: 'anthropic', locality: 'cloud' }
    if (engine.startsWith('bge') || engine.startsWith('sensevoice') || engine === 'off') return { providerId: 'mock', dbEngine: 'mock', locality: 'local' }
    return { providerId: 'mock', dbEngine: 'mock', locality: 'local' }
  }

  /** A provider with a key that no chat route points at: the key is configured but unused. */
  const keyedButMocked = useMemo(() => {
    const chatRoutes = routes.filter((r) => r.key.startsWith('chat.'))
    if (!chatRoutes.length) return null
    const onMock = chatRoutes.filter((r) => /mock/i.test(r.engine))
    if (onMock.length !== chatRoutes.length) return null
    const keyed = list.find((p) => (p.id === 'deepseek' || p.id === 'anthropic') && p.status === 'ok')
    return keyed ? keyed : null
  }, [routes, list])

  const switchToProvider = async (providerId: string) => {
    const isDeep = providerId === 'deepseek'
    const plan: [string, string, string, string][] = [
      ['chat.cheap', providerId, isDeep ? 'deepseek-chat' : 'claude-sonnet-4-5', 'cloud'],
      ['chat.fast', providerId, isDeep ? 'deepseek-chat' : 'claude-sonnet-4-5', 'cloud'],
      ['chat.strong', providerId, isDeep ? 'deepseek-reasoner' : 'claude-sonnet-4-5', 'cloud'],
    ]
    try {
      for (const [key, id, model, locality] of plan) {
        await api.setCapabilityRoute(key, id, isDeep ? 'deepseek' : 'anthropic', model, locality)
      }
      await load()
      toast({ title: '已切换对话路由', desc: `${isDeep ? 'DeepSeek' : 'Anthropic'} 现在负责便宜/快速/强推理三档。`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '切换失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const cloudCount = useMemo(
    () => routes.filter((r) => r.locality === '云端 · 计费' && r.engine !== 'off').length,
    [routes],
  )

  const updateRoute = async (key: string, engine: string) => {
    // An unknown engine used to be silently stored as providerId 'mock'; refuse it instead.
    if (!/^(deepseek|claude|anthropic|bge|sensevoice)/.test(engine) && engine !== 'off') {
      toast({ title: '不支持的引擎', desc: '该引擎没有对应的供应商，未保存。' })
      return
    }
    const prev = routes
    setRoutes((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r
        const local = ['bge-m3', 'sensevoice'].some((x) => engine.startsWith(x))
        return {
          ...r,
          engine,
          locality:
            engine === 'off' ? '未配置' : local ? '本地 · 免费' : r.key === 'tts' ? '预留' : '云端 · 计费',
          tone: engine === 'off' ? 'neutral' : local ? 'ok' : r.key === 'tts' ? 'neutral' : 'warn',
        }
      }),
    )
    try {
      const target = providerForEngine(engine)
      await api.setCapabilityRoute(key, target.providerId, target.dbEngine, engine, target.locality)
    } catch (err: any) {
      setRoutes(prev)
      toast({ title: '路由保存失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const probe = async (id: string) => {
    setProbing(id)
    try {
      const out = await api.probeProvider(id)
      setList((prev) => prev.map((p) => (p.id === id ? { ...p, status: out.ok ? 'ok' : 'degraded', latency: out.latencyMs ?? 0, note: out.ok ? `自检通过 · ${out.sample ?? ''}` : out.error } : p)))
      toast({ title: out.ok ? '自检通过' : '自检失败', desc: out.ok ? `延迟 ${out.latencyMs ?? 0}ms` : String(out.error).slice(0, 160), tone: out.ok ? 'ok' : undefined })
    } catch (err: any) {
      toast({ title: '自检失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setProbing(null)
    }
  }

  const runAllChecks = async () => {
    const targets = list.filter((p) => p.protocol !== 'Mock' && p.status !== 'offline')
    if (!targets.length) {
      toast({ title: '没有可自检的服务', desc: '先添加一个供应商并填写 Key。' })
      return
    }
    setTesting(true)
    try {
      const results = await Promise.all(targets.map(async (p) => {
        try { return { id: p.id, out: await api.probeProvider(p.id), err: null as any } }
        catch (err: any) { return { id: p.id, out: null, err } }
      }))
      setList((prev) => prev.map((p) => {
        const r = results.find((x) => x.id === p.id)
        if (!r) return p
        if (!r.out) return { ...p, status: 'degraded', note: String(r.err?.message ?? r.err).slice(0, 160) }
        return { ...p, status: r.out.ok ? 'ok' : 'degraded', latency: r.out.latencyMs ?? 0, note: r.out.ok ? `自检通过 · ${r.out.sample ?? ''}` : r.out.error }
      }))
      const ok = results.filter((r) => r.out?.ok).length
      toast({ title: '自检完成', desc: `${ok}/${results.length} 通过`, tone: ok === results.length ? 'ok' : undefined })
    } finally {
      setTesting(false)
    }
  }

  const addProvider = async () => {
    if (!name.trim() || !baseUrl.trim()) {
      toast({ title: '还缺字段', desc: '至少填写名称与 Base URL。' })
      return
    }
    try {
      await api.createProvider({ name: name.trim(), protocol, baseUrl: baseUrl.trim(), key: key.trim() || undefined, capabilities: ['chat'], scope: 'private' })
      setAddOpen(false)
      setName('')
      setBaseUrl('')
      setKey('')
      await load()
      toast({ title: '服务已添加', desc: 'Key 已加密保存，界面与接口都不会再显示明文。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '添加失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">供应商网关 · 能力路由</div>
          <h1 className="page-title">服务与密钥</h1>
          <p className="page-sub">
            所有模型与云端能力的唯一出口。协议适配与模型无关；Key 只写不读，运行时才从本机密钥库取出。
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Activity size={14} />} loading={testing} onClick={runAllChecks}>
            全部自检
          </Button>
          <Button variant="primary" icon={<Plus size={14} />} onClick={() => setAddOpen(true)}>
            添加服务
          </Button>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <Callout tone="info" icon={<KeyRound size={14} />}>
          Key 存储于 macOS Keychain；回退实现使用 Profile 口令派生的 AES-256-GCM。接口只写不读，日志与调用负载会自动脱敏。
        </Callout>
      </div>

      <div className="provider-grid">
        {list.map((p) => (
          <div className="provider-card" key={p.id}>
            <div className="prov-top">
              <span className="prov-logo">{p.monogram}</span>
              <div style={{ minWidth: 0 }}>
                <div className="prov-name">{__t(p.name)}</div>
                <div className="prov-proto truncate">{p.protocol}</div>
              </div>
              <span className="prov-status">
                <span className={`status-dot ${p.status === 'ok' ? 'ok' : p.status === 'degraded' ? 'warn' : 'bad'}`} />
                {__t(p.status === 'ok' ? '可用' : p.status === 'degraded' ? '降级' : '离线')}
              </span>
            </div>

            <div className="prov-key">
              <Lock size={11} />
              {__t(p.keyMasked)}
              <button className="edit" onClick={async () => { setKeyDraft(''); setKeyProvider(p); try { const out = await api.providerKeyHistory(p.id); setKeyHistory(out.history ?? []) } catch { setKeyHistory([]) } }}>
                更新
              </button>
            </div>

            <div className="prov-caps">
              {p.capabilities.map((c) => (
                <Chip key={c}>{c}</Chip>
              ))}
              <Chip tone={p.scope === '共享' ? 'brass' : p.scope === '本地' ? 'ok' : 'neutral'}>{__t(p.scope)}</Chip>
              {(p as any).defaultModel && <Chip tone="neutral" >默认 {(p as any).defaultModel}</Chip>}
            </div>

            <div className="prov-foot">
              <span className="mono">{p.latency ? `${p.latency}ms` : '—'}</span>
              <span>·</span>
              <span>{__t(p.note ?? '')}</span>
              <Button
                size="sm"
                variant="ghost"
                style={{ marginLeft: 'auto' }}
                onClick={() => probe(p.id)}
                disabled={probing === p.id}
              >
                {probing === p.id ? <span className="spinner" style={{ width: 11, height: 11 }} /> : <Zap size={12} />}
                {probing === p.id ? '检测中' : '自检'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                style={{ marginLeft: 2 }}
                onClick={async () => {
                  if (!(await confirm({ title: `移除供应商 ${p.name}？`, desc: '该供应商的路由会回落到 mock。', danger: true, confirmLabel: '移除' }))) return
                  try {
                    await api.deleteProvider(p.id)
                    await load()
                    toast({ title: '供应商已移除', tone: 'ok' })
                  } catch (err: any) {
                    toast({ title: '移除失败', desc: String(err?.message ?? err).slice(0, 140) })
                  }
                }}
                disabled={p.id === 'mock'}
                aria-label={`移除供应商 ${p.name}`}
              >
                <Trash2 size={12} />
              </Button>
            </div>
          </div>
        ))}
      </div>

      <div className="section-head">
        <h2>能力路由</h2>
        <div className="row gap-3">
          <span className="tiny">{cloudCount} 个能力走云端 · 按场可覆盖</span>
          <Button size="sm" variant="ghost" icon={<RefreshCw size={12} />} onClick={async () => {
            try {
              const keys = ['chat.cheap','chat.fast','chat.strong','embedding','asr','search','fetch','rerank','ocr'] as const
              for (const key of keys) {
                const model = key === 'chat.strong' ? 'mock-strong' : key === 'chat.fast' ? 'mock-fast' : key === 'chat.cheap' ? 'mock-cheap' : key === 'embedding' ? 'hashed-256' : key === 'asr' ? 'mock-asr' : key === 'search' ? 'mock-search' : key === 'fetch' ? 'mock-fetch' : key === 'rerank' ? 'lexical-overlap' : 'unset'
                await api.setCapabilityRoute(key, 'mock', 'mock', model, 'local')
              }
              await load()
              toast({ title: '已恢复全局默认路由（Mock）', tone: 'ok' })
            } catch (err: any) {
              toast({ title: '恢复失败', desc: String(err?.message ?? err).slice(0, 140) })
            }
          }}>
            恢复默认
          </Button>
        </div>
      </div>

      {keyedButMocked && (
        <div className="callout warn" style={{ marginBottom: 10, alignItems: 'flex-start' }}>
          <Wand2 size={14} />
          <div className="grow">
            <strong>{__tf('{name} 已配置 Key，但对话路由仍然指向 mock', { name: keyedButMocked.name })}</strong>
            <div className="tiny" style={{ marginTop: 2 }}>
              {__t('现在所有出题、评分、复盘都由本地 mock 产出，模型 Key 一次都没用到。切换后才会真正调用模型。')}
            </div>
          </div>
          <Button size="sm" variant="primary" onClick={() => switchToProvider(keyedButMocked.id)}>
            {__tf('切到 {name}', { name: keyedButMocked.name })}
          </Button>
        </div>
      )}

      <div className="route-table">
        <div className="route-row head">
          <span>能力</span>
          <span>默认引擎</span>
          <span style={{ textAlign: 'right' }}>位置 / 费用</span>
          <span style={{ textAlign: 'right' }}>覆盖</span>
        </div>
        {routes.map((r) => (
          <div className="route-row" key={r.key}>
            <div className="route-name">
              {r.key === 'chat.cheap' || r.key === 'chat.strong' ? <Sparkles size={14} /> : r.key === 'asr' ? <Activity size={14} /> : r.key === 'search' || r.key === 'fetch' ? <Globe2 size={14} /> : <Server size={14} />}
              <div>
                {__t(r.label)}
                <span className="model-hint">{__t(r.hint)}</span>
              </div>
            </div>
            <Select
              value={r.engine}
              onChange={(v) => updateRoute(r.key, v)}
              options={[...engineOptions, ...liveModels.filter((m) => !engineOptions.some((o) => o.value === m)).map((m) => ({ value: m, label: m, hint: '当前生效的模型' }))]
                .map((o) => ({ ...o, meta: o.value === r.engine ? '当前' : '' }))}
            />
            <div className="route-loc">
              <Chip tone={r.tone === 'neutral' ? 'neutral' : r.tone}>{r.locality}</Chip>
            </div>
            <div style={{ textAlign: 'right' }}>
              <button
                className="section-link"
                onClick={() => toast({ title: '本场覆盖', desc: '在新建面试的「本场服务」步骤中修改，只影响该场。' })}
              >
                按场覆盖 <ArrowUpRight size={11} />
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-12" style={{ marginTop: 18 }}>
        <div className="card span-7">
          <div className="card-head">
            <div>
              <div className="card-title">外发记录</div>
              <div className="card-sub">只记录目的地与数据类别，不记录内容</div>
            </div>
            <Chip tone="warn">近 24 小时 {egress.filter((e: any) => Date.now() - Date.parse(e.at ?? e.time) < 86400000).length} 次</Chip>
          </div>
          <div className="card-body" style={{ paddingTop: 6 }}>
            {egress.slice(0, 8).map((e: any) => (
              <div className="egress-row" key={e.id ?? `${e.at}-${e.destination}`}>
                <Chip tone={String(e.data_class ?? e.dataClass) === 'chat' ? 'warn' : 'info'}>
                  {String(e.data_class ?? e.dataClass ?? 'data')}
                </Chip>
                <div style={{ minWidth: 0 }}>
                  <div className="egress-dest">{e.destination}</div>
                  <div className="tiny" style={{ marginTop: 1 }}>
                    {e.data_class ?? e.dataClass} · {e.session_id ? `会话 ${e.session_id}` : '系统任务'}
                  </div>
                </div>
                <span className="mono" style={{ fontSize: 9.5, color: 'var(--ink-3)' }}>{fmtBytes(Number(e.bytes ?? 0))}</span>
                <span className="egress-time">{e.at ? new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}</span>
              </div>
            ))}
            {egress.length === 0 && <div className="tiny">还没有外发记录。</div>}
          </div>
          <div style={{ padding: '0 18px 16px' }}>
            <Button size="sm" variant="outline" block onClick={() => toast({ title: '隐私页', desc: '可以按能力查看外发类别、目的地与历史趋势，并导出记录。' })}>
              查看完整外发记录
            </Button>
          </div>
        </div>

        <div className="card span-5">
          <div className="card-head">
            <div>
              <div className="card-title">连通性与能力自检</div>
              <div className="card-sub">协议、鉴权、模型列表与能力探测</div>
            </div>
            <ShieldCheck size={14} style={{ color: 'var(--ok)' }} />
          </div>
          <div className="card-body">
            {list.filter((p) => p.protocol !== 'Mock').map((p) => (
              <div className="metric-row" key={p.id}>
                <span className="k row gap-2">
                  {p.status === 'ok' && p.latency ? <CheckCircle2 size={12} style={{ color: 'var(--ok)' }} /> : <Activity size={12} style={{ color: 'var(--warn)' }} />}
                  {p.name}
                </span>
                <span className="v" style={{ color: p.status === 'ok' ? 'var(--ink-2)' : 'var(--warn)' }}>
                  {p.latency ? `${p.status === 'ok' ? '自检通过' : '自检失败'} · ${p.latency}ms` : p.note || '未自检'}
                </span>
              </div>
            ))}
            {list.filter((p) => p.protocol !== 'Mock').length === 0 && <div className="tiny">还没有配置供应商。</div>}
            <Button
              size="sm"
              variant="primary"
              block
              style={{ marginTop: 12 }}
              loading={testing}
              onClick={runAllChecks}
            >
              运行自检
            </Button>
          </div>
        </div>
      </div>

      <Modal
        open={!!keyProvider}
        onClose={() => setKeyProvider(null)}
        title={`更新 Key · ${keyProvider?.name ?? ''}`}
        subtitle="新 Key 会覆盖旧值；旧值不会被读取或回显。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setKeyProvider(null)}>取消</Button>
            <Button
              variant="primary"
              disabled={!keyDraft.trim()}
              onClick={async () => {
                if (!keyProvider) return
                try {
                  await api.updateProviderKey(keyProvider.id, keyDraft.trim())
                  setKeyProvider(null)
                  setKeyDraft('')
                  await load()
                  const probe = await api.probeProvider(keyProvider.id).catch(() => null)
                  toast({
                    title: 'Key 已更新',
                    desc: probe?.ok ? `已加密保存 · 自检通过 ${probe.latencyMs ?? 0}ms` : '已加密保存；能力自检未通过，请检查 Key 或网络。',
                    tone: probe?.ok ? 'ok' : undefined,
                  })
                } catch (err: any) {
                  toast({ title: 'Key 更新失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <Field label="API Key">
          <input className="input mono" type="password" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder="sk-..." />
        </Field>
        {keyHistory.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="tiny" style={{ marginBottom: 4 }}>历史轮换</div>
            {keyHistory.slice(0, 5).map((h: any) => (
              <div key={h.id} className="metric-row">
                <span className="k">{h.actor}</span>
                <span className="v">{new Date(h.created_at).toLocaleString('zh-CN', { hour12: false })}</span>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="添加服务"
        subtitle="预设只是数据。选择协议后填写 Base URL 与 Key，即可接入任何兼容服务。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={addProvider} icon={<Plus size={14} />}>
              添加并保存 Key
            </Button>
          </>
        }
      >
        <div className="col gap-4">
          <div className="row gap-2">
            {['DeepSeek', 'OpenAI 兼容', 'Anthropic', '本地 Ollama'].map((p) => (
              <button
                key={p}
                className="chip"
                style={{ cursor: 'pointer', height: 26 }}
                onClick={() => {
                  setName(p)
                  setProtocol(p === 'Anthropic' ? 'anthropic' : 'openai')
                  setBaseUrl(
                    p === 'DeepSeek'
                      ? 'https://api.deepseek.com/v1'
                      : p === 'Anthropic'
                          ? 'https://api.anthropic.com'
                          : p === '本地 Ollama'
                            ? 'http://127.0.0.1:11434/v1'
                            : '',
                  )
                }}
              >
                {p}
              </button>
            ))}
          </div>
          <Field label="显示名称">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：内部兼容网关" />
          </Field>
          <Field label="协议">
            <Select
              value={protocol}
              onChange={setProtocol}
              options={[
                { value: 'openai', label: 'OpenAI Chat Completions' },
                { value: 'anthropic', label: 'Anthropic Messages' },
                { value: 'responses', label: 'OpenAI Responses（预留）' },
                { value: 'gemini', label: 'Gemini（预留）' },
              ]}
            />
          </Field>
          <Field label="Base URL">
            <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" />
          </Field>
          <Field label="API Key" hint="只写不读；保存后界面只显示掩码。">
            <input className="input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-…" />
          </Field>
          <Callout tone="warn" icon={<Cloud size={14} />}>
            添加云端服务即表示允许在本场选择它。实际外发仍受「本场服务」与开场配置控制。
          </Callout>
        </div>
      </Modal>
    </div>
  )
}
