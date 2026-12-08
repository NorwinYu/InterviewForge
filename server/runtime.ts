import fs from 'node:fs'
import type { DB } from './db'
import { closeDbs, openProfileDbs, openSharedDb, openSystemDb } from './db'
import { config, profileDir } from './config'
import { softError } from './log'
import { SystemStore } from './store/system-store'
import { SecretStore } from './store/secrets'
import { ProfileStore } from './store/profile-store'
import { backfillProviders, backfillRoutes, ensureProfileSeeded, ensureSystemSeeded } from './seed'
import { ProviderGateway } from './providers/gateway'
import { ProvenanceLedger } from './kernel/provenance'
import { budgetGuard } from './capabilities/budget'
import { buildTools, ToolRuntime } from './kernel/tools'
import type { ToolServices } from './kernel/tools'
import { inProcessA2A } from './a2a-client'
import { Policy } from './kernel/policy'
import { ContextEngine } from './kernel/context'
import { HookBus } from './kernel/hooks'
import { AgentKernel } from './kernel/kernel'
import { InterviewEngine } from './interview/engine'
import { SharedKbService } from './capabilities/shared-kb'
import { McpClient } from './mcp-client'
import { ModelManager } from './model-manager'
import { JobScheduler } from './jobs'
import { activateLocalEmbedding } from './capabilities/kb'
import { parseRerankOrder, rerankPrompt } from './capabilities/kb-rerank'
import { costOf } from './kernel/cost'

interface ProfileRuntime {
  store: ProfileStore
  ledger: ProvenanceLedger
  kernel: AgentKernel
  engine: InterviewEngine
}

export class Runtime {
  readonly systemDb: DB
  readonly system: SystemStore
  private profiles = new Map<string, ProfileRuntime>()
  readonly sharedDb: DB
  readonly sharedKb: SharedKbService
  readonly mcp: McpClient
  readonly models: ModelManager
  readonly jobs: JobScheduler
  readonly gateway: ProviderGateway
  private projector?: NodeJS.Timeout
  readonly policy = new Policy()

  constructor() {
    this.systemDb = openSystemDb()
    this.sharedDb = openSharedDb()
    this.sharedKb = new SharedKbService(this.sharedDb)
    this.system = new SystemStore(this.systemDb, new SecretStore())
    this.mcp = new McpClient(this.system)
    this.models = new ModelManager(this.system)
    ensureSystemSeeded(this.system)
    this.gateway = new ProviderGateway(this.system)
    for (const p of this.system.profiles()) this.get(p.id)
    this.policy = new Policy()
    this.policy.maxSessionCostUsd = Math.max(0.01, Number(this.system.settings().sessionBudgetUsd ?? 2))
    const savedEmbeddingDir = String(this.system.settings().embeddingModelDir ?? '')
    if (savedEmbeddingDir) activateLocalEmbedding(savedEmbeddingDir)
    backfillProviders(this.system)
    backfillRoutes(this.system)
    this.jobs = new JobScheduler(this)
    this.jobs.start()
    this.projector = setInterval(() => {
      for (const [, rt] of this.profiles) {
        try {
          rt.ledger.flush()
        } catch {
          /* projection will retry */
        }
      }
    }, 1200)
    this.projector.unref?.()
  }

  /**
   * 构造某 profile 的工具运行时。抽成方法是因为重排回调绑定在这里（它要用 gateway），
   * 脚本和测试需要走与线上完全相同的路径，而不是各自复制一份接线。
   */
  toolsFor(profileId: string, store: ProfileStore, ledger: ProvenanceLedger): ToolRuntime {
    const toolServices: ToolServices = {
      store,
      ledger,
      sharedKb: this.sharedKb,
      mcp: this.mcp,
      system: this.system,
      // 检索重排：只在 IFG_KB_RERANK=1 时挂上。走 gateway 的 cheap 档，并如实记 usage，
      // 这样这次额外调用和别的调用一样能被度量看到。
      rerank:
        String(process.env.IFG_KB_RERANK ?? '0') === '1'
          ? async (query, hits) => {
              const list = hits as { id: string; heading?: string; text?: string }[]
              const keep = Math.min(5, list.length)
              const started = Date.now()
              const res = await this.gateway.stream(
                {
                  agent: 'interviewer',
                  tier: 'cheap',
                  messages: rerankPrompt(query, list as never, keep),
                  json: false,
                  maxTokens: 60,
                  temperature: 0,
                  meta: { profileId, runId: `rerank_${started}`, step: 0, streamText: false, chatService: 'kb-rerank' },
                },
                {},
              )
              store.recordUsage({
                agent: 'kb-rerank',
                engine: res.providerId,
                model: res.model,
                inputTokens: res.usage.input,
                outputTokens: res.usage.output,
                cost: costOf(res.model, res.usage),
                cacheHit: res.usage.cacheHit ?? 0,
                cacheMiss: res.usage.cacheMiss ?? 0,
              })
              return parseRerankOrder(res.text ?? '', list.length)
            }
          : undefined,
    }
    return new ToolRuntime(buildTools(toolServices), { store, ledger })  }

  get(profileId: string): ProfileRuntime {
    const existing = this.profiles.get(profileId)
    if (existing) return existing
    const profile = this.system.getProfile(profileId)
    if (!profile) throw new Error(`unknown profile: ${profileId}`)
    const { app, lineage } = openProfileDbs(profileId)
    const store = new ProfileStore(profileId, app, lineage)
    ensureProfileSeeded(store, profile.name)
    // Recovery: runs that were mid-flight when the process died become interrupted.
    app
      .prepare("UPDATE runs SET status = 'interrupted', error = 'server restart' WHERE status = 'running'")
      .run()
    const ledger = new ProvenanceLedger(store)
    const tools = this.toolsFor(profileId, store, ledger)
    const deps = {
      store,
      gateway: this.gateway,
      tools,
      ledger,
      policy: this.policy,
      context: new ContextEngine(store),
      hooks: new HookBus(),
      guardBudget: budgetGuard(store, this.system),
    }
    const kernel = new AgentKernel(deps)
    const engine = new InterviewEngine(store, kernel, this.gateway, ledger, this.sharedKb)
    // Delegation is an A2A call: same message shape and task lifecycle as the public endpoint,
    // just without the socket. The Director therefore cannot do anything through `delegate` that
    // an external A2A client could not do, and a regression in one shows up in the other.
    const a2a = inProcessA2A({ store, engine, kernel })
    tools.bindDelegate(async ({ agent, task, sessionId }: { agent: string; task: Record<string, unknown>; sessionId?: string }) => {
      if (!sessionId) return { ok: false, summary: '委派需要会话上下文' }
      if (!store.getSession(sessionId)) return { ok: false, summary: '会话不存在' }
      return a2a.send({ agent: agent as any, task, sessionId })
    })
    ledger.flush()
    const rt = { store, ledger, kernel, engine }
    this.profiles.set(profileId, rt)
    return rt
  }

  profileIdFrom(value?: string | null) {
    // Fall back to the Profile that exists on this machine; `config.defaultProfile` is only a
    // last resort for a machine that has never been set up.
    const id = value || this.system.profiles()[0]?.id || config.defaultProfile
    if (!this.system.getProfile(id)) throw new Error(`unknown profile: ${id}`)
    return id
  }

  closeProfile(id: string) {
    const rt = this.profiles.get(id)
    if (rt) {
      // Stop background work before the connections die: an in-flight judge landing after a
      // restore/delete would write into the swapped database or throw into a dead store.
      try {
        rt.engine.dispose()
        rt.kernel.cancelAll('profile closed')
      } catch (err) {
        softError('runtime.closeProfile.stop', err)
      }
      try {
        rt.ledger.flush()
        closeDbs(rt.store.db, rt.store.lineage)
      } catch (err) {
        // Closing a Profile can fail if it was already closed; log it rather than hide it.
        softError('runtime.closeProfile', err)
      }
      this.profiles.delete(id)
    }
  }

  removeProfile(id: string) {
    this.closeProfile(id)
    fs.rmSync(profileDir(id), { recursive: true, force: true })
  }

  /** Every loaded Profile runtime, for host-level draining and health checks. */
  loadedProfiles(): {
    kernel: { activeRuns(): string[]; cancelAll(reason?: string): void; drain(ms: number): Promise<number> }
    engine: { reconcileInterrupted(): { paused: number; finished: number }; reconcileUnscoredAnswers(): { interrupted: number }; resumeInterruptedPreparation(): number }
  }[] {
    return [...this.profiles.values()].map((p) => ({ kernel: p.kernel, engine: p.engine }))
  }

  close() {
    this.mcp.closeAll()
    this.jobs?.close()
    if (this.projector) clearInterval(this.projector)
    for (const [, rt] of this.profiles) {
      rt.engine.dispose()
      rt.ledger.flush()
      closeDbs(rt.store.db, rt.store.lineage)
    }
    closeDbs(this.systemDb, this.sharedDb)
  }
}

let instance: Runtime | undefined

/** A startup failure with no UI must explain itself; a raw SQLite stack helps nobody. */
function explainBootFailure(err: any): never {
  const code = String(err?.code ?? '')
  const hints: Record<string, string> = {
    SQLITE_READONLY: '数据目录不可写，检查权限：chmod -R u+w 该目录，或以有写权限的用户运行。',
    SQLITE_BUSY: '数据库被另一个进程锁定，可能已有 Host 在运行（lsof -i :8787），先停掉它。',
    SQLITE_LOCKED: '数据库被锁定，可能已有 Host 在运行，先停掉它。',
    SQLITE_FULL: '磁盘空间不足；清理后重试，若数据库已部分写入，建议从备份恢复。',
    ENOSPC: '磁盘空间不足；清理后重试。',
    EACCES: '没有权限访问数据目录，检查目录归属与权限。',
    EPERM: '没有权限访问数据目录，检查目录归属与权限。',
  }
  const hint = hints[code] ?? '启动时无法访问数据目录。'
  console.error(`\n✖ Host 无法启动\n  数据目录：${config.dataDir}\n  ${hint}\n  （${code || '错误'}: ${String(err?.message ?? err).slice(0, 200)}）\n`)
  process.exit(1)
}

export function runtime() {
  if (!instance) {
    try {
      instance = new Runtime()
    } catch (err: any) {
      explainBootFailure(err)
    }
  }
  return instance
}
