#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { config } from './config'
import { runtime } from './runtime'
import {
  deleteDocument,
  importDocument,
  listCollections,
  listDocuments,
  reindexKb,
  searchKb,
  splitMarkdown,
  stats as kbStats,
  syncKbInbox,
} from './capabilities/kb'
import { cleanupRetention } from './retention'
import { applySessionCleanup, planSessionCleanup } from './capabilities/session-retention'
import { embeddingIdentity } from './capabilities/kb'
import { languageAvailability } from './capabilities/code-multi'
import { webFetch } from './capabilities/web'
import { deleteEvalSet, evaluateRetrieval, listEvalRuns, listEvalSets, parseGolden, runEvalSet, saveEvalSet } from './capabilities/kb-eval'
import { exportProfile, importProfile } from './capabilities/backup'

const args = process.argv.slice(2)
const rt = runtime()

async function demo() {
  const profile = process.env.IFG_PROFILE ?? rt.system.profiles()[0]?.id ?? config.defaultProfile
  const p = rt.get(profile)
  const started = await p.engine.start({
    config: { type: 'mixed', mode: 'practice', counts: { fundamentals: 1, project: 1, coding: 1 }, durationMin: 30 },
  })
  console.log(`session ${started.sessionId} · ${started.state.questions.length} questions`)
  console.log(`Q1 ${started.firstQuestion.stem}\n`)
  let done = false
  let turn = 0
  while (!done && turn < 10) {
    turn += 1
    const state = JSON.parse(p.store.getSession(started.sessionId)!.state)
    const q = state.questions[state.index]
    const code = q.type === 'coding' ? 'class TTLCache:\n    def __init__(self, capacity: int):\n        self.capacity = capacity\n        self.data = {}\n' : undefined
    if (code) {
      const run = await p.engine.runCode(started.sessionId, code)
      console.log(`  code.run ${run.status} ${run.passed}/${run.cases.length}`)
    }
    const answer =
      '先说结论：用本地消息表记录双写任务，旧库写成功后再写新库；失败保留任务并由补偿重试。' +
      '重试三次仍失败进入死信表并告警，定时对账扫描漂移并触发修复，人工兜底处理无法自动修复的记录。' +
      '一致性等级与业务绑定：订单和账务必须强一致，资料类可以最终一致，并用对账差异与延迟指标验证。' +
      'Redis AOF 重写依赖 fork 的写时复制，增量写入重写缓冲区；大内存 fork 停顿与缓冲区溢出是风险。' +
      '线程池按核心线程、队列、最大线程、拒绝策略扩容，拒绝后需要降级与补偿。'
    const out = await p.engine.answer(started.sessionId, { text: answer, inputMode: 'text' })
    done = out.done
    console.log(`turn ${turn}: phase=${out.state.phase} index=${out.state.index + 1}/${out.state.questions.length} done=${done}`)
  }
  p.ledger.flush()
  const row = p.store.getSession(started.sessionId)!
  const report = JSON.parse(row.report ?? '{}')
  console.log(`\nreport score=${report.score} verdict=${report.verdict}`)
  console.log(report.summary)
  console.log('\nstrengths:', (report.strengths ?? []).join(' / '))
  console.log('improvements:', (report.improvements ?? []).join(' / '))
  const calls = p.store.lineage.prepare('SELECT agent,engine,model,input_tokens,output_tokens,cost FROM calls WHERE session_id = ?').all(started.sessionId) as any[]
  const claims = p.store.lineage.prepare('SELECT status, COUNT(*) AS n FROM claims WHERE artifact_id IN (SELECT id FROM nodes WHERE type = ?) GROUP BY status').all('Artifact') as any[]
  console.log(`\nprovenance: ${calls.length} calls, claims`, claims.map((c) => `${c.status}=${c.n}`).join(' '))
  console.log('calls by agent:', [...new Set(calls.map((c) => c.agent))].join(' → '))
  console.log(`\nOpen the report with: curl http://127.0.0.1:8787/api/v1/sessions/${started.sessionId}/report`)
}



interface HostInfo {
  port: number
  host: string
  token?: string
  profile?: string
  tokenExpiresAt?: string
}

function attachedHost(): HostInfo | null {
  if (hasFlag('--standalone')) return null
  try {
    const file = path.join(config.dataDir, 'host.json')
    if (!fs.existsSync(file)) return null
    const info = JSON.parse(fs.readFileSync(file, 'utf8')) as HostInfo
    if (!info?.port) return null
    if (info.tokenExpiresAt && Date.parse(info.tokenExpiresAt) < Date.now()) return null
    return info
  } catch {
    return null
  }
}

async function hostRequest(host: HostInfo, method: string, route: string, body?: unknown) {
  const res = await fetch(`http://${host.host ?? '127.0.0.1'}:${host.port}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-ifg-profile': rt.get(host.profile ?? rt.system.profiles()[0]?.id ?? config.defaultProfile).store.profileId,
      ...(host.token ? { authorization: `Bearer ${host.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  })
  const text = await res.text()
  let data: any = text
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    /* keep text */
  }
  if (!res.ok) throw new Error(`host ${res.status}: ${typeof data === 'string' ? data.slice(0, 200) : data?.message ?? ''}`)
  return data
}

function hasFlag(name: string) {
  return args.includes(name)
}

function flagValue(name: string, fallback?: string) {
  const i = args.indexOf(name)
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1]
  return fallback
}

function currentProfile() {
  return rt.get(process.env.IFG_PROFILE ?? flagValue('--profile') ?? rt.system.profiles()[0]?.id ?? config.defaultProfile)
}

function printJson(value: unknown) {
  console.log(JSON.stringify(value, null, 2))
}

async function kbCommand() {
  const p = currentProfile()
  const sub = args[1]
  const json = hasFlag('--json')
  if (sub === 'collection' && args[2] === 'ls') {
    const rows = listCollections(p.store).map((c: any) => ({
      id: c.id,
      name: c.name,
      documents: (p.store.db.prepare('SELECT COUNT(*) AS n FROM kb_documents WHERE collection_id = ?').get(c.id) as any).n,
      chunks: (p.store.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE collection_id = ?').get(c.id) as any).n,
    }))
    if (json) return printJson(rows)
    for (const r of rows) console.log(`${r.id.padEnd(14)} ${r.documents} docs · ${r.chunks} chunks  ${r.name}`)
    return
  }
  if (sub === 'collection' && args[2] === 'create') {
    const name = args[3]
    if (!name) throw new Error('usage: ifg kb collection create <name>')
    const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    p.store.db
      .prepare('INSERT OR IGNORE INTO kb_collections(id,name,description,shared,owner,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, name, `CLI 创建于 ${new Date().toISOString().slice(0, 10)}`, 0, p.store.profileId, new Date().toISOString())
    console.log(`collection ${id} ready`)
    return
  }
  if (sub === 'status') {
    const host = attachedHost()
    if (host) {
      const out = await hostRequest(host, 'GET', '/api/v1/kb/collections')
      if (json) return printJson(out)
      console.log(`(attached :${host.port}) collections ${out.collections?.length ?? 0} · documents ${out.documents?.length ?? 0}`)
      return
    }
    const out = { ...kbStats(p.store), collections: listCollections(p.store).length }
    if (json) return printJson(out)
    console.log(`documents ${out.documents} · chunks ${out.chunks} · collections ${out.collections}`)
    return
  }
  if (sub === 'add') {
    const target = args[2]
    if (!target) throw new Error('usage: ifg kb add <file|dir|url> -c <collection> [--dry-run]')
    const collection = flagValue('-c', 'backend')!
    if (/^https?:\/\//i.test(target)) {
      const snap = await webFetch(p.store, target)
      const title = flagValue('--title') ?? snap.title ?? target
      const out = importDocument(p.store, { collectionId: collection, path: `web/${snap.id}.md`, title, content: `# ${title}\n\n${snap.text}` })
      if (json) return printJson({ url: target, snapshot: snap.id, chunks: out.chunks.length, documentId: out.documentId })
      console.log(`fetched ${target} → ${snap.id} · ${out.chunks.length} chunks into ${collection}`)
      return
    }
    const include = flagValue('--include')
    const exclude = flagValue('--exclude')
    const matches = (file: string, pattern?: string) => {
      if (!pattern) return true
      // Collapse star runs / repeated `**/` so the compiled regex cannot backtrack exponentially.
      const glob = pattern.slice(0, 256).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*{2,}/g, '**').replace(/(\*\*\/)+/g, '\u0000').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')
      return new RegExp(`^${glob}$`).test(file.split(path.sep).join('/')) || new RegExp(glob).test(file.split(path.sep).join('/'))
    }
    fs.statSync(target)
    const files: string[] = []
    const walk = (file: string) => {
      const s = fs.statSync(file)
      if (s.isDirectory()) for (const e of fs.readdirSync(file)) walk(path.join(file, e))
      else if (/\.(md|markdown|txt)$/i.test(file) && matches(file, include) && !(exclude && matches(file, exclude))) files.push(file)
    }
    walk(target)
    if (fs.statSync(target).isFile() && /\.(md|markdown|txt)$/i.test(target)) files.length || files.push(target)
    const runImport = async (list: string[]) => {
      const host = attachedHost()
      let imported = 0
      let chunks = 0
      for (const file of list) {
        const content = fs.readFileSync(file, 'utf8')
        if (!content.trim()) continue
        const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.basename(file, path.extname(file))
        if (host) {
          const out = await hostRequest(host, 'POST', '/api/v1/kb/import', {
            collectionId: collection,
            path: path.relative(process.cwd(), file),
            title,
            content,
          })
          imported += 1
          chunks += out.chunks?.length ?? 0
        } else {
          const out = importDocument(p.store, { collectionId: collection, path: path.relative(process.cwd(), file), title, content })
          imported += 1
          chunks += out.chunks.length
        }
      }
      return { imported, chunks }
    }

    if (hasFlag('--dry-run')) {
      const report = files.map((f) => ({ file: f, chunks: splitMarkdown(fs.readFileSync(f, 'utf8')).length }))
      if (json) return printJson(report)
      for (const r of report) console.log(`${r.chunks} chunks  ${r.file}`)
      return
    }
    const summary = await runImport(files)
    const out = { ...summary, collection }
    if (json) return printJson(out)
    console.log(`imported ${out.imported} files · ${out.chunks} chunks into ${collection}${hasFlag('--watch') ? ' (watching)' : ''}`)
    if (hasFlag('--watch')) {
      let timer: NodeJS.Timeout | undefined
      const watcher = fs.watch(target, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const full = path.join(target, String(filename))
        if (!/\.(md|markdown|txt)$/i.test(full)) return
        if (!matches(full, include)) return
        if (exclude && matches(full, exclude)) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          if (!fs.existsSync(full)) return
          runImport([full]).then((r) => {
            if (r.imported) console.log(`synced ${full} · ${r.chunks} chunks`)
          }).catch((err) => console.error(String(err?.message ?? err)))
        }, 900)
        timer.unref?.()
      })
      console.log('watching for changes · Ctrl+C to stop')
      const stop = () => {
        watcher.close()
        rt.close()
        process.exit(0)
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
      await new Promise(() => {})
    }
    return
  }
  if (sub === 'sync') {
    const host = attachedHost()
    if (host) {
      const out = await hostRequest(host, 'POST', '/api/v1/kb/sync', {})
      if (json) return printJson(out)
      console.log(`(attached) scanned ${out.scanned} · imported ${out.imported} · skipped ${out.skipped}`)
      return
    }
    const out = syncKbInbox(p.store)
    if (json) return printJson(out)
    console.log(`scanned ${out.scanned} · imported ${out.imported} · skipped ${out.skipped}`)
    return
  }
  if (sub === 'ls') {
    const rows = listDocuments(p.store).map((d: any) => ({ id: d.id, title: d.title, collection: d.collection_id, path: d.path }))
    if (json) return printJson(rows)
    for (const r of rows) console.log(`${r.id}  ${String(r.collection).padEnd(10)} ${r.title}`)
    return
  }
  if (sub === 'rm') {
    const id = args[2]
    if (!id) throw new Error('usage: ifg kb rm <documentId>')
    const removed = deleteDocument(p.store, id)
    if (!removed) throw new Error('document not found')
    console.log(`removed ${removed.title}`)
    return
  }
  if (sub === 'reindex') {
    const host = attachedHost()
    if (host) {
      const started = await hostRequest(host, 'POST', '/api/v1/kb/reindex', {})
      let job = started.job
      while (job?.status === 'running') {
        await new Promise((r) => setTimeout(r, 1000))
        job = (await hostRequest(host, 'GET', '/api/v1/kb/reindex/status')).job
        if (!job) throw new Error('reindex job lost (server restarted?)')
      }
      if (job?.status === 'failed') throw new Error(`reindex failed: ${job.error ?? 'unknown'}`)
      const out = { chunks: job?.chunks ?? 0, collections: job?.collections ?? 0 }
      if (json) return printJson(out)
      console.log(`(attached) reindexed ${out.chunks} chunks`)
      return
    }
    const out = reindexKb(p.store)
    if (json) return printJson(out)
    console.log(`reindexed ${out.chunks} chunks`)
    return
  }
  if (sub === 'eval' && args[2] === 'rm') {
    const id = args[3]
    if (!id) throw new Error('usage: ifg kb eval rm <setId>')
    if (!deleteEvalSet(p.store, id)) throw new Error('eval set not found')
    console.log(`removed ${id}`)
    return
  }
  if (sub === 'eval' && args[2] === 'run') {
    const id = args[3]
    if (!id) throw new Error('usage: ifg kb eval run <setId> [-k 5]')
    const out = runEvalSet(p.store, id, Number(flagValue('-k', '5')))
    if (!out) throw new Error('eval set not found')
    if (json) return printJson(out)
    console.log(`${out.setName} · queries ${out.queries} · recall@${out.topK} ${(out.recall * 100).toFixed(1)}% · MRR ${out.mrr.toFixed(3)}`)
    return
  }
  if (sub === 'eval' && args[2] === 'sets') {
    const sets = listEvalSets(p.store)
    const runs = listEvalRuns(p.store, 10)
    if (json) return printJson({ sets, runs })
    for (const s of sets) console.log(`${s.id}  ${s.queries} queries  ${s.name}`)
    if (runs.length) {
      console.log('')
      for (const r of runs) console.log(`${r.created_at.slice(0, 19)}  recall ${(r.recall * 100).toFixed(1)}%  MRR ${Number(r.mrr).toFixed(3)}  ${r.name ?? r.set_id}`)
    }
    return
  }
  if (sub === 'eval') {
    const file = args[2]
    if (!file) throw new Error('usage: ifg kb eval <golden.jsonl> [-c collection] [-k 5]')
    const golden = parseGolden(file)
    const saveName = flagValue('--save')
    if (saveName) {
      const saved = saveEvalSet(p.store, { name: saveName, collectionId: flagValue('-c') ?? undefined, golden })
      const run = runEvalSet(p.store, saved.id, Number(flagValue('-k', '5')))
      if (json) return printJson({ saved, ...run })
      console.log(`saved set ${saved.name} (${saved.queries} queries) · recall@${run!.topK} ${(run!.recall * 100).toFixed(1)}% · MRR ${run!.mrr.toFixed(3)}`)
      return
    }
    const out = evaluateRetrieval(p.store, golden, Number(flagValue('-k', '5')), flagValue('-c') ?? undefined)
    if (json) return printJson(out)
    console.log(`queries ${out.queries} · recall@${out.topK} ${(out.recall * 100).toFixed(1)}% · MRR ${out.mrr.toFixed(3)} · hit-rate ${(out.hitRate * 100).toFixed(1)}%`)
    for (const r of out.results) console.log(`  ${r.recall.toFixed(2)}  ${r.query}`)
    return
  }
  if (sub === 'search') {
    const host = attachedHost()
    if (host) {
      const query = args.slice(2).filter((a) => !a.startsWith('-')).join(' ')
      const collection = flagValue('-c')
      const out = await hostRequest(
        host,
        'GET',
        `/api/v1/kb/search?q=${encodeURIComponent(query || 'AOF 重写')}&topK=${Number(flagValue('-k', '6'))}${collection ? `&collection=${encodeURIComponent(collection)}` : ''}`,
      )
      if (json) return printJson(out)
      for (const h of out.hits ?? []) {
        console.log(`${h.id}  ${Number(h.score).toFixed(3)}  ${h.heading ?? h.path}`)
        console.log(`    ${String(h.text ?? '').slice(0, 120).replace(/\n/g, ' ')}…`)
      }
      return
    }
    const query = args.slice(2).filter((a) => !a.startsWith('-')).join(' ')
    const collection = flagValue('-c')
    const hits = searchKb(p.store, query || 'AOF 重写', {
      topK: Number(flagValue('-k', '6')),
      collectionIds: collection ? [collection] : undefined,
    })
    if (json) return printJson(hits)
    for (const h of hits) {
      console.log(`${h.id}  ${h.score.toFixed(3)}  ${h.path}`)
      if (hasFlag('--explain')) console.log(`    bm25 ${h.bm25.toFixed(3)} · vector ${h.vector.toFixed(3)}`)
      console.log(`    ${h.text.slice(0, 120).replace(/\n/g, ' ')}…`)
    }
    return
  }
  console.log('usage: ifg kb collection ls|create <name> | add <path|url> -c <collection> [--dry-run] | sync | ls | rm <id> | reindex | eval <golden.jsonl> [-c coll] [-k 5] [--save name] | eval sets | eval run <setId> | eval rm <setId> | search <query> [-c coll] [--explain] [--json]')
}

async function main() {
  const cmd = args[0] ?? 'demo'
  if (cmd === 'demo') return demo()
  if (cmd === 'serve') return import('./index')
  if (cmd === 'kb') {
    return kbCommand()
  }
  if (cmd === 'doctor') {
    const p = currentProfile()
    const models = rt.models.list()
    const installed = models.filter((m: any) => m.status === 'installed')
    const checks = [
      // `required` checks gate CI: they must hold on any machine that runs the project.
      // Key-dependent checks (asr) are informational — CI has no DeepSeek key.
      { name: 'profile', ok: true, required: true, detail: `${p.store.profileId} · ${p.store.listSessions(100).length} sessions` },
      { name: 'kb', ok: true, required: true, detail: `${kbStats(p.store).documents} docs / ${kbStats(p.store).chunks} chunks` },
      { name: 'models', ok: true, required: false, detail: `${installed.length} installed / ${models.length} tracked` },
      {
        name: 'asr',
        required: false,
        ok: Boolean(rt.system.providerKey('deepseek')),
        detail: rt.system.providerKey('deepseek') ? 'deepseek /v1/tools/asr' : 'no DeepSeek key (语音不可用)',
      },
      {
        name: 'embedding',
        required: true,
        ok: true,
        detail: (() => {
          const id = embeddingIdentity()
          return id.kind === 'onnx' ? `onnx ${id.dims || 512}d` : id.kind === 'command' ? 'local command' : 'hashed 256d'
        })(),
      },
      {
        name: 'code',
        required: true,
        ok: true,
        detail: (() => {
          const a = languageAvailability()
          const mark = (ok: boolean) => (ok ? '✓' : '✗')
          return `python ${mark(a.python)} · js ${mark(a.javascript)} · cpp ${mark(a.cpp)} · java ${mark(a.java)}`
        })(),
      },
      {
        name: 'providers',
        required: true,
        ok: rt.system.providers().some((x: any) => x.enabled && (x.protocol === 'mock' || rt.system.providerKey(x.id))),
        detail: rt.system.providers().filter((x: any) => x.enabled).map((x: any) => x.id).join(', '),
      },
    ]
    if (hasFlag('--json')) {
      printJson(checks)
      // --strict turns warnings into a failing exit code so CI can gate on environment health.
      if (hasFlag('--strict') && checks.some((c) => c.required && !c.ok)) process.exitCode = 1
      return
    }
    for (const c of checks) console.log(`${c.ok ? 'OK  ' : 'WARN'} ${c.name.padEnd(11)} ${c.detail}`)
    if (hasFlag('--strict')) {
      // Only required checks fail the build: keys are optional, infrastructure is not.
      const failed = checks.filter((c) => c.required && !c.ok)
      if (failed.length) {
        console.error(`\n${failed.length} check(s) failed: ${failed.map((c) => c.name).join(', ')}`)
        process.exitCode = 1
      }
    }
    return
  }
  if (cmd === 'profile' && args[1] === 'ls') {
    const rows = rt.system.profiles().map((x: any) => ({ id: x.id, name: x.name, role: x.role, title: x.title }))
    if (hasFlag('--json')) return printJson(rows)
    for (const r of rows) console.log(`${r.id.padEnd(10)} ${String(r.role).padEnd(7)} ${r.name}`)
    return
  }
  if (cmd === 'sessions' && args[1] === 'prune') {
    // Preview first, always: `--apply` is the only way anything is deleted.
    const p = currentProfile()
    const days = Number(flagValue('--days', '90'))
    const plan = planSessionCleanup(p.store, { days })
    if (hasFlag('--json')) {
      if (!hasFlag('--apply')) return printJson(plan)
      return printJson({ plan, result: applySessionCleanup(p.store, plan.candidates.map((c) => c.id)) })
    }
    console.log(`${plan.days} 天前完成的场次：${plan.candidates.length} 场 · 约 ${(plan.totalBytes / 1024 / 1024).toFixed(1)} MB · 锁定豁免 ${plan.locked} 场 · 进行中 ${plan.running} 场`)
    for (const c of plan.candidates.slice(0, 20)) {
      console.log(`  ${c.id}  ${(c.endedAt ?? c.startedAt ?? '').slice(0, 10)}  ${String(c.score ?? '—').padStart(3)} 分  ${c.title}`)
    }
    if (plan.candidates.length > 20) console.log(`  … 还有 ${plan.candidates.length - 20} 场`)
    if (!hasFlag('--apply')) {
      console.log('\n这是预览。确认无误后加 --apply 才会真正删除（不可恢复）。')
      return
    }
    const out = applySessionCleanup(p.store, plan.candidates.map((c) => c.id))
    console.log(`\n已删除 ${out.purged} 场（跳过 ${out.skipped}，录音 ${out.recordings} 个）`)
    return
  }
  if (cmd === 'lineage' && args[1] === 'gc') {
    const p = currentProfile()
    const out = cleanupRetention(p.store)
    if (hasFlag('--json')) return printJson(out)
    console.log(`payloads ${out.result.payload} · debug ${out.result.debug} · snapshots ${out.result.snapshot} · web ${out.result.web} · recordings ${out.result.recording}`)
    return
  }
  if (cmd === 'export') {
    const json = hasFlag('--json')
    const p = currentProfile()
    const out = path.join(process.cwd(), `InterviewForge_${p.store.profileId}_${new Date().toISOString().slice(0, 10)}.tar.gz`)
    p.store.db.pragma('wal_checkpoint(TRUNCATE)')
    p.store.lineage.pragma('wal_checkpoint(TRUNCATE)')
    const r = exportProfile(rt.system, p.store.profileId, out)
    if (json) return printJson({ file: r.file, bytes: r.bytes, profile: r.meta.id, name: r.meta.name })
    console.log(`exported ${r.file} · ${r.meta.name} (${Math.round(r.bytes / 1024)} KB)`)
    return
  }

  if (cmd === 'import') {
    const json = hasFlag('--json')
    const file = args[1]
    if (!file) throw new Error('usage: ifg import <file.tar.gz> [--force]')
    // Overwriting while a Host holds open connections would let its WAL checkpoint corrupt the
    // freshly restored files; the UI restore closes the profile first, the CLI cannot.
    if (hasFlag('--force') && attachedHost()) {
      throw new Error('Host 正在运行：请先停止 Host（或改用界面「设置 → 恢复」）再 --force 覆盖，否则运行中的连接会损坏恢复后的数据')
    }
    const r = importProfile(rt.system, file, { force: hasFlag('--force'), keepCredentials: true })
    if (json) return printJson({ ok: true, id: r.id, overwritten: r.overwritten, name: r.meta.name })
    console.log(`${r.overwritten ? 'restored (overwritten)' : 'imported'} profile ${r.id} · ${r.meta.name}`)
    if (attachedHost()) console.log('⚠️  已连接运行中的 Host：重启 Agent Host 后新数据才会被加载。')
    return
  }
  console.log(`usage: ifg <command> [options]

  demo                      生成演示数据
  serve                     启动 Agent Host
  doctor [--json]           环境自检
  sessions [--all]          会话列表
  verify <sessionId> [v]    校验报告哈希与签名
  verify-file <report.json> 校验离线报告文件
  export                    打包导出当前 Profile（含 PIN，可 import 恢复）
  import <file.tar.gz>      恢复 Profile（--force 覆盖同名数据，保留身份与 PIN）
  profile ls                列出 Profile

  kb ls | kb search <q> [--explain] | kb add <path|dir|url> -c <coll>
  kb sync | kb reindex | kb eval <golden.jsonl> [--save name]
  kb eval sets | kb eval run <setId> | kb eval rm <setId>

  asr bench <audio-dir>     用 DeepSeek ASR 跑真实 CER（需 Key）
  judge calibrate <file>    用人工评分校准 Judge
  lineage gc [--days N]     清理过期溯源
  sessions prune [--days N] [--apply]  预览/删除 N 天前完成的面试（锁定与进行中的豁免）
  usage recalc              按当前价目表重算历史成本

  通用：--profile <id>  --standalone  --json`)
}

main()
  .then(() => {
    rt.close()
    process.exit(0)
  })
  .catch((err) => {
    console.error(err)
    rt.close()
    process.exit(1)
  })
