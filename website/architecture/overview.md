# 整体架构

> 本页描述系统的**结构**与**设计不变量**。运行期数据（文档数、库大小、会话数）由 `GET /kb/collections`、`GET /system/storage`、`GET /health` 现场返回。

## 分层

<div class="layer-stack">
  <div class="layer ui">
    <span class="layer-name">客户端 · React 19 + Vite 6</span>
    <div class="chips"><span>16 屏幕</span><span>fetch + SSE</span><span>Bearer Profile Token</span></div>
  </div>
  <div class="layer api">
    <span class="layer-name">Agent Host · Hono 127.0.0.1:8787 · 单进程</span>
    <div class="chips"><span>API + 鉴权 · 214 路由 · PIN/scrypt · Idempotency-Key</span><span class="hot">Agent Kernel · 8 Agent · 16 zod 工具 · 事件日志 / 检查点 / 中断</span><span class="job">后台作业 · 重建索引 worker · 保留 / 收件箱 / 审计</span></div>
  </div>
  <div class="layer cap">
    <span class="layer-name">能力层 Capabilities</span>
    <div class="chips"><span>混合检索 · FTS5 BM25 + 向量 RRF</span><span>本地 ONNX 嵌入 · Sync / Local / Async</span><span>代码沙箱 · seatbelt · 进程组</span><span>语音 TTS/ASR · OCR / 识图</span><span>联网 search/fetch · MCP · A2A</span></div>
  </div>
  <div class="layer store">
    <span class="layer-name">本地存储 · 仅 SQLite + 文件</span>
    <div class="chips"><span>system.db · profiles / providers</span><span>shared.db · 共享库 ACL</span><span>profiles/&lt;id&gt;/ · app.db + lineage.db</span></div>
  </div>
  <div class="layer ext">
    <span class="layer-name">外部 · 配 Key 时出网</span>
    <div class="chips"><span>供应商 LLM / 语音 / OCR</span><span>MCP servers · Web</span><span>egress 审计</span></div>
  </div>
</div>

前端通过 `fetch` 与 **SSE**（Server-Sent Events）与服务端通信，鉴权用 Bearer Profile Token。服务端是单进程 Hono 应用，按领域把路由拆到 `routes/*`，`api.ts` 只负责装配与中间件。颜色按层区分：紫=客户端、靛=Host/Kernel、青=能力、绿=本地存储、琥珀=后台作业、玫红=外部出网。

从输入到报告的**完整链路**（导入→索引→出题→面试→评分→报告→溯源→沉淀）见 [端到端全流程](/architecture/full-flow)。

## 模块清单

| 模块 | 存储（表） | API（主要） | 关键逻辑 |
| --- | --- | --- | --- |
| **认证 / Profile** | `system.db`: `profiles` `profile_tokens` `audit` | `/profiles` `/profiles/:id/{unlock,lock,pin,reset-pin}` `/me` `/tokens` | scrypt PIN；HMAC Profile Token（含 `ver`/`jti`，可轮换撤销）；每 Profile 独立目录 |
| **供应商 / 路由** | `providers` `provider_key_history` `capability_routes` | `/providers*` `/capability-routes/:key` `/probe` | Key 用 AES-256-GCM 加密；成员不能改写路由或探针；配了 Key 但路由仍指向 mock 时界面提示 |
| **会话 / 面试** | `app.db`: `sessions` `events` `runs` `checkpoints` `interrupts` `tool_calls` | `/sessions*` | append-only 事件；检查点恢复；暂停/恢复；首题先出、其余后台补齐；同场题目按主题去重 |
| **评分 / 报告** | `report_versions`（哈希+HMAC+meta） | `/versions*` `/rescore` `/citations/verify` | Judge 面板中位数；失败运行标 `unavailable`；报告只有 `report-builder` 一个组装点 |
| **知识库（私有）** | `kb_collections/documents/chunks/fts` `kb_eval_sets/runs` `web_snapshots` | `/kb/*` | 结构感知切分；FTS5 + 向量 RRF；URL/文件/收件箱导入；评测集 recall/MRR；后台重建索引 |
| **考点（图谱）** | `kb_topics` `kb_topic_sources` `kb_topic_merges` | `/kb/topics`（含 `/rebuild`、`/merges*`、`/merge`、`PATCH /:id`） | 标题抽取 → 归一化聚类 → 待确认合并建议；`kind` 区分技术考点与项目叙事；改名/合并可撤销 |
| **共享库** | `shared.db`: `shared_collections/documents/chunks/versions/acl/audit` | `/kb/shared/*` `/kb/collections/:id/{acl,transfer}` | `use/edit/admin`；撤销即生效；所有权转交；审计 CSV |
| **简历** | `resumes` | `/resumes*` | PDF/DOCX/MD/TXT 解析；无标题 PDF 用模型结构化（合并而非覆盖）；版本对比与激活 |
| **OCR / 图像** | `egress`、`events(vision.analyzed)` | `/ocr` `/vision/analyze` | 分页 OCR；识图结果可插入作答；无 Key 回退可配置命令 |
| **语音** | `settings.tts.*` `settings.asr.*` `recordings` | `/tts` `/asr/transcribe` `/asr/bench` | TTS/ASR 走真实供应商；无 Key 明确报错 |
| **代码** | `tool_calls` + 事件 | `/code/run` `/code/quota` `/code/pool` | 沙箱只继承 PATH/LANG/TMPDIR，HOME 指向临时目录，超时与输出上限硬编码；Pyodide 跑在隔离子进程 |
| **记忆 / 复习** | `memory_blocks` `facts` `episodes` `reflections` `learner_kp` `review_queue/log` `kp_snapshots` | `/memory*` `/review/wrong-book` `/heatmap` | 会后沉淀；间隔重复；错题本；问教练 |
| **联网** | `web_snapshots` `egress` | `/kb/web/snapshots`、工具 `web.search` / `web.fetch` | 按 `webTiming` 强制放行/拒绝 |
| **溯源** | `lineage.db`: `calls` `claims` `nodes` `edges` `payloads` | `/lineage/*` | outbox → 投影；SAW/PRODUCED/CITES；引用校验；每条结论可回到原文 |
| **模型** | `models` | `/models/catalog` `/models/:id/{download,pause,activate}` | 推荐清单；HF→镜像；断点续传；装完自动注册向量目录 |
| **MCP** | `mcp_servers` | `/mcp/servers*` `/mcp` | HTTP + stdio 长连接；工具开关；审批；审计 |
| **A2A** | `a2a_tasks` | `/.well-known/agent-card.json` `/.well-known/agents*` `/a2a` | 卡片发现；`message/send` / `tasks/get` / `tasks/cancel`；一个 task 一场面试 |
| **作业 / 保留** | `job_runs` `retention_overrides` | `/admin/jobs*` `/settings/retention` | 每日清理 + 收件箱同步 + 审计导出；失败可重试 |
| **可观测** | `usage` `egress` `audit` | `/usage` `/egress` `/system/storage` `/admin/runtime/info` | 成本/预算；外发记录；运行时探针 |
| **CLI** | 同一套 DB（attached 或 `--standalone`） | — | `ifg doctor/sessions/verify/export/kb*/asr bench/judge calibrate/lineage gc` |

## 服务端文件布局

```text
server/
  api.ts           中间件、错误映射、健康检查、Profile 与 MCP 入口、挂载各路由
  http.ts          共享依赖：runtime、token 签发、profileOf、sessionDto、readJson
  routes/
    sessions.ts    开始/作答/提示/暂停/代码/评分/报告/导出
    knowledge.ts   私有库、考点、共享库、评测集、导入、审计、后台重建索引
    runs.ts        run 检查点、重放、SSE
    providers.ts   供应商、能力路由、TTS/ASR 设置、端口
    provenance.ts  调用链、引用、谱系图、导出的脱敏 JSON
    memory.ts      记忆块、事实、反思、复习、简历
  interview/
    engine.ts      会话状态机、逐题评分、结束与重评、暂停/继续、代码运行
    scoring.ts     逐题评分的唯一入口（面板、修复、失败标 unavailable）
    report-builder.ts  报告的唯一组装点（首评与重评共用，签名前先装满派生字段）
  capabilities/
    kb.ts                检索、嵌入桥接、后台重建索引作业
    kb-topics.ts         考点抽取：过滤、归一化、聚类、形态判定
    kb-topics-store.ts   考点持久化、重建（幂等）、合并建议与撤销
    resume-structure.ts  PDF 简历的模型结构化（失败不影响导入）
    async-embed.ts       独立 worker 的异步嵌入桥（重建索引用）
```

每个路由模块只依赖 `http.ts`，没有互相引用；`register*(app)` 在 `api.ts` 里按顺序挂载。这种按领域拆分让每条路由的职责清晰、可独立测试。

## 会话生命周期

```mermaid
flowchart TB
  S["start"] --> P["规划<br/>可选跳过"]
  P --> Q1["出第一题"]
  Q1 --> Ask["问出去<br/>可答题"]
  Q1 -.->|"会话锁内追加"| BG["后台补齐<br/>其余题目"]
  Ask --> A["answer"]
  A --> AS["分析 ∥ 评分"]
  AS -->|"followup（上限随风格）"| Ask
  AS -->|"next"| Ask
  AS -->|"end"| R["报告"]
```

三条设计保证：

1. **第一题不等全部题目**。首题先出、其余后台补齐，用户即刻进入面试，无需等待全量准备。
2. **同一主题不重复**。规划与出题都按归一化 topic 去重（前缀匹配），重复的先用未占用的主题替换。
3. **后台生成与新状态一致**。追加题目走 `withSessionLock`，等待正在进行的评分而不是返回 409；宿主关闭时 `engine.dispose()` 让后台立即停手，进程干净退出。

详见 [Agent Kernel 与会话生命周期](/architecture/agent-kernel)。

## 数据隔离（已实测）

| 检查 | 结果 |
| --- | --- |
| 新 Profile 导入私有文档 | 自己可见 |
| 另一个 Profile 读取该文档列表 | **不可见** |
| 另一个 Profile 用会话 ID 读取 | **404** |
| 文件系统 | 每个 Profile 独立 `profiles/<id>/{app,lineage}.db` |
| 删除 Profile | 目录与 DB 一并删除，已核对 |
| 供应商 Key | 全机共享但加密存储；接口只返回 `hasKey` |
| Profile 创建响应 | 不含 `pin_hash`/`pin_salt` |

详见 [溯源与存储](/architecture/provenance-storage)。

## 工程质量

系统由 **14 道 `verify` 门禁**守护：文件系统健康、隐私扫描、lint、严格类型、可达性、文档端点/声明核对、Mermaid 解析、i18n 完整性、后端测试与覆盖率（272 项，阈值 75/60/65）、前端单测、30 条轨迹不变量评测、前端构建。详见 [测试与门禁](/reference/testing)。

## 模块详解索引

| 模块 | 详解 |
| --- | --- |
| 数据模型与四库隔离 | [数据模型](/architecture/data-model) |
| 鉴权、token、密钥与出网护栏 | [鉴权与安全](/architecture/auth-security) |
| 词面 + 语义救援式检索 | [检索管线](/architecture/retrieval) |
| 本地嵌入、池化与向量索引 | [嵌入与向量索引](/architecture/embedding) |
| 考点抽取、聚类与合并 | [考点图谱](/architecture/topics) |
| 8 Agent / 15 工具 / 事件溯源 | [Agent Kernel 与会话](/architecture/agent-kernel) |
| Judge 面板、报告与签名 | [评分与报告](/architecture/scoring) |
| 语音 / 识图 / 联网 / MCP | [能力层](/architecture/capabilities) |
| 对外 agent 互操作 | [A2A](/architecture/a2a) |
| 供应商、路由与降级 | [供应商与路由](/architecture/providers) |
| 共享集合、ACL 与版本 | [共享库与 ACL](/architecture/shared-kb) |
| 记忆沉淀、BKT 与间隔复习 | [记忆与复习](/architecture/memory) |
| 溯源账本与存储隔离 | [溯源与存储隔离](/architecture/provenance-storage) |
| 多语言沙箱与配额 | [代码沙箱](/architecture/sandbox) |
| worker 化后台重建 | [后台重建索引](/architecture/reindex) |
| 全链路时序 | [端到端全流程](/architecture/full-flow) |
| 214 条路由清单 | [API 参考](/reference/api) |