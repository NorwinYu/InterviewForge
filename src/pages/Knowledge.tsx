import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Database,
  Download,
  FileCode2,
  FileText,
  Folder,
  Globe2,
  HardDrive,
  Info,
  Library,
  Link2,
  MoreHorizontal,
  RefreshCw,
  Search,
  Upload,
  Users,
  Sparkles} from 'lucide-react'
import { navigate } from '../state'
import { __t, __tf } from '../i18n'
import { Button, Callout, Chip, Drawer, Field, Modal, Select, Toggle, useToast } from '../components/ui'
import { useConfirm } from '../components/confirm'
import { api } from '../api/client'
import type { KbTopicsResponse, ReindexJob, TopicCuratePreview, TopicHierarchyPreview, TopicMergeSuggestion, TopicProposal } from '../api/types'
import type { KbSearchHit, KbSource } from '../data/types'

const typeLabels: Record<KbSource['type'], string> = {
  md: 'MD',
  pdf: 'PDF',
  docx: 'DOCX',
  html: 'HTML',
  py: 'PY',
  jsonl: 'JSONL',
}

export default function Knowledge() {
  const toast = useToast()
  const confirm = useConfirm()
  const [activeCollection, setActiveCollection] = useState<string>('all')
  const [importOpen, setImportOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importStep, setImportStep] = useState(0)
  const [targetCollection, setTargetCollection] = useState('backend')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [hit, setHit] = useState<KbSearchHit | null>(null)
  const [rerank, setRerank] = useState(true)
  const [live, setLive] = useState<any>(null)
  const [hits, setHits] = useState<KbSearchHit[]>([])
  const [importContent, setImportContent] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [cloudOcr, setCloudOcr] = useState(false)
  const [importUrl, setImportUrl] = useState('')
  const [importTitle, setImportTitle] = useState('')
  const [importPath, setImportPath] = useState('')
  const [importResult, setImportResult] = useState<any>(null)
  const [aclOpen, setAclOpen] = useState(false)
  const [aclCollection, setAclCollection] = useState<any>(null)
  const [aclRows, setAclRows] = useState<any[]>([])
  const [allProfiles, setAllProfiles] = useState<any[]>([])
  const [aclBusy, setAclBusy] = useState(false)
  const [_evalSets, setEvalSets] = useState<any[]>([])
  const [addProfile, setAddProfile] = useState('')
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditCollection, setAuditCollection] = useState<any>(null)
  const [auditRows, setAuditRows] = useState<any[]>([])
  const [auditAction, setAuditAction] = useState<'all' | 'import' | 'delete' | 'acl' | 'reindex' | 'restore'>('all')
  const [webSnaps, setWebSnaps] = useState<any[]>([])
  const [evalResult, setEvalResult] = useState<any>(null)
  const [evalBusy, setEvalBusy] = useState(false)
  const [reindexJob, setReindexJob] = useState<{ scope: 'private' | 'shared'; id?: string; done: number; total: number } | null>(null)
  const [embed, setEmbed] = useState<any>(null)
  useEffect(() => {
    api.embedInfo().then(setEmbed).catch(() => setEmbed(null))
  }, [])
  const [evalRuns, setEvalRuns] = useState<any[]>([])
  const [webSnap, setWebSnap] = useState<any>(null)
  const [sharedDocs, setSharedDocs] = useState<any[]>([])
  const [docView, setDocView] = useState<any>(null)
  const [docChunks, setDocChunks] = useState<any[]>([])
  const [historyDoc, setHistoryDoc] = useState<any>(null)
  const [historyRows, setHistoryRows] = useState<any[]>([])
  const [historyCollection, setHistoryCollection] = useState<any>(null)
  const [diffView, setDiffView] = useState<any>(null)
  const [topicTree, setTopicTree] = useState<KbTopicsResponse | null>(null)
  const [topicMerges, setTopicMerges] = useState<TopicMergeSuggestion[]>([])
  const [recentMerges, setRecentMerges] = useState<TopicMergeSuggestion[]>([])
  const [openTheme, setOpenTheme] = useState<string | null>(null)
  const [topicBusy, setTopicBusy] = useState(false)
  const [goldenBusy, setGoldenBusy] = useState(false)
  const [hierOpen, setHierOpen] = useState(false)
  const [hierPreview, setHierPreview] = useState<TopicHierarchyPreview | null>(null)
  const [hierBusy, setHierBusy] = useState(false)
  const [hierResult, setHierResult] = useState<{ name: string; theme: string; members: number }[] | null>(null)
  const [curateOpen, setCurateOpen] = useState(false)
  const [curatePreview, setCuratePreview] = useState<TopicCuratePreview | null>(null)
  const [curateBusy, setCurateBusy] = useState(false)
  const [proposal, setProposal] = useState<TopicProposal | null>(null)

  const loadTopics = useCallback(async () => {
    try {
      const [tree, merges, recent, proposals] = await Promise.all([
        api.kbTopics(),
        api.kbTopicMerges(6),
        api.recentKbTopicMerges(3),
        api.kbProposals(),
      ])
      setTopicTree(tree)
      setTopicMerges(merges.suggestions ?? [])
      setRecentMerges(recent.merges ?? [])
      // A proposal is stored server-side, so it must survive a reload: it is a decision the
      // user has not made yet, not a transient toast.
      setProposal((proposals.proposals ?? [])[0] ?? null)
    } catch {
      setTopicTree(null)
      setTopicMerges([])
    }
  }, [])

  const rebuildTopicTree = async () => {
    setTopicBusy(true)
    try {
      const out = await api.rebuildKbTopics()
      await loadTopics()
      toast({
        title: '考点已重建',
        desc: `新增 ${out.created} · 更新 ${out.updated} · 待确认合并 ${out.suggestions}`,
        tone: 'ok',
      })
    } catch (err: any) {
      toast({ title: '重建失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setTopicBusy(false)
    }
  }

  /** Ask the model what it would do — showing exactly what leaves the machine first. */
  const openCurate = async () => {
    setCurateOpen(true)
    setCuratePreview(null)
    try {
      setCuratePreview(await api.kbCuratePreview())
    } catch (err: any) {
      toast({ title: '无法准备整理', desc: String(err?.message ?? err).slice(0, 140) })
      setCurateOpen(false)
    }
  }

  const runCurate = async () => {
    setCurateBusy(true)
    try {
      const out = await api.kbCurate(60)
      setCurateOpen(false)
      if (!out.ok) {
        toast({ title: '整理没有结果', desc: String(out.error ?? '模型没有给出建议').slice(0, 140) })
        return
      }
      setProposal(out.proposal)
      toast({ title: '整理建议已生成', desc: '还没有应用任何改动，请确认后再接受。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '整理失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setCurateBusy(false)
    }
  }

  /** Preview first: clustering is local, and the dialog names exactly what a run would send. */
  const openHierarchy = async () => {
    setHierOpen(true)
    setHierPreview(null)
    setHierResult(null)
    try {
      setHierPreview(await api.kbHierarchyPreview())
    } catch (err: any) {
      toast({ title: __t('无法准备分层'), desc: String(err?.message ?? err).slice(0, 140) })
      setHierOpen(false)
    }
  }

  const runHierarchy = async () => {
    setHierBusy(true)
    try {
      const out = await api.kbHierarchy()
      if (!out.ok) {
        toast({ title: __t('分层没有结果'), desc: String(out.error ?? __t('聚类没有产生分组')).slice(0, 140) })
        return
      }
      setHierResult(out.parents ?? [])
      setHierPreview(out.preview ?? hierPreview)
      toast({ title: __t('分层建议已生成'), desc: __t('还没有应用任何改动：请在下方确认后再接受。'), tone: 'ok' })
    } catch (err: any) {
      toast({ title: __t('分层失败'), desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setHierBusy(false)
    }
  }

  /** The hierarchy proposal goes through the same review card as curation. */
  const acceptHierarchyProposal = async () => {
    try {
      const proposals = await api.kbProposals()
      const next = (proposals.proposals ?? [])[0] ?? null
      if (!next) {
        toast({ title: __t('没有待确认的分层'), desc: __t('请先生成分层建议。') })
        return
      }
      const out = await api.decideKbProposal(next.id, true)
      setHierOpen(false)
      setHierResult(null)
      await loadTopics()
      toast({ title: __t('已应用分层'), desc: __tf('父级主题 {p} 个 · 挂上考点 {l} 个', { p: out.parents ?? 0, l: out.linked ?? 0 }), tone: 'ok' })
    } catch (err: any) {
      toast({ title: __t('应用分层失败'), desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const decideProposal = async (accept: boolean) => {
    if (!proposal) return
    try {
      const out = await api.decideKbProposal(proposal.id, accept)
      setProposal(null)
      await loadTopics()
      toast({
        title: accept ? '已应用整理建议' : '已忽略整理建议',
        desc: accept ? `合并 ${out.merges ?? 0} · 改名 ${out.renames ?? 0} · 隐藏 ${out.hidden ?? 0}（合并可撤销）` : undefined,
        tone: accept ? 'ok' : undefined,
      })
    } catch (err: any) {
      toast({ title: '操作失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const mergeAllHigh = async () => {
    setTopicBusy(true)
    try {
      // 0.8 is the top band the suggestor can emit (same topic, different spelling); asking for
      // more would silently match nothing.
      const out = await api.acceptKbTopicMerges(0.8)
      await loadTopics()
      if (!out.applied) {
        toast({
          title: __t('没有达到高置信阈值的建议'),
          desc: __tf('待确认还剩 {n} 条，都低于 80%，请逐条确认', { n: out.pending }),
        })
        return
      }
      toast({ title: __tf('已合并 {n} 条高置信建议', { n: out.applied }), desc: __tf('待确认还剩 {n} 条', { n: out.pending }), tone: 'ok' })
    } catch (err: any) {
      toast({ title: '批量合并失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setTopicBusy(false)
    }
  }

  const undoMergeById = async (id: string) => {
    try {
      await api.undoKbTopicMerge(id)
      await loadTopics()
      toast({ title: '已撤销合并', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '撤销失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const decideMerge = async (id: string, accept: boolean) => {
    try {
      await api.decideKbTopicMerge(id, accept)
      await loadTopics()
      toast({ title: accept ? '已合并' : '已忽略', tone: accept ? 'ok' : undefined })
    } catch (err: any) {
      toast({ title: '操作失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  const loadLive = useCallback(async () => {
    try {
      setLive(await api.kb())
    } catch {
      setLive(null)
    }
  }, [])
  useEffect(() => {
    const pending = sessionStorage.getItem('ifg-kb-query')
    if (pending) {
      setQuery(pending)
      sessionStorage.removeItem('ifg-kb-query')
      api
        .kbSearch(pending, 8)
        .then((d) => {
          setHits(
            (d.hits ?? []).map((h: any) => ({
              id: h.id,
              path: h.heading || h.path,
              snippet: h.text,
              bm25: Number(h.bm25 ?? 0),
              vector: Number(h.vector ?? 0),
              rerank: Number(h.score ?? 0),
              score: Number(h.score ?? 0),
              note: h.path,
              docId: h.documentId })),
          )
        })
        .catch(() => {})
    }
    loadLive()
    void loadTopics()
    api.profiles().then((d) => setAllProfiles(d.profiles ?? [])).catch(() => setAllProfiles([]))
    api.webSnapshots().then((d) => setWebSnaps(d.snapshots ?? [])).catch(() => setWebSnaps([]))
    api.kbEvalSets().then((d) => { setEvalSets(d.sets ?? []); setEvalRuns(d.runs ?? []) }).catch(() => {})
  }, [loadLive, loadTopics])
  const syncInbox = async () => {
    try {
      const out = await api.syncKb()
      await loadLive()
      toast({ title: '目录同步完成', desc: `扫描 ${out.scanned} · 导入 ${out.imported} · 跳过 ${out.skipped}`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '目录同步失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }
  const syncSharedInbox = async () => {
    try {
      const out = await api.syncSharedKb()
      await loadLive()
      toast({ title: '共享目录同步完成', desc: `扫描 ${out.scanned} · 导入 ${out.imported} · 跳过 ${out.skipped}`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '共享目录同步失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }
  const runReindex = async (
    scope: 'private' | 'shared',
    id: string | undefined,
    start: () => Promise<{ job: ReindexJob }>,
    status: () => Promise<{ job: ReindexJob | null }>,
    okTitle: string,
  ) => {
    if (reindexJob) return
    setReindexJob({ scope, id, done: 0, total: 0 })
    try {
      let job = (await start()).job
      setReindexJob({ scope, id, done: job.done, total: job.total })
      while (job.status === 'running') {
        await new Promise((r) => setTimeout(r, 1000))
        const next = (await status()).job
        if (!next) throw new Error('reindex job lost (server restarted?)')
        job = next
        setReindexJob({ scope, id, done: job.done, total: job.total })
      }
      if (job.status === 'failed') throw new Error(job.error ?? 'unknown error')
      await loadLive()
      toast({ title: okTitle, desc: `${job.chunks ?? job.total} 个片段 · FTS5 + 本地向量`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '同步失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setReindexJob(null)
    }
  }
  const reindexShared = (c: any) =>
    runReindex('shared', c.id, () => api.reindexShared(c.id), () => api.reindexSharedStatus(), '共享索引已重建')
  const reindexAll = () =>
    runReindex('private', undefined, () => api.reindexKb(), () => api.reindexKbStatus(), '本地索引已重建')
  const openAudit = async (c: any) => {
    setAuditCollection(c)
    setAuditOpen(true)
    try {
      const out = await api.kbAudit(c.id)
      setAuditRows(out.audit ?? [])
    } catch (err: any) {
      toast({ title: '审计读取失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }
  const openAcl = async (c: any) => {
    setAclCollection(c)
    setAclOpen(true)
    setAddProfile('')
    try {
      const out = await api.kbAcl(c.id)
      setAclRows(out.acl ?? [])
    } catch (err: any) {
      toast({ title: '权限读取失败', desc: String(err?.message ?? err).slice(0, 140) })
    }
  }
  const changeAcl = async (profileId: string, permission: 'use' | 'edit' | 'admin') => {
    if (!aclCollection) return
    setAclBusy(true)
    try {
      await api.kbSetAcl(aclCollection.id, profileId, permission)
      const out = await api.kbAcl(aclCollection.id)
      setAclRows(out.acl ?? [])
      await loadLive()
      toast({ title: '共享权限已更新', desc: `${profileId} → ${permission}`, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '权限更新失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setAclBusy(false)
    }
  }
  const removeAcl = async (profileId: string) => {
    if (!aclCollection) return
    setAclBusy(true)
    try {
      await api.kbRemoveAcl(aclCollection.id, profileId)
      const out = await api.kbAcl(aclCollection.id)
      setAclRows(out.acl ?? [])
      await loadLive()
      toast({ title: '已移除共享权限', desc: profileId, tone: 'ok' })
    } catch (err: any) {
      toast({ title: '移除失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setAclBusy(false)
    }
  }
  // Storage figures were three literals (2.4 GB / 624 MB / 188 MB). Derive them: text bytes
  // from the chunk sizes the KB reports, the vector index from dims × chunks × 4, and the
  // database size from /system/storage.
  const [dbBytes, setDbBytes] = useState(0)
  useEffect(() => {
    api.storage().then((d: any) => setDbBytes(Number(d?.total ?? 0))).catch(() => setDbBytes(0))
  }, [])
  const textBytes = Number(live?.stats?.avgChars ?? 0) * Number(live?.stats?.chunks ?? 0) * 3
  const vectorDims = Number(live?.embed?.identity?.dims ?? 0)
  const vectorBytes = vectorDims ? Number(live?.stats?.chunks ?? 0) * vectorDims * 4 : 0
  const fmtKb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round(n)} B`)
  const pct = (part: number, whole: number) => (whole > 0 ? Math.max(2, Math.round((part / whole) * 100)) : 0)

  const displayCollections = useMemo<any[]>(() => {
    if (live?.collections?.length) {
      return live.collections.map((c: any) => ({
        id: c.id,
        name: c.name,
        desc: c.description,
        sources: c.documents,
        chunks: c.chunks,
        shared: Boolean(c.shared),
        owner: c.owner,
        permission: c.permission,
        acl: c.acl ?? (c.shared ? '可检索' : '仅自己') }))
    }
    return []
  }, [live])
  const activeShared = useMemo(
    () => displayCollections.find((c: any) => c.id === activeCollection && c.shared) ?? null,
    [displayCollections, activeCollection],
  )
  useEffect(() => {
    if (!activeShared) {
      setSharedDocs([])
      return
    }
    api.sharedDocuments(activeShared.id).then((d) => setSharedDocs(d.documents ?? [])).catch(() => setSharedDocs([]))
  }, [activeShared])
  const liveSources = useMemo<KbSource[]>(() => {
    if (activeShared) {
      return sharedDocs.map((d: any) => {
        const ext = String(d.path).split('.').pop()?.toLowerCase()
        const type = ext === 'py' ? 'py' : ext === 'jsonl' ? 'jsonl' : ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'docx' : ext === 'html' ? 'html' : 'md'
        return {
          id: d.id,
          name: d.title,
          type: type as KbSource['type'],
          collection: d.collection_name ?? d.collection_id,
          size: d.bytes ? `${Math.max(1, Math.round(d.bytes / 1024))} KB` : '—',
          chunks: d.chunks ?? 0,
          status: 'synced',
          updated: new Date(d.imported_at).toLocaleDateString('zh-CN') }
      })
    }
    if (!live?.documents?.length) return []
    return live.documents
      .filter((d: any) => activeCollection === 'all' || d.collection_id === activeCollection)
      .map((d: any) => {
        const coll = displayCollections.find((c) => c.id === d.collection_id)
        const ext = String(d.path).split('.').pop()?.toLowerCase()
        const type = ext === 'py' ? 'py' : ext === 'jsonl' ? 'jsonl' : ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'docx' : ext === 'html' ? 'html' : 'md'
        return {
          id: d.id,
          name: d.title,
          type: type as KbSource['type'],
          collection: coll?.name ?? d.collection_id,
          size: d.bytes ? `${Math.max(1, Math.round(d.bytes / 1024))} KB` : '—',
          chunks: d.chunks ?? 0,
          status: 'synced',
          updated: new Date(d.imported_at).toLocaleDateString('zh-CN') }
      })
  }, [live, activeCollection, displayCollections, activeShared, sharedDocs])
  const sources = liveSources
  const lastSync = useMemo(() => {
    const docs = activeShared
      ? sharedDocs
      : (live?.documents ?? []).filter((d: any) => activeCollection === 'all' || d.collection_id === activeCollection)
    const times = docs.map((d: any) => Date.parse(d.imported_at)).filter((n: number) => Number.isFinite(n))
    return times.length ? new Date(Math.max(...times)).toLocaleDateString('zh-CN') : null
  }, [live, activeCollection, activeShared, sharedDocs])
  const runImport = async () => {
    setImporting(true)
    setImportStep(1)
    try {
      if (importUrl.trim()) {
        const out = await api.kbImportUrl({ url: importUrl.trim(), collectionId: targetCollection })
        setImportResult(out)
        setImportStep(4)
        await loadLive()
        toast({ title: '网址导入完成', desc: `${out.snapshot} · ${out.chunks} 个片段`, tone: 'ok' })
        return
      }
      if (importFile) {
        const out = activeShared ? await api.importSharedFile(importFile, activeShared.id, cloudOcr) : await api.kbImportFile(importFile, targetCollection, cloudOcr)
        setImportResult(out)
        setImportStep(4)
        await loadLive()
        if (activeShared) {
          const d = await api.sharedDocuments(activeShared.id)
          setSharedDocs(d.documents ?? [])
        }
        toast({ title: '文件导入完成', desc: `${out.format} · ${out.chunks.length} 个片段`, tone: 'ok' })
        return
      }
      if (importContent.trim()) {
        const title = importTitle.trim() || importContent.match(/^#\s+(.+)$/m)?.[1]?.trim() || __t('未命名笔记')
        const path = importPath.trim() || `${activeShared ? activeShared.id : targetCollection}/${title}.md`
        setImportTitle(title)
        setImportPath(path)
        const out = activeShared
          ? await api.importSharedDocument({ collectionId: activeShared.id, path, title, content: importContent })
          : await api.kbImport({ collectionId: targetCollection, path, title, content: importContent })
        setImportResult(out)
        setImportStep(4)
        await loadLive()
        if (activeShared) {
          const d = await api.sharedDocuments(activeShared.id)
          setSharedDocs(d.documents ?? [])
        }
        toast({ title: '导入完成', desc: `已写入 ${out.chunks.length} 个片段，并建立 FTS5 索引。`, tone: 'ok' })
      } else {
        toast({ title: '没有可导入的内容', desc: '请选择文件、粘贴 Markdown 或填写网址。' })
      }
    } catch (err: any) {
      toast({ title: '导入失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setImporting(false)
    }
  }
  const runSearch = async () => {
    setSearching(true)
    const started = performance.now()
    try {
      const out = await api.kbSearch(query, 8, activeCollection === 'all' ? undefined : activeCollection)
      const mapped: KbSearchHit[] = (out.hits ?? []).map((h: any) => ({
        id: h.id,
        path: h.heading || h.path,
        snippet: h.text,
        bm25: Number(h.bm25 ?? h.score ?? 0),
        vector: Number(h.vector ?? h.score ?? 0),
        rerank: Number(h.score ?? 0),
        score: Number(h.score ?? 0),
        note: h.path,
        docId: h.documentId }))
      setHits(mapped)
      toast({ title: '检索完成', desc: `混合检索命中 ${mapped.length} 条 · ${Math.round(performance.now() - started)}ms · FTS5 + 本地向量` })
    } catch (err: any) {
      toast({ title: '检索失败', desc: String(err?.message ?? err).slice(0, 140) })
    } finally {
      setSearching(false)
    }
  }
  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">{__t('知识库')} · {displayCollections.length} {__t('个集合')}</div>
          <h1 className="page-title">知识库</h1>
          <p className="page-sub">
            结构感知切分、混合检索、引用可回跳。导入后自动增量同步，命令行与界面使用同一条管线。
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Search size={14} />} onClick={() => document.getElementById('kb-search')?.scrollIntoView({ behavior: 'smooth' })}>
            检索调试
          </Button>
          <Button variant="primary" icon={<Upload size={14} />} onClick={() => setImportOpen(true)}>
            导入资料
          </Button>
        </div>
      </div>
      <div className="stat-strip">
        <div className="stat-cell">
          <div className="slice-label">来源文件</div>
          <div className="stat-value">{live?.stats?.documents ?? 0}</div>
          <div className="hint">Markdown · PDF · DOCX · HTML · 源码</div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">知识片段</div>
          <div className="stat-value">{(live?.stats?.chunks ?? 0).toLocaleString()}</div>
          <div className="hint">
            {live?.stats?.chunks ? __tf('平均 {n} 字 · 结构感知切分', { n: live.stats.avgChars ?? 0 }) : __t('还没有片段')}
          </div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">向量化</div>
          <div className="stat-value">
            {live?.stats?.chunks ? Math.round(((live.stats.indexed ?? 0) / live.stats.chunks) * 100) : 0}
            <span className="unit">%</span>
          </div>
          <div className="hint">
            {live?.stats?.chunks
              ? live.stats.pending > 0
                ? __tf('{n} 个片段待补', { n: live.stats.pending })
                : __t('全部已向量化')
              : __t('还没有片段')}
          </div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">{__t('向量引擎')}</div>
          <div className="stat-value" style={{ fontSize: 18 }}>
            {embed?.identity?.kind === 'onnx' ? 'bge / ONNX' : embed?.identity?.kind === 'command' ? '命令' : '哈希'}
            <span className="unit">{embed?.identity?.dims ? `${embed.identity.dims} ${__t('维')}` : ''}</span>
          </div>
          <div className="hint">
            {embed?.mismatch
              ? '索引维度与当前模型不一致，请重建索引'
              : embed?.identity?.kind === 'onnx'
                ? __t('语义检索已启用')
                : '语义能力弱，建议安装 bge-small-zh 后重建索引'}
          </div>
        </div>
        <div className="stat-cell">
          <div className="slice-label">检索质量</div>
          <div className="stat-value">
            {evalResult ? evalResult.mrr.toFixed(2) : '—'}<span className="unit">MRR</span>
          </div>
          <div className="hint">
            {evalResult ? `${evalResult.queries} 条标注查询 · recall@${evalResult.topK} ${(evalResult.recall * 100).toFixed(0)}%` : __t('尚未评测 · 点击「评测检索」')}
          </div>
        </div>
      </div>
      <div className="collection-grid">
        <button
          className={`coll-card ${activeCollection === 'all' ? 'selected' : ''}`}
          onClick={() => setActiveCollection('all')}
        >
          <div className="coll-top">
            <span className="coll-icon">
              <Library size={14} />
            </span>
            <Chip tone="brass">全部</Chip>
          </div>
          <div>
            <div className="coll-name">全部来源</div>
            <div className="coll-desc">跨集合统一检索，面试时按场选择范围</div>
          </div>
          <div className="coll-foot">
            <span>{__tf('{n} 个来源', { n: live?.stats?.documents ?? 0 })}</span>
            <span>·</span>
            <span>{(live?.stats?.chunks ?? 0).toLocaleString()} {__t('片段')}</span>
          </div>
        </button>
        {displayCollections.map((c) => (
          <button
            key={c.id}
            className={`coll-card ${activeCollection === c.id ? 'selected' : ''}`}
            onClick={() => setActiveCollection(c.id)}
          >
            <div className="coll-top">
              <span className="coll-icon">
                <Folder size={14} />
              </span>
              {c.shared ? (
                <Chip tone="info">
                  <Users size={10} /> 共享
                </Chip>
              ) : (
                <Chip>私有</Chip>
              )}
            </div>
            <div>
              <div className="coll-name">{__t(c.name)}</div>
              <div className="coll-desc">{__t(c.desc)}</div>
            </div>
            <div className="coll-foot">
              <span>{__tf('{n} 个来源', { n: c.sources })}</span>
              <span>·</span>
              <span>{c.chunks.toLocaleString()} {__t('片段')}</span>
              <span className="share">
                {__t(c.acl ?? '仅自己')}
              </span>
            </div>
            {c.shared && (
              <span className="row gap-3" style={{ marginTop: 6 }}>
                <span
                  className="section-link"
                  style={{ fontSize: 9 }}
                  onClick={(e) => {
                    e.stopPropagation()
                    openAudit(c)
                  }}
                >
                  {__t('审计')}
                </span>
                {c.permission === 'admin' && (
                  <>
                    <span
                      className="section-link"
                      style={{ fontSize: 9 }}
                      onClick={(e) => {
                        e.stopPropagation()
                        syncSharedInbox()
                      }}
                    >
                      {__t('同步目录')}
                    </span>
                    <span
                      className="section-link"
                      style={{ fontSize: 9 }}
                      onClick={(e) => {
                        e.stopPropagation()
                        reindexShared(c)
                      }}
                    >
                      {reindexJob?.scope === 'shared' && reindexJob.id === c.id
                        ? __tf('重建中 {done}/{total}', { done: reindexJob.done, total: reindexJob.total })
                        : __t('同步索引')}
                    </span>
                    <span
                      className="section-link"
                      style={{ fontSize: 9 }}
                      onClick={async (e) => {
                        e.stopPropagation()
                        try {
                          const out = await api.sharedCollectionHistory(c.id)
                          setHistoryRows(out.versions ?? [])
                          setHistoryCollection(c)
                        } catch (err: any) {
                          toast({ title: '历史读取失败', desc: String(err?.message ?? err).slice(0, 140) })
                        }
                      }}
                    >
                      历史
                    </span>
                    <span
                      className="section-link"
                      style={{ fontSize: 9 }}
                      onClick={(e) => {
                        e.stopPropagation()
                        openAcl(c)
                      }}
                    >
                      管理权限
                    </span>
                  </>
                )}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="kb-grid">
        <div className="card">
          <div className="card-head">
            <div>
              <div className="card-title">
                {activeCollection === 'all' ? __t('全部来源') : __t(displayCollections.find((c) => c.id === activeCollection)?.name ?? '')}
              </div>
              <div className="card-sub">
                {lastSync ? __tf('{n} 个来源 · 最近入库 {d}', { n: sources.length, d: lastSync }) : __tf('{n} 个来源', { n: sources.length })}
              </div>
            </div>
            <div className="row gap-2">
              <Button size="sm" variant="ghost" icon={<Upload size={12} />} onClick={syncInbox}>
                {__t('同步目录')}
              </Button>
              <Button size="sm" variant="ghost" icon={<RefreshCw size={12} />} loading={reindexJob?.scope === 'private'} onClick={reindexAll}>
                {reindexJob?.scope === 'private'
                  ? __tf('重建中 {done}/{total}', { done: reindexJob.done, total: reindexJob.total })
                  : __t('同步全部')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={evalBusy}
                onClick={async () => {
                  const golden = hits.slice(0, 5).map((h: any) => ({ query: h.heading ?? h.path ?? 'Redis', relevant: [h.id] }))
                  if (!golden.length) {
                    toast({ title: '先执行一次检索', desc: '用当前命中构造标注集。' })
                    return
                  }
                  setEvalBusy(true)
                  try {
                    const out = await api.evalKb(golden, 5, activeCollection === 'all' ? undefined : activeCollection)
                    setEvalResult(out.eval)
                    const saved = await api.saveKbEvalSet({ name: `检索标注 ${new Date().toLocaleString('zh-CN', { hour12: false })}`, collectionId: activeCollection === 'all' ? undefined : activeCollection, golden })
                    await api.runKbEvalSet(saved.set.id, 5)
                    const sets = await api.kbEvalSets()
                    setEvalSets(sets.sets ?? [])
                    setEvalRuns(sets.runs ?? [])
                    toast({ title: '检索评测完成', desc: `recall ${(out.eval.recall * 100).toFixed(0)}% · MRR ${out.eval.mrr.toFixed(2)}`, tone: 'ok' })
                  } catch (err: any) {
                    toast({ title: '评测失败', desc: String(err?.message ?? err).slice(0, 140) })
                  } finally {
                    setEvalBusy(false)
                  }
                }}
              >
                {__t('评测检索')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={goldenBusy}
                onClick={async () => {
                  setGoldenBusy(true)
                  try {
                    const out = await api.kbGoldenRebuild(60)
                    if (!out.ok) {
                      toast({ title: '基准集没建成', desc: String(out.error ?? '').slice(0, 120) })
                      return
                    }
                    const sets = await api.kbEvalSets()
                    setEvalSets(sets.sets ?? [])
                    setEvalRuns(sets.runs ?? [])
                    if (out.run) setEvalResult(out.run)
                    toast({
                      title: '基准集已重建并跑分',
                      desc: __tf('{n} 条标题查询 · recall@5 {r}% · MRR {m}', {
                        n: out.build.queries,
                        r: ((out.run?.recall ?? 0) * 100).toFixed(1),
                        m: (out.run?.mrr ?? 0).toFixed(3),
                      }),
                      tone: 'ok',
                    })
                  } catch (err: any) {
                    toast({ title: '重建失败', desc: String(err?.message ?? err).slice(0, 140) })
                  } finally {
                    setGoldenBusy(false)
                  }
                }}
              >
                {__t('重建基准集')}
              </Button>
              <Button size="sm" variant="outline" icon={<Upload size={12} />} onClick={() => setImportOpen(true)}>
                添加来源
              </Button>
            </div>
          </div>
          {evalRuns.length > 0 && (
            <div style={{ padding: '8px 16px 4px', borderBottom: '1px dashed var(--line)' }}>
              <div className="tiny" style={{ marginBottom: 4 }}>{__t('最近检索评测')}</div>
              {evalRuns.slice(0, 3).map((r) => (
                <div className="row gap-3 tiny" key={r.id} style={{ padding: '2px 0' }}>
                  <span className="mono">{new Date(r.created_at).toLocaleString('zh-CN', { hour12: false })}</span>
                  <span>recall {(Number(r.recall) * 100).toFixed(1)}%</span>
                  <span>MRR {Number(r.mrr).toFixed(3)}</span>
                  <span className="grow">{r.name ?? r.set_id}</span>
                  {r.set_id && (
                    <button
                      className="section-link"
                      style={{ fontSize: 9 }}
                      onClick={async () => {
                        try {
                          const out = await api.runKbEvalSet(r.set_id, 5)
                          const sets = await api.kbEvalSets()
                          setEvalRuns(sets.runs ?? [])
                          setEvalResult(out)
                          toast({ title: '重跑完成', desc: `${out.setName} · MRR ${out.mrr.toFixed(3)}`, tone: 'ok' })
                        } catch (err: any) {
                          toast({ title: '重跑失败', desc: String(err?.message ?? err).slice(0, 140) })
                        }
                      }}
                    >
                      重跑
                    </button>
                  )}
                  {r.set_id && (
                    <button
                      className="section-link"
                      style={{ fontSize: 9 }}
                      onClick={async () => {
                        if (!(await confirm({ title: '删除该标注集及其评测历史？', danger: true, confirmLabel: '删除' }))) return
                        try {
                          await api.deleteKbEvalSet(r.set_id)
                          const sets = await api.kbEvalSets()
                          setEvalRuns(sets.runs ?? [])
                          setEvalSets(sets.sets ?? [])
                          toast({ title: '标注集已删除', tone: 'ok' })
                        } catch (err: any) {
                          toast({ title: '删除失败', desc: String(err?.message ?? err).slice(0, 140) })
                        }
                      }}
                    >
                      删除
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>来源</th>
                  <th>集合</th>
                  <th>大小</th>
                  <th>片段</th>
                  <th>状态</th>
                  <th>更新时间</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <div className="source-cell">
                        <span className="source-icon">
                          {s.type === 'pdf' || s.type === 'docx' ? (
                            <FileText size={12} />
                          ) : s.type === 'html' ? (
                            <Globe2 size={12} />
                          ) : s.type === 'py' || s.type === 'jsonl' ? (
                            <FileCode2 size={12} />
                          ) : (
                            <FileText size={12} />
                          )}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div
                            className="cell-title truncate"
                            style={{ maxWidth: 320, cursor: 'pointer' }}
                            onClick={async () => {
                              try {
                                if (activeShared) {
                                  const out = await api.sharedDocumentChunks(s.id)
                                  setDocView({ id: s.id, title: s.name })
                                  setDocChunks(out.chunks ?? [])
                                } else {
                                  const out = await api.documentChunks(s.id)
                                  setDocView(out.document)
                                  setDocChunks(out.chunks ?? [])
                                }
                              } catch (err: any) {
                                toast({ title: '读取片段失败', desc: String(err?.message ?? err).slice(0, 140) })
                              }
                            }}
                          >
                            {s.name}
                          </div>
                          <div className="cell-sub row gap-2">
                            <span className={`type-badge ${s.type}`}>{typeLabels[s.type]}</span>
                            <span>{s.size}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="muted">{__t(s.collection)}</td>
                    <td className="mono muted" style={{ fontSize: 10.5 }}>{s.size}</td>
                    <td className="mono">{s.chunks}</td>
                    <td>
                      {s.status === 'synced' && (
                        <span className="sync-state">
                          <span className="status-dot ok" /> 已同步
                        </span>
                      )}
                      {s.status === 'indexing' && (
                        <span className="sync-state run">
                          <span className="spinner" style={{ width: 10, height: 10 }} /> 索引中
                        </span>
                      )}
                      {s.status === 'pending' && (
                        <span className="sync-state" style={{ color: 'var(--ink-3)' }}>
                          <span className="status-dot idle" /> 待向量化
                        </span>
                      )}
                      {s.status === 'failed' && (
                        <span className="sync-state err">
                          <span className="status-dot bad" /> 解析失败
                        </span>
                      )}
                    </td>
                    <td className="muted" style={{ fontSize: 10.5 }}>{__t(s.updated)}</td>
                    <td>
                      <button
                        className="icon-btn"
                        aria-label="更多"
                        style={{ width: 26, height: 26 }}
                        onClick={async () => {
                          if (!live) {
                            toast({ title: '后端未连接', desc: '无法执行来源操作，请先启动 Agent Host。' })
                            return
                          }
                          if (activeShared && activeShared.permission !== 'admin') {
                            toast({ title: '没有权限', desc: '只有共享集合管理员可以移除来源。' })
                            return
                          }
                          if (!(await confirm({ title: `移除来源「${s.name}」？`, desc: '会同时删除其片段与索引。', danger: true, confirmLabel: '移除' }))) return
                          try {
                            if (activeShared) {
                              await api.deleteSharedDocument(s.id)
                              setSharedDocs((prev) => prev.filter((d) => d.id !== s.id))
                            } else {
                              await api.deleteKbDocument(s.id)
                              await loadLive()
                            }
                            toast({ title: '来源已移除', desc: '片段与 FTS5 索引已同步删除。', tone: 'ok' })
                          } catch (err: any) {
                            toast({ title: '移除失败', desc: String(err?.message ?? err).slice(0, 140) })
                          }
                        }}
                      >
                        <MoreHorizontal size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {activeCollection !== 'all' && (
            <div style={{ padding: '12px 20px', borderTop: '1px solid var(--line)' }} className="row-between">
              <span className="tiny">
                {displayCollections.find((c) => c.id === activeCollection)?.shared
                  ? '共享集合：你当前拥有「使用」权限，可检索与出题，但不能修改来源。'
                  : '私有集合：仅本 Profile 可见，可随时移除或重建索引。'}
              </span>
              <button className="section-link" onClick={() => toast({ title: '权限与可见范围', desc: '共享集合由所有者设置可见 Profile、使用 / 编辑 / 管理权限，并可转交所有权。' })}>
                集合设置 <ChevronRight size={12} />
              </button>
            </div>
          )}
        </div>
        <div className="col gap-4">
          <div className="card">
            <div className="card-head" style={{ padding: '16px 18px' }}>
              <div>
                <div className="card-title">{__t('考点')}</div>
                <div className="card-sub">
                  {topicTree
                    ? __tf('{themes} 个主题 · {topics} 个考点', { themes: topicTree.themes.length, topics: topicTree.total })
                    : __t('由知识库自动抽取')}
                </div>
              </div>
              <Chip tone={topicTree?.pending ? 'warn' : 'neutral'}>
                {topicTree?.pending ? __tf('{n} 条待确认', { n: topicTree.pending }) : __t('已同步')}
              </Chip>
            </div>
            <div className="card-body" style={{ padding: '4px 18px 14px' }}>
              {/* Theme tree: the shape of the corpus, expandable so 700 points stay browsable. */}
              <div className="col gap-1" style={{ marginBottom: 10 }}>
                {(topicTree?.themes ?? []).slice(0, 6).map((g: any) => (
                  <div key={g.theme}>
                    <button
                      className="row-between"
                      style={{ width: '100%', background: 'none', border: 0, padding: '4px 0', cursor: 'pointer' }}
                      onClick={() => setOpenTheme(openTheme === g.theme ? null : g.theme)}
                      aria-expanded={openTheme === g.theme}
                    >
                      <span className="tiny" style={{ color: 'var(--ink-1)' }}>
                        {openTheme === g.theme ? '▾' : '▸'} {g.theme}
                      </span>
                      <span className="tiny" style={{ color: 'var(--ink-4)' }}>{g.total}</span>
                    </button>
                    {openTheme === g.theme && (
                      <div className="row" style={{ flexWrap: 'wrap', gap: 4, padding: '2px 0 6px 10px' }}>
                        {g.topics.slice(0, 10).map((t: any) => (
                          <span key={t.id} className="chip" title={(t.sources ?? []).map((x: any) => x.heading).slice(0, 3).join(' / ')}>
                            {t.displayName || t.name}
                            <span className="tiny" style={{ marginLeft: 5, opacity: 0.6 }}>{t.chunks}</span>
                          </span>
                        ))}
                        {g.total > 10 && <span className="tiny" style={{ color: 'var(--ink-4)' }}>{__tf('还有 {n} 个', { n: g.total - 10 })}</span>}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {topicTree?.pending ? (
                <div className="col gap-2">
                  <div className="row-between">
                    <div className="tiny" style={{ color: 'var(--ink-3)' }}>
                      {__t('系统把标题相近的考点合并了；下面这些还需要你确认。')}
                    </div>
                  </div>
                  {topicMerges.slice(0, 3).map((m) => (
                    <div key={m.id} className="list-row" style={{ padding: '6px 0' }}>
                      <div className="grow">
                        <div className="tiny" style={{ color: 'var(--ink-1)' }}>
                          {__tf('{from} → {into}', { from: m.fromName.slice(0, 16), into: m.intoName.slice(0, 16) })}
                          <span className="tiny" style={{ marginLeft: 6, color: 'var(--ink-4)' }}>{Math.round(m.score * 100)}%</span>
                        </div>
                        <div className="tiny" style={{ color: 'var(--ink-4)' }}>{__t(m.reason)}</div>
                      </div>
                      <button className="section-link" onClick={() => decideMerge(m.id, true)}>{__t('合并')}</button>
                      <button className="section-link" onClick={() => decideMerge(m.id, false)}>{__t('忽略')}</button>
                    </div>
                  ))}
                  <button className="section-link" onClick={mergeAllHigh} disabled={topicBusy}>
                    {__tf('一键合并全部高置信（{n}%+）', { n: 80 })}
                  </button>
                </div>
              ) : (
                <div className="tiny">
                  {topicTree?.stored
                    ? __t('考点已物化并可编辑；重建不会丢失你改过的名字与合并。')
                    : __t('还没有建立考点索引，重建后会按主题聚合。')}
                </div>
              )}

              {recentMerges.length > 0 && (
                <div className="col gap-1" style={{ marginTop: 8 }}>
                  <div className="tiny" style={{ color: 'var(--ink-4)' }}>{__t('最近合并')}</div>
                  {recentMerges.map((m) => (
                    <div key={m.id} className="row-between">
                      <span className="tiny" style={{ color: 'var(--ink-3)' }}>
                        {m.fromName.slice(0, 14)} → {m.intoName.slice(0, 14)}
                      </span>
                      <button className="section-link" onClick={() => undoMergeById(m.id)}>{__t('撤销')}</button>
                    </div>
                  ))}
                </div>
              )}

              {proposal && (
                <div className="callout" style={{ marginTop: 10, alignItems: 'flex-start' }}>
                  <Sparkles size={13} />
                  <div className="grow">
                    <strong>{__t('模型给出的整理建议（尚未应用）')}</strong>
                    <div className="tiny" style={{ marginTop: 2, color: 'var(--ink-3)' }}>
                      {__tf('合并 {a} 组 · 改名 {b} 个 · 忽略 {c} 个 · 共看到 {d} 个考点', {
                        a: (proposal.groups ?? []).length,
                        b: (proposal.renames ?? []).length,
                        c: (proposal.junk ?? []).length,
                        d: proposal.topicsSent,
                      })}
                    </div>
                    <div className="col gap-1" style={{ marginTop: 6 }}>
                      {(proposal.groups ?? []).slice(0, 3).map((g, i) => (
                        <div key={`g${i}`} className="tiny" style={{ color: 'var(--ink-2)' }}>
                          {__tf('合并为「{name}」', { name: g.name })} · {g.members.length} 个考点
                        </div>
                      ))}
                      {(proposal.renames ?? []).slice(0, 3).map((r, i) => (
                        <div key={`r${i}`} className="tiny" style={{ color: 'var(--ink-2)' }}>
                          {__tf('改名为「{name}」', { name: r.name })}
                        </div>
                      ))}
                      {(proposal.junk ?? []).slice(0, 3).map((j, i) => (
                        <div key={`j${i}`} className="tiny" style={{ color: 'var(--ink-3)' }}>
                          {__tf('忽略：{reason}', { reason: j.reason.slice(0, 30) })}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="col gap-1">
                    <Button size="sm" variant="primary" onClick={() => decideProposal(true)}>
                      {__t('接受')}
                    </Button>
                    <button className="section-link" onClick={() => decideProposal(false)}>
                      {__t('忽略')}
                    </button>
                  </div>
                </div>
              )}

              <div className="row gap-2" style={{ marginTop: 10 }}>
                <Button size="sm" variant="ghost" loading={topicBusy} onClick={rebuildTopicTree}>
                  {__t('重建考点')}
                </Button>
                <Button size="sm" variant="ghost" onClick={openCurate}>
                  {__t('用模型整理')}
                </Button>
                <Button size="sm" variant="ghost" onClick={openHierarchy}>
                  {__t('分层整理')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => navigate('new')}>
                  {__t('去选题')}
                </Button>
              </div>
            </div>
          </div>
          <div className="card card-pad">
            <div className="panel-head">
              <h3>存储与索引</h3>
              <span className="tag-square">LOCAL</span>
            </div>
            <div className="storage-row">
              <div className="storage-head">
                <span className="k">{__t('知识原文')}</span>
                <span className="v">{fmtKb(textBytes)}</span>
              </div>
              <div className="progress sm">
                <div className="progress-bar info" style={{ width: `${pct(textBytes, Math.max(textBytes, dbBytes))}%` }} />
              </div>
            </div>
            <div className="storage-row">
              <div className="storage-head">
                <span className="k">{__t('向量索引（估算）')}</span>
                <span className="v">{fmtKb(vectorBytes)}</span>
              </div>
              <div className="progress sm">
                <div className="progress-bar" style={{ width: `${pct(vectorBytes, Math.max(textBytes, vectorBytes, dbBytes))}%` }} />
              </div>
            </div>
            <div className="storage-row">
              <div className="storage-head">
                <span className="k">{__t('数据目录合计')}</span>
                <span className="v">{fmtKb(dbBytes)}</span>
              </div>
              <div className="progress sm">
                <div className="progress-bar ok" style={{ width: `${pct(dbBytes, Math.max(textBytes, vectorBytes, dbBytes))}%` }} />
              </div>
            </div>
            <div className="callout" style={{ marginTop: 4, fontSize: 10 }}>
              <HardDrive size={13} /> 向量索引与全文索引都在本机，备份只需拷贝 Profile 目录。
            </div>
          </div>
        </div>
      </div>
      <div className="card console" id="kb-search">
        <div className="card-head">
          <div>
            <div className="card-title">检索调试</div>
            <div className="card-sub">混合检索（BM25 + 向量）+ 重排 · 仅管理员与本人可见</div>
          </div>
          <Chip tone="ok">
            <Database size={10} /> FTS5 + 本地向量
          </Chip>
        </div>
        <div className="card-body">
          <div className="console-query">
            <Search size={15} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入一个查询，看看面试官会召回哪些片段"
              onKeyDown={(e) => e.key === 'Enter' && runSearch()}
            />
            {searching ? <span className="spinner" /> : <span className="kbd">↵</span>}
          </div>
          <div className="console-opts">
            <Chip tone="brass">hybrid</Chip>
            <Chip>topK 8</Chip>
            <Chip>集合：{activeCollection === 'all' ? '全部' : displayCollections.find((c) => c.id === activeCollection)?.name}</Chip>
            <span className="row gap-2 tiny" style={{ marginLeft: 'auto' }}>
              重排
              <Toggle on={rerank} onChange={setRerank} label="重排" />
            </span>
          </div>
          <div className="retrieval-results">
            {hits.map((h, i) => (
              <button className="ret-result" key={h.id} onClick={() => setHit(h)} style={{ textAlign: 'left' }}>
                <div className="ret-top">
                  <span className="ret-rank">#{i + 1}</span>
                  <span className="tag-square" style={{ color: 'var(--info)' }}>
                    {h.id}
                  </span>
                  <span className="ret-path">{h.path}</span>
                  {h.note && <Chip tone="ok">{h.note}</Chip>}
                  <span className="ret-score">
                    <span>BM25 {h.bm25.toFixed(2)}</span>
                    <span>向量 {h.vector.toFixed(2)}</span>
                    {rerank && <span>重排 {h.rerank.toFixed(2)}</span>}
                    <span className="total">→ {h.score.toFixed(2)}</span>
                  </span>
                </div>
                <div className="ret-snippet">{h.snippet}</div>
                <div className="score-stack">
                  <span className="score-pill">
                    融合
                    <i style={{ ['--w' as string]: `${h.score * 100}%` } as CSSProperties} />
                  </span>
                  <span className="score-pill">引用可回跳</span>
                  <span className="score-pill">点击查看片段</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div style={{ marginTop: 16 }}>
        <Callout tone="info" icon={<Info size={14} />}>
          检索范围 = 本场选择的私有集合 + 有权限的共享集合，两路结果统一融合。溯源中会标明片段来自共享库还是私有库。
        </Callout>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <div>
            <div className="card-title">网页快照</div>
            <div className="card-sub">联网检索抓取的正文只存本机，引用 ID 以 W 开头</div>
          </div>
          <Chip>{webSnaps.length}</Chip>
        </div>
        <div className="card-body" style={{ paddingTop: 6 }}>
          {webSnaps.map((w) => (
            <button
              key={w.id}
              className="list-row"
              style={{ width: '100%', textAlign: 'left' }}
              onClick={async () => {
                try {
                  const out = await api.webSnapshot(w.id)
                  setWebSnap(out.snapshot)
                } catch (err: any) {
                  toast({ title: '快照读取失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              <span className="tag-square" style={{ color: 'var(--info)' }}>{w.id}</span>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="cell-title truncate">{w.title}</div>
                <div className="cell-sub truncate">{w.url}</div>
              </div>
              <span className="tiny">{w.chars} 字</span>
              <ChevronRight size={12} />
            </button>
          ))}
          {webSnaps.length === 0 && <div className="tiny">还没有网页快照。面试官使用 web.fetch 后会出现在这里。</div>}
        </div>
      </div>
      <Modal
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        title={`${auditCollection?.name ?? ''} · 变更审计`}
        subtitle="共享库导入与 ACL 变更记录，按时间倒序。"
        width="wide"
        footer={<Button variant="outline" onClick={() => setAuditOpen(false)}>关闭</Button>}
      >
        <div className="row gap-2" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
          <span className="tiny grow">{auditRows.length} 条变更</span>
          {(['all', 'import', 'delete', 'acl', 'reindex', 'restore'] as const).map((a) => (
            <button
              key={a}
              className="chip"
              style={{ cursor: 'pointer', opacity: auditAction === a ? 1 : 0.6 }}
              onClick={() => setAuditAction(a)}
            >
              {a === 'all' ? '全部' : a}
            </button>
          ))}
          <Button
            size="sm"
            variant="outline"
            icon={<Download size={12} />}
            onClick={async () => {
              try {
                const blob = await api.exportKbAudit(auditCollection?.id)
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url
                a.download = `InterviewForge_kb_audit_${new Date().toISOString().slice(0, 10)}.csv`
                a.click()
                URL.revokeObjectURL(url)
                toast({ title: '共享审计已导出', tone: 'ok' })
              } catch (err: any) {
                toast({ title: '导出失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}
          >
            导出 CSV
          </Button>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>目标</th><th>详情</th></tr></thead>
            <tbody>
              {auditRows
                .filter((a) => auditAction === 'all' || String(a.action).startsWith(auditAction))
                .map((a) => (
                <tr key={a.id}>
                  <td className="mono" style={{ fontSize: 9.5 }}>{new Date(a.at).toLocaleString('zh-CN', { hour12: false })}</td>
                  <td>{a.actor_name ?? a.actor}</td>
                  <td><Chip tone={a.action === 'import' ? 'ok' : a.action === 'acl.remove' ? 'warn' : 'neutral'}>{a.action}</Chip></td>
                  <td className="mono" style={{ fontSize: 9.5 }}>{a.target}</td>
                  <td className="tiny">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {auditRows.length === 0 && <div className="empty">暂无变更记录</div>}
        </div>
      </Modal>
      <Modal
        open={aclOpen}
        onClose={() => setAclOpen(false)}
        title={`${aclCollection?.name ?? ''} · 共享权限`}
        subtitle="只有管理员可以调整成员权限；所有者始终保留 admin，可转交所有权。"
        width="wide"
        footer={<Button variant="outline" onClick={() => setAclOpen(false)}>关闭</Button>}
      >
        <div className="col gap-2">
          {aclRows.map((r) => (
            <div className="row gap-3" key={r.profile_id} style={{ padding: '10px 0', borderBottom: '1px dashed var(--line)' }}>
              <span className="avatar sm brass">{String(r.name ?? r.profile_id).slice(0, 1)}</span>
              <div className="grow">
                <div style={{ fontSize: 12, fontWeight: 550 }}>{r.name ?? r.profile_id}</div>
                <div className="tiny">{r.title ?? r.profile_id}</div>
              </div>
              <Select
                value={r.permission}
                onChange={(v) => changeAcl(r.profile_id, v as any)}
                options={[
                  { value: 'use', label: '只读' },
                  { value: 'edit', label: '可编辑' },
                  { value: 'admin', label: '管理员' },
                ]}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={aclBusy || r.permission === 'admin' && r.profile_id === aclCollection?.owner}
                onClick={() => removeAcl(r.profile_id)}
              >
                移除
              </Button>
            </div>
          ))}
          {aclRows.length === 0 && <div className="empty">暂无成员权限</div>}
        </div>
        <div className="row gap-2" style={{ marginTop: 16 }}>
          <Select
            value={addProfile}
            onChange={setAddProfile}
            options={[
              { value: '', label: '选择 Profile…' },
              ...allProfiles
                .filter((p) => !aclRows.some((r) => r.profile_id === p.id))
                .map((p) => ({ value: p.id, label: `${p.name} · ${p.title ?? p.role}` })),
            ]}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={!addProfile || aclBusy}
            onClick={() => {
              changeAcl(addProfile, 'use')
              setAddProfile('')
            }}
          >
            添加为只读成员
          </Button>
        </div>
        <div className="callout" style={{ marginTop: 14, fontSize: 10 }}>
          use：只读检索；edit：可导入共享资料；admin：可管理成员与权限。ACL 在每次检索、读取与写入时实时校验。
        </div>
      </Modal>
      <Modal
        open={hierOpen}
        onClose={() => !hierBusy && setHierOpen(false)}
        title={__t('把考点分成学科组')}
        subtitle={__t('先用本地向量把相近考点聚成组，再让模型给每组起名。进来的是考点名，不是正文。')}
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setHierOpen(false)} disabled={hierBusy}>
              {__t('取消')}
            </Button>
            {hierResult ? (
              <Button variant="primary" onClick={acceptHierarchyProposal}>
                {__t('接受分层')}
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={hierBusy}
                disabled={!hierPreview?.usesRealEmbedder || !hierPreview?.leavesMachine || (hierPreview?.themes?.length ?? 0) === 0}
                onClick={runHierarchy}
              >
                {__t('开始分组')}
              </Button>
            )}
          </>
        }
      >
        {!hierPreview ? (
          <div className="tiny">{__t('正在统计可分组范围…（本地计算，不联网）')}</div>
        ) : (
          <>
            <div className="tiny" style={{ marginBottom: 8 }}>
              {__tf('共 {n} 个考点，分布在 {m} 个主题里。', { n: hierPreview.totalTopics, m: hierPreview.themes.length })}
            </div>
            {!hierPreview.usesRealEmbedder && (
              <div className="callout" style={{ marginBottom: 10, fontSize: 10 }}>
                {__t('当前嵌入是哈希兜底：按拼写聚类没有意义。请先在「本地模型」启用向量模型。')}
              </div>
            )}
            {hierPreview.usesRealEmbedder && !hierPreview.leavesMachine && (
              <div className="callout" style={{ marginBottom: 10, fontSize: 10 }}>
                {__t('没有可用模型：分组能做，但每组只能用第一个考点名当标题。')}
              </div>
            )}
            {hierResult ? (
              <div className="col gap-1" style={{ maxHeight: 300, overflow: 'auto' }}>
                {hierResult.slice(0, 40).map((g) => (
                  <div key={`${g.theme}-${g.name}`} className="row-between tiny">
                    <span>{g.name}</span>
                    <span style={{ color: 'var(--ink-4)' }}>
                      {g.theme} · {g.members}
                    </span>
                  </div>
                ))}
                {hierResult.length > 40 && <div className="tiny">{__tf('还有 {n} 个组', { n: hierResult.length - 40 })}</div>}
              </div>
            ) : (
              <div className="col gap-1">
                {hierPreview.themes.slice(0, 10).map((t) => (
                  <div key={t.theme} className="row-between tiny">
                    <span>{t.theme}</span>
                    <span style={{ color: 'var(--ink-4)' }}>
                      {t.topics} → {t.clusters} {__t('组')}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {hierPreview.leavesMachine && (
              <div className="callout" style={{ marginTop: 12, fontSize: 10 }}>
                {__tf('外发提示：{provider} / {model} 会收到每个组的成员考点名（不带正文）。', {
                  provider: hierPreview.providerId ?? '—',
                  model: hierPreview.model ?? '—',
                })}
              </div>
            )}
          </>
        )}
      </Modal>
      <Modal
        open={curateOpen}
        onClose={() => !curateBusy && setCurateOpen(false)}
        title={__t('用模型整理考点')}
        subtitle={__t('模型只提出建议：合并、改名或忽略。不会直接改动你的考点，接受前会再次确认。')}
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCurateOpen(false)} disabled={curateBusy}>
              {__t('取消')}
            </Button>
            <Button
              variant="primary"
              loading={curateBusy}
              disabled={!curatePreview?.usesModel || (curatePreview?.topics?.length ?? 0) < 2}
              onClick={runCurate}
            >
              {__t('开始整理')}
            </Button>
          </>
        }
      >
        {!curatePreview ? (
          <div className="tiny">{__t('正在统计会发送的内容…')}</div>
        ) : (
          <div className="col gap-2">
            <div className="tiny" style={{ color: 'var(--ink-1)' }}>
              {__tf('将发送 {n} 个考点名称（共 {total} 个，只发改动最活跃的那一批）', {
                n: curatePreview.topics?.length ?? 0,
                total: curatePreview.total ?? 0,
              })}
            </div>
            <div className="tiny" style={{ color: 'var(--ink-3)' }}>
              {curatePreview.usesModel
                ? __tf('通过 {provider} / {model} 处理——这些考点名称会离开本机。正文、简历与作答不会发送。', {
                    provider: curatePreview.providerId ?? '—',
                    model: curatePreview.model ?? '—',
                  })
                : __t('没有可用的模型 Key：请先在「服务与密钥」配置并切换对话路由。')}
            </div>
            <div className="tiny" style={{ color: 'var(--ink-3)' }}>
              {__t('返回的建议会以卡片形式出现，你可以整体接受或整体忽略；合并之后仍可撤销。')}
            </div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
              {(curatePreview.topics ?? []).slice(0, 8).map((t: any) => (
                <span key={t.id} className="chip">{t.name.slice(0, 14)}</span>
              ))}
              {(curatePreview.topics?.length ?? 0) > 8 && (
                <span className="tiny" style={{ color: 'var(--ink-4)' }}>
                  {__tf('还有 {n} 个', { n: (curatePreview.topics?.length ?? 0) - 8 })}
                </span>
              )}
            </div>
          </div>
        )}
      </Modal>
      <Modal
        open={importOpen}
        onClose={() => !importing && setImportOpen(false)}
        title="导入资料"
        subtitle="统一解析为文档中间表示，再按结构切分。可以在导入后随时重建索引。"
        width="wide"
        footer={
          importing ? undefined : (
            <>
              <Button variant="ghost" onClick={() => setImportOpen(false)}>
                取消
              </Button>
              <Button variant="primary" onClick={runImport} icon={<Upload size={14} />}>
                开始导入
              </Button>
            </>
          )
        }
      >
        <Field label="「扫描件/图片 → 文字」处理方式">
          <div className="switch-row">
            <div className="grow">
              <div className="switch-title">调用 DeepSeek OCR（云端）</div>
              <div className="switch-desc">仅当导入的是图片或扫描版 PDF 时生效；会外发文件、按页计费。默认关闭，用本地方案。</div>
            </div>
            <Toggle on={cloudOcr} onChange={setCloudOcr} label="云端 OCR" />
          </div>
        </Field>
        <Field label="或粘贴网址" hint="抓取正文并生成本地 W 快照后入库。">
          <input className="input mono" value={importUrl} onChange={(e) => setImportUrl(e.target.value)} placeholder="https://example.com/article" />
        </Field>
        <label htmlFor="kb-file-input" className="import-drop" style={{ cursor: 'pointer', display: 'block' }}>
          <Upload size={24} />
          <div style={{ fontSize: 13, fontWeight: 550 }}>{importFile ? importFile.name : '点击选择文件，或直接粘贴 Markdown'}</div>
          <div className="tiny">支持 Markdown、TXT、PDF（文字版）、DOCX</div>
          <div className="import-types">
            {['MD', 'TXT', 'PDF', 'DOCX'].map((t) => (
              <span className="type-badge" key={t}>
                {t}
              </span>
            ))}
          </div>
        </label>
        <input
          id="kb-file-input"
          type="file"
          accept=".md,.markdown,.txt,.pdf,.docx"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null
            setImportFile(f)
            if (f) {
              const name = f.name.replace(/\.[^.]+$/, '')
              setImportTitle(name)
              setImportPath(`${targetCollection}/${f.name}`)
            }
          }}
        />
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 16 }}>
          <Field label="文档标题">
            <input className="input" value={importTitle} onChange={(e) => setImportTitle(e.target.value)} placeholder={__t('留空则取正文一级标题')} />
          </Field>
          <Field label="来源路径" hint="写入知识库的逻辑路径。">
            <input className="input mono" value={importPath} onChange={(e) => setImportPath(e.target.value)} placeholder={__t('留空自动生成')} />
          </Field>
        </div>
        <Field label="Markdown 内容" hint="直接写入本地 Agent Host；按标题层级切分并建立 FTS5 + 本地向量索引。">
          <textarea className="textarea mono" style={{ minHeight: 110, fontSize: 11 }} value={importContent} onChange={(e) => setImportContent(e.target.value)} placeholder={__t('粘贴 Markdown 笔记…')} />
        </Field>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 16 }}>
          <Field label="目标集合">
            <Select
              value={targetCollection}
              onChange={setTargetCollection}
              options={displayCollections.map((c) => ({ value: c.id, label: c.name, meta: c.shared ? '共享' : '私有' }))}
            />
          </Field>
          <Field label="切分策略" hint="当前仅支持结构感知切分：按标题层级、代码块与表格边界切分。">
            <input className="input" value="结构感知切分" disabled />
          </Field>
        </div>
        <div className="tiny" style={{ marginTop: 14, color: 'var(--ink-3)' }}>
          导入后自动建立本地向量索引；inbox 目录由后台任务监听并增量同步。
        </div>
        {importStep > 0 && importResult && (
          <div className="file-progress" style={{ marginTop: 18 }}>
            <span className="source-icon"><FileText size={12} /></span>
            <div className="fp-main">
              <div className="fp-name">{importTitle}</div>
              <div className="fp-meta">
                <span className="type-badge md">MD</span>
                <span className="tiny">{importPath}</span>
                <span className="tiny">{(importResult.chunks ?? []).length} 个片段</span>
              </div>
            </div>
            <Chip tone="ok"><CheckCircle2 size={10} /> 已索引</Chip>
          </div>
        )}
        {importStep > 0 && !importResult && (
          <div style={{ marginTop: 18 }}>
            <div className="panel-head">
              <h3>导入进度</h3>
              <span className="tiny" style={{ marginLeft: 'auto' }}>正在处理…</span>
            </div>
            <div className="file-progress">
              <span className="source-icon"><FileText size={12} /></span>
              <div className="fp-main">
                <div className="fp-name">{importUrl.trim() || importFile?.name || importTitle}</div>
                <div className="fp-meta">
                  <span className="tiny">{importUrl.trim() ? '网址抓取' : importFile ? '文件解析' : importPath}</span>
                </div>
              </div>
              <Chip tone="info">处理中…</Chip>
            </div>
          </div>
        )}
        {importStep >= 4 && importResult && (
          <Callout tone="info">
            已写入 {(importResult.chunks ?? []).length} 个片段并建立 FTS5 索引；向量由本地确定性模型生成，可随时替换为 bge-m3。
          </Callout>
        )}
      </Modal>
      <Drawer
        open={!!hit}
        onClose={() => setHit(null)}
        title={hit ? hit.path : ''}
        subtitle={hit ? `引用 ID ${hit.id} · 融合得分 ${hit.score.toFixed(2)}` : ''}
        footer={
          <div className="row gap-2">
            <Button
              variant="primary"
              block
              icon={<ArrowUpRight size={14} />}
              onClick={async () => {
                const target = hit
                setHit(null)
                if (!target?.docId) {
                  toast({ title: '无法定位原文', desc: '该片段没有可打开的源文档（可能来自共享知识库）。' })
                  return
                }
                try {
                  const out = await api.documentChunks(target.docId)
                  setDocView(out.document)
                  setDocChunks(out.chunks ?? [])
                } catch (err: any) {
                  toast({ title: '读取原文失败', desc: String(err?.message ?? err).slice(0, 140) })
                }
              }}
            >
              回跳原文
            </Button>
            <Button
              variant="outline"
              block
              icon={<Link2 size={14} />}
              onClick={() => {
                setHit(null)
                navigate('lineage')
              }}
            >
              查看引用使用
            </Button>
          </div>
        }
      >
        {hit && (
          <>
            <div className="row gap-2 wrap" style={{ marginBottom: 16 }}>
              <Chip tone="info">{hit.id}</Chip>
              <Chip>{hit.note ?? '本地知识库'}</Chip>
            </div>
            <div className="prompt-box" style={{ maxHeight: 'none', fontSize: 11.5, lineHeight: 1.8, fontFamily: 'var(--font-ui)' }}>
              {hit.snippet}
            </div>
            <div className="panel-head" style={{ marginTop: 22 }}>
              <h3>检索得分</h3>
            </div>
            <div className="metric-row">
              <span className="k">BM25（FTS5 · jieba 预分词）</span>
              <span className="v">{hit.bm25.toFixed(3)}</span>
            </div>
            <div className="metric-row">
              <span className="k">向量相似度（本地模型）</span>
              <span className="v">{hit.vector.toFixed(3)}</span>
            </div>
            <div className="metric-row">
              <span className="k">融合得分（RRF）</span>
              <span className="v" style={{ color: 'var(--brass)' }}>{hit.score.toFixed(3)}</span>
            </div>
          </>
        )}
      </Drawer>
      <Drawer
        open={!!webSnap}
        onClose={() => setWebSnap(null)}
        title={webSnap?.title ?? ''}
        subtitle={webSnap?.url ?? ''}
        footer={
          <Button
            variant="outline"
            block
            icon={<Link2 size={14} />}
            onClick={() => {
              if (webSnap?.url) window.open(webSnap.url, '_blank', 'noopener')
            }}
          >
            打开原网页
          </Button>
        }
      >
        {webSnap && (
          <>
            <div className="row gap-2 wrap" style={{ marginBottom: 14 }}>
              <Chip tone="info">{webSnap.id}</Chip>
              <Chip>{webSnap.fetched_at ? new Date(webSnap.fetched_at).toLocaleString('zh-CN', { hour12: false }) : ''}</Chip>
            </div>
            <div className="prompt-box" style={{ maxHeight: 'none', fontSize: 11.5, lineHeight: 1.8 }}>
              {webSnap.text?.slice(0, 12000)}
            </div>
          </>
        )}
      </Drawer>
      <Drawer
        open={!!docView}
        onClose={() => setDocView(null)}
        title={docView?.title ?? '来源片段'}
        subtitle={`${docChunks.length} 个片段`}
        footer={
          <div className="row gap-2">
            {activeShared && <Button variant="outline" onClick={async () => {
              try {
                const out = await api.sharedDocumentHistory(docView.id)
                setHistoryRows(out.versions ?? [])
                setHistoryDoc(docView)
              } catch (err: any) {
                toast({ title: '历史读取失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}>历史版本</Button>}
            <Button variant="outline" onClick={() => setDocView(null)}>关闭</Button>
          </div>
        }
      >
        {docChunks.map((c, i) => (
          <div key={c.id} style={{ marginBottom: 14 }}>
            <div className="tiny" style={{ marginBottom: 4 }}>#{i + 1} · {c.heading || '无标题'}</div>
            <div className="prompt-box" style={{ maxHeight: 160, fontSize: 10.5 }}>{c.text}</div>
          </div>
        ))}
      </Drawer>
      <Modal
        open={!!historyCollection}
        onClose={() => setHistoryCollection(null)}
        title={`集合历史 · ${historyCollection?.name ?? ''}`}
        subtitle="包含已删除来源与同路径替换前的版本"
        width="wide"
        footer={<Button variant="outline" onClick={() => setHistoryCollection(null)}>关闭</Button>}
      >
        {historyRows.map((v) => (
          <div className="row gap-3" key={v.id} style={{ padding: '10px 0', borderBottom: '1px dashed var(--line)' }}>
            <div className="grow">
              <div className="cell-title">{v.title}</div>
              <div className="cell-sub">{new Date(v.created_at).toLocaleString('zh-CN', { hour12: false })} · {v.path}</div>
            </div>
            <Button size="sm" variant="ghost" onClick={async () => {
              try {
                setDiffView(await api.sharedVersionDiff(v.id))
              } catch (err: any) {
                toast({ title: '对比失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}>对比</Button>
            <Button size="sm" variant="outline" onClick={async () => {
              try {
                await api.restoreSharedVersion(v.id)
                const d = await api.sharedDocuments(historyCollection.id)
                setSharedDocs(d.documents ?? [])
                toast({ title: '版本已恢复', tone: 'ok' })
              } catch (err: any) {
                toast({ title: '恢复失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}>恢复</Button>
          </div>
        ))}
        {historyRows.length === 0 && <div className="tiny">还没有历史版本。</div>}
      </Modal>
      <Modal
        open={!!historyDoc}
        onClose={() => setHistoryDoc(null)}
        title={`历史版本 · ${historyDoc?.title ?? ''}`}
        subtitle="导入同路径文件前的旧版本会保留在这里"
        width="wide"
        footer={<Button variant="outline" onClick={() => setHistoryDoc(null)}>关闭</Button>}
      >
        {historyRows.map((v) => (
          <div className="row gap-3" key={v.id} style={{ padding: '10px 0', borderBottom: '1px dashed var(--line)' }}>
            <div className="grow">
              <div className="cell-title">{v.title}</div>
              <div className="cell-sub">{new Date(v.created_at).toLocaleString('zh-CN', { hour12: false })} · {v.path}</div>
            </div>
            <Button size="sm" variant="ghost" onClick={async () => {
              try {
                setDiffView(await api.sharedVersionDiff(v.id))
              } catch (err: any) {
                toast({ title: '对比失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}>对比</Button>
            <Button size="sm" variant="outline" onClick={async () => {
              try {
                await api.restoreSharedVersion(v.id)
                const d = await api.sharedDocuments(activeShared?.id ?? 'team-interview')
                setSharedDocs(d.documents ?? [])
                setHistoryDoc(null)
                toast({ title: '版本已恢复', tone: 'ok' })
              } catch (err: any) {
                toast({ title: '恢复失败', desc: String(err?.message ?? err).slice(0, 140) })
              }
            }}>恢复</Button>
          </div>
        ))}
        {historyRows.length === 0 && <div className="tiny">还没有历史版本。</div>}
      </Modal>
      <Modal
        open={!!diffView}
        onClose={() => setDiffView(null)}
        title={`版本对比 · ${diffView?.version?.title ?? ''}`}
        subtitle={`新增 ${diffView?.added ?? 0} 行 · 删除 ${diffView?.removed ?? 0} 行`}
        width="wide"
        footer={<Button variant="outline" onClick={() => setDiffView(null)}>关闭</Button>}
      >
        <div className="mono" style={{ fontSize: 10, lineHeight: 1.7, maxHeight: 420, overflow: 'auto', background: 'var(--bg-deep)', borderRadius: 8, padding: '8px 0' }}>
          {(diffView?.diff ?? []).map((d: any, i: number) => (
            <div key={i} style={{ padding: '0 10px', background: d.type === 'add' ? 'rgba(88,150,110,.12)' : d.type === 'del' ? 'rgba(190,90,80,.12)' : 'transparent', color: d.type === 'add' ? 'var(--ok)' : d.type === 'del' ? 'var(--bad)' : 'var(--ink-3)' }}>
              {d.type === 'add' ? '+' : d.type === 'del' ? '-' : ' '} {d.text || ' '}
            </div>
          ))}
        </div>
      </Modal>
    </div>
  )
}
