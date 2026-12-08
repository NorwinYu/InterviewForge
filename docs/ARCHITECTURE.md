# InterviewForge 模块总览：存储 / API / 逻辑

> 本文件只写**结构**与**不变量**。会随时间变化的运行数据（文档数、库大小、会话数）由
> `GET /kb/collections`、`GET /system/storage`、`GET /health` 现场返回，不在文档里重复抄写——
> 抄写过的数字必然漂移，这正是 `pnpm docs:claims` 存在的原因。

## 1. 分层

```
Web UI (Vite :5178，或由 Host 直接托管 dist)
   │  fetch + SSE（Bearer Profile Token）
Agent Host (Hono :8787)
   ├── API 层       214 条 /api/v1 路由（routes/* 按领域拆分，api.ts 只做装配）
   ├── Agent Kernel  8 Agent · 16 工具 · 事件日志 · 检查点 · 中断 · 溯源
   ├── Capability   知识库/考点/简历/语音/代码/网页/记忆/重排/OCR/沙箱
   └── Store 层     system.db · shared.db · profiles/<id>/{app,lineage}.db
```

## 2. 模块表

| 模块 | 存储（表） | API（主要） | 关键逻辑 |
| --- | --- | --- | --- |
| **认证 / Profile** | `system.db`: `profiles` `profile_tokens` `audit` | `/profiles` `/profiles/:id/{unlock,lock,pin,reset-pin}` `/me` `/tokens` | scrypt PIN；HMAC Profile Token（含 `ver`/`jti`，可轮换撤销）；每 Profile 独立目录 |
| **供应商 / 路由** | `providers` `provider_key_history` `capability_routes` | `/providers*` `/capability-routes/:key` `/probe` | Key 用 AES-256-GCM（`keys/master.key`）加密；成员不能改写路由或探针；**配了 Key 但路由仍指向 mock 时界面必须提示** |
| **会话 / 面试** | `app.db`: `sessions` `events` `runs` `checkpoints` `interrupts` `tool_calls` | `/sessions*` | append-only 事件；检查点恢复；暂停/恢复；**首题先出、其余后台补齐**；同场题目按主题去重 |
| **评分 / 报告** | `report_versions`（哈希+HMAC+meta） | `/versions*` `/rescore` `/citations/verify` | Judge 面板中位数；失败运行标 `unavailable` 而不是伪造分数；报告只有 `report-builder` 一个组装点 |
| **知识库（私有）** | `kb_collections/documents/chunks/fts` `kb_eval_sets/runs` `web_snapshots` | `/kb/*` | 结构感知切分；FTS5 + 向量 RRF；URL/文件/收件箱导入；评测集 recall/MRR；**后台重建索引**（worker 异步嵌入 + 进度轮询，不堵事件循环） |
| **考点（知识图谱）** | `kb_topics` `kb_topic_sources` `kb_topic_merges` | `/kb/topics`（含 `/rebuild`、`/merges*`、`/merge`、`PATCH /:id`） | 从标题抽取 → 归一化聚类 → **待确认的合并建议**；`kind` 区分技术考点与项目叙事；改名/合并可撤销 |
| **共享库** | `shared.db`: `shared_collections/documents/chunks/versions/acl/audit` | `/kb/shared/*` `/kb/collections/:id/{acl,transfer}` | `use/edit/admin`；撤销即生效；所有权转交；审计 CSV |
| **简历** | `resumes` | `/resumes*` | PDF/DOCX/MD/TXT 解析；**PDF 无 Markdown 标题时用模型结构化**（合并而非覆盖原文）；版本对比与激活 |
| **OCR** | `egress` | `/ocr`；简历/知识库导入自动调用 | DeepSeek `/v1/tools/ocr`（分页）；无 Key 回退 `IFG_OCR_CMD` |
| **图像理解** | `egress`、`events(vision.analyzed)` | `/vision/analyze` | DeepSeek vision；识图结果可插入作答 |
| **语音** | `settings.tts.*` `settings.asr.*` `recordings` | `/tts` `/asr/transcribe` `/asr/bench` | TTS/ASR 都只走 DeepSeek；无 Key 明确报错，不回退假文本 |
| **代码** | `tool_calls`（结果）+ 事件 | `/code/run` `/code/quota` `/code/pool` | 沙箱：只继承 PATH/LANG/TMPDIR，HOME 指向临时目录，超时与输出上限硬编码；Pyodide 跑在沙箱子进程里（512MB，js bridge 碰不到宿主） |
| **记忆 / 复习** | `memory_blocks` `facts` `episodes` `reflections` `learner_kp` `review_queue/log` `kp_snapshots` | `/memory*` `/review/wrong-book` `/heatmap` | 会后沉淀；间隔重复；错题本；问教练 |
| **联网** | `web_snapshots` `egress` | `/kb/web/snapshots`、工具 `web.search` / `web.fetch` | DeepSeek Search/Fetch；Kernel 按 `webTiming` 强制放行/拒绝 |
| **溯源** | `lineage.db`: `calls` `claims` `nodes` `edges` `payloads` | `/lineage/*` | outbox → 投影；SAW/PRODUCED/CITES；引用校验；每条结论可回到原文 |
| **模型** | `models` | `/models/catalog` `/models/:id/{download,pause,activate}` | 推荐清单；HF→镜像；断点续传；装完自动注册向量目录 |
| **MCP** | `mcp_servers` | `/mcp/servers*` `/mcp`（服务端） | HTTP + stdio 长连接；工具开关；审批；审计 |
| **A2A** | `a2a_tasks` | `/.well-known/agent-card.json` `/.well-known/agents*` `/a2a` | 卡片发现；`message/send` / `tasks/get` / `tasks/cancel`；一个 task 一场面试；内部委派共用同一 handler |
| **作业 / 保留** | `job_runs` `retention_overrides` | `/admin/jobs*` `/settings/retention` | 每日清理 + 收件箱同步 + 审计导出；失败可重试 |
| **可观测** | `usage` `egress` `audit` | `/usage` `/egress` `/system/storage` `/admin/runtime/info` | 成本/预算；外发记录；运行时探针 |
| **CLI** | 同一套 DB（attached 或 `--standalone`） | — | `ifg doctor/sessions/verify/export/kb*/asr bench/judge calibrate/lineage gc` |

## 3. 服务端文件布局

```text
server/
  api.ts            976 行 · 中间件、错误映射、健康检查、Profile 与 MCP 入口、挂载各路由
  http.ts           190 行 · 共享依赖：runtime、token 签发、profileOf、sessionDto、readJson
  events.ts         58 行 · 进程内事件通知：SSE 等待者按会话唤醒
  a2a.ts            203 行 · A2A 协议对象：agent card、task、JSON-RPC 错误形状
  a2a-handler.ts    147 行 · 与传输无关的 A2A RPC：message/send、tasks/get、tasks/cancel、委派
  a2a-client.ts     60 行 · 进程内 A2A 客户端：委派走同一份 handler

  routes/
    sessions.ts     791 行 · 开始/作答/提示/暂停/代码/评分/报告/导出
    knowledge.ts    727 行 · 私有库、考点、共享库、评测集、导入、审计、后台重建索引
    runs.ts         495 行 · run 检查点、重放、SSE
    providers.ts    336 行 · 供应商、能力路由、TTS/ASR 设置、端口
    provenance.ts   210 行 · 调用链、引用、谱系图、导出的脱敏 JSON
    memory.ts       236 行 · 记忆块、事实、反思、复习、质量与遗忘审计
    a2a.ts          51 行 · A2A 发现与 RPC 入口
  interview/
    engine.ts        1889 行 · 会话状态机、逐题评分、结束与重评、暂停/继续、代码运行
    scoring.ts       275 行 · 逐题评分的唯一入口（面板、修复、失败标 unavailable）
    run-step.ts      105 行 · agent 步骤：截止、失败分类、取消、单条事件
    phase.ts         76 行 · 步骤 + 失败策略的声明式执行（abort/degrade/background/when）
    concurrency.ts   19 行 · 并发的集中声明：出题池、评分面板、作答并行
    report-builder.ts92 行 · 报告的唯一组装点（首评与重评共用，签名前先装满派生字段）
  kernel/
    tool-payload.ts  82 行 · 工具结果的结构化裁剪：保 refs，丢最长的数组
  capabilities/
    kb-topics.ts           · 考点抽取：过滤、归一化、聚类、技术/叙事的形态判定
    kb-topics-store.ts     · 考点的持久化、重建（幂等）、合并建议与撤销
    resume-structure.ts    · PDF 简历的模型结构化（失败不影响导入）
```

拆分前 `api.ts` 是 2962 行。每个路由模块只依赖 `http.ts`，没有互相引用；`register*(app)` 在 `api.ts` 里按顺序挂载，路由行为与拆分前逐条一致（323 项测试覆盖）。

## 4. 会话生命周期（当前实现）

```text
start ──► 规划（可选跳过）──► 出第一题 ──► 问出去（可答题）
                                  └──► 后台继续出剩下的题（会话锁内追加）
answer ─► 分析 ∥ 评分 ─► followup（上限随风格 2–3）│ next ─► 下一题 │ 结束 ─► 报告
```

四条不变量，都是过去踩过的坑：

1. **第一题不等全部题目**：真实模型下等全量准备要 26–42 秒，用户面对空房间。
2. **同一主题不重复**：规划与出题都按归一化 topic 去重（前缀匹配），重复的先用未占用的主题替换。
3. **后台生成不会与新状态打架**：追加题目走 `withSessionLock`，等待正在进行的评分而不是 409；
   宿主关闭时 `engine.dispose()` 让后台立即停手，否则进程不退出。
4. **Coding 题必须真的运行代码**：该题 `codeRuns` 为空时强制 followup，明确要求在编辑器实现并点「运行代码」——
   口头描述解法不算完成；覆盖率阈值与追问上限随面试官风格（`roundPolicy`）变化，不再写死。

## 5. 数据隔离（已实测）

| 检查 | 结果 |
| --- | --- |
| 新 Profile 导入私有文档 | 自己可见 |
| 另一个 Profile 读取该文档列表 | **不可见** |
| 另一个 Profile 用会话 ID 读取 | **404** |
| 文件系统 | 每个 Profile 独立 `profiles/<id>/{app,lineage}.db` |
| 删除 Profile | 目录与 DB 一并删除，已核对 |
| 供应商 Key | 全机共享但加密存储；接口只返回 `hasKey` |
| Profile 创建响应 | 不含 `pin_hash`/`pin_salt` |

## 6. CLI 就绪度

| 命令 | 状态 |
| --- | --- |
| `ifg doctor` | ✅ |
| `ifg sessions` / `kb ls` / `kb search` / `kb add` / `kb sync` / `kb reindex` | ✅ attached 与 `--standalone` 均验证 |
| `ifg kb eval` / `eval sets` / `eval run` / `eval rm` | ✅ |
| `ifg asr bench` | ✅ 需 DeepSeek Key；返回真实 CER/术语/延迟 |
| `ifg judge calibrate` | ✅ |
| `ifg verify` / `verify-file` / `export` / `lineage gc` / `profile ls` | ✅ |
| `ifg import <file.tar.gz>`（从导出的包恢复，`--force` 覆盖同名） | ✅ 与 `ifg export` 往返；attached 模式下会提示重启 Host 才加载 |

## 7. 已知边界

- **检索**：`kb_fts` 双列（heading/text）+ bm25 标题 10× 权重；向量腿只在「词面覆盖率 < 0.7」
  且嵌入为真模型（onnx/command）时参与——标题集 recall@5 从 21% 提到 81%，依据与复现方式见
  [`docs/RESEARCH.md`](RESEARCH.md) §1。哈希嵌入不参与融合（实测为纯噪声）。基准集由产品自身
  生成（`POST /kb/eval/golden`），不依赖任何仓库内固定数据。
- **语音**：只有 DeepSeek；无 Key 时明确报错，不回退假文本。
- **重排**（词面兜底）与 OCR（未配置命令）仍是可选端口。
- **准备耗时**：指定考点约 15 秒出第一题，自动规划约 28 秒（规划器限时 12 秒）。
- **单机单进程**：没有多进程/多机部署路径，SQLite 与本地文件是唯一存储。

## 8. 架构债与优先级

按「真实收益 / 风险」排序，状态随实现更新。这一节存在的意义是：优化不留在对话里。

| # | 问题 | 状态 |
| --- | --- | --- |
| ① | 会话状态是「读整行 → 内存合并 → 全列写回」，并发写不同字段会互相覆盖 | **已完成**：按字段更新、`cost`/`tokens` 同语句派生、`expectedVersion` 为真正 CAS、冲突有界重试 |
| ② | KB 向量检索每次全表扫描并双重计算余弦 | **已完成**：有界 top-200 紧凑扫描，候选只在水化两腿并集；标题加权 + 救援式向量腿（见 `RESEARCH.md`） |
| ③ | SSE 每个事件一次 flush | **已完成**：整批一次写入，帧语义不变 |
| ④ | 客户端类型与服务端 schema 各写一遍 | **已完成**：`shared/contracts.ts` 描述线格式，运行时用真实 DTO 校验，编译期用 `src/api/contract-guard.ts` 逐字段断言。上手即抓出 3 个「UI 读的字段服务端没有」的缺陷 |
| ⑤ | provider 断流后只能整轮重试 | **已完成（保守路径）**：断流带 `partialChars` 明确告知（UI 显示「生成 N 字后断开，本题未计分，可重试」）；昂贵的 POST 支持 `Idempotency-Key`，重放返回首次结果、不重复作答与计费。真正的**续写**仍需 provider 级支持，未做 |
| ⑥ | 前端测试只覆盖传输与路由 | **已完成（部分）**：SSE 分帧/重连/401 与 hash 路由已覆盖；组件级渲染仍靠 E2E |
| ⑦ | 只有预算检查，没有并发闸门 | **已完成**：预算在计费时刻生效；`IFG_MAX_CONCURRENT_SESSIONS` 限制跨会话并发 |
| ⑧ | 候选代码只有进程级隔离 | **已完成**：进程组 + seatbelt（禁网、禁读写数据目录），四语言实测可用 |
| ⑨ | 重建索引同步跑嵌入，`Atomics.wait` 死等 worker，整个事件循环冻结数分钟 | **已完成**：`AsyncOnnxEmbedder` 在独立 worker 跑 ONNX、主线程 await 完成消息；POST 启动作业即返回 + GET 轮询进度，末尾短事务原子换索引。4000 片段基准最长停顿 43 ms（旧同步路径全程冻结）。详见 `RESEARCH.md` §1.7 |
| ⑩ | skill 按题型拼进 system 前缀，切换题型即失配 prefix cache | **已完成**：skill 移到 volatile 尾部（KERNEL_RULES 仍留在 system），同场会话 system 段逐字节恒定；测试断言跨题型时 `messages[0]` 不变且 skill 仍被投递 |
| ⑪ | 一轮多个 tool_call 串行 `await` | **已完成**：按工具注册表的 `readOnly && !sideEffect` 判定并行，`Promise.all` 执行只读工具、其余串行；允许列表 / 联网门控 / 重复计数仍在执行前同步完成。实测两个 250 ms 只读工具 257 ms 完成（串行约 500 ms） |
| ⑫ | 工具结果 `JSON.stringify(...).slice(0, 9000)` 硬切，切断 JSON 且丢掉末尾 `refs` | **已完成**：`trimToolPayload` 结构化裁剪——`summary`/`refs` 永远保留、按最大数组从尾部丢弃、带 `truncated`/`dropped` 告知模型；400 片段实测裁到 8963 字符仍可 `JSON.parse` 且 30 条 refs 完整 |
| ⑬ | `AgentDef.maxSteps` 与 `Policy.maxSteps` 两套上限并存，触发时无法归因 | **已完成**：有效上限取两者较小值，`BudgetExceededError.limit` 标注 `agent-steps` / `global-steps` / `session-cost` / `session-tokens`，事件里带 `limit` 字段 |
| ⑭ | 记忆淘汰按时间先到先得，第 41 条 episode 再重要也检索不到 | **已完成**：候选窗口先取 `importance >= 0.8` 的行（不看年龄）+ 近一年窗口，再按 relevance/importance/recency 排序；`reflections` 同款。验收：最旧但 `importance=1.0` 的事件仍能命中 |
| ⑮ | `memory.search` 工具把 core 块又返回一遍（system 里已经有了） | **已完成**：`memorySearch(..., { includeCore: false })` 供工具使用；上下文装配保持默认 |
| ⑯ | `judgePanel` 默认 1，`spread` 算了不用；judge 的 `confidence` 也没人读 | **已完成**：project/coding 默认 3 席、fundamentals 1 席（显式配置优先）；`spread > 15` 或 judge 自评 `low` 时追加一次采样（上限 3），并在 `meta.panel.needsReview` 与 `judge.disagreement` 事件里透出 |
| ⑰ | 只有会话级 token 预算，单个 run 可吃掉全部额度 | **已完成**：`IFG_RUN_TOKEN_BUDGET`（默认 200k），按 run 累计并在每步校验，超限抛 `run-tokens` |
| ⑱ | 只有「重复调用」检测，换词重查即可绕过 | **已完成**：按「新增引用 / 非空结果」判定进展；连续两步无进展先注入提示，再一步强制收尾，事件记 `no_progress` / `stalled` |
| ⑲ | 作答超时只拒绝 Promise，run 仍在跑：继续烧 token、继续写库 | **已完成**：`AgentKernel.cancelSession()` 中止该会话的全部在飞 run；超时处理器先取消再拒绝，并写 `answer_timeout` 事件记录中止数量 |
| ⑳ | 注入检测只有 3 条正则，且**从未被任何代码调用**；guardrail 只有 allow/deny | **已完成**：`screenUntrusted()` 覆盖 10 类绕过（含中文宾语前置语序），返回 `clean` / `suspicious` 三态而非硬拦截；作答命中时在数据块后追加 `<safety_note>`，并在 manifest 记 `screen:suspicious` 供审计。真正的防线仍是结构性的（转义闭合标签 + 工具白名单），正则只是提示信号 |
| ㉑ | `memorySearch` 用子串匹配，中文无空格查询几乎必然失败 | **已完成**：新增 `memory_fts`（迁移 16），写入时用与知识库相同的 CJK 分词（字符 + bigram）预处理，查询同法分词；排序取词面与 FTS 的较大值。首次检索自动回填 |
| ㉔ | 覆盖度阈值（0.62）是手选的，没有回放依据 | **已完成（工具就绪）**：`scripts/calibrate-coverage.mjs` 从事件日志回放「阈值 → 追问增量 / 收尾方式」；首跑 mock 数据 33 轮最大覆盖度 0.42，**不可用于校准**，脚本会自己警告——需要真实供应商的会话 |
| ㉔ | 覆盖度阈值（0.62）是手选的，没有回放依据 | **已完成（有数据，带保留）**：`scripts/calibrate-live.mjs` 用真实供应商跑了 6 场 23 轮。0.62 落在 0.08 与 0.72 之间的**空带**：23 轮里没有一轮在 ±0.05 内，0.50~0.70 行为完全相同。结论是「位置稳」，不是「最优」——分布是合成的，真实候选人的中间区间仍未观测 |
| ㉖ | 后台出题被崩溃打断后，会话永久缺题：plan 说 9 题、实际只有 3 题，且没有任何机制发现 | **已完成**：`state.plan` + `state.prepare` + 已有题目足以续跑。boot 时 `resumeInterruptedPreparation()` 扫描 `active/paused` 且 `prepare` 未完成的会话，按**实际已持久化的题数**校正 `done` 后继续生成；`prepareRemaining` 加了单飞锁，同一会话不会并行准备两次。事件记 `PrepareResumed`（每次恢复一条，不是每题一条） |
| ㉗ | 每个 agent 调用点各自 `catch`：超时不取消 run、失败不留事件、错误类型靠字符串猜 | **已完成（含 turn-analyst）**：`server/interview/run-step.ts` 收口「启动 → 截止 → 分类 → 取消 → 单条事件」，返回 `timeout / aborted / budget / provider / error` 判别式结果。**全部 agent 调用点已迁移**（planner / interviewer / hint / 出题 / 修复 / 记忆沉淀 / coach×2 / judge 面板与修正），`engine.ts` 与 `scoring.ts` 中不再有直接 `kernel.start`（含之前漏掉的多行写法）；judge 面板用 `runSteps()` 并行启动 N 次采样。turn-analyst 的失败语义保持「降级为追问」，但补上了截止与取消 |
| ㉙ | SSE 靠 140ms 轮询 `events` 表：每个订阅者每秒查库 7 次，事件还要多等 140ms | **已完成**：新增 `server/events.ts` 进程内通知——`appendEvent` 提交后唤醒该会话的等待者，两个 SSE 端点改为「读表到游标 → 等通知（15s 兜底）」。数据库仍是唯一真相（`eventsSince(cursor)` 不会漏），通知只是唤醒信号。实测事件到达延迟 140ms → **21ms**；空闲流不再查库 |
| ㉛ | 跨会话并发满时直接 429，即使空位马上就空出来 | **已完成**：`IFG_SESSION_QUEUE_MS`（默认 8s）有界等待——满额时先等空位，等到才执行；超时仍返回 429，但错误里带「排队 N 秒后仍无空位」。同一会话仍走原来的 409（语义不同，不混为一谈） |
| ㉜ | 记忆衰减对所有类型用同一个半衰期（45 天） | **已完成**：`MEMORY_HALF_LIFE_DAYS = { episode: 45, fact: 180, reflection: 90 }`——情节绑定单场面试、衰减快；事实描述候选人、留得久；反思居中。测试：同年龄（60 天）同重要性的 fact 与 episode，fact 必须排在前面 |
| ㊸ | 进度式出题下「没有下一题」等于「面试结束」：plan 3 题、答完第 1 题就收尾 | **已完成**：`waitForNextQuestion()` 在收尾前检查 `plan` 是否还欠题；后台出题与作答路径的锁冲突用**内存交接**（`handedOff`）打破——出题发现会话正忙就把题交给等待方，由等待方落库。真实运行验证：plan=2 → 实际 2 题、4 次作答 |
| ㊹ | 后台出题失败后 `prepare` 标记永远挂着，既无人等待也无人解释 | **已完成**：每批尝试结束后结算——恢复 `done >= total` 或记 `PrepareIncomplete{planned,generated}` 并清除标记，报告侧已能按实际题数标注不完整 |
| ㊻ | 记忆沉淀从未真正执行：`phase` 在初始化前被引用（TDZ），107/118 场静默失败 | **已完成**：curator 产出改为局部变量；回归测试断言会话结束后 `episodes` 确实增加 |
| ㊼ | planner 被自己的截止时间砍掉：实测 p50 13.0s / p90 16.8s，而预算是 12s | **已完成**：默认 20s；已指定 `focusKps` 的会话本来就跳过 planner |
| ㊽ | 模型输出格式的细微差异被当成失败：analyst 返回 probe/follow_up 等 8 种说法只认 2 种，86% 的分析被降级为默认值 | **已完成**：动作同义词归一（单一词表）、百分数形态的 coverage/importance 折算而非截断 |
| ㊾ | 归一化走「无问题也归一」路径会改变收尾语义，导致测试挂起 | **已完成**：该路径只归一化动作；覆盖率折算只在发现问题时执行 |
| ㊺ | `IFG_EMBED_CMD` 被已注册的本地 embedding 覆盖：显式配置被默默忽略，且只在 CI 暴露 | **已完成**：命令改为**优先于**已注册模型（显式配置即覆盖）。之前顺序相反，某个用例先 `activateLocalEmbedding()`（CI 上模型文件缺失，内部回退成 hash 向量）就吞掉了后续用例的命令。新增用例「命令在已注册 embedder 之上仍然生效」。另：命令不读 stdin 时父进程写入会 EPIPE，Linux 上必现——与 TTS 同类问题，已在两处都用「status 0 且 stdout 非空则忽略 EPIPE」处理 |
| ㉝ | 上下文压缩是截断：只看得到最近 3 题，每题 260 字符，更早的整段消失 | **已完成**：最近 3 题保持原文（编号用绝对序号），更早的轮次改为**基于已有评分的结构化摘要**——`Q1（考点）：84 分 · 命中 3/4 · 未命中「重写期间的阻塞」`。不额外调用模型，确定性、可测试；信息是后续提问真正需要的（得分与缺口），而不是被切半的散文 |
| ㉞ | 核心记忆块没有维护：被支撑的事实全过期了，块仍然常驻 prompt；高价值事实也永远不会被提升 | **已完成**：`reviewCoreBlocks()` 按**标题 token** 判断支撑（用正文会因 CJK bigram 把「候选人都说了」误判为支撑），标记 `stale` 并给出原因；`promotionCandidates()` 列出 importance ≥ 0.8 且未被任何块覆盖的事实。**只读**——退休一个常驻 prompt 的块该由人决定 |
| ㊶ | 编排是命令式的：`prepare()` 200 行顺序代码，失败语义由缩进决定 | **已完成**：`prepare()` 现在是声明式的五个步骤（plan / first-question / ask / remainder / settle），每步带 `policy` 与 `when`；`runPhase()` 返回 completed / skipped / failed，跳过也是记录而不是静默 |
| ㊱ | 工具参数校验失败只给一句泛化错误，模型无法自我修正（且没有约束解码） | **已完成（边界强制 + 可行动反馈）**：schema 仍在执行前强制校验（`tool.schema.parse`），但失败时返回字段路径与原因（`query: String must contain at least 1 character(s)`），并记 `tool.schema_rejected` 事件。**没有做真正的约束解码**——只有 OpenAI 兼容供应商的 `json_object` 模式，`json_schema` 未接入；这是有意的取舍，不是遗漏 |
| ㊷ | 并发没有声明：`runPool` / `Promise.all` / 面板循环散在调用点 | **已完成**：`server/interview/concurrency.ts` 把三处并行（出题池、评分面板、作答的分析∥评分）声明在一处，出题与面板改为读取它 |
| ㊳ | Director 名不副实：`AGENTS.director` 定义了却没有任何代码通过 kernel 调用它 | **已完成（可选路径）**：新增 `delegate` 工具（planner / question-smith / interviewer / coach），`IFG_DIRECTOR=1` 时 `prepare()` 先让总控编排、由它委派 planner，计划校验仍走同一套逻辑；总控返回散文或超时则回退到原有 planner 路径，并记 `DirectorFallback` / `PlanDeadline`。默认关闭：它多一次往返，确定性路径已经够用 |
| ㊴ | 无 A2A：第三方系统只能靠私有 HTTP 调用 | **已完成**：`GET /.well-known/agent-card.json` + `/.well-known/agents[/{id}.json]` 做发现，`POST /a2a` 提供 `message/send`、`tasks/get`、`tasks/cancel`。一个 task 对应一场面试（`a2a_tasks`，迁移 18）：首条消息返回 `input-required` + 第一题，之后视为作答，结束时 `completed` 并带报告产物。`capabilities.streaming` 声明为 false |
| ㊵ | 智能体之间的委派是私有调用，与对外协议不一致 | **已完成**：RPC 逻辑抽成 `handleA2A()`（传输无关），HTTP 路由与 `inProcessA2A()` 共用同一份实现；`delegate` 工具改走 A2A `message/send` + `metadata.agent`，任务落 `a2a_tasks` 可查。Director 能做的委派与外部 A2A 客户端能做的完全一致，回归会在同一处暴露 |
| ㊲ | 模型连续空转（反复换措辞检索同一件事）无法识别 | **已解决（启发式）**：`stalledSteps` 统计「没有新增引用/结果」的步数，连续两步记 `no_progress`、三步强制收尾。它不是 LLM 判官，但覆盖了审查指出的场景，且零额外成本 |
| ㉟ | 记忆质量没有可观测指标 | **已完成**：`GET /memory/quality` 返回各类计数、被真正使用过的反思数、有效事实平均重要性、同 subject 冲突数、陈旧核心块数 |
| ㉚ | `state.prepare` 与真实题数会漂移（老数据里 `done` 可能大于实际） | **已完成**：恢复时按实际持久化的题数校正；plan 已满足但标记残留时直接结算 |
| ㉘ | 调度散落在 engine 9 处、scoring 1 处，没有声明式编排 | **部分**：所有步骤现在走同一原语（`runStep` / `runSteps`），调度点从 10 处收敛为 12 次原语调用且失败语义一致；仍未抽出声明式的编排器对象 |
| ㉕ | 记忆删除无痕：「忘了」无法区分没记过 / 随会话删除 / 被取代 | **已完成**：迁移 17 建 `memory_evictions`，`purgeSession` 在删除前逐条记录 `kind/ref_id/reason/detail`；`GET /memory/evictions` 列出最近记录 |
| ㉒ | `facts` 无 `subject`，无法判断两条是否同一件事 | **已完成**：迁移 15 加列；memory-curator 必须输出 `subject`（唯一需要改 prompt 的一条），校验拒绝超长值，缺失时用归一化文本兜底 |
| ㉓ | 两条矛盾事实并存且无法分辨 | **已完成（读时推理）**：按审查修订版的结论——不在写入时覆盖（会丢细节），同一 `subject` 的多条按时间倒序一起返回，`MemoryHit.subject` 交给读侧判断；`valid_to` 仅保留给人工确认失效 |

| ㊿ | 覆盖率兜底一律写死 0.3：分析器降级时，明显答了一半的题也被当成「几乎没答」 | **已完成**：兜底值改由逐点命中推算（hit=1、partial=0.5），有自评值时仍以自评为准 |
| 51 | 出题失败不重试：5/118 场的计划没兑现，报告只能标「不完整」 | **已完成**：同一批未生成的条目重试一次，并记 `PrepareRetry` 事件 |
| 52 | 等下一题的窗口固定 20s，而单题生成 p50 19s / p90 24.8s——等于没等 | **已完成**：按还欠几道题给时间（每道 25s，封顶 60s） |

| 53 | judge 面板 3 个席位发同一个 prompt，而 judge 的 temperature 是 0：三倍成本换同一个分数，并行发起连前缀缓存都共享不到 | **已完成**：默认 1 席；不确定时改为「针对弱项的复核」，换问法才有独立信号 |
| 54 | curator 每次读整份报告（平均 12k token），是输入最大、命中率最低（6%）的 agent | **已完成**：改为投影摘要（主题、分数、未命中要点），原文不再入 prompt |
| 55 | 缓存命中率没有参照系：不知道 40% 是低还是已到顶 | **已完成**：新增 `llm.cache.ceiling`，由 `context.assembled` 的层 token 现算可缓存前缀占比 |

| 56 | 混合检索里词法腿靠一个 0.01 的加成实际垄断排序：它的量级等于 RRF 的 top-1 贡献（0.6/60），向量腿永远只能当背景 | **已完成**：k 由 60 降到 20、去掉加成；三个评测集上 recall 81.3%→85%（self-headings）、82.8% 加权，MRR 0.698→0.702 |
| 57 | 融合参数没有搜索依据，只有「试过」 | **已完成**：`scripts/kb-sweep.mjs` 在三个评测集上网格搜索，参数变更必须带评测数字 |

| 58 | 改写类查询的召回只有 33%：本地 bge-small + 短片段对「零字面重叠」的问法不够 | **部分完成**：LLM 重排（`IFG_KB_RERANK=1`）把该集 recall 提到 44%，默认关闭以免每次检索多一次调用；更大的嵌入模型是下一步 |
| 59 | 官方推荐的 bge 查询前缀在这个量化模型上是负收益（22%→11%） | **已完成**：默认关闭，保留开关；结论写进 OPERATIONS，避免下次又「按文档加上去」 |

| 60 | 重排默认关闭，且它在生产路径上没有可测量的增益 | **已量化**：9 条改写查询中 6 条的目标不在候选池内——瓶颈在第一阶段召回，不在排序；重排保留为开关，结论写进 OPERATIONS |
