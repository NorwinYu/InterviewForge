/**
 * Skill 与 MCP（扩展）tab. Extracted from Settings.tsx so the tab owns its state: the skill
 * list, the MCP server list and the two dialogs that go with it.
 */
import { useEffect, useState } from 'react'
import { Plus, ServerCog, Wand2 } from 'lucide-react'
import { api } from '../../api/client'
import { Button, Callout, Chip, Field, Modal, useToast } from '../../components/ui'
import { __t, __tf } from '../../i18n'

interface McpServer {
  id: string
  name: string
  url?: string
  command?: string
  transport?: string
  approval_mode?: string
  tools?: { name: string; description?: string; enabled?: boolean; schema?: unknown }[]
  hasToken?: boolean
  session?: { running?: boolean }
  lastProbe?: string
}

export default function ExtensionsTab() {
  const toast = useToast()
  const [skills, setSkills] = useState<{ name: string; description: string; tools: string[]; dir: string; locales: string[] }[]>([])
  const [mcpServers, setMcpServers] = useState<McpServer[]>([])
  const [mcpTools, setMcpTools] = useState<Record<string, any[]>>({})
  const [mcpOpen, setMcpOpen] = useState(false)
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpToken, setMcpToken] = useState('')
  const [mcpBusy, setMcpBusy] = useState(false)
  const [toolServer, setToolServer] = useState<McpServer | null>(null)
  const [toolArgs, setToolArgs] = useState<Record<string, string>>({})
  const [toolResult, setToolResult] = useState<any>(null)

  const loadMcp = () => {
    api
      .mcpServers()
      .then((d: any) => setMcpServers(d.servers ?? []))
      .catch(() => setMcpServers([]))
  }

  useEffect(() => {
    api
      .health()
      .then((h) => setSkills(h.skills ?? []))
      .catch(() => setSkills([]))
    loadMcp()
  }, [])

  const addMcpServer = async () => {
    if (!mcpName.trim() || !mcpUrl.trim()) return
    setMcpBusy(true)
    try {
      await api.addMcpServer({ name: mcpName.trim(), url: mcpUrl.trim(), token: mcpToken.trim() || undefined })
      setMcpOpen(false)
      setMcpName('')
      setMcpUrl('')
      setMcpToken('')
      loadMcp()
      toast({ title: 'MCP Server 已添加', desc: '点击探测可发现工具并缓存 schema。', tone: 'ok' })
    } catch (err: any) {
      toast({ title: '添加失败', desc: String(err?.message ?? err).slice(0, 180) })
    } finally {
      setMcpBusy(false)
    }
  }

  const probeMcp = async (id: string) => {
    setMcpBusy(true)
    try {
      const out = await api.probeMcpServer(id)
      setMcpTools((prev) => ({ ...prev, [id]: out.tools ?? [] }))
      loadMcp()
      toast({ title: out.ok ? 'MCP 探测成功' : 'MCP 探测失败', desc: out.ok ? `发现 ${out.tools?.length ?? 0} 个工具` : out.message, tone: out.ok ? 'ok' : undefined })
    } catch (err: any) {
      toast({ title: 'MCP 探测失败', desc: String(err?.message ?? err).slice(0, 180) })
    } finally {
      setMcpBusy(false)
    }
  }

  const removeMcp = async (id: string) => {
    setMcpBusy(true)
    try {
      await api.removeMcpServer(id)
      loadMcp()
    } catch (err: any) {
      toast({ title: '移除失败', desc: String(err?.message ?? err).slice(0, 180) })
    } finally {
      setMcpBusy(false)
    }
  }

  return (
    <>
        <div className="set-grid">
          <div className="set-main">
            <div className="set-card">
              <div className="set-head">
                <h3>Skill</h3>
                <p>面试类型即插件。新增一种面试只需加一个 Skill 目录。</p>
              </div>
              <div className="set-body">
                {skills.map((s) => (
                  <div className="list-row" key={s.name}>
                    <span className="model-icon">
                      <Wand2 size={14} />
                    </span>
                    <div className="grow">
                      <div className="row gap-2">
                        <span className="switch-title">{s.name}</span>
                        <Chip>{__tf('{n} 个工具', { n: s.tools.length })}</Chip>
                      </div>
                      <div className="switch-desc mono" style={{ fontSize: 9.5 }}>
                        {s.dir ? `${s.dir}/SKILL.md` : 'SKILL.md'}
                      </div>
                      {s.description && <div className="switch-desc">{s.description}</div>}
                    </div>
                    <Chip tone="ok">{__t('内置 · 始终启用')}</Chip>
                  </div>
                ))}
                {skills.length === 0 && <div className="tiny" style={{ color: 'var(--ink-3)' }}>{__t('还没有 Skill 目录')}</div>}
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>外部 MCP Server</h3>
                <p>作为 MCP Client 连接外部 HTTP Server，工具会进入内核工具白名单并经过审计。</p>
              </div>
              <div className="set-body">
                {mcpServers.map((m) => (
                  <div className="list-row" key={m.id}>
                    <span className="model-icon">
                      <ServerCog size={14} />
                    </span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="switch-title">{m.name}</div>
                      <div className="switch-desc mono" style={{ fontSize: 9.5 }}>
                        {m.transport === 'stdio' ? m.command : m.url}
                      </div>
                      <div className="tiny" style={{ marginTop: 2 }}>
                        {(mcpTools[m.id] ?? m.tools ?? []).length} tools · {m.transport ?? 'http'}{m.transport === 'stdio' && m.session?.running ? ' · 进程运行中' : ''} · {m.hasToken ? 'Bearer token' : 'no auth'} ·{' '}
                        <button
                          className="section-link"
                          onClick={async () => {
                            try {
                              await api.setMcpApproval(m.id, m.approval_mode === 'confirm' ? 'auto' : 'confirm')
                              loadMcp()
                            } catch (err: any) {
                              toast({ title: '切换失败', desc: String(err?.message ?? err).slice(0, 140) })
                            }
                          }}
                        >
                          {m.approval_mode === 'confirm' ? '需人工确认' : '自动执行'}
                        </button>
                      </div>
                      {(mcpTools[m.id] ?? m.tools ?? []).length > 0 && (
                        <div className="row gap-1 wrap" style={{ marginTop: 5 }}>
                          {(mcpTools[m.id] ?? m.tools ?? []).slice(0, 8).map((t: any) => (
                            <button
                              key={t.name}
                              className="chip"
                              title={t.enabled === false ? '已禁用 · 点击启用' : '已启用 · 点击禁用'}
                              style={{ opacity: t.enabled === false ? 0.45 : 1, cursor: 'pointer' }}
                              onClick={async () => {
                                try {
                                  const out = await api.setMcpTool(m.id, t.name, t.enabled === false)
                                  // The route does not 404 a missing server, so `server` can be
                                  // undefined; without the guard this crashes the tab.
                                  if (out.server) setMcpTools((prev) => ({ ...prev, [m.id]: out.server!.tools ?? [] }))
                                  toast({ title: t.enabled === false ? '工具已启用' : '工具已禁用', desc: t.name, tone: 'ok' })
                                } catch (err: any) {
                                  toast({ title: '工具状态更新失败', desc: String(err?.message ?? err).slice(0, 140) })
                                }
                              }}
                            >
                              {t.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <Button size="sm" variant="ghost" disabled={mcpBusy} onClick={() => setToolServer(m)}>Schema</Button>
                    <Button size="sm" variant="ghost" disabled={mcpBusy} onClick={() => probeMcp(m.id)}>探测</Button>
                    <Button size="sm" variant="ghost" disabled={mcpBusy} onClick={() => removeMcp(m.id)}>移除</Button>
                  </div>
                ))}
                {mcpServers.length === 0 && (
                  <Callout tone="info">还没有外部 MCP Server。添加一个 HTTP MCP endpoint 后，Planner、Interviewer、Question Smith 与 Coach 可通过 `mcp.list` / `mcp.call` 使用其工具。</Callout>
                )}
                <div style={{ padding: '12px 0' }}>
                  <Button size="sm" variant="outline" icon={<Plus size={12} />} onClick={() => setMcpOpen(true)}>
                    添加 MCP Server
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <aside className="set-side">
            <div className="card card-pad">
              <div className="panel-head">
                <h3>扩展模型</h3>
                <Chip>TOOL · SKILL · HOOK</Chip>
              </div>
              <div className="tiny" style={{ lineHeight: 1.8 }}>
                Skill 按需加载，SKILL.md 默认语言为中文，可用 i18n 文件覆盖。Hooks 在工具调用前后运行，用于权限与审计。
              </div>
              <div className="callout" style={{ marginTop: 12, fontSize: 10 }}>
                新增编程语言只需实现 LanguageRuntime 适配器，并在 runtimes.yaml 中声明。
              </div>
            </div>
            <div className="card card-pad">
              <div className="panel-head">
                <h3>本地运行时</h3>
              </div>
              <div className="metric-row">
                <span className="k">Python（Pyodide）</span>
                <span className="v" style={{ color: 'var(--ok)' }}>就绪</span>
              </div>
              <div className="metric-row">
                <span className="k">Java / Go / C++</span>
                <span className="v">预留接口</span>
              </div>
              <div className="metric-row">
                <span className="k">沙箱</span>
                <span className="v">权限模型 + 无网络</span>
              </div>
            </div>
          </aside>
        </div>
      <Modal
        open={!!toolServer}
        onClose={() => setToolServer(null)}
        title={`MCP 工具 · ${toolServer?.name ?? ''}`}
        subtitle="工具名、描述与输入 schema"
        width="wide"
        footer={<Button variant="outline" onClick={() => setToolServer(null)}>关闭</Button>}
      >
        {(toolServer?.tools ?? []).map((t: any) => (
          <div key={t.name} style={{ padding: '10px 0', borderBottom: '1px dashed var(--line)' }}>
            <div className="row gap-2">
              <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>{t.name}</span>
              <Chip tone={t.enabled === false ? 'neutral' : 'ok'}>{t.enabled === false ? '禁用' : '启用'}</Chip>
            </div>
            {t.description && <div className="tiny" style={{ marginTop: 4 }}>{t.description}</div>}
            {t.inputSchema && (
              <pre className="mono" style={{ fontSize: 9, marginTop: 6, maxHeight: 180, overflow: 'auto', background: 'var(--bg-deep)', padding: 8, borderRadius: 6 }}>
                {JSON.stringify(t.inputSchema, null, 2)}
              </pre>
            )}
            <div className="row gap-2" style={{ marginTop: 8, alignItems: 'flex-start' }}>
              <textarea
                className="textarea mono"
                rows={2}
                style={{ fontSize: 10 }}
                placeholder='{"text":"hello"}'
                value={toolArgs[t.name] ?? ''}
                onChange={(e) => setToolArgs((prev) => ({ ...prev, [t.name]: e.target.value }))}
              />
              <Button size="sm" variant="outline" onClick={async () => {
                try {
                  const args = toolArgs[t.name]?.trim() ? JSON.parse(toolArgs[t.name]) : {}
                  if (!toolServer) return
                  const out = await api.callMcpTool(toolServer.id, t.name, args)
                  setToolResult(out)
                  toast({ title: out.ok ? '调用成功' : '调用返回错误', desc: t.name, tone: out.ok ? 'ok' : undefined })
                } catch (err: any) {
                  toast({ title: '调用失败', desc: String(err?.message ?? err).slice(0, 160) })
                }
              }}>调用</Button>
            </div>
          </div>
        ))}
        {(toolServer?.tools ?? []).length === 0 && <div className="tiny">还没有探测到工具，请先点击“探测”。</div>}
        {toolResult && (
          <div style={{ marginTop: 12 }}>
            <div className="tiny" style={{ marginBottom: 4 }}>最近调用结果</div>
            <pre className="mono" style={{ fontSize: 9, maxHeight: 220, overflow: 'auto', background: 'var(--bg-deep)', padding: 8, borderRadius: 6 }}>{JSON.stringify(toolResult, null, 2)}</pre>
          </div>
        )}
      </Modal>

      <Modal
        open={mcpOpen}
        onClose={() => !mcpBusy && setMcpOpen(false)}
        title="添加 MCP Server"
        subtitle="仅支持 HTTP/HTTPS MCP endpoint；工具输出会作为不可信外部数据进入上下文。"
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => setMcpOpen(false)} disabled={mcpBusy}>取消</Button>
            <Button variant="primary" onClick={addMcpServer} disabled={mcpBusy || !mcpName.trim() || !mcpUrl.trim()}>添加</Button>
          </>
        }
      >
        <Field label="名称">
          <input className="input" value={mcpName} onChange={(e) => setMcpName(e.target.value)} placeholder="research-tools" />
        </Field>
        <Field label="HTTP endpoint" hint="必须实现 JSON-RPC 2.0 与 tools/list、tools/call。">
          <input className="input mono" value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="http://127.0.0.1:9000/mcp" />
        </Field>
        <Field label="Bearer Token（可选）">
          <input className="input" type="password" value={mcpToken} onChange={(e) => setMcpToken(e.target.value)} placeholder="留空表示无认证" />
        </Field>
      </Modal>
    </>
  )
}
