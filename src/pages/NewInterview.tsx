import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Code2,
  FolderGit2,
  Globe2,
  Layers,
  Mic,
  Play,
  ShieldCheck,
  Sparkles,
  Users,
  Wrench } from 'lucide-react'
import { navigate } from '../state'
import { __t, __tf, useLang } from '../i18n'
import { api } from '../api/client'
import type { TopicThemeGroup } from '../api/types'
import { Button, Callout, Chip, Field, Segmented, Select, Toggle, useToast } from '../components/ui'
import { interviewTypes } from '../data/mock'
import type { InterviewType } from '../data/types'

type Step = 0 | 1 | 2 | 3

const steps = [
  { label: '方向与配比' },
  { label: '范围与依据' },
  { label: '本场服务' },
  { label: '确认开始' },
]

const durationOptions = [30, 45, 60]

const STYLE_LABEL: Record<'calm' | 'standard' | 'sharp', string> = { calm: '稳健', standard: '标准', sharp: '犀利' }
const STYLE_DESC: Record<'calm' | 'standard' | 'sharp', string> = {
  calm: '语气平和，答出要点即推进。',
  standard: '默认节奏与追问强度。',
  sharp: '持续施压，追问边界与失败路径。',
}

const basisOptions = [
  {
    key: 'kb_strict',
    title: '严格知识库',
    desc: '所有题目与参考答案必须来自选中的集合，找不到就不出。',
    tag: '最可追溯',
  },
  {
    key: 'kb_first',
    title: '知识库优先',
    desc: '优先使用知识库；覆盖不足时用模型知识补题，并标注来源。',
    tag: '推荐',
  },
  {
    key: 'kb_web',
    title: '知识库 + 联网',
    desc: '允许搜索与抓取网页，结果落本地快照，引用可回跳。',
    tag: '需联网',
  },
  {
    key: 'llm_only',
    title: '纯模型知识',
    desc: '不检索资料，题目与评分全部来自模型，结论标注「未经资料验证」。',
    tag: '不推荐',
  },
] as const

type CollectionOption = { id: string; name: string; meta: string; shared: boolean }
const DEFAULT_COLLECTIONS: CollectionOption[] = []

export default function NewInterview() {
  const toast = useToast()
  const { lang } = useLang()
  const [step, setStep] = useState<Step>(0)
  const [collectionsOptions, setCollectionsOptions] = useState<CollectionOption[]>(DEFAULT_COLLECTIONS)
  useEffect(() => {
    api
      .kb()
      .then((d) => {
        const opts: CollectionOption[] = (d.collections ?? []).map((c: any) => ({
          id: c.id,
          name: c.name,
          meta: `${c.documents ?? 0} 个来源 · ${c.shared ? '共享' : '私有'}`,
          shared: Boolean(c.shared),
        }))
        setCollectionsOptions(opts)
        // Preselect what the Profile actually has (a fresh Profile may have none), instead of
        // a hardcoded ['backend','projects'] that counted as "已选 2 / 1".
        setSelCollections((cur) => (cur.length ? cur.filter((id) => opts.some((o) => o.id === id)) : opts.map((o) => o.id)))
      })
      .catch(() => setCollectionsOptions([]))
  }, [])
  const [jd, setJd] = useState('')
  const [jdAnalysis, setJdAnalysis] = useState<any>(null)
  const [jdBusy, setJdBusy] = useState(false)
  const runtimeMode = 'kernel' as const
  const [backendOk, setBackendOk] = useState<boolean | null>(null)
  const [starting, setStarting] = useState(false)
  const [startSecs, setStartSecs] = useState(0)
  const [type, setType] = useState<InterviewType>('mixed')
  const [counts, setCounts] = useState({ fundamentals: 3, project: 1, coding: 1 })
  // 八股专项：从知识库抽出的考点，选中的会作为出题依据
  const [focusKps, setFocusKps] = useState<string[]>([])
  const [topicGroups, setTopicGroups] = useState<TopicThemeGroup[]>([])
  const [topicGroups2, setTopicGroups2] = useState<{ id: string; name: string; theme: string; childCount: number }[]>([])
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const [topicStats, setTopicStats] = useState<{ total: number; merged: number; counts?: { technical: number; project: number } }>({ total: 0, merged: 0 })
  // Project-story headings ("我的角色与决策") are useful but they are not drillable knowledge
  // points; the picker leads with technical ones and folds the rest behind a toggle.
  const [showStoryTopics, setShowStoryTopics] = useState(false)
  const [topicQuery, setTopicQuery] = useState('')
  const [topicLoading, setTopicLoading] = useState(false)
  const [duration, setDuration] = useState(45)
  const [difficulty, setDifficulty] = useState(3)
  const [style, setStyle] = useState<'calm' | 'standard' | 'sharp'>('standard')
  const [mode, setMode] = useState<'模拟模式' | '练习模式'>('模拟模式')
  const [selCollections, setSelCollections] = useState<string[]>([])
  useEffect(() => {
    if (!selCollections.length) {
      setTopicGroups([])
      return
    }
    let alive = true
    setTopicLoading(true)
    api
      .kbTopics(selCollections, showStoryTopics ? 'all' : 'technical')
      .then((d) => {
        if (!alive) return
        setTopicGroups(d.groups ?? [])
        setTopicGroups2(d.groups2 ?? [])
        setTopicStats({ total: Number(d.total ?? 0), merged: Number(d.merged ?? 0), counts: d.counts })
      })
      .catch(() => alive && setTopicGroups([]))
      .finally(() => alive && setTopicLoading(false))
    return () => {
      alive = false
    }
  }, [selCollections, showStoryTopics])

  const [resume, setResume] = useState('')
  const [resumeOptions, setResumeOptions] = useState<{ id: string; name: string; active?: boolean }[]>([])
  const [basis, setBasis] = useState<(typeof basisOptions)[number]['key']>('kb_first')
  const [webTiming, setWebTiming] = useState<'off' | 'prepare' | 'live' | 'auto'>('off')
  const [chatCheap, setChatCheap] = useState('deepseek-flash')
  const [chatStrong, setChatStrong] = useState('deepseek-v4-pro')
  const [reasoningEffort, setReasoningEffort] = useState<'auto' | 'off' | 'low' | 'high' | 'max'>('auto')
  const [modelOptions, setModelOptions] = useState<{ fast: { value: string; label: string; hint: string }[]; strong: { value: string; label: string; hint: string }[] }>({ fast: [], strong: [] })
  const [asr, setAsr] = useState('deepseek-asr')
  const [record, setRecord] = useState(false)
  const [debug, setDebug] = useState(false)
  const [verify, setVerify] = useState(false)
  const [asrCorrection, setAsrCorrection] = useState(true)
  const [judgePanel, setJudgePanel] = useState<1 | 3>(1)

  useEffect(() => {
    api.providers().then((d) => {
      const routes = d.routes ?? {}
      const provs = d.providers ?? []
      const toOpt = (k: string) => {
        const r = routes[k]
        const opts = provs
          .filter((p: any) => p.protocol !== 'mock')
          .map((p: any) => {
            const model = p.id === r?.providerId ? r.model : p.default_model
            return model
              ? { value: `${p.id}:${model}`, label: model, hint: `${p.name}${p.hasKey ? '' : ' · 未配置 Key'}` }
              : null
          })
          .filter(Boolean) as { value: string; label: string; hint: string }[]
        return opts
      }
      setModelOptions({ fast: toOpt('chat.fast'), strong: toOpt('chat.strong') })
      const rFast = routes['chat.fast']
      const rStrong = routes['chat.strong']
      if (rFast?.providerId && rFast?.providerId !== 'mock') setChatCheap(`${rFast.providerId}:${rFast.model}`)
      if (rStrong?.providerId && rStrong?.providerId !== 'mock') setChatStrong(`${rStrong.providerId}:${rStrong.model}`)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    api
      .resumes()
      .then((d) => {
        // Versions of one file share the same name; the version tag is what tells them apart.
        const rows = (d.resumes ?? []).map((r: any) => ({
          id: r.id,
          name: `${r.title ?? r.name ?? r.id}${r.version ? ` · ${r.version}` : ''}`,
          active: Boolean(r.active),
        }))
        setResumeOptions(rows)
        setResume((cur) => cur || rows[0]?.id || '')
      })
      .catch(() => setResumeOptions([]))
  }, [])

  useEffect(() => {
    if (!starting) return
    const id = window.setInterval(() => setStartSecs((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [starting])

  useEffect(() => {
    api
      .health()
      .then(() => setBackendOk(true))
      .catch(() => setBackendOk(false))
  }, [])

  const totalQuestions = counts.fundamentals + counts.project + counts.coding
  const webEnabled = basis === 'kb_web' && webTiming !== 'off'
  const cloudAsr = asr === 'deepseek-asr'
  const title =
    type === 'fundamentals'
      ? '后端八股 · 专项加练'
      : type === 'project'
        ? '项目深挖 · 专项加练'
        : type === 'coding'
          ? 'Coding · 专项加练'
          : '综合面试 · 全真模拟'

  const applyType = (t: InterviewType) => {
    setType(t)
    if (t === 'fundamentals') setCounts({ fundamentals: 7, project: 0, coding: 0 })
    else if (t === 'project') setCounts({ fundamentals: 0, project: 4, coding: 0 })
    else if (t === 'coding') setCounts({ fundamentals: 0, project: 0, coding: 3 })
    else setCounts({ fundamentals: 3, project: 1, coding: 1 })
  }

  const egress = useMemo(() => {
    const items: { label: string; detail: string }[] = [
      { label: '对话内容', detail: '题目上下文、作答与追问会发送至 DeepSeek' },
    ]
    if (cloudAsr) items.push({ label: '音频', detail: '语音片段会发送至 DeepSeek ASR 转写' })
    if (webEnabled) items.push({ label: '搜索词与网页', detail: '关键词会发送至搜索服务，网页正文落本地快照' })
    return items
  }, [cloudAsr, webEnabled])

  const next = () => {
    if (step < 3) setStep((s) => (s + 1) as Step)
    else start()
  }

  const start = async () => {
    if (runtimeMode === 'kernel') {
      setStarting(true)
      setStartSecs(0)
      try {
        const out = await api.start({
          type,
          mode: mode === '模拟模式' ? 'simulation' : 'practice',
          durationMin: duration,
          difficulty,
          style,
          basis: webTiming === 'off' && basis === 'kb_web' ? 'kb_first' : basis === 'kb_web' ? 'kb_web' : basis,
          webTiming,
          locale: 'zh-CN',
          collections: selCollections,
          focusKps,
          resumeId: resume,
          counts,
          services: {
            chatFast: chatCheap.includes(':') ? chatCheap.split(':')[1] : chatCheap,
            chatStrong: chatStrong.includes(':') ? chatStrong.split(':')[1] : chatStrong,
            asr: asr,
            reasoningEffort,
            embedding: 'local',
            record,
            debug,
            verifyCitations: verify,
            judgePanel,
          },
          title,
          jd,
        })
        navigate(`live/${out.sessionId}`)
        return
      } catch (err: any) {
        if (err?.status === 402) {
          toast({ title: '预算已用尽', desc: String(err?.message ?? '').slice(0, 180) })
          setStarting(false)
          navigate('settings')
          return
        }
        toast({ title: 'Agent Host 未连接', desc: String(err?.message ?? err).slice(0, 180) })
        setStarting(false)
        return
      }
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">新建面试</div>
          <h1 className="page-title">配置本场面试</h1>
          <p className="page-sub">流程、时间与预算由确定性代码控制；追问与评分交给智能体。每一步都可以在开始前调整。</p>
          <div className="row gap-2" style={{ marginTop: 10 }}>
            <Chip tone={backendOk ? 'ok' : backendOk === null ? 'neutral' : 'warn'} dot>
              {backendOk ? 'Agent Host 已连接' : backendOk === null ? '正在检测 Agent Host' : 'Agent Host 未连接'}
            </Chip>
            <span className="tiny">面试完全在本地 Agent Host 中真实执行。</span>
          </div>
        </div>
        <div className="page-actions">
          <Button variant="ghost" onClick={() => navigate('dashboard')}>
            取消
          </Button>
        </div>
      </div>

      <div className="wizard-steps">
        {steps.map((s, i) => (
          <div key={s.label} style={{ display: 'contents' }}>
            <button
              className={`wstep ${step === i ? 'active' : ''} ${step > i ? 'done' : ''}`}
              onClick={() => i < step && setStep(i as Step)}
              style={{ cursor: i < step ? 'pointer' : 'default', flex: i === steps.length - 1 ? 'none' : 1 }}
            >
              <span className="wstep-num">{step > i ? <Check size={10} /> : i + 1}</span>
              <span className="wstep-label">{__t(s.label)}</span>
            </button>
            {i < steps.length - 1 && <span className="wstep-line" />}
          </div>
        ))}
      </div>

      <div className="wizard-grid">
        <div className="wizard-card">
          <div className="wizard-head">
            {step === 0 && (
              <>
                <h2>今天练什么？</h2>
                <p>选择面试类型与配比。综合面试最接近真实一面，专项练习则把时间集中在一个短板上。</p>
              </>
            )}
            {step === 1 && (
              <>
                <h2>出题范围与依据</h2>
                <p>系统只会从你选中的资料里出题。没有资料支撑的结论，会被明确标注「模型自身知识」。</p>
              </>
            )}
            {step === 2 && (
              <>
                <h2>本场使用哪些服务</h2>
                <p>能在本地做好的默认本地、免费。云端能力按场选择，并在这里明确告诉你哪些数据会外发。</p>
              </>
            )}
            {step === 3 && (
              <>
                <h2>确认并开始</h2>
                <p>最后检查一次。开始后可以随时暂停，进度会写入检查点，进程被杀也能从最近一步恢复。</p>
              </>
            )}
          </div>

          <div className="wizard-body">
            {step === 0 && (
              <>
                <div className="step-section">
                  <div className="step-section-title">
                    面试类型 <span>选择一种</span>
                  </div>
                  <div className="choice-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0,1fr))' }}>
                    {interviewTypes.map((t) => (
                      <button
                        key={t.key}
                        className={`choice ${type === t.key ? 'selected' : ''}`}
                        onClick={() => applyType(t.key)}
                      >
                        <span className="choice-icon">
                          {t.key === 'mixed' && <Layers size={14} />}
                          {t.key === 'fundamentals' && <BookOpen size={14} />}
                          {t.key === 'project' && <FolderGit2 size={14} />}
                          {t.key === 'coding' && <Code2 size={14} />}
                        </span>
                        <span className="choice-title">{__t(t.title)}</span>
                        <span className="choice-desc">{__t(t.desc)}</span>
                        <span className="choice-check">
                          <Check />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="step-section">
                  <div className="step-section-title">
                    题目配比 <span>{__tf('共 {n} 题 · 约 {m} 分钟', { n: totalQuestions, m: duration })}</span>
                  </div>
                  <div className="mix-row">
                    <span className="mix-label">
                      <BookOpen size={13} /> 八股文
                    </span>
                    <input
                      type="range"
                      className="range"
                      min={0}
                      max={8}
                      value={counts.fundamentals}
                      style={{ '--fill': `${(counts.fundamentals / 8) * 100}%` } as CSSProperties}
                      onChange={(e) => setCounts({ ...counts, fundamentals: Number(e.target.value) })}
                    />
                    <span className="mix-count">
                      {counts.fundamentals} <small>{lang === 'zh' ? '题' : counts.fundamentals === 1 ? 'question' : 'questions'}</small>
                    </span>
                  </div>
                  <div className="mix-row">
                    <span className="mix-label">
                      <FolderGit2 size={13} /> 项目
                    </span>
                    <input
                      type="range"
                      className="range"
                      min={0}
                      max={6}
                      value={counts.project}
                      style={{ '--fill': `${(counts.project / 6) * 100}%` } as CSSProperties}
                      onChange={(e) => setCounts({ ...counts, project: Number(e.target.value) })}
                    />
                    <span className="mix-count">
                      {counts.project} <small>{lang === 'zh' ? '题' : counts.project === 1 ? 'question' : 'questions'}</small>
                    </span>
                  </div>
                  <div className="mix-row">
                    <span className="mix-label">
                      <Code2 size={13} /> Coding
                    </span>
                    <input
                      type="range"
                      className="range"
                      min={0}
                      max={5}
                      value={counts.coding}
                      style={{ '--fill': `${(counts.coding / 5) * 100}%` } as CSSProperties}
                      onChange={(e) => setCounts({ ...counts, coding: Number(e.target.value) })}
                    />
                    <span className="mix-count">
                      {counts.coding} <small>{lang === 'zh' ? '题' : counts.coding === 1 ? 'question' : 'questions'}</small>
                    </span>
                  </div>
                </div>

                <div className="config-grid">
                  <Field label="时长上限">
                    <Segmented
                      full
                      value={String(duration)}
                      onChange={(v) => setDuration(Number(v))}
                      options={durationOptions.map((d) => ({ value: String(d), label: `${d} 分钟` }))}
                    />
                  </Field>
                  <Field label="难度">
                    <div className="col gap-3">
                      <div className="difficulty-dots">
                        {[1, 2, 3, 4, 5].map((d) => (
                          <button
                            key={d}
                            className={`difficulty-dot ${d <= difficulty ? 'on' : ''}`}
                            aria-label={`难度 ${d}`}
                            onClick={() => setDifficulty(d)}
                          />
                        ))}
                      </div>
                      <div className="row-between tiny">
                        <span>基础</span>
                        <span style={{ color: 'var(--ink-2)' }}>{__t(['', '基础', '进阶', '标准', '挑战', '专家'][difficulty])}</span>
                        <span>专家</span>
                      </div>
                    </div>
                  </Field>
                  <Field label="面试官风格">
                    <div className="col gap-3">
                      <div className="row gap-2">
                        {(['calm', 'standard', 'sharp'] as const).map((s) => (
                          <Button key={s} size="sm" variant={style === s ? 'primary' : 'ghost'} onClick={() => setStyle(s)}>
                            {__t(STYLE_LABEL[s])}
                          </Button>
                        ))}
                      </div>
                      <div className="tiny" style={{ color: 'var(--ink-2)' }}>{__t(STYLE_DESC[style])}</div>
                    </div>
                  </Field>
                </div>

                <div className="step-section" style={{ marginTop: 22 }}>
                  <div className="step-section-title">
                    面试模式 <span>之后可在设置中修改默认值</span>
                  </div>
                  <div className="choice-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                    <button
                      className={`choice ${mode === '模拟模式' ? 'selected' : ''}`}
                      onClick={() => setMode('模拟模式')}
                    >
                      <span className="choice-icon">
                        <ShieldCheck size={14} />
                      </span>
                      <span className="choice-title">模拟模式</span>
                      <span className="choice-desc">全程不给反馈，结束后一次性看报告。更接近真实面试。</span>
                      <span className="choice-check">
                        <Check />
                      </span>
                    </button>
                    <button
                      className={`choice ${mode === '练习模式' ? 'selected' : ''}`}
                      onClick={() => setMode('练习模式')}
                    >
                      <span className="choice-icon">
                        <Wrench size={14} />
                      </span>
                      <span className="choice-title">练习模式</span>
                      <span className="choice-desc">允许要提示、随时看依据，回答后可立即看到要点命中。</span>
                      <span className="choice-check">
                        <Check />
                      </span>
                    </button>
                  </div>
                </div>
              </>
            )}

            {step === 1 && (
              <>

                <div className="step-section">
                  <div className="step-section-title">
                    {__t('八股考点')}{' '}
                    <span>
                      {__tf('已选 {n}', { n: focusKps.length })} ·{' '}
                      {__tf('来自知识库 {m} 个考点', { m: topicStats.total })}
                      {topicStats.merged > 0 && ` · ${__tf('已自动合并 {k} 个同类标题', { k: topicStats.merged })}`}
                    </span>
                  </div>
                  <p className="tiny" style={{ margin: '0 0 10px', color: 'var(--ink-3)' }}>
                    {__t('选中后，这一场的八股题会按你选的考点出；不选则按简历与 JD 自动挑。')}
                  </p>
                  <input
                    className="input"
                    placeholder={__t('搜索考点，例如 MVCC、AOF、线程池')}
                    value={topicQuery}
                    onChange={(e) => setTopicQuery(e.target.value)}
                    style={{ marginBottom: 8 }}
                  />
                  <label className="row gap-2 tiny" style={{ marginBottom: 8, color: 'var(--ink-3)', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showStoryTopics} onChange={(e) => setShowStoryTopics(e.target.checked)} />
                    {__tf('包含项目叙事类（{n} 个）', { n: topicStats.counts?.project ?? 0 })}
                  </label>
                  {topicLoading && <div className="tiny">{__t('正在从知识库抽取考点…')}</div>}
                  {!topicLoading && !topicGroups.length && <div className="tiny">{__t('当前集合里没有可用的考点。')}</div>}
                  {topicGroups2.length > 0 && (
                    <div className="tiny" style={{ marginBottom: 6, color: 'var(--ink-3)' }}>
                      {__tf('已按学科分组：{n} 个父级主题（点击展开）', { n: topicGroups2.length })}
                    </div>
                  )}
                  <div className="col gap-3" style={{ maxHeight: 260, overflow: 'auto' }}>
                    {topicGroups2.filter((grp) => !topicQuery.trim() || grp.name.toLowerCase().includes(topicQuery.trim().toLowerCase())).map((grp) => (
                      <div key={grp.id}>
                        <button
                          className="row-between"
                          style={{ width: '100%', background: 'none', border: 0, padding: '2px 0', cursor: 'pointer' }}
                          onClick={() => setOpenGroup(openGroup === grp.id ? null : grp.id)}
                          aria-expanded={openGroup === grp.id}
                        >
                          <span className="tiny" style={{ color: 'var(--ink-1)' }}>
                            {openGroup === grp.id ? '▾' : '▸'} {grp.name}
                          </span>
                          <span className="tiny" style={{ color: 'var(--ink-4)' }}>{grp.childCount}</span>
                        </button>
                        {openGroup === grp.id && (
                          <div className="row" style={{ flexWrap: 'wrap', gap: 6, padding: '2px 0 6px 10px' }}>
                            {topicGroups
                              .flatMap((g) => g.topics)
                              .filter((t) => t.parentId === grp.id)
                              .slice(0, 40)
                              .map((t) => {
                                const label = t.displayName || t.name
                                const on = focusKps.includes(label)
                                return (
                                  <button
                                    key={t.id}
                                    className={`chip ${on ? 'chip-on' : ''}`}
                                    title={(t.sources ?? []).map((x) => x.heading).slice(0, 3).join(' / ')}
                                    onClick={() =>
                                      setFocusKps((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : prev.length >= 8 ? prev : [...prev, label]))
                                    }
                                  >
                                    {label}
                                    <span className="tiny" style={{ marginLeft: 6, opacity: 0.6 }}>{t.chunks}</span>
                                  </button>
                                )
                              })}
                          </div>
                        )}
                      </div>
                    ))}
                    {topicGroups.map((g) => {
                      const q = topicQuery.trim().toLowerCase()
                      const topics = g.topics.filter((t) => !t.parentId && (!q || t.name.toLowerCase().includes(q) || g.theme.toLowerCase().includes(q)))
                      if (!topics.length) return null
                      return (
                        <div key={g.theme}>
                          <div className="tiny" style={{ color: 'var(--ink-3)', marginBottom: 6 }}>
                            {g.theme}
                            {g.total && g.total > topics.slice(0, 24).length ? ` · 共 ${g.total}，显示前 24` : ''}
                          </div>
                          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                            {topics.slice(0, 24).map((t) => {
                              const label = t.displayName || t.name
                              const on = focusKps.includes(label)
                              return (
                                <button
                                  key={t.id}
                                  className={`chip ${on ? 'chip-on' : ''}`}
                                  title={
                                    t.sources.length
                                      ? `${t.sources.map((x) => x.heading).slice(0, 4).join(' / ')}${t.mergedFrom.length > 1 ? `（合并 ${t.mergedFrom.length + 1} 个同类标题）` : ''}`
                                      : t.name
                                  }
                                  onClick={() =>
                                    setFocusKps((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : prev.length >= 8 ? prev : [...prev, label]))
                                  }
                                >
                                  {label}
                                  <span className="tiny" style={{ marginLeft: 6, opacity: 0.6 }}>{t.chunks}</span>
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  {focusKps.length > 0 && (
                    <button className="section-link" style={{ marginTop: 8 }} onClick={() => setFocusKps([])}>
                      {__t('清空考点')}
                    </button>
                  )}
                </div>
                <div className="step-section">
                  <div className="step-section-title">
                    知识库集合 <span>已选 {selCollections.length} / {collectionsOptions.length}</span>
                  </div>
                  <div className="col gap-2">
                    {collectionsOptions.map((c) => {
                      const on = selCollections.includes(c.id)
                      return (
                        <button
                          key={c.id}
                          className="row-between"
                          style={{
                            padding: '11px 14px',
                            border: `1px solid ${on ? 'rgba(211,160,102,.42)' : 'var(--line)'}`,
                            borderRadius: 'var(--r-md)',
                            background: on ? 'var(--brass-dim)' : 'rgba(255,255,255,.015)',
                            textAlign: 'left',
                          }}
                          onClick={() =>
                            setSelCollections((prev) =>
                              prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                            )
                          }
                        >
                          <span className="row gap-3" style={{ minWidth: 0 }}>
                            <span className={`checkbox ${on ? 'on' : ''}`}>{on && <Check />}</span>
                            <span style={{ minWidth: 0 }}>
                              <span style={{ display: 'block', fontSize: 12, fontWeight: 500 }}>{c.name}</span>
                              <span style={{ display: 'block', fontSize: 10, color: 'var(--ink-3)', marginTop: 2 }}>
                                {c.meta}
                              </span>
                            </span>
                          </span>
                          {c.shared && <Chip tone="info"><Users size={10} /> 共享</Chip>}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="config-grid">
                  <Field label="关联简历" hint="项目题会沿简历中的项目追问，并核对事实一致性。">
                    <Select
                      value={resume}
                      onChange={setResume}
                      options={
                        resumeOptions.length
                          ? resumeOptions.map((r) => ({ value: r.id, label: r.name, meta: r.active ? '当前' : '' }))
                          : [{ value: '', label: __t('还没有简历（不关联也能开始）'), meta: '' }]
                      }
                    />
                  </Field>
                  <Field label="面试语言">
                    <Select
                      value="zh"
                      onChange={() => {}}
                      options={[{ value: 'zh', label: '中文（zh-CN）', meta: '第一阶段' }, { value: 'en', label: 'English（en-US）', meta: '预留' }]}
                    />
                  </Field>
                </div>

                <div className="step-section" style={{ marginTop: 22 }}>
                  <div className="step-section-title">
                    出题依据 <span>决定题目从哪里来</span>
                  </div>
                  <div className="choice-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0,1fr))' }}>
                    {basisOptions.map((b) => (
                      <button
                        key={b.key}
                        className={`choice ${basis === b.key ? 'selected' : ''}`}
                        onClick={() => {
                          setBasis(b.key)
                          if (b.key !== 'kb_web') setWebTiming('off')
                        }}
                      >
                        <span className="choice-title">
                          {__t(b.title)}
                          {b.tag === '推荐' && (
                            <Chip tone="brass" style={{ marginLeft: 7 }}>
                              推荐
                            </Chip>
                          )}
                        </span>
                        <span className="choice-desc">{__t(b.desc)}</span>
                        <span className="choice-check">
                          <Check />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="step-section">
                  <div className="step-section-title">
                    联网时机 <span>{basis === 'kb_web' ? '仅在需要时才联网' : '选择「知识库 + 联网」后可配置'}</span>
                  </div>
                  <Segmented
                    full
                    value={webTiming}
                    onChange={(v) => setWebTiming(v)}
                    options={[
                      { value: 'off', label: '关闭' },
                      { value: 'auto', label: '由 Agent 决定' },
                      { value: 'prepare', label: '仅备题' },
                      { value: 'live', label: '实时' },
                    ]}
                  />
                  <div className="field-hint" style={{ marginTop: 8 }}>
                    <Globe2 size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
                    「由 Agent 决定」会像 DSH 一样把搜索工具交给模型，由它判断是否需要查（走 DeepSeek Search API，计入外发记录）；
                    「仅备题」只在出题阶段允许，「实时」面试中也可查。结果会存为本地网页快照。
                  </div>
                </div>

                {basis === 'llm_only' && (
                  <Callout tone="warn">
                    纯模型知识模式下，所有要点都会标注「未经资料验证」，评分置信度会降低。适合没有可用资料时临时练习。
                  </Callout>
                )}
              </>
            )}

            {step === 2 && (
              <>
                <div className="step-section">
                  <div className="step-section-title">
                    运行方式 <span>真实 Agent 内核</span>
                  </div>
                  <div className="choice-grid" style={{ gridTemplateColumns: '1fr' }}>
                    <button className="choice selected" onClick={() => {}}>
                      <span className="choice-icon"><Sparkles size={14} /></span>
                      <span className="choice-title">
                        Agent Kernel
                        <Chip tone={backendOk ? 'ok' : 'warn'} style={{ marginLeft: 6 }}>
                          {backendOk ? '已连接' : backendOk === null ? '检测中' : '未连接'}
                        </Chip>
                      </span>
                      <span className="choice-desc">
                        真实运行 Planner → Question Smith → Interviewer → Judge，事件与溯源写入 SQLite。
                      </span>
                      <span className="choice-check"><Check /></span>
                    </button>
                  </div>
                  {backendOk === false && (
                    <div className="svc-hint">
                      <ShieldCheck size={11} /> 未连接本地 Agent Host。运行 <span className="mono">pnpm server</span> 后重试。
                    </div>
                  )}
                </div>

                <div className="step-section">
                  <div className="step-section-title">
                    模型与能力 <span>本场覆盖全局默认，只影响这一场</span>
                  </div>
                  <div className="svc-list">
                    <div className="svc-row">
                      <span className="svc-name">
                        <Sparkles size={14} /> 对话 · 快档
                      </span>
                      <Select
                        value={chatCheap}
                        onChange={setChatCheap}
                        options={modelOptions.fast.length ? modelOptions.fast : [{ value: 'deepseek-flash', label: 'deepseek-chat', hint: 'DeepSeek · 低延迟，适合追问与摘要' }]}
                      />
                      <div className="svc-badges">
                        <Chip tone="warn">云端 · 计费</Chip>
                      </div>
                    </div>
                    <div className="svc-row">
                      <span className="svc-name">
                        <Sparkles size={14} /> 对话 · 强档
                      </span>
                      <Select
                        value={chatStrong}
                        onChange={setChatStrong}
                        options={modelOptions.strong.length ? modelOptions.strong : [{ value: 'deepseek-v4-pro', label: 'deepseek-reasoner', hint: '出题、评分与教练复盘' }]}
                      />
                      <div className="svc-badges">
                        <Chip tone="warn">云端 · 计费</Chip>
                      </div>
                    </div>
                    <div className="svc-row">
                      <span className="svc-name">
                        <Sparkles size={14} /> 思考强度
                      </span>
                      <Select
                        value={reasoningEffort}
                        onChange={(v) => setReasoningEffort(v as 'auto' | 'off' | 'low' | 'high' | 'max')}
                        options={[
                          { value: 'auto', label: '自动（按档位）', hint: '强档高 · 快档低 · 记忆关闭' },
                          { value: 'high', label: '高', hint: '出题/评分更稳，更慢更贵' },
                          { value: 'low', label: '低', hint: '更快更省，适合追问' },
                          { value: 'max', label: '最大', hint: '最深思考，延迟最高' },
                          { value: 'off', label: '关闭', hint: '不启用思维链' },
                        ]}
                      />
                      <div className="svc-badges">
                        <Chip tone="neutral">仅 DeepSeek / Claude</Chip>
                      </div>
                    </div>
                    <div className="svc-row">
                      <span className="svc-name">
                        <Mic size={14} /> 语音识别
                      </span>
                      <Select
                        value={asr}
                        onChange={setAsr}
                        options={[
                          { value: 'deepseek-asr', label: 'DeepSeek ASR（云端）', hint: '按音频时长计费 · 音频会外发' },
                          { value: 'off', label: '关闭语音输入', hint: '只用键盘作答，音频不会外发' },
                        ]}
                      />
                      <div className="svc-badges">
                        <Chip tone={cloudAsr ? 'warn' : 'ok'}>{cloudAsr ? __t('云端 · 按音频计费') : __t('仅文字作答')}</Chip>
                      </div>
                    </div>
                    <div className="svc-row">
                      <span className="svc-name">
                        <Globe2 size={14} /> 联网搜索
                      </span>
                      <Select
                        value={webTiming === 'off' ? 'off' : 'deepseek-search'}
                        onChange={(v) => {
                          if (v === 'off') setWebTiming('off')
                          else if (basis !== 'kb_web') {
                            setBasis('kb_web')
                            setWebTiming('prepare')
                          } else setWebTiming(webTiming === 'off' ? 'prepare' : webTiming)
                        }}
                        options={[
                          { value: 'off', label: '关闭', hint: '不向搜索引擎发送任何内容' },
                          { value: 'deepseek-search', label: 'DeepSeek Search', hint: '按开场选择时机启用' },
                        ]}
                      />
                      <div className="svc-badges">
                        <Chip tone={webEnabled ? 'warn' : 'neutral'}>{__t(webEnabled ? '云端 · 计费' : '关闭')}</Chip>
                      </div>
                    </div>
                  </div>
                  {cloudAsr && (
                    <div className="svc-hint">
                      <Globe2 size={11} /> 选择云端语音识别后，音频片段会发送到 DeepSeek；录音存档仍只存本机。
                    </div>
                  )}
                </div>

                <div className="step-section">
                  <div className="step-section-title">
                    开关 <span>全部可在开始前修改</span>
                  </div>
                  <div>
                    <div className="switch-row">
                      <div className="grow">
                        <div className="switch-title">保存本场录音</div>
                        <div className="switch-desc">只存本机，保留 30 天。开启后可在回顾时边听边看。</div>
                      </div>
                      <Toggle on={record} onChange={setRecord} label="保存本场录音" />
                    </div>
                    <div className="switch-row">
                      <div className="grow">
                        <div className="switch-title">调试模式</div>
                        <div className="switch-desc">实时查看工具调用、检索命中、上下文与成本。普通模式不显示任何过程信息。</div>
                      </div>
                      <Toggle on={debug} onChange={setDebug} label="调试模式" />
                    </div>
                    <div className="switch-row">
                      <div className="grow">
                        <div className="switch-title">引用校验（蕴含）</div>
                        <div className="switch-desc">
                          逐条判断被引用的资料是否真正支持结论。会增加一次快档模型调用，未勾选可在回顾时补做。
                        </div>
                      </div>
                      <Toggle on={verify} onChange={setVerify} label="引用校验" />
                    </div>
                    <div className="switch-row">
                      <div className="grow">
                        <div className="switch-title">技术术语纠错</div>
                        <div className="switch-desc">转写完成后用知识库术语表修正专有名词，不改变语义。</div>
                      </div>
                      <Toggle on={asrCorrection} onChange={setAsrCorrection} label="术语纠错" />
                    </div>
                    <div className="switch-row">
                      <div className="grow">
                        <div className="switch-title">多评委评分（3 位取中位数）</div>
                        <div className="switch-desc">每道题调用 3 次 Judge 取中位数，更稳但会有 3 倍评分成本与延迟。默认单评委。</div>
                      </div>
                      <Toggle on={judgePanel === 3} onChange={(on) => setJudgePanel(on ? 3 : 1)} label="3 评委" />
                    </div>
                  </div>
                </div>

                <Callout tone="warn">
                  {__t('本场会向 DeepSeek 发送对话内容')}{cloudAsr ? __t('与音频片段') : ''}
                  {webEnabled ? __t('、搜索词与网页地址') : ''}。{__t('知识库、录音与溯源数据始终只留在本机。')}
                </Callout>
              </>
            )}

            {step === 3 && (
              <>
                <div className="step-section">
                  <div className="step-section-title">
                    目标 JD <span>可选 · 用于对齐岗位要求与出题重点</span>
                  </div>
                  <Field label="职位描述">
                    <textarea className="textarea" rows={5} value={jd} onChange={(e) => setJd(e.target.value)} placeholder="粘贴目标岗位 JD，Planner 会在计划与出题时参考。" />
                  </Field>
                  <div className="row gap-2" style={{ marginTop: 6 }}>
                    <span className="tiny grow">{jd.length} 字符</span>
                    <Button
                      size="sm"
                      variant="outline"
                      loading={jdBusy}
                      disabled={jdBusy || jd.trim().length < 10}
                      onClick={async () => {
                        setJdBusy(true)
                        try {
                          const out = await api.analyzeJd(jd, resume)
                          setJdAnalysis(out.analysis)
                        } catch (err: any) {
                          toast({ title: 'JD 分析失败', desc: String(err?.message ?? err).slice(0, 160) })
                        } finally {
                          setJdBusy(false)
                        }
                      }}
                    >
                      分析简历匹配度
                    </Button>
                  </div>
                  {jdAnalysis && (
                    <div style={{ marginTop: 12 }}>
                      <div className="row gap-3" style={{ marginBottom: 8 }}>
                        <Chip tone={jdAnalysis.score >= 60 ? 'ok' : 'warn'}>匹配度 {jdAnalysis.score}%</Chip>
                        <span className="tiny">命中 {jdAnalysis.matched.length} · 缺口 {jdAnalysis.missing.length}</span>
                      </div>
                      <div className="row gap-1 wrap" style={{ marginBottom: 8 }}>
                        {jdAnalysis.matched.map((k: string) => <Chip key={k} tone="ok">{k}</Chip>)}
                        {jdAnalysis.missing.map((k: string) => <Chip key={k} tone="warn">{k}</Chip>)}
                      </div>
                      {jdAnalysis.suggestions.map((x: string) => <div key={x} className="tiny">· {x}</div>)}
                    </div>
                  )}
                </div>
                <div className="grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)', gap: 0, border: '1px solid var(--line)', borderRadius: 'var(--r-md)', overflow: 'hidden', marginBottom: 20 }}>
                  {[
                    { k: '面试类型', v: interviewTypes.find((t) => t.key === type)?.title },
                    { k: '题目数量', v: `${totalQuestions} 题` },
                    { k: '时长上限', v: `${duration} 分钟` },
                    { k: '难度', v: `${difficulty} / 5` },
                    { k: '风格', v: STYLE_LABEL[style] },
                    { k: '模式', v: mode },
                    { k: '出题依据', v: basisOptions.find((b) => b.key === basis)?.title },
                  ].map((x, i) => (
                    <div
                      key={x.k}
                      style={{
                        padding: '13px 16px',
                        borderBottom: i < 3 ? '1px solid var(--line)' : undefined,
                        borderRight: i % 3 !== 2 ? '1px solid var(--line)' : undefined,
                      }}
                    >
                      <div className="tiny">{x.k}</div>
                      <div style={{ marginTop: 4, fontSize: 12.5, fontWeight: 500 }}>{x.v}</div>
                    </div>
                  ))}
                </div>

                <div className="confirm-list">
                  <div className="confirm-row">
                    <div className="k">资料范围</div>
                    <div className="v">
                      {collectionsOptions.filter((c) => selCollections.includes(c.id)).map((c) => c.name).join('、')}
                      <div className="tiny" style={{ marginTop: 3 }}>
                        关联简历：{resumeOptions.find((r) => r.id === resume)?.name ?? '未关联'}
                      </div>
                    </div>
                  </div>
                  <div className="confirm-row">
                    <div className="k">本场服务</div>
                    <div className="v">
                      <div className="row gap-2 wrap">
                        <Chip tone="warn">对话 {modelOptions.strong.length ? chatStrong.split(':')[1] ?? chatStrong : chatStrong}{reasoningEffort !== 'auto' ? ` · ${reasoningEffort}` : ''}</Chip>
                        <Chip tone={cloudAsr ? 'warn' : 'ok'}>语音 {cloudAsr ? 'DeepSeek ASR' : '本地 SenseVoice'}</Chip>
                        <Chip tone={webEnabled ? 'warn' : 'neutral'}>{__t('联网')} {__t(webEnabled ? '按时机启用' : '关闭')}</Chip>
                      </div>
                    </div>
                  </div>
                  <div className="confirm-row">
                    <div className="k">过程与保留</div>
                    <div className="v">
                      录音 {record ? '开启 · 保留 30 天' : '关闭'} · 调试模式 {debug ? '开启' : '关闭'} · 引用校验{' '}
                      {verify ? '开启' : '关闭，可回顾时补做'}
                    </div>
                  </div>
                  <div className="confirm-row">
                    <div className="k">外发数据</div>
                    <div className="v">
                      {egress.map((e) => (
                        <div key={e.label} style={{ marginBottom: 3 }}>
                          <b style={{ color: 'var(--warn)', fontWeight: 550 }}>{e.label}</b>
                          <span className="dim"> · {e.detail}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="row gap-4" style={{ marginTop: 18 }}>
                  <div>
                    <div className="confirm-num">{totalQuestions}</div>
                    <div className="tiny" style={{ marginTop: 4 }}>道题</div>
                  </div>
                  <div className="divider-v" />
                  <div>
                    <div className="confirm-num">{duration}</div>
                    <div className="tiny" style={{ marginTop: 4 }}>分钟</div>
                  </div>
                  <div className="divider-v" />
                  <div>
                    <div className="confirm-num">12</div>
                    <div className="tiny" style={{ marginTop: 4 }}>预计调用</div>
                  </div>
                  <div style={{ marginLeft: 'auto', alignSelf: 'center', textAlign: 'right' }}>
                    <Chip tone="warn">费用预估 · 第二阶段</Chip>
                    <div className="tiny" style={{ marginTop: 5 }}>CostEstimator 接口已预留</div>
                  </div>
                </div>

                <Callout tone="info">
                  开始后，题目会先由 Planner 规划、Question Smith 生成并在本地运行时自校验；面试官与评委相互隔离，
                  评委看不到面试官人设，面试官看不到参考答案。
                </Callout>
              </>
            )}
          </div>

          <div className="wizard-foot">
            <Button variant="ghost" onClick={() => (step === 0 ? navigate('dashboard') : setStep((s) => (s - 1) as Step))} icon={<ArrowLeft size={14} />}>
              {step === 0 ? '返回总览' : '上一步'}
            </Button>
            <div className="row gap-3">
              <span className="tiny">
                {__tf('第 {i} / 4 步', { i: step + 1 })}
              </span>
              {step < 3 ? (
                <Button variant="primary" onClick={next} trailing={<ArrowRight size={14} />}>
                  下一步
                </Button>
              ) : (
                <Button variant="primary" onClick={start} loading={starting} disabled={starting} icon={starting ? undefined : <Play size={14} />}>
                  {starting ? __tf('正在备题… {n}s', { n: startSecs }) : __t('开始面试')}
                </Button>
              )}
            </div>
          </div>
        </div>

        <aside className="wizard-summary">
          <div className="ws-inner">
            <div className="ws-title">本场配置</div>
            <div className="ws-sub">{__tf('第 {n} 场 · {d}', { n: 16, d: new Date().toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US') })}</div>
            <div className="ws-hint">{__t('点击任意一项可直接跳到对应步骤修改')}</div>

            <div className="ws-block" style={{ paddingTop: 16 }}>
              <div className="ws-kv clickable" onClick={() => setStep(0)} title={__t('点击修改')}>
                <span className="k">面试</span>
                <span className="v">{__t(title)}</span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(0)} title={__t('点击修改')}>
                <span className="k">配比</span>
                <span className="v mono">
                  {counts.fundamentals} / {counts.project} / {counts.coding}
                </span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(0)} title={__t('点击修改')}>
                <span className="k">总时长</span>
                <span className="v mono">{duration}:00</span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(0)} title={__t('点击修改')}>
                <span className="k">难度 / 模式</span>
                <span className="v">
                  {__tf('难度 {d} · {m}', { d: difficulty, m: __t(mode) })}
                </span>
              </div>
            </div>

            <div className="ws-block">
              <div className="ws-kv clickable" onClick={() => setStep(1)} title={__t('点击修改')}>
                <span className="k">依据</span>
                <span className="v">{__t(basisOptions.find((b) => b.key === basis)?.title ?? '')}</span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(1)} title={__t('点击修改')}>
                <span className="k">集合</span>
                <span className="v ws-tags">
                  {collectionsOptions
                    .filter((c) => selCollections.includes(c.id))
                    .map((c) => (
                      <Chip key={c.id}>{c.name}</Chip>
                    ))}
                </span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(1)} title={__t('点击修改')}>
                <span className="k">联网</span>
                <span className="v">{__t(webEnabled ? '开启' : '关闭')}</span>
              </div>
            </div>

            <div className="ws-block">
              <div className="ws-kv clickable" onClick={() => setStep(2)} title={__t('点击修改')}>
                <span className="k">语音</span>
                <span className="v">{cloudAsr ? 'DeepSeek ASR' : __t('关闭（仅文字）')}</span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(2)} title={__t('点击修改')}>
                <span className="k">录音</span>
                <span className="v">{record ? __t('保存 · 30 天') : __t('不保存')}</span>
              </div>
              <div className="ws-kv clickable" onClick={() => setStep(2)} title={__t('点击修改')}>
                <span className="k">调试 / 引用校验</span>
                <span className="v">
                  {__t(debug ? '开' : '关')} / {__t(verify ? '开' : '关')}
                </span>
              </div>
            </div>

            <div className="ws-egress">
              <b>{__t('外发提示')}</b> · {__tf('{n} 类数据会离开本机。对话内容发送至 DeepSeek；请确认当前网络环境符合你的要求。', { n: egress.length })}
            </div>
          </div>
          <div className="ws-foot">
            <Button variant="primary" block size="lg" onClick={start} icon={<Play size={14} />}>
              {__t('开始面试')}
            </Button>
            <div className="tiny" style={{ textAlign: 'center', marginTop: 8 }}>
              {starting
                ? __tf('正在备题 · 已用 {n}s（通常 30–60 秒），完成后自动进入面试间', { n: startSecs })
                : __t('立即进入 · 可随时暂停')}
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
