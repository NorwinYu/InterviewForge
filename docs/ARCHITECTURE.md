# InterviewForge 模块总览：存储 / API / 逻辑

> 统计时间：2026-11-21。所有数字取自本机运行中的实例，不是估算。

## 1. 分层

```
Web UI (Vite :5178)
   │  fetch + SSE（Bearer Profile Token）
Agent Host (Hono :8787)
   ├── API 层            175 条 /api/v1 路由
   ├── Agent Kernel      8 Agent · 13 工具 · 事件日志 · 检查点 · 中断
   ├── Capability 层     知识库/简历/语音/代码/网页/记忆/重排/OCR
   └── Store 层          system.db · shared.db · profiles/<id>/{app,lineage}.db
```

## 2. 模块表

| 模块 | 存储（表） | API（主要） | 关键逻辑 |
| --- | --- | --- | --- |
| **认证 / Profile** | `system.db`: `profiles` `profile_tokens` `audit` | `/profiles` `/profiles/:id/{unlock,lock,pin,reset-pin}` `/me` `/tokens` | scrypt PIN；HMAC Profile Token（含 `ver`/`jti`，可轮换撤销）；每 Profile 独立目录 |
| **供应商 / 路由** | `providers` `provider_key_history` `capability_routes` | `/providers*` `/capability-routes/:key` `/probe` | Key 用 AES-256-GCM（`keys/master.key`）加密；探针用 `default_model`；9 条能力路由 |
| **会话 / 面试** | `app.db`: `sessions` `events` `runs` `checkpoints` `interrupts` `tool_calls` | `/sessions*`（175 条中 27 条） | append-only 事件；检查点恢复；暂停/恢复；超时与预算策略 |
| **评分 / 报告** | `report_versions`（哈希+HMAC+meta） | `/versions*` `/rescore` `/citations/verify` | Judge 面板中位数；证据校验；Coach 归一到量表维度 |
| **知识库（私有）** | `kb_collections/documents/chunks/fts` `kb_eval_sets/runs` `web_snapshots` | `/kb/*`（31 条） | 结构感知切分；FTS5 + 向量 RRF；URL/文件/收件箱导入；评测集 recall/MRR |
| **共享库** | `shared.db`: `shared_collections/documents/chunks/versions/acl/audit` | `/kb/shared/*` `/kb/collections/:id/{acl,transfer}` | `use/edit/admin`；撤销即生效；所有权转交；审计 CSV |
| **简历** | `resumes` | `/resumes*`（9 条） | PDF/DOCX/MD/TXT 解析；结构化字段；版本对比与激活 |
| **OCR** | `egress` | `/ocr`；简历/知识库导入自动调用 | DeepSeek `/v1/tools/ocr`（分页）；无 Key 回退 `IFG_OCR_CMD` |
| **图像理解** | `egress`、`events(vision.analyzed)` | `/vision/analyze`（multipart/data URL） | DeepSeek `deepseek-flash` vision；识图结果可插入作答；Kernel 消息仍为纯文本 |
| **语音** | `settings.tts.*` | `/tts`、`/settings/tts` | DeepSeek TTS（stella/tide，按计费字符），首次合成前提示，可关闭；无 Key 回退 macOS `say` |
| **语音（ASR）** | `settings.asr.*` `settings.asr.bench` `recordings` `egress` | `/asr/transcribe` `/asr/bench` `/asr/cer` | **DeepSeek `/v1/tools/asr` 唯一引擎**；术语纠错；录音存档 |
| **代码** | `tool_calls`（结果）+ 事件 | `/code/run` `/code/quota` `/code/pool` | Pyodide Worker，512MB + 硬超时 + 配额 + 预热池 |
| **记忆 / 复习** | `memory_blocks` `facts` `episodes` `reflections` `learner_kp` `review_queue/log` `kp_snapshots` | `/memory*` `/review/wrong-book` | 会后沉淀；间隔重复；错题本；问教练 |
| **联网** | `web_snapshots` `egress` | `/kb/web/snapshots`、工具 `web.search` / `web.fetch`、`/admin/runtime/probe {search,fetch}` | DeepSeek Search/Fetch（共用 Key），Kernel 按 `webTiming` 强制放行/拒绝 |
| **溯源** | `lineage.db`: `calls` `claims` `nodes` `edges` `payloads` | `/lineage/*`（7 条） | outbox → 投影；SAW/PRODUCED/CITES；全文搜索；引用校验 |
| **模型** | `models` | `/models/catalog` `/models/:id/{download,pause,activate}` | 推荐清单；HF→镜像；断点续传；装完自动注册向量目录 |
| **MCP** | `mcp_servers` | `/mcp/servers*` `/mcp`（服务端） | HTTP + stdio 长连接；工具开关；审批；审计 |
| **作业 / 保留** | `job_runs` `retention_overrides` | `/admin/jobs*` `/settings/retention` | 每日清理 + 收件箱同步 + 审计导出；失败可重试 |
| **可观测** | `usage` `egress` `audit` | `/usage` `/egress` `/system/storage` `/admin/runtime/info` | 成本/预算；外发记录；运行时探针 |
| **CLI** | 同一套 DB（attached 或 `--standalone`） | — | `ifg doctor/sessions/verify/export/kb*/asr bench/judge calibrate/lineage gc` |

## 3. 服务端文件布局

HTTP 层按领域拆成若干模块，`api.ts` 只负责装配。

```text
server/
  api.ts           908 行 · 中间件、错误映射、健康检查、Profile 与 MCP 入口、挂载各路由
  http.ts         223 行 · 共享依赖：runtime、token 签发、profileOf、sessionDto、readJson、
                              resolveCitations、deepseekOcrFor
  routes/
    sessions.ts     691 行 · 开始/作答/提示/暂停/代码/评分/报告/导出 （30 条路由）
    knowledge.ts    619 行 · 私有库、共享库、评测集、导入、审计
    runs.ts         464 行 · run 检查点、重放、SSE
    providers.ts     334 行 · 供应商、能力路由、TTS/ASR 设置、端口
    provenance.ts   195 行 · 调用链、引用、谱系图、导出的脱敏 JSON
    memory.ts    201 行 · 记忆块、事实、反思、复习、简历
  interview/
    engine.ts     1169 行 · 会话状态机、评分、结束与重评、暂停/继续、代码运行
    report-builder.ts 96 行 · **报告的唯一组装点**（首评与重评共用，签名前先装满派生字段）
```

拆分前 `api.ts` 是 2962 行。每个模块只依赖 `http.ts`，没有互相引用；`register*(app)` 在 `api.ts` 里按顺序挂载，路由行为与拆分前逐条一致（231 项测试覆盖）。

## 4. 存储实测

```
~/.interviewforge/                     10 MB
├── system.db        512K   profiles 3 · providers 4 · routes 9 · audit 1038 · job_runs 456
├── shared.db        192K   collections 1 · docs 2 · chunks 6 · acl 2 · audit 314
├── profiles/lin/
│   ├── app.db       6.2M   sessions 2 · events 929 · report_versions 6 · kb 5/15 · resumes 1
│   └── lineage.db   976K   calls 50 · claims 80 · nodes 432 · edges 1213 · payloads 261
├── profiles/chen/   448K/52K
└── models/          空（ASR 已改为 DeepSeek，向量模型未装）
```

事件流最大的三类：`kb.sync`、`retention.cleanup`、`usage`（74 次模型调用）。

## 5. 数据隔离（已实测）

| 检查 | 结果 |
| --- | --- |
| 新 Profile 导入私有文档 | 自己可见 |
| `lin` 读取该文档列表 | **不可见** |
| `lin` 用会话 ID 读新 Profile 的会话 | **404** |
| `lin` 读其事件流 | **404** |
| 文件系统 | 每个 Profile 独立 `profiles/<id>/{app,lineage}.db` |
| 删除 Profile | 目录与 DB 一并删除，已核对 |
| 供应商 Key | 全机共享但加密存储；接口只返回 `hasKey` |
| Profile 创建响应 | 已移除 `pin_hash`/`pin_salt`（本轮修复） |

## 6. CLI 就绪度

| 命令 | 状态 |
| --- | --- |
| `ifg doctor` | ✅（ASR 一栏已改为 DeepSeek Key 检测） |
| `ifg sessions` / `kb ls` / `kb search` / `kb add` / `kb sync` / `kb reindex` | ✅ attached 与 `--standalone` 均验证 |
| `ifg kb eval` / `eval sets` / `eval run` / `eval rm` | ✅ |
| `ifg asr bench` | ✅ 需 DeepSeek Key；返回真实 CER/术语/延迟 |
| `ifg judge calibrate` | ✅ |
| `ifg verify` / `verify-file` / `export` / `lineage gc` / `profile ls` | ✅ |
| `ifg import`（从导出的 tar.gz 恢复） | ❌ 未实现（导出只有单向） |
| `ifg kb eval` 在 attached 模式 | ✅ |

## 7. 已知边界

- 向量已切换为 `bge-small-zh-v1.5`（ONNX，512 维）：下载 24 MB → 启用 → `ifg kb reindex`；`GET /embed/info` 显示 `onnx / 512 / indexedDims 512 / mismatch false`。
- 语料已扩到 **267 文档 / 1147 片段**（新增 `长文语料` 55 篇、`笔记语料` 207 篇，仅写入 `~/.interviewforge`，不入仓库）。8 条词面不重合查询的纯向量 A/B：bge top1 4/8、哈希 top1 5/8，**bge 未显示出优势**——语料仍偏中文技术文档、查询词与正文重合度高，bge-small 模型也偏小。详见 `docs/OPERATIONS.md` §4.4。
- 语音只有 DeepSeek；无 Key 时明确报错，不回退假文本
- 重排（词面兜底）与 OCR（未配置命令）仍是可选端口
- 演示 Profile `DS 真跑 v2` 保留了一场真实 DeepSeek 会话，可在报告页查看
