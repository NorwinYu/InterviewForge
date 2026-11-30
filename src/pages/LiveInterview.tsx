import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  GitBranch,
  CheckCircle2,
  Clock,
  Code2,
  Lightbulb,
  Loader2,
  Mic,
  Pause,
  Play,
  Send,
  Volume2,
  Sparkles,
  Square,
  Terminal,
  X } from 'lucide-react'
import { navigate } from '../state'
import { Button, Chip, Drawer, Kbd, Modal, Select, useToast } from '../components/ui'
import { api, newRequestKey, streamSessionEvents, type LiveEvent } from '../api/client'
import { __t, __tf } from '../i18n'
import { InlineMarkdown, Markdown } from '../components/markdown'
import { startWavRecording } from '../lib/recorder'

interface Msg {
  id: string
  role: 'interviewer' | 'candidate' | 'system' | 'hint'
  text: string
  sources?: { id: string; label: string; kind?: string }[]
  hintLevel?: number
  streaming?: boolean
  followUp?: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
const fmt = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`)

const stageLabels = ['备题', '项目深挖', '八股', 'Coding', '评分']

const typeLabel = (t?: string) => (t === 'coding' ? 'Coding' : t === 'project' ? '项目' : '八股')

function summarize(e: LiveEvent) {
  if (e.type === 'tool.started') return `${e.name} · ${JSON.stringify(e.args ?? {}).slice(0, 80)}`
  if (e.type === 'tool.finished') return `${e.name} · ${String(e.summary ?? '').slice(0, 80)}`
  if (e.type === 'context.assembled') return `${e.agent} · ${e.tokens} tok · ${(e.manifest ?? []).length} refs`
  if (e.type === 'decision') return `${e.by} → ${e.action} · ${String(e.reason ?? '').slice(0, 60)}`
  if (e.type === 'usage') return `${e.engine}/${e.model} · ${e.inputTokens}→${e.outputTokens} tok`
  if (e.type === 'step.finished') return `${e.agent} · 第 ${e.step} 步 · ${Math.round(Number(e.durationMs ?? 0) / 100) / 10}s`
  if (e.type === 'run.started') return String(e.agent ?? '')
  if (e.type === 'run.finished') return String(e.runId ?? '')
  if (e.type === 'error') return `${e.code ?? 'error'} · ${String(e.message ?? '').slice(0, 70)}`
  if (e.type === 'AnswerSubmitted') return `作答 ${String(e.text ?? '').length} 字`
  if (e.type === 'ScoreSubmitted') return `${e.questionId} → ${(e.score as any)?.score ?? '-'} 分`
  return ''
}

/** Delta events are one row per token; they drown everything else out. */
const NOISY_EVENTS = new Set(['reasoning.delta', 'text.delta'])



/** Drop the fields every event repeats so the expanded view shows what actually matters. */
function stripEventNoise(e: LiveEvent) {
  const { seq: _s, at: _a, sessionId: _sid, runId: _rid, ...rest } = e as any
  return rest
}


interface RunGroup {
  runId: string
  agent: string
  events: LiveEvent[]
  steps: number
  tools: number
  tokensIn: number
  tokensOut: number
  ms: number
  startedAt: string
  errors: number
}

/**
 * Fold the flat event stream into per-run blocks.
 *
 * A run is one agent execution (planner / question-smith / interviewer / judge …). Grouping by
 * `runId` turns "hundreds of rows" into a readable call chain: which agent, how many steps,
 * which tools, how many tokens, how long, and whether it errored.
 */
function groupRuns(events: LiveEvent[], meta?: Map<string, { firstSeq: number; agent: string; startedAt: string }>): RunGroup[] {
  const groups: RunGroup[] = []
  const index = new Map<string, RunGroup>()
  for (const e of events) {
    const runId = String((e as any).runId ?? '')
    if (!runId) continue
    // First-seen facts are remembered outside the capped event window: once the ring buffer
    // evicts a run's opening events, re-deriving order/clock from what is left would shuffle
    // the rows on every incoming delta.
    let m = meta?.get(runId)
    if (!m) {
      m = { firstSeq: Number(e.seq ?? 0), agent: '', startedAt: String(e.at ?? '') }
      meta?.set(runId, m)
    }
    let g = index.get(runId)
    if (!g) {
      g = { runId, agent: m.agent, events: [], steps: 0, tools: 0, tokensIn: 0, tokensOut: 0, ms: 0, startedAt: m.startedAt, errors: 0 }
      index.set(runId, g)
      groups.push(g)
    }
    g.events.push(e)
    if (e.type === 'run.started' && e.agent) { g.agent = String(e.agent); m.agent = g.agent }
    if (e.type === 'context.assembled' && e.agent && !g.agent) { g.agent = String(e.agent); m.agent = g.agent }
    if (e.type === 'step.finished') {
      g.steps += 1
      g.ms += Number(e.durationMs ?? 0)
      if (e.agent) { g.agent = String(e.agent); m.agent = g.agent }
    }
    if (e.type === 'tool.started') g.tools += 1
    if (e.type === 'usage') {
      g.tokensIn += Number(e.inputTokens ?? 0)
      g.tokensOut += Number(e.outputTokens ?? 0)
    }
    if (e.type === 'error' || e.type === 'agent.validation') g.errors += 1
  }
  if (!meta) return groups
  // Re-sort by the persisted first-seen seq so the chain keeps its original order even after
  // earlier events (including a run's opener) were evicted from the window.
  groups.sort((a, b) => (meta.get(a.runId)?.firstSeq ?? 0) - (meta.get(b.runId)?.firstSeq ?? 0))
  for (const g of groups) {
    const m = meta.get(g.runId)
    if (m) {
      if (!g.startedAt) g.startedAt = m.startedAt
      if (!g.agent) g.agent = m.agent
    }
  }
  return groups
}

/** 24-hour HH:MM:SS, independent of the OS locale (the UI is Chinese). */
function clockOf(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** One line per run: `planner → question-smith ×6 → interviewer`. */
function chainLine(groups: RunGroup[]): string {
  const compact: string[] = []
  for (const g of groups) {
    const name = g.agent || 'run'
    const last = compact[compact.length - 1]
    if (last && last.startsWith(name)) {
      const [base, n] = last.split(' ×')
      compact[compact.length - 1] = `${base} ×${(Number(n) || 1) + 1}`
    } else compact.push(name)
  }
  return compact.join(' → ')
}

export default function LiveInterview({ sessionId }: { sessionId: string }) {
  const toast = useToast()
  const [session, setSession] = useState<any>(null)
  const [missing, setMissing] = useState(false)
  const [refOpen, setRefOpen] = useState(false)
  const [refBusy, setRefBusy] = useState(false)
  const [refDetail, setRefDetail] = useState<{ ref: { id: string; label: string; kind?: string }; chunk: any } | null>(null)
  const [messages, setMessages] = useState<Msg[]>([])
  const [events, setEvents] = useState<LiveEvent[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const [sideTab, setSideTab] = useState<'q' | 'code' | 'debug'>('q')
  const [index, setIndex] = useState(0)
  const [questionSecs, setQuestionSecs] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [paused, setPaused] = useState(false)
  const [budgetBlocked, setBudgetBlocked] = useState('')
  const [fontScale, setFontScale] = useState<number>(() => Number(localStorage.getItem('ifg-convo-scale') ?? 0.8) || 0.8)
  // Leaving the room must release the microphone, not leave it capturing in the background.
  useEffect(() => {
    return () => {
      if (autoStopRef.current) {
        window.clearTimeout(autoStopRef.current)
        autoStopRef.current = null
      }
      const handle = wavRecorderRef.current
      wavRecorderRef.current = null
      if (handle) void handle.stop().catch(() => {})
    }
  }, [])

  useEffect(() => {
    localStorage.setItem('ifg-convo-scale', String(fontScale))
  }, [fontScale])
  const [finished, setFinished] = useState(false)
  const [report, setReport] = useState<any>(null)
  const [hintLevel, setHintLevel] = useState(0)
  const [recording, setRecording] = useState(false)
  const [quota, setQuota] = useState<any>(null)
  const [showNoisy, setShowNoisy] = useState(false)
  const [openEvent, setOpenEvent] = useState<number | null>(null)
  const [grouped, setGrouped] = useState(true)
  const [openRun, setOpenRun] = useState<string | null>(null)
  const eventRows = events.filter((e) => showNoisy || !NOISY_EVENTS.has(e.type)).slice(-160)
  const runMetaRef = useRef(new Map<string, { firstSeq: number; agent: string; startedAt: string }>())
  const runGroups = useMemo(() => groupRuns(events, runMetaRef.current), [events])
  const [ttsBusy, setTtsBusy] = useState<string | null>(null)
  const [ttsCfg, setTtsCfg] = useState<{ warnOnFirst: boolean; engine: string }>({ warnOnFirst: true, engine: 'deepseek' })
  const ttsWarned = useRef(false)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const audioSrcRef = useRef<AudioBufferSourceNode | null>(null)
  const ttsCacheRef = useRef<Map<string, AudioBuffer>>(new Map())
  const ttsUnmounted = useRef(false)
  // Leaving the page used to keep the voice playing. Close the context and stop the source.
  useEffect(() => {
    return () => {
      ttsUnmounted.current = true
      try {
        audioSrcRef.current?.stop()
      } catch {
        /* already stopped */
      }
      audioSrcRef.current = null
      void audioCtxRef.current?.close().catch(() => {})
      audioCtxRef.current = null
      ttsCacheRef.current.clear()
    }
  }, [])
  // A retry must carry the SAME Idempotency-Key or the server appends the answer twice and
  // bills a second judge run. Kept across failures, cleared on success or a moved question.
  const pendingAnswerRef = useRef<{ text: string; qid: string | undefined; key: string } | null>(null)
  const pendingHintRef = useRef<{ qid: string | undefined; key: string } | null>(null)
  // The "以后不再提示" choice is persisted server-side; without loading it the dialog came back
  // on every session no matter what the user had chosen.
  useEffect(() => {
    let alive = true
    api
      .ttsSettings()
      .then((cfg: any) => {
        if (!alive || !cfg) return
        setTtsCfg((c) => ({ ...c, warnOnFirst: cfg.warnOnFirst !== false, engine: String(cfg.engine ?? c.engine) }))
        if (cfg.warnOnFirst === false) ttsWarned.current = true
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const [ttsPending, setTtsPending] = useState<{ id: string; text: string; chars: number; cost: number } | null>(null)
  const [ttsDontAsk, setTtsDontAsk] = useState(false)
  const [visionOpen, setVisionOpen] = useState(false)
  const [visionFile, setVisionFile] = useState<File | null>(null)
  const [visionPrompt, setVisionPrompt] = useState('请描述这张图，并指出与当前面试题目相关的关键信息。')
  const [visionBusy, setVisionBusy] = useState(false)
  const [visionText, setVisionText] = useState('')
  const [pool, setPool] = useState<any>(null)
  useEffect(() => {
    if (sideTab !== 'debug') return
    let alive = true
    api.codeQuota().then((q) => alive && setQuota(q)).catch(() => alive && setQuota(null))
    api.codePool().then((p) => alive && setPool(p)).catch(() => alive && setPool(null))
    return () => {
      alive = false
    }
  }, [sideTab])
  const wavRecorderRef = useRef<{ stop: () => Promise<{ blob: Blob; seconds: number }>; cancel: () => void } | null>(null)
  const recordStartRef = useRef(0)
  const autoStopRef = useRef<number | null>(null)
  const [codeByQ, setCodeByQ] = useState<Record<string, string>>({})
  const [runHistory, setRunHistory] = useState<{ passed: number; total: number; status: string }[]>([])
  const [codingLang, setCodingLang] = useState<'python' | 'javascript' | 'cpp' | 'java'>('python')
  const [langAvail, setLangAvail] = useState<Record<string, boolean> | null>(null)
  useEffect(() => {
    let alive = true
    api.codeLanguages().then((r) => alive && setLangAvail(r.languages)).catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const [runResult, setRunResult] = useState<any>(null)
  const [approvals, setApprovals] = useState<any[]>([])
  const [running, setRunning] = useState(false)
  const [exitOpen, setExitOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [ending, setEnding] = useState(false)
  const endingRef = useRef(false)
  const convoRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const seen = useRef<Set<number>>(new Set())
  const lastSeq = useRef(0)
  const finishedRef = useRef(false)
  const indexRef = useRef(0)
  const questionStart = useRef(Date.now())

  const current = session?.state?.questions?.[index] ?? null
  // Hand-written code is kept per question so switching tabs/questions never loses or leaks it.
  const codeKey = current?.id ? `${current.id}:${codingLang}` : ''
  const starterFor = (lang: string) => (current?.coding as any)?.starters?.[lang] ?? current?.coding?.starter ?? ''
  // The harness calls a free function in Python/JS/C++, but a class method in Java.
  const entryHint = (() => {
    const spec: any = current?.coding
    if (!spec) return ''
    const name = String(spec.signature ?? '').match(/(?:def|class|function)\s+(\w+)/)?.[1] ?? ''
    if (!name) return ''
    if (codingLang === 'java') return `class Solution { public ... ${name}(...) }`
    if (codingLang === 'cpp') return `${name}(...)  // free function, no class wrapper`
    if (codingLang === 'javascript') return `function ${name}(...)`
    return `def ${name}(...)`
  })()
  const code = codeKey ? (codeByQ[codeKey] ?? starterFor(codingLang)) : ''
  const setCode = (v: string) => {
    if (codeKey) setCodeByQ((m) => ({ ...m, [codeKey]: v }))
  }

  const scroll = () => {
    const el = convoRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  const failRef = useRef(0)
  const refresh = useCallback(async () => {
    try {
      const out = await api.session(sessionId)
      failRef.current = 0
      setSession(out.session)
      setIndex(out.session.state?.index ?? 0)
      if (out.session.report) {
        setReport(out.session.report)
        setFinished(true)
      }
      setPaused(out.session.state?.phase === 'paused')
    } catch {
      // A stale deep link used to spin forever: after three misses, say so.
      failRef.current += 1
      if (failRef.current >= 3) setMissing(true)
    }
  }, [sessionId])

  const preparing = Boolean(session) && !(session?.state?.questions?.length > 0)
  const prepFailed = preparing && session?.state?.phase === 'paused'
  // Set by the host's boot reconciliation when a turn was cut off before scoring.
  const interruptedNote = (session?.state?.notes ?? []).some((n: string) => String(n).startsWith('answer interrupted'))
  useEffect(() => {
    if (!sessionId || !preparing || prepFailed) return
    const id = window.setInterval(() => { refresh() }, 1200)
    return () => window.clearInterval(id)
  }, [sessionId, preparing, prepFailed, refresh])

  // Retry the first load: a wrong or deleted id must not leave the room spinning forever.
  useEffect(() => {
    if (!sessionId || session || missing) return
    const id = window.setInterval(() => { refresh() }, 1200)
    return () => window.clearInterval(id)
  }, [sessionId, session, missing, refresh])

  useEffect(() => {
    if (!sessionId) return
    refresh()
    api
      .approvals(sessionId)
      .then((d) => setApprovals((d.approvals ?? []).filter((a: any) => a.status === 'pending')))
      .catch(() => {})
  }, [sessionId, refresh])

  useEffect(() => {
    finishedRef.current = finished
  }, [finished])

  useEffect(() => {
    indexRef.current = index
    if (current?.type === 'coding') setSideTab('code')
    else if (sideTab === 'code') setSideTab('q')
    if (current?.coding?.language) setCodingLang(current.coding.language)
  }, [index, session?.state?.questions?.length])

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (paused || finished) return
      setQuestionSecs((s) => s + 1)
      const st = session?.startedAt
      if (!st) return
      // Subtract the paused windows, otherwise resuming makes the clock jump by however
      // long the session sat paused.
      const state = session?.state ?? {}
      const pausedMs = Number(state.pausedMs ?? 0)
      const openPause = state.pausedAt ? Math.max(0, Date.now() - Date.parse(state.pausedAt)) : 0
      setElapsed(Math.max(0, Math.floor((Date.now() - Date.parse(st) - pausedMs - openPause) / 1000)))
    }, 1000)
    return () => window.clearInterval(interval)
  }, [paused, finished, session?.startedAt, session?.state?.pausedMs, session?.state?.pausedAt])

  useEffect(() => {
    if (session?.startedAt) setElapsed(Math.max(0, Math.floor((Date.now() - Date.parse(session.startedAt)) / 1000)))
  }, [session?.startedAt])

  useEffect(() => {
    scroll()
  }, [messages.length, busy])

  const applyEvent = useCallback(
    (e: LiveEvent) => {
      setEvents((prev) => [...prev.slice(-260), e])

      if (e.type === 'text.delta') {
        const delta = String(e.delta ?? '')
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === e.messageId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = { ...copy[idx], text: copy[idx].text + delta, streaming: true }
            return copy
          }
          return [...prev, { id: String(e.messageId), role: 'interviewer', text: delta, streaming: true }]
        })
      } else if (e.type === 'text.done') {
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === e.messageId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = { ...copy[idx], text: String(e.text ?? copy[idx].text), streaming: false, sources: e.sources ?? [] }
            return copy
          }
          return [...prev, { id: String(e.messageId), role: 'interviewer', text: String(e.text ?? ''), sources: e.sources ?? [] }]
        })
      } else if (e.type === 'QuestionAsked' || e.type === 'FollowUpAsked') {
        setIndex(Number(e.index ?? indexRef.current))
        indexRef.current = Number(e.index ?? indexRef.current)
        questionStart.current = Date.now()
        setQuestionSecs(0)
        setBusy(false)
        setHintLevel(0)
        setMessages((prev) => (prev.some((m) => m.text && m.text === e.text) ? prev : [...prev, { id: `q-event-${e.seq}`, role: 'interviewer', text: String(e.text ?? e.stem ?? ''), sources: [] }]))
      } else if (e.type === 'AnswerSubmitted') {
        setMessages((prev) =>
          prev.some((m) => m.role === 'candidate' && m.text === e.text)
            ? prev
            : [...prev, { id: `ans-event-${e.seq}`, role: 'candidate', text: String(e.text ?? '') }],
        )
      } else if (e.type === 'HintGiven') {
        setHintLevel(Number(e.level ?? 1))
        setMessages((prev) => [...prev, { id: `hint-${e.seq}`, role: 'hint', text: String(e.text ?? ''), hintLevel: Number(e.level ?? 1) }])
      } else if (e.type === 'ReportReady') {
        setReport(e.report)
        setFinished(true)
        setBusy(false)
        // The end request's HTTP response can be lost (sleeping machine, dropped socket);
        // the replayed SSE end event is the reliable signal to release the scoring modal.
        if (endingRef.current) {
          endingRef.current = false
          setEnding(false)
          setFinishOpen(false)
          navigate(`live-report/${sessionId}`)
        }
      } else if (e.type === 'ScoreSubmitted' && typeof e.score === 'object') {
        setMessages((prev) => [...prev, { id: `score-${e.seq}`, role: 'system', text: `评分已提交 · 本题 ${e.score?.score ?? ''} 分` }])
      } else if (e.type === 'SessionEnded') {
        setFinished(true)
        setBusy(false)
        if (endingRef.current) {
          endingRef.current = false
          setEnding(false)
          setFinishOpen(false)
        }
      } else if (e.type === 'SessionPaused') {
        setPaused(true)
      } else if (e.type === 'SessionResumed') {
        setPaused(false)
      } else if (e.type === 'approval.requested') {
        setApprovals((prev) => (prev.some((a) => a.id === e.approvalId) ? prev : [...prev, { ...e, status: 'pending' }]))
        setMessages((prev) => [...prev, { id: `approval-${e.seq}`, role: 'system', text: `外部工具 ${e.serverId}/${e.tool} 等待人工确认…` }])
      } else if (e.type === 'approval.resolved') {
        setApprovals((prev) => prev.filter((a) => a.id !== e.approvalId))
        setMessages((prev) => [...prev, { id: `approval-${e.seq}`, role: 'system', text: `外部工具审批结果：${e.status}` }])
      } else if (e.type === 'interrupt.requested') {
        setBusy(false)
      } else if (e.type === 'error') {
        toast({ title: '内核运行错误', desc: String(e.message ?? '').slice(0, 160) })
        setBusy(false)
      }
    },
    [toast],
  )

  // Coalesce event bursts (stream deltas, reconnect replay) into one render per ~16 ms
  // instead of one render per event. React batches all setStates inside the flush.
  const pendingEvents = useRef<LiveEvent[]>([])
  const flushTimer = useRef(0)
  const handleEvent = useCallback(
    (e: LiveEvent) => {
      if (seen.current.has(e.seq)) return
      seen.current.add(e.seq)
      lastSeq.current = Math.max(lastSeq.current, e.seq)
      pendingEvents.current.push(e)
      if (!flushTimer.current) {
        flushTimer.current = window.setTimeout(() => {
          flushTimer.current = 0
          const batch = pendingEvents.current
          pendingEvents.current = []
          if (!batch.length) return
          setConnected(true)
          for (const ev of batch) applyEvent(ev)
        }, 16)
      }
    },
    [applyEvent],
  )

  useEffect(() => {
    if (!sessionId) return
    const controller = new AbortController()
    abortRef.current = controller
    let cancelled = false
    const loop = async () => {
      let retry = 0
      while (!cancelled && !finishedRef.current) {
        try {
          await streamSessionEvents(sessionId, 'debug', handleEvent, controller.signal, lastSeq.current, () => setConnected(true))
          setConnected(false)
        } catch (err: any) {
          setConnected(false)
          // An expired/invalid token will not heal by retrying; the auth gate takes over.
          if (err?.status === 401) break
        }
        if (cancelled) break
        retry += 1
        await new Promise((r) => setTimeout(r, Math.min(4000, 500 * retry)))
      }
    }
    loop()
    return () => {
      cancelled = true
      controller.abort()
      if (flushTimer.current) window.clearTimeout(flushTimer.current)
      flushTimer.current = 0
      pendingEvents.current = []
    }
  }, [sessionId, handleEvent])


  /** Show a cited source in place: leaving the interview to read it would break the flow. */
  const openRef = async (ref: { id: string; label: string; kind?: string }) => {
    setRefDetail({ ref, chunk: null })
    setRefOpen(true)
    if (!ref?.id) return
    setRefBusy(true)
    try {
      const out = await api.kbRef(ref.id)
      setRefDetail({ ref, chunk: out.chunk ?? null })
    } catch {
      setRefDetail({ ref, chunk: null })
    } finally {
      setRefBusy(false)
    }
  }

  const submit = async () => {
    const text = draft.trim()
    if (!text || busy || finished) return
    // Reused if this same submit is retried after a timeout: the server then replays the first
    // result instead of appending the answer twice and billing a second judge run.
    const pending = pendingAnswerRef.current
    const requestKey = pending && pending.text === text && pending.qid === current?.id ? pending.key : newRequestKey()
    pendingAnswerRef.current = { text, qid: current?.id, key: requestKey }
    setDraft('')
    setBusy(true)
    setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: 'candidate', text }])
    try {
      const out = await api.answer(sessionId, text, current?.id, requestKey)
      pendingAnswerRef.current = null
      if (out.session) {
        setSession(out.session)
        setIndex(out.session.state?.index ?? 0)
      }
      setQuestionSecs(0)
      setBusy(false)
      if (out.done) {
        setReport(out.report)
        setFinished(true)
      }
    } catch (err: any) {
      // Put the text back so a rejected submit never loses what the user typed.
      setDraft((prev) => (prev ? prev : text))
      setMessages((prev) => prev.filter((m) => !m.id.startsWith('local-')))
      // A stream that broke after text arrived is not a failed submit: the model answered
      // partway. Say how much came through so the user can decide to retry instead of staring
      // at a generic error with the draft restored.
      if (err?.data?.code === 'provider_midstream' || err?.code === 'provider_midstream') {
        const chars = Number(err?.data?.partialChars ?? err?.partialChars ?? 0)
        toast({
          title: '回答在生成中断开了',
          desc: chars
            ? __tf('服务商在生成 {n} 字后断开。这一题的作答没有计入评分，可以重试。', { n: chars })
            : __t('服务商在生成过程中断开。这一题的作答没有计入评分，可以重试。'),
        })
        setBusy(false)
        return
      }
      if (err?.status === 409) {
        // Only a moved question invalidates the key; for "answer still processing" the retry
        // must keep it so the server replays the in-flight result instead of billing again.
        if (err?.data?.code === 'question_moved') pendingAnswerRef.current = null
        toast({ title: err?.data?.code === 'question_moved' ? '题目已切换' : '正在处理上一条作答', desc: String(err?.message ?? '').slice(0, 160) })
        // Sync to whatever the server considers current.
        refresh()
      } else if (err?.status === 402) {
        // Every later submit fails the same way, so this needs a persistent banner, not a toast.
        setBudgetBlocked(String(err?.message ?? err).slice(0, 200))
        toast({ title: '预算已用尽', desc: '这一场无法继续，先调整预算再作答。' })
      } else {
        toast({ title: '提交失败', desc: String(err?.message ?? err).slice(0, 160) })
      }
      setBusy(false)
    }
  }

  const askHint = async () => {
    try {
      setBusy(true)
      const pending = pendingHintRef.current
      const key = pending && pending.qid === current?.id ? pending.key : newRequestKey()
      pendingHintRef.current = { qid: current?.id, key }
      const out = await api.hint(sessionId, key)
      pendingHintRef.current = null
      setHintLevel(out.level)
      if (out.session) setSession(out.session)
    } catch (err: any) {
      toast({ title: '提示失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setBusy(false)
    }
  }

  const resolveApproval = async (a: any, status: 'approve' | 'reject') => {
    try {
      if (status === 'approve') await api.approve(a.id)
      else await api.reject(a.id)
      setApprovals((prev) => prev.filter((x) => x.id !== a.id))
      toast({ title: status === 'approve' ? '已批准外部工具调用' : '已拒绝外部工具调用', tone: status === 'approve' ? 'ok' : undefined })
    } catch (err: any) {
      toast({ title: '审批操作失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const togglePause = async () => {
    try {
      const out = paused ? await api.resume(sessionId) : await api.pause(sessionId)
      setPaused(!paused)
      if (out.state) setSession((s: any) => (s ? { ...s, state: out.state, status: paused ? 'active' : 'paused' } : s))
    } catch (err: any) {
      toast({ title: '操作失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  // The no-audio transcribe endpoint answers with canned demo sentences; dropping those into
  // the draft reads as "the recogniser heard nonsense", so mic failures only explain themselves.
  const micFallback = (reason: 'unsupported' | 'denied' | 'empty') => {
    if (reason === 'empty') {
      toast({ title: '没有录到声音', desc: '录音太短或音量为零，请靠近麦克风重试，或直接打字。' })
      return
    }
    toast({
      title: '未获得麦克风权限',
      desc: reason === 'unsupported' ? '当前浏览器不支持录音，请改用文字作答。' : '请在浏览器地址栏允许麦克风后重试，或改用文字作答。',
    })
  }

  const toggleMic = async () => {
    if (recording) {
      stopRecording()
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      micFallback('unsupported')
      return
    }
    try {
      // Capture PCM and write a WAV header ourselves: Chromium's MediaRecorder can only
      // produce WebM/Opus, which the ASR service rejects outright.
      const handle = await startWavRecording()
      wavRecorderRef.current = handle
      recordStartRef.current = Date.now()
      setRecording(true)
      autoStopRef.current = window.setTimeout(() => {
        void stopRecording()
      }, 90_000)
    } catch {
      micFallback('denied')
    }
  }

  const stopRecording = async () => {
    if (autoStopRef.current) {
      window.clearTimeout(autoStopRef.current)
      autoStopRef.current = null
    }
    const handle = wavRecorderRef.current
    wavRecorderRef.current = null
    setRecording(false)
    if (!handle) return
    const { blob, seconds } = await handle.stop()
    if (blob.size < 800) {
      micFallback('empty')
      return
    }
    try {
      const out = await api.transcribeAudio(blob, sessionId, seconds, current?.id)
      if (!String(out.text ?? '').trim()) {
        toast({ title: '没有识别到内容', desc: '换一段更清楚的话再试，或直接打字。' })
        return
      }
      setDraft((d) => (d ? `${d}${out.text}` : out.text))
      toast({ title: '语音转写完成', desc: `${out.engine} · ${seconds}s · 可继续编辑`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '转写失败', desc: String(err?.message ?? err).slice(0, 160) })
    }
  }

  const runCode = async () => {
    setRunning(true)
    setRunResult(null)
    try {
      const out = await api.code(sessionId, code, codingLang)
      setRunHistory((h) => [...h.slice(-4), { passed: Number(out.passed ?? 0), total: Number(out.total ?? (out.cases ?? []).length), status: String(out.status ?? 'ok') }])
      setRunResult(out)
    } catch (err: any) {
      toast({ title: '运行失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setRunning(false)
    }
  }

  const endInterview = async () => {
    setEnding(true)
    endingRef.current = true
    try {
      const out = await api.end(sessionId)
      setReport(out.report)
      setFinished(true)
      setFinishOpen(false)
      toast({ title: '报告已生成', desc: `总分 ${out.report?.score ?? '-'}`, tone: 'ok' })
      setTimeout(() => navigate(`live-report/${sessionId}`), 500)
    } catch (err: any) {
      toast({ title: '结束失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      endingRef.current = false
      setEnding(false)
    }
  }

  const activeStage = finished
    ? 4
    : session?.state?.phase === 'planning'
      ? 0
      : current?.type === 'coding'
        ? 3
        : current?.type === 'project'
          ? 1
          : current
            ? 2
            : 0
  const limit = (session?.config?.durationMin ?? 45) * 60

  if (prepFailed) {
    const note = [...(session?.state?.notes ?? [])].reverse().find((n: string) => n.startsWith('prepare failed'))
    return (
      <div className="room-prep">
        <div className="prep-card">
          <div className="prep-eyebrow" style={{ color: 'var(--bad)' }}>{__t('备题失败')}</div>
          <h1 className="prep-title">{session?.title ?? __t('未命名面试')}</h1>
          <p className="prep-sub" style={{ marginTop: 8 }}>
            {__t('Planner 或 Question Smith 没有跑完，这场没有可用的题目。常见原因是供应商 Key 失效、网络中断、预算用尽，或 Host 在备题阶段被重启。')}
          </p>
          {note && (
            <pre className="mono" style={{ marginTop: 14, padding: '10px 12px', borderRadius: 8, background: 'rgba(0,0,0,0.04)', fontSize: 10.5, whiteSpace: 'pre-wrap' }}>
              {String(note).slice(0, 600)}
            </pre>
          )}
          <div className="row gap-2" style={{ marginTop: 16 }}>
            <Button variant="primary" size="sm" onClick={() => navigate('new')}>{__t('重新开始')}</Button>
            <Button variant="outline" size="sm" onClick={() => navigate('settings')}>{__t('检查服务与密钥')}</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate('dashboard')}>{__t('返回总览')}</Button>
          </div>
        </div>
      </div>
    )
  }

  if (session && preparing) {
    const counts = session?.config?.counts ?? { fundamentals: 0, project: 0, coding: 0 }
    const planned = Number(counts.fundamentals ?? 0) + Number(counts.project ?? 0) + Number(counts.coding ?? 0)
    const ready = (session?.state?.questions ?? []).length
    // `prepare.done` advances while questions are generated; `questions` only lands at the end.
    const genDone = Math.max(ready, Number((session?.state as any)?.prepare?.done ?? 0))
    const prepStartedAt = (session?.state as any)?.prepare?.startedAt as string | undefined
    const planDone = Boolean(session?.state?.plan)
    const steps = [
      { key: 'config', label: '会话已创建', detail: 'config 与预算已冻结', state: 'done' as const },
      {
        key: 'plan',
        label: 'Planner · 规划面试大纲',
        detail: planDone ? `计划已生成 · ${planned} 题` : '读取简历、知识库与近期报告',
        state: planDone ? ('done' as const) : ('running' as const),
      },
      {
        key: 'questions',
        label: 'Question Smith · 逐题生成',
        detail: planDone ? __tf('已完成 {n} / {m} 题', { n: genDone, m: planned }) : __t('等待计划完成'),
        state: ready >= planned && planned > 0 ? ('done' as const) : planDone ? ('running' as const) : ('pending' as const),
      },
      {
        key: 'first',
        label: 'Interviewer · 开场',
        detail: ready > 0 ? '第一题已就绪' : '等待题目生成',
        state: ready > 0 ? ('done' as const) : ('pending' as const),
      },
    ]
    return (
      <div className="room-prep">
        <div className="prep-card">
          <div className="prep-head">
            <div className="prep-eyebrow">
              <Loader2 className="spin" size={12} /> KERNEL PREPARING
            </div>
            <h1 className="prep-title">{session?.title ?? '正在准备面试'}</h1>
            <div className="prep-sub">
              {session?.config?.type ? __t(String(session.config.type)) : ''} · {session?.config?.durationMin ?? 0} {__t('分钟')} · {__t('难度')} {session?.config?.difficulty ?? 3}/5
            </div>
          </div>
          <div className="prep-steps">
            {steps.map((st) => (
              <div key={st.key} className={`prep-step is-${st.state}`}>
                <span className="prep-mark">
                  {st.state === 'done' ? <Check size={12} /> : st.state === 'running' ? <Loader2 className="spin" size={12} /> : <span className="prep-dot" />}
                </span>
                <span className="prep-text">
                  <span className="prep-label">{__t(st.label)}</span>
                  <span className="prep-detail">{st.detail}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="prep-bar">
            <div
              className="prep-bar-fill"
              style={{ width: `${Math.max(4, Math.round(((planDone ? 1 : 0.35) + (planned ? genDone / planned : 0)) / 2 * 100))}%` }}
            />
          </div>
          <div className="prep-foot">
            <span className="mono">
              {fmt(elapsed)}
              {prepStartedAt && genDone < planned ? ` · ${__tf('已生成 {n}/{m} 题', { n: genDone, m: planned })}` : ''}
            </span>
            <span className="tiny">
              {__t('可以离开此页，会话已保存；回来后从总览的「进行中」继续。')}
            </span>
            <Button variant="ghost" size="sm" onClick={() => navigate('dashboard')}>{__t('返回总览')}</Button>
          </div>
        </div>
      </div>
    )
  }

  if (!session) {
    return (
      <div className="room" style={{ display: 'grid', placeItems: 'center' }}>
        <div className="col gap-3" style={{ alignItems: 'center' }}>
          {missing ? (
            <>
              <span className="tiny" style={{ color: 'var(--bad)' }}>{__t('找不到这场面试：它可能已被删除，或链接里的 Session ID 不对。')}</span>
              <div className="row gap-2">
                <Button variant="outline" size="sm" onClick={() => navigate('review')}>{__t('去回顾中心')}</Button>
                <Button variant="ghost" size="sm" onClick={() => navigate('dashboard')}>{__t('返回总览')}</Button>
              </div>
            </>
          ) : (
            <>
              <Loader2 className="spin" size={22} />
              <span className="tiny">{__t('正在连接本地 Agent Host…')}</span>
              <Button variant="ghost" size="sm" onClick={() => navigate('dashboard')}>
                {__t('返回总览')}
              </Button>
            </>
          )}
        </div>
      </div>
    )
  }

    const billingChars = (text: string) => {
    let n = 0
    for (const ch of text) n += /[\u3400-\u9fff\uf900-\ufaff]/.test(ch) ? 2 : 1
    return n
  }

  // Browsers only unlock audio inside the click gesture itself; synthesis is async, so the
  // context must exist (and be resumed) before the await, or playback dies silently later.
  const unlockAudio = () => {
    if (!audioCtxRef.current) audioCtxRef.current = new AudioContext()
    if (audioCtxRef.current.state === 'suspended') void audioCtxRef.current.resume()
  }

  const speak = async (id: string, text: string) => {
    // A silent return here read as "the button is broken": say what is still occupying TTS.
    if (ttsBusy) {
      toast({ title: '上一段语音还在合成或播放', desc: '等它结束后再点下一段朗读。' })
      return
    }
    setTtsBusy(id)
    try {
      // Re-clicking used to start a second playback on top of the first, and every click paid
      // for a new synthesis. Keep one source, stop it first, and reuse the decoded audio.
      try {
        audioSrcRef.current?.stop()
      } catch {
        /* already stopped */
      }
      audioSrcRef.current = null
      const ctx = audioCtxRef.current ?? (audioCtxRef.current = new AudioContext())
      let buf = ttsCacheRef.current.get(text)
      if (!buf) {
        toast({ title: '语音合成中', desc: '云端合成需要几秒，完成后自动播放。' })
        const out = await api.tts(text, 'stella')
        if (ttsUnmounted.current) return
        buf = await ctx.decodeAudioData(await out.blob.arrayBuffer())
        if (ttsCacheRef.current.size > 12) {
          const [oldestKey] = ttsCacheRef.current.keys()
          ttsCacheRef.current.delete(oldestKey)
        }
        ttsCacheRef.current.set(text, buf)
      }
      if (ctx.state === 'suspended') await ctx.resume()
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(ctx.destination)
      src.onended = () => {
        if (audioSrcRef.current === src) audioSrcRef.current = null
      }
      audioSrcRef.current = src
      src.start()
    } catch (err: any) {
      toast({ title: '语音合成失败', desc: String(err?.message ?? err).slice(0, 160) })
    } finally {
      setTtsBusy(null)
    }
  }

  const requestSpeak = (id: string, text: string) => {
    unlockAudio()
    const chars = billingChars(text)
    const cost = (chars / 10_000) * 1.5
    if (ttsCfg.warnOnFirst && !ttsWarned.current) {
      setTtsPending({ id, text, chars, cost })
      return
    }
    void speak(id, text)
  }

  return (
    <div className="room" style={{ ["--convo-scale" as any]: fontScale }}>
      <header className="room-top">
        <button className="room-back" aria-label="返回" onClick={() => setExitOpen(true)}>
          <ArrowLeft />
        </button>
        <div className="room-title-block">
          <div className="room-session-title">{session.title}</div>
          <div className="room-session-sub">
            <span>{__t(session.config?.mode === 'practice' ? '练习模式' : '模拟模式')}</span>
            <span>·</span>
            <span>{__t('Agent Kernel · 真实运行')}</span>
            <span className={`status-dot ${connected ? 'ok' : 'warn'}`} />
          </div>
        </div>
        <div className="row gap-1" style={{ marginRight: 8 }} title={__t('正文字号')}>
          {[
            { v: 0.72, label: 'A' },
            { v: 0.8, label: 'A' },
            { v: 0.92, label: 'A' },
          ].map((opt, i) => (
            <button
              key={opt.v}
              className={`tiny mono ${Math.abs(fontScale - opt.v) < 0.01 ? 'is-active' : ''}`}
              style={{
                padding: '2px 6px',
                borderRadius: 4,
                fontSize: 9 + i * 2,
                color: Math.abs(fontScale - opt.v) < 0.01 ? 'var(--brass)' : 'var(--ink-3)',
                background: Math.abs(fontScale - opt.v) < 0.01 ? 'var(--brass-dim)' : 'transparent',
              }}
              onClick={() => setFontScale(opt.v)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="room-timers">
          <div className="timer-chip">
            <Clock size={12} />
            <span className="t-label">本题</span>
            <span>{fmt(questionSecs)}</span>
            <span style={{ color: 'var(--ink-4)' }}>/ 08:00</span>
          </div>
          <div className="timer-chip strong">
            <span className="t-label">总计</span>
            <span>{fmt(elapsed)}</span>
            <span style={{ color: 'var(--ink-4)' }}>/ {pad(Math.floor(limit / 60))}:00</span>
          </div>
          <button className="icon-btn" aria-label={paused ? '继续' : '暂停'} onClick={togglePause}>
            {paused ? <Play /> : <Pause />}
          </button>
          <Button size="sm" variant="danger" icon={<Square size={12} />} onClick={() => setFinishOpen(true)}>
            结束面试
          </Button>
        </div>
      </header>

      <div className="room-stage">
        {stageLabels.map((s, i) => (
          <div key={s} style={{ display: 'contents' }}>
            <div className={`stage-node ${i === activeStage ? 'active' : ''} ${i < activeStage ? 'done' : ''}`}>
              <span className="sn-dot" />
              <span className="sn-label">{__t(s)}</span>
            </div>
            {i < 4 && <span className="stage-connector" />}
          </div>
        ))}
        <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--ink-4)' }} className="mono">
          第 {Math.min(index + 1, session.state?.questions?.length ?? 1)} / {session.state?.questions?.length ?? 1} 题
        </span>
      </div>

      <div className={`room-body${current?.type === "coding" ? " is-coding" : ""}`}>
        <div className="convo-col">
          <div className="convo-meta">
            <span className="q-index">Q{pad(index + 1)}</span>
            <span className="q-topic">{current?.topic ?? __t('正在备题…')}</span>
            {current && <Chip tone={current.type === 'coding' ? 'info' : current.type === 'project' ? 'brass' : 'neutral'}>{__t(typeLabel(current.type))}</Chip>}
            {current && <span className="tiny">难度 {current.difficulty}/5</span>}
            <span className="spacer" />
            {finished ? (
              <Chip tone="brass" dot>
                {__t('已结束 · 报告已生成')}
              </Chip>
            ) : paused ? (
              <Chip tone="warn" dot>
                {__t('已暂停')}
              </Chip>
            ) : (
              <Chip tone="ok" dot>
                {__t('内核运行中')}
              </Chip>
            )}
          </div>

          <div className="convo" ref={convoRef}>
            <div className="convo-inner">
              {messages.map((m) => {
                if (m.role === 'system') return <div className="sys-line" key={m.id}>{m.text}</div>
                if (m.role === 'hint') {
                  return (
                    <div className="msg" key={m.id}>
                      <div className="msg-head">
                        <span className="avatar brass sm">官</span>
                        <span className="msg-who">提示 · L{m.hintLevel ?? 1}</span>
                        <Chip tone="brass">不计分</Chip>
                      </div>
                      <div className="answer" style={{ borderLeftColor: 'var(--warn)' }}>{m.text}</div>
                    </div>
                  )
                }
                if (m.role === 'candidate') {
                  return (
                    <div className="msg" key={m.id}>
                      <div className="msg-head">
                        <span className="avatar brass sm">你</span>
                        <span className="msg-who">{__t('你 · 作答')}</span>
                        <span className="msg-meta">{__t('已提交')}</span>
                      </div>
                      <div className="answer">{m.text}</div>
                    </div>
                  )
                }
                return (
                  <div className="msg" key={m.id}>
                    <div className="msg-head">
                      <span className="avatar brass sm">官</span>
                      <span className="msg-who">{__t('面试官 · Agent')}</span>
                      <span className="msg-meta">Turn Analyst + Interviewer</span>
                      {!m.streaming && m.text && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Volume2 size={12} />}
                          loading={ttsBusy === m.id}
                          title={__t('把这段文字合成语音（DeepSeek TTS）')}
                          onClick={() => requestSpeak(m.id, m.text)}
                        >
                          {__t('朗读')}
                        </Button>
                      )}
                    </div>
                    <div className={`ask ${m.followUp ? 'follow' : ''}`}>
                      {m.streaming ? <InlineMarkdown text={m.text} /> : <Markdown text={m.text} className="md" />}
                      {m.streaming && <span className="stream-caret" />}
                    </div>
                    {m.sources && m.sources.length > 0 && (
                      <div className="ask-sources">
                        <span className="tiny" style={{ color: 'var(--ink-4)' }}>{__t('出题依据')}</span>
                        {m.sources.map((s) => (
                          <button className="src kb ref-chip" key={s.id} onClick={() => openRef(s)} title={__t('点击查看原文，不离开面试间')}>
                            <span className="src-dot" />
                            {s.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
              {(busy || paused) && (
                <div className="thinking">
                  <span className="thinking-dots"><i /><i /><i /></span>
                  {paused ? __t('已暂停 · 计时停止') : __t('正在分析作答 · 生成下一步…')}
                  <span className="tool">kernel</span>
                </div>
              )}
            </div>
          </div>

          <div className="dock-wrap">
            <div className="dock">
              {approvals.map((a) => (
                <div className="callout" key={a.id} style={{ marginBottom: 8, borderColor: 'var(--warn)', background: 'var(--warn-soft)' }}>
                  <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>外部工具待确认</span>
                    <span className="mono" style={{ fontSize: 9.5 }}>{a.serverId}/{a.tool}</span>
                    <span className="grow" />
                    <Button size="sm" variant="primary" onClick={() => resolveApproval(a, 'approve')}>批准</Button>
                    <Button size="sm" variant="danger" onClick={() => resolveApproval(a, 'reject')}>拒绝</Button>
                  </div>
                </div>
              ))}
              {recording && (
                <div className="rec-strip">
                  <span className="dot" style={{ background: 'currentColor' }} />
                  正在录音 · 再次点击结束
                  <span className="rec-time">…</span>
                </div>
              )}
              {budgetBlocked && !finished && (
                <div className="callout warn" style={{ margin: '0 0 8px', fontSize: 11 }}>
                  {__tf('预算已用尽，这一场无法继续：{msg}', { msg: budgetBlocked })}
                  <button className="section-link" style={{ marginLeft: 8 }} onClick={() => navigate('settings')}>
                    {__t('去调整预算')}
                  </button>
                </div>
              )}
              {interruptedNote && !finished && (
                <div className="callout warn" style={{ margin: '0 0 8px', fontSize: 11 }}>
                  {__t('上一次作答已收到，但评分过程被中断，这一轮没有计入。可以重新作答。')}
                </div>
              )}
              <div className="dock-input">
                <button className={`mic-btn ${recording ? 'rec' : ''}`} aria-label="语音输入" onClick={toggleMic}>
                  {recording ? <Square size={14} /> : <Mic size={16} />}
                </button>
                <textarea
                  value={draft}
                  disabled={busy || finished}
                  placeholder={finished ? __t('本场已结束，可以查看报告。') : __t('输入你的回答，或点击麦克风（真实走本地 ASR 接口）')}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter submits, Shift+Enter breaks the line — same as the assistant page.
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      if (!busy && draft.trim() && !paused && !finished) submit()
                    }
                  }}
                />
                {finished ? (
                  <Button variant="primary" onClick={() => navigate(`live-report/${sessionId}`)}>
                    查看报告
                  </Button>
                ) : (
                  <Button variant="primary" onClick={submit} disabled={busy || !draft.trim() || paused} icon={<Send size={13} />}>
                    提交
                  </Button>
                )}
              </div>
              <div className="dock-tools">
                <span className="dock-hint">
                  <span className="kbd">⌘</span>
                  <span className="kbd">↵</span> 提交
                </span>
                <span style={{ flex: 1 }} />
                <button className="dock-tool-btn" onClick={() => setVisionOpen(true)} disabled={finished}>
                  <Sparkles size={12} /> {__t('识图')}
                </button>
                <button className="dock-tool-btn" onClick={askHint} disabled={finished || busy || paused}>
                  <Lightbulb size={12} /> 要提示 {hintLevel > 0 ? `(${hintLevel}/3)` : ''}
                </button>
                <button className="dock-tool-btn" onClick={togglePause} disabled={finished}>
                  {paused ? <Play size={12} /> : <Pause size={12} />} {__t(paused ? '继续' : '暂停')}
                </button>
                <span className="dock-hint tiny">
                  <Kbd>Enter</Kbd> {__t('提交')} · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> {__t('换行')} · <Kbd>⌘</Kbd>
                  <Kbd>Enter</Kbd> {__t('也可')}
                </span>
              </div>
            </div>
          </div>
        </div>

        <aside className="room-side">
          <div className="side-tabs">
            <button className={`side-tab ${sideTab === 'q' ? 'active' : ''}`} onClick={() => setSideTab('q')}>
              本题
            </button>
            <button className={`side-tab ${sideTab === 'code' ? 'active' : ''}`} onClick={() => setSideTab('code')}>
              代码 <span className="n">PY</span>
            </button>
            <button className={`side-tab ${sideTab === 'debug' ? 'active' : ''}`} onClick={() => setSideTab('debug')}>
              调试 <span className="n">{events.length}</span>
            </button>
          </div>
          <div className="side-scroll">
            {sideTab === 'q' && (
              <>
                <div className="side-block">
                  <div className="q-stage-card">
                    <div className="q-stage-top">
                      <div>
                        <div className="q-stage-type">{current?.topic ?? '正在备题'}</div>
                        <div className="q-stage-sub">
                          {current ? `${typeLabel(current.type)} · 难度 ${current.difficulty}/5` : 'Planner 正在生成计划'}
                        </div>
                      </div>
                      {current?.coding && <Chip tone="info"><Code2 size={10} /> {__t('编码题')}</Chip>}
                    </div>
                    <div className="q-stage-grid">
                      <div className="q-stage-cell">
                        <div className="k">{__t('本题用时')}</div>
                        <div className="v">{fmt(questionSecs)}</div>
                      </div>
                      <div className="q-stage-cell">
                        <div className="k">{__t('提示')}</div>
                        <div className="v">{hintLevel} / 3</div>
                      </div>
                      <div className="q-stage-cell">
                        <div className="k">{__t('进度')}</div>
                        <div className="v">{index + 1} / {session.state?.questions?.length ?? 1}</div>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="side-block">
                  <div className="side-block-title"><span>{__t('出题依据')}</span><span className="mono">PROVENANCE</span></div>
                  <div className="col gap-2">
                    {(current?.sources ?? []).length === 0 && <span className="tiny">本题暂无外部引用。</span>}
                    {(current?.sources ?? []).map((s: any) => (
                      <button className="src kb ref-chip" key={s.id} style={{ width: 'fit-content' }} onClick={() => openRef(s)} title={__t('点击查看原文，不离开面试间')}>
                        <span className="src-dot" /> {s.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="side-block">
                  <div className="side-block-title"><span>{__t('内核状态')}</span><span className="mono">{connected ? 'CONNECTED' : 'RETRYING'}</span></div>
                  <div className="metric-row"><span className="k">{__t('阶段')}</span><span className="v">{session.state?.phase}</span></div>
                  <div className="metric-row"><span className="k">{__t('模型调用')}</span><span className="v">{events.filter((e) => e.type === 'usage').length}</span></div>
                  <div className="metric-row"><span className="k">{__t('工具调用')}</span><span className="v">{events.filter((e) => e.type === 'tool.finished').length}</span></div>
                  <div className="metric-row">
                    <span className="k">{__t('成本')}</span>
                    <span className="v">
                      ${Number((session.state?.counters as any)?.costUsd ?? session.costUsd ?? 0).toFixed(4)}
                    </span>
                  </div>
                </div>
                {report && (
                  <Button variant="primary" block onClick={() => navigate(`live-report/${sessionId}`)} icon={<CheckCircle2 size={14} />}>
                    打开本场报告
                  </Button>
                )}
              </>
            )}

            {sideTab === 'code' && (
              <>
                <div className="side-block-title"><span>{__t('编码题')}</span><span className="mono">PYTHON · LOCAL</span></div>
                {!current?.coding && <div className="callout">当前题不是 Coding 题。进入 Coding 题后会自动切换到这里。</div>}
                {current?.coding && (
                  <>
                    <div style={{ fontSize: 11, lineHeight: 1.6, color: 'var(--ink-2)', marginBottom: 10 }}>
                      <InlineMarkdown text={current.stem} />
                    </div>
                    <div className="row gap-2" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
                      <Select
                        value={codingLang}
                        onChange={(v: string) => setCodingLang(v as 'python' | 'javascript' | 'cpp' | 'java')}
                        options={[
                          { value: 'python', label: 'Python', hint: '内置运行时' },
                          { value: 'javascript', label: 'JavaScript', hint: langAvail?.javascript === false ? '未检测到 node · 不可用' : 'node', disabled: langAvail?.javascript === false },
                          { value: 'cpp', label: 'C++', hint: langAvail?.cpp === false ? '未检测到 g++ · 不可用' : 'g++', disabled: langAvail?.cpp === false },
                          { value: 'java', label: 'Java', hint: langAvail?.java === false ? '未检测到 javac/java · 不可用' : 'javac', disabled: langAvail?.java === false },
                        ]}
                      />
                      <Chip tone="info">
                        {current.coding.mode === 'stdin' ? 'ACM · 标准输入输出' : current.coding.mode === 'class' ? 'LeetCode · 类题型' : 'LeetCode · 函数'}
                      </Chip>
                      {current.coding.signature && <span className="tiny mono" style={{ color: 'var(--ink-3)' }}>{current.coding.signature}</span>}
                      {current.coding.mode === 'stdin' && <span className="tiny">读 stdin，print 输出</span>}
                      {current.coding.mode === 'class' && <span className="tiny">{__t('按操作序列调用你的类')}</span>}
                      {langAvail && langAvail[codingLang] === false && (
                        <span className="tiny" style={{ color: 'var(--bad)' }}>
                          本机未检测到该语言运行时（{codingLang === 'javascript' ? 'node' : codingLang === 'cpp' ? 'g++' : 'javac'}），运行会失败；可换 Python 或安装后再试
                        </span>
                      )}
                      <span className="tiny" style={{ marginLeft: 'auto' }}>
                        {__tf('{n} 个用例 ·', { n: String((current.coding.tests ?? []).length) })}{' '}
                        {__tf('{n} 个隐藏', { n: String((current.coding.tests ?? []).filter((t: any) => t.hidden).length) })}
                      </span>
                    </div>
                    <textarea
                      className="textarea mono"
                      style={{ minHeight: 'clamp(300px, calc(100vh - 460px), 720px)', fontSize: 11, lineHeight: 1.65 }}
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      spellCheck={false}
                    />
                    <div className="row gap-2" style={{ marginTop: 10 }}>
                      <Button variant="primary" size="sm" onClick={runCode} disabled={running} icon={running ? <Loader2 className="spin" size={12} /> : <Play size={11} />}>
                        {running ? '运行中' : '运行代码'}
                      </Button>
                      <span className="tiny">
                        {codingLang === 'python' ? 'python3' : codingLang === 'javascript' ? 'node' : codingLang === 'cpp' ? 'g++ -std=c++17' : 'javac'} ·{' '}
                        {__tf('{n}s 超时', { n: Math.round((current?.coding?.timeLimitMs ?? 3000) / 1000) })}
                        {entryHint ? ` · ${__tf('入口：{shape}', { shape: entryHint })}` : ''}
                      </span>
                    </div>
                    {runResult && (
                      <div className="run-results" style={{ marginTop: 12 }}>
                        <div className="run-row" style={{ fontWeight: 600 }}>
                          <span className="case">结果</span>
                          <span>
                            {(runResult.cases ?? []).filter((c: any) => c.passed).length}/{(runResult.cases ?? []).length} 通过 · {runResult.status}
                          </span>
                        </div>
                        {(runResult.cases ?? []).map((c: any) => (
                          <div className={`run-row ${c.passed ? 'pass' : 'fail'}`} key={c.id}>
                            {c.passed ? <CheckCircle2 size={12} /> : <X size={12} />}
                            <span className="case">{c.hidden ? '隐藏用例' : c.id}</span>
                            <span>{c.passed ? '通过' : '失败'}</span>
                          </div>
                        ))}
                        <div className="run-row"><Terminal size={12} /> {runResult.stdout?.slice(0, 100) || 'no stdout'}</div>
                        {String(runResult.stderr ?? '').trim() && (
                          <pre
                            className="mono"
                            style={{
                              marginTop: 6,
                              padding: '8px 10px',
                              borderRadius: 6,
                              background: 'rgba(0,0,0,0.05)',
                              fontSize: 10.5,
                              lineHeight: 1.6,
                              whiteSpace: 'pre-wrap',
                              maxHeight: 180,
                              overflow: 'auto',
                              color: 'var(--bad)',
                            }}
                          >
                            {String(runResult.stderr).slice(0, 1500)}
                          </pre>
                        )}
                        {runHistory.length > 1 && (
                          <div className="tiny" style={{ marginTop: 6, color: 'var(--ink-3)' }}>
                            运行历史：{runHistory.map((h, i) => `${i + 1}. ${h.passed}/${h.total}${h.status !== 'ok' ? ` ${h.status}` : ''}`).join(' · ')}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {sideTab === 'debug' && (
              <>
                <div className="side-block">
                  <div className="side-block-title"><span>代码运行配额</span><Chip tone="violet">QUOTA</Chip></div>
                  <div className="metric-row"><span className="k">窗口内运行</span><span className="v">{quota ? `${quota.runsInWindow} / ${quota.policy.maxRunsPerWindow}` : '—'}</span></div>
                  <div className="metric-row"><span className="k">剩余</span><span className="v">{quota?.remaining ?? '—'}</span></div>
                  <div className="metric-row"><span className="k">并发上限</span><span className="v">{quota?.policy?.maxConcurrent ?? '—'}</span></div>
                  <div className="metric-row"><span className="k">累计耗时</span><span className="v">{quota ? `${quota.totalMs}ms` : '—'}</span></div>
                  <div className="metric-row"><span className="k">预热 Worker</span><span className="v">{pool ? `${pool.size} / ${pool.target}` : '—'}</span></div>
                  <Button size="sm" variant="ghost" onClick={() => { api.codeQuota().then(setQuota).catch(() => setQuota(null)); api.codePool().then(setPool).catch(() => setPool(null)) }}>刷新配额</Button>
                </div>
                <div className="side-block-title"><span>实时事件流</span><Chip tone="violet">DEBUG</Chip></div>
                {approvals.map((a) => (
                  <div className="card card-pad" key={a.id} style={{ marginBottom: 12, borderColor: 'var(--warn)' }}>
                    <div className="row gap-2" style={{ marginBottom: 6 }}>
                      <Chip tone="warn">审批</Chip>
                      <span className="tiny mono">{a.serverId}/{a.tool}</span>
                    </div>
                    <div className="tiny" style={{ lineHeight: 1.6, marginBottom: 8 }}>
                      外部 MCP 工具请求执行。批准后会真实调用并将结果写入上下文。
                    </div>
                    <div className="mono" style={{ fontSize: 9, color: 'var(--ink-3)', maxHeight: 64, overflow: 'auto', marginBottom: 8 }}>
                      {JSON.stringify(a.args ?? {}, null, 2)}
                    </div>
                    <div className="row gap-2">
                      <Button size="sm" variant="primary" onClick={() => resolveApproval(a, 'approve')}>批准</Button>
                      <Button size="sm" variant="danger" onClick={() => resolveApproval(a, 'reject')}>拒绝</Button>
                    </div>
                  </div>
                ))}
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="tiny" style={{ color: 'var(--ink-3)' }}>
                    {grouped ? __tf('{n} 个运行 · 点开看每一步', { n: runGroups.length }) : __tf('显示 {n} 条 · 点一行展开完整内容', { n: eventRows.length })}
                  </span>
                  <span className="row gap-1">
                    <Button size="sm" variant={grouped ? 'primary' : 'ghost'} onClick={() => setGrouped(true)}>{__t('按调用链')}</Button>
                    <Button size="sm" variant={grouped ? 'ghost' : 'primary'} onClick={() => setGrouped(false)}>{__t('平铺')}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setShowNoisy((v) => !v)}>
                      {showNoisy ? __t('隐藏逐字') : __t('显示逐字')}
                    </Button>
                  </span>
                </div>
                {grouped && runGroups.length > 0 && (
                  <div className="tiny mono" style={{ color: 'var(--ink-3)', marginBottom: 8, wordBreak: 'break-all' }}>
                    {chainLine(runGroups)}
                  </div>
                )}
                {grouped ? (
                  <div className="debug-feed">
                    {runGroups.map((g) => {
                      const open = openRun === g.runId
                      return (
                        <div className={`debug-event ${open ? 'is-open' : ''}`} key={g.runId} role="button" tabIndex={0}
                          onClick={() => setOpenRun(open ? null : g.runId)}
                          onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setOpenRun(open ? null : g.runId) } }}
                        >
                          <span className="de-icon tool"><Sparkles size={10} /></span>
                          <div className="de-body">
                            <div className="de-name">
                              {g.agent || __t('未知智能体')}
                              {g.errors > 0 && <Chip tone="warn">{__tf('{n} 个告警', { n: g.errors })}</Chip>}
                            </div>
                            <div className="de-meta">
                              <span>
                                {__tf('{n} 步', { n: g.steps })} · {__tf('{n} 次工具', { n: g.tools })} · {g.tokensIn}→{g.tokensOut} tok · {Math.round(g.ms / 100) / 10}s
                              </span>
                              <span>{clockOf(g.startedAt)}</span>
                            </div>
                            {open && (
                              <div className="de-run">
                                {g.events.filter((e) => showNoisy || !NOISY_EVENTS.has(e.type)).map((e) => (
                                  <div className="de-run-row" key={e.seq}>
                                    <span className="de-run-type">{e.type}</span>
                                    <span className="de-run-text">{summarize(e) || String(JSON.stringify(stripEventNoise(e))).slice(0, 120)}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="debug-feed">
                    {eventRows.map((e) => {
                      const open = openEvent === e.seq
                      const detail = JSON.stringify(stripEventNoise(e), null, 2)
                      return (
                        <div className={`debug-event ${open ? 'is-open' : ''}`} key={e.seq} onClick={() => setOpenEvent(open ? null : e.seq)} role="button" tabIndex={0}
                          onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setOpenEvent(open ? null : e.seq) } }}
                        >
                          <span className="de-icon tool"><Sparkles size={10} /></span>
                          <div className="de-body">
                            <div className="de-name">{e.type}</div>
                            <div className="de-meta">
                              <span>{summarize(e) || String(JSON.stringify(stripEventNoise(e))).slice(0, 110)}</span>
                              <span>#{e.seq}</span>
                            </div>
                            {open && <pre className="de-full">{detail.slice(0, 4000)}</pre>}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
                <div className="callout" style={{ marginTop: 12, fontSize: 10 }}>
                  candidate 与 debug 事件都由宿主按可见级别过滤；这里显示的是本场 SSE 的调试流。
                </div>
              </>
            )}
          </div>
        </aside>
      </div>

      <Drawer
        open={refOpen}
        onClose={() => setRefOpen(false)}
        title={refDetail?.ref.label ?? __t('来源原文')}
        subtitle={refDetail?.ref.id}
      >
        {refBusy && (
          <div className="row gap-2" style={{ padding: '10px 0', color: 'var(--ink-3)' }}>
            <Loader2 className="spin" size={13} /> {__t('正在读取原文…')}
          </div>
        )}
        {!refBusy && refDetail?.chunk && (
          <>
            <div className="metric-row">
              <span className="k">{__t('所属文档')}</span>
              <span className="v" style={{ textAlign: 'right' }}>{refDetail.chunk.path ?? refDetail.chunk.heading ?? '—'}</span>
            </div>
            <div className="metric-row">
              <span className="k">{__t('集合')}</span>
              <span className="v">{refDetail.chunk.collectionId ?? '—'}</span>
            </div>
            <div className="callout info" style={{ marginTop: 10, whiteSpace: 'pre-wrap', maxHeight: 320, overflow: 'auto', fontSize: 11.5, lineHeight: 1.75 }}>
              {String(refDetail.chunk.text ?? '').slice(0, 4000)}
            </div>
          </>
        )}
        {!refBusy && refDetail && !refDetail.chunk && (
          <div className="callout warn" style={{ fontSize: 11 }}>
            {__t('这条引用在知识库里找不到原文（可能已被删除，或来自模型知识）。报告里会标注「未经资料验证」。')}
          </div>
        )}
        <div className="row gap-2" style={{ marginTop: 14 }}>
          <Button size="sm" variant="outline" block icon={<GitBranch size={12} />} onClick={() => navigate(`lineage/${sessionId}?focus=${encodeURIComponent(refDetail?.ref.id ?? '')}`)}>
            {__t('在溯源调试台打开')}
          </Button>
          <Button size="sm" variant="ghost" block onClick={() => setRefOpen(false)}>
            {__t('关闭')}
          </Button>
        </div>
      </Drawer>

      <Modal
        open={visionOpen}
        onClose={() => !visionBusy && setVisionOpen(false)}
        title="识图（DeepSeek Vision）"
        subtitle="上传截图/架构图，让模型读图；可把结果插入作答，作为面试官可见的上下文。"
        width="wide"
        footer={
          <>
            <Button variant="ghost" onClick={() => setVisionOpen(false)} disabled={visionBusy}>关闭</Button>
            <Button
              variant="primary"
              loading={visionBusy}
              disabled={!visionFile}
              onClick={async () => {
                if (!visionFile) return
                setVisionBusy(true)
                try {
                  const out = await api.analyzeImage(visionFile, visionPrompt, sessionId)
                  setVisionText(out.text)
                  toast({ title: '识图完成', desc: `${out.model} · ${out.usage.input + out.usage.output} tokens`, tone: 'ok' })
                } catch (err: any) {
                  toast({ title: '识图失败', desc: String(err?.message ?? err).slice(0, 160) })
                } finally {
                  setVisionBusy(false)
                }
              }}
            >
              分析图片
            </Button>
            <Button
              variant="outline"
              disabled={!visionText}
              onClick={() => {
                setDraft((d) => `${d}${d ? '\n\n' : ''}[图片内容]\n${visionText}`.slice(0, 4000))
                setVisionOpen(false)
                toast({ title: '已插入作答', desc: '发送时会作为你的作答上下文。', tone: 'ok' })
              }}
            >
              插入作答
            </Button>
          </>
        }
      >
        <div className="col gap-3">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="input"
            onChange={(e) => setVisionFile(e.target.files?.[0] ?? null)}
          />
          <input className="input" value={visionPrompt} onChange={(e) => setVisionPrompt(e.target.value)} placeholder="想让它看图回答什么？" />
          {visionText && (
            <textarea className="textarea" rows={8} value={visionText} onChange={(e) => setVisionText(e.target.value)} />
          )}
          {!visionText && <div className="tiny">支持 PNG / JPEG / WebP / GIF；图片只发送给 DeepSeek Vision，会计入外发记录。</div>}
        </div>
      </Modal>

      <Modal
        open={!!ttsPending}
        onClose={() => setTtsPending(null)}
        title="首次语音合成会调用 DeepSeek TTS"
        subtitle="只有你点「朗读」时才会合成；本次面试只提示一次。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTtsPending(null)}>取消</Button>
            <Button
              variant="primary"
              onClick={async () => {
                const pending = ttsPending
                setTtsPending(null)
                if (!pending) return
                unlockAudio()
                ttsWarned.current = true
                if (ttsDontAsk) {
                  try {
                    await api.saveTtsSettings(false)
                    setTtsCfg((c) => ({ ...c, warnOnFirst: false }))
                  } catch {
                    /* best effort */
                  }
                }
                await speak(pending.id, pending.text)
              }}
            >
              继续朗读
            </Button>
          </>
        }
      >
        <div className="metric-row"><span className="k">引擎</span><span className="v">DeepSeek TTS · {ttsCfg.engine === 'deepseek' ? '云端' : '本地兜底'}</span></div>
        <div className="metric-row"><span className="k">计费字符</span><span className="v">{ttsPending?.chars ?? 0}（汉字按 2 计）</span></div>
        <div className="metric-row"><span className="k">估算费用</span><span className="v">约 ¥{(ttsPending?.cost ?? 0).toFixed(4)}（¥1.5/万字符）</span></div>
        <label className="row gap-2" style={{ marginTop: 12, cursor: 'pointer' }}>
          <input type="checkbox" checked={ttsDontAsk} onChange={(e) => setTtsDontAsk(e.target.checked)} />
          <span className="tiny">以后不再提示（可在 设置 → 语音与录音 重新打开）</span>
        </label>
      </Modal>

      <Modal
        open={exitOpen}
        onClose={() => setExitOpen(false)}
        title="离开面试间？"
        subtitle="会话状态在本地 Agent Host 中持久化，回来可以继续。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setExitOpen(false)}>继续面试</Button>
            <Button variant="outline" onClick={() => navigate('kernel')}>返回 Agent 内核</Button>
            <Button variant="outline" onClick={() => navigate('dashboard')}>离开</Button>
          </>
        }
      >
        <div className="metric-row"><span className="k">当前进度</span><span className="v">{index + 1} / {session.state?.questions?.length ?? 1} 题</span></div>
        <div className="metric-row"><span className="k">已用时间</span><span className="v">{fmt(elapsed)}</span></div>
        <div className="metric-row"><span className="k">Session</span><span className="v mono">{sessionId}</span></div>
      </Modal>

      <Modal
        open={finishOpen}
        onClose={() => !ending && setFinishOpen(false)}
        title={ending ? '正在评分' : '结束本场面试？'}
        subtitle={ending ? 'Judge 与 Coach 正在逐题核对证据，报告会写入 lineage.db。' : '结束后会运行 Judge、Coach 与 Memory Curator。'}
        width="narrow"
        footer={
          ending ? undefined : (
            <>
              <Button variant="ghost" onClick={() => setFinishOpen(false)}>继续作答</Button>
              <Button variant="primary" onClick={endInterview} disabled={ending}>结束并评分</Button>
            </>
          )
        }
      >
        <div className="finish-stats">
          <div className="finish-stat"><div className="k">作答</div><div className="v">{session.state?.answers?.length ?? 0}<small> 题</small></div></div>
          <div className="finish-stat"><div className="k">用时</div><div className="v">{fmt(elapsed)}</div></div>
          <div className="finish-stat"><div className="k">模型调用</div><div className="v">{events.filter((e) => e.type === 'usage').length}</div></div>
          <div className="finish-stat"><div className="k">工具调用</div><div className="v">{events.filter((e) => e.type === 'tool.finished').length}</div></div>
        </div>
        <div className="callout info" style={{ fontSize: 10.5 }}>
          结束会触发完整评分链：Turn Analyst 的分析、Judge 的逐题评分、Coach 报告与 Memory Curator 的会后沉淀。
        </div>
      </Modal>
    </div>
  )
}
