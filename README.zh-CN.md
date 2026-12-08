# InterviewForge

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![Docs](../../actions/workflows/pages.yml/badge.svg)](../../actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**本地优先、全程可追溯的智能面试工作台。**

中文 · [English](README.md)

React 19 · TypeScript 5.7 · Vite 6 · 中英双语 · 本地优先 · 无需云端账号

![总览 · 浅色](docs/screenshots/dashboard-light-zh.png)

---

## 一句话

把简历、知识库和 API Key 留在本机，让一个了解你项目细节的面试官追问到底；每道题、每条评分、每个结论都能追回原文。

> **本地优先 ≠ 纯本地。** 「留在本机」指**存储与密钥**：数据落盘 SQLite + 本地文件、Key 加密存储、嵌入用本地 ONNX、代码沙箱禁网。但一旦配置真实供应商 Key，LLM 推理会把简历、知识库片段、题目与你的作答**发给该供应商**（语音 / OCR / 识图 / 联网同理）——调用云端 LLM 就不可能数据绝不出网。只有不配任何 Key 的确定性 mock 模式才完全离线（演示质量，非真实 AI）。每次出网都写 `egress` 记录，可审计「发了什么给谁」。

## 这是什么

InterviewForge 是一个**本地优先、全程可溯源**的 AI 面试工作室：简历、知识库与 API Key 都留在你自己的机器上；需要推理时才把必要内容发给供应商，并把每次出网记进 `egress`。它不是一个演示壳——每个页面都读写真实 API，没有离线演示模式，没有 mock 页面，也没有「摆着不生效」的控件。

想看它是怎么搭的：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 有模块/存储/API 清单与隔离实测，[`docs/BACKEND.md`](docs/BACKEND.md) 有设计到代码的映射与「尚未生产就绪」的清单，[`docs/OPERATIONS.md`](docs/OPERATIONS.md) 有数据来源对照、落盘结构与真实操作步骤，[`docs/TESTING.md`](docs/TESTING.md) 记录验证过什么、还缺什么，[`docs/RESEARCH.md`](docs/RESEARCH.md) 记录检索与考点分层参考了哪些工作、实测了什么、否决了什么。想直接读排版好的版本：`website/` 下是双语文档站。

**当前状态** —— 后端测试 321 项、前端单测 29 项、轨迹评测 30 项，`ifg doctor` 全绿，报告哈希与 HMAC 签名校验通过，`pnpm verify` 15 道门禁全绿。**未随仓库分发**：云端 Key 与向量模型——DeepSeek 一套 Key 即可驱动对话 / ASR / TTS / 搜索 / 视觉 / OCR，语义检索装 `bge-small-zh`（或更大的 bge）后重建索引。

界面亮点：

- **16 个页面**：总览、新建面试、面试间、回顾中心、报告、知识热点图、知识库、简历、能力画像、助手、溯源调试台、Agent 内核、服务与密钥、设置、管理后台、Profile 选择。
- **两套主题**：默认浅色「宣纸」，可切换深色「石墨」。
- **中英双语界面**：右上角 `EN / 中` 一键切换，不丢失当前页面的配置与状态。
- **真实可交互**：追问流式输出、提示阶梯、真实代码运行（Python / JavaScript / C++ / Java，含隐藏用例与压力用例）、可选 DeepSeek ASR 与 TTS、热点图矩形树图 / 旭日图下钻、溯源台瀑布图与引用校验。
- **真后端、本地数据**：每个 Profile 一套 SQLite（WAL + FTS5）、SSE 事件流、溯源账本与供应商网关。界面上的数字都来自真实运行，不是预设值；数据、Key 与模型都在 `~/.interviewforge` 下。

## Agent Kernel 后端

`server/` 不是演示桩：它把会话、事件、检查点、溯源与记忆持久化到 SQLite，运行带 zod 工具校验的智能体循环，通过协议适配器路由模型调用，并用 SSE 按可见级别推送事件。没有 API Key 时使用确定性的离线模型，但仍然会真实执行工具调用、中断与评分。

![Agent 内核控制台](docs/screenshots/kernel-light-zh.png)

- **内核**：智能体循环、确定性会话图、带上下文清单的组装、工具运行时、Hooks、Policy、检查点、逐角色运行。
- **智能体**：Director、Planner、Question Smith、Interviewer、Turn Analyst、Judge、Coach、Memory Curator（共 8 个），上下文结构性隔离（面试官看不到参考答案）。
- **工具**：共 16 个带 zod 校验的工具：`kb.search`、`kb.read`、`resume.read`、`memory.search`、`memory.propose`、`question.next`、`notes.write`、`round.close`、`code.run`、`session.query`、`web.search`、`web.fetch`、`mcp.list`、`mcp.call`、`delegate`（Director 委派子智能体）、`ui.present`（已声明但尚未分配给任何智能体）。
- **存储**：`system.db`、每个 Profile 一份 `app.db` 与 `lineage.db`；追加式事件；outbox 投影到溯源图。
- **管理审计**：管理后台读取真实 `admin_audit` 记录（Profile、供应商/MCP、系统操作），支持按范围过滤、服务端搜索、日期范围、分页加载与 CSV 导出（同步或记录为后台作业，文件写入 `~/.interviewforge/exports`）。
- **Profile 管理**：管理员可创建/修改/删除 Profile，并可通过系统设置允许成员创建 Profile；每个 Profile 自动初始化独立的 `app.db` 与 `lineage.db`；最后一个管理员不能被降级或删除。设置页展示最近 30 天按 Agent 聚合的用量与成本（对照预算），并可导出脱敏溯源 JSON（不含提示词、作答原文与简历正文）；管理后台可重置 Profile PIN（吊销其设备 Token）、导出当前 Profile 的 `.tar.gz` 备份，并在二次确认后删除其他 Profile；当前 Profile 可以在「设置」里重新输入 PIN 后删除自己。
- **Profile 安全**：PIN 解锁后签发 HMAC-SHA256 签名、带有效期的 Profile Token（供应商 Key 用 AES-256-GCM 加密，密钥在 `keys/master.key`，权限 0600，与数据库同目录）；API 与 SSE 以 Bearer 携带。Token 带版本号，可在设置中轮换/吊销；每次解锁都会登记为设备 Token（UA、IP、签发/到期、吊销状态），支持单设备吊销。Profile Token 默认强制校验；只在本机脚本/开发模式需要时才用 `IFG_REQUIRE_PROFILE_TOKEN=0` 关闭。
- **保留策略**：完整负载、调试事件、考点快照、网页快照、录音与导出文件可按 Profile 配置 7/30/90/180 天或永久保留，并提供手动、幂等的清理接口；每日维护作业与 5 分钟收件箱同步作业都会持久化运行记录；`fs.watch` 会在文件落盘时立即触发防抖同步，管理后台展示运行时信息（Node、ONNX Runtime、Pyodide、代码池/配额、ASR/TTS 就绪、供应商），并可手动触发，并显示耗时与作业明细摘要，可展开查看最近 50 条，失败作业可一键重试。
- **简历版本**：Markdown/TXT/PDF/DOCX 导入会被解析为姓名/标题/技能/项目/经历，生成新版本并支持激活/确认，以及姓名、标题、简介、技能、项目、经历的表单化编辑；结构化编辑会生成新版本、不覆盖历史，并在保存前显示字段变更预览，支持版本对比；简历字段进入溯源 `R` 引用命名空间。
- **模型下载**：真实可恢复 HTTP 下载器，文件存放在共享模型目录，支持进度、暂停/续传、sha256 校验与管理 API；设置页可管理下载队列。
- **能力端口**：chat、embedding、ASR、TTS、search、fetch，以及 `rerank`（命令适配 + 确定性词面兜底，`IFG_RERANK=1` 启用）与 `ocr`（`IFG_OCR_CMD`），均出现在能力路由表中，并可在管理后台“本地命令”区配置。
- **供应商端到端**：`scripts/mock-openai-server.mjs` 提供 OpenAI 兼容 SSE stub，`scripts/provider-e2e.mjs` 用它跑完整会话，支持 `--protocol anthropic`，也可用 `IFG_E2E_BASE_URL` / `IFG_E2E_KEY` / `IFG_E2E_MODEL` 指向真实端点；脚本会自动清理供应商、路由与临时 Profile，失败时返回非零退出码，验证协议适配与会话级路由（planner/judge/coach 走 stub，interviewer 走 mock）。
- **供应商**：OpenAI Chat Completions 与 Anthropic Messages 适配器、能力路由、加密 Key、mock 回退、外发与用量计量。
- **能力端口**：chat、embedding、ASR、TTS、search、fetch，以及 `rerank`（命令适配 + 确定性词面兜底，`IFG_RERANK=1` 启用）与 `ocr`（`IFG_OCR_CMD`），均出现在能力路由表中，并可在管理后台“本地命令”区配置。
- **供应商端到端**：`scripts/mock-openai-server.mjs` 提供 OpenAI 兼容 SSE stub，`scripts/provider-e2e.mjs` 用它跑完整会话，支持 `--protocol anthropic`，也可用 `IFG_E2E_BASE_URL` / `IFG_E2E_KEY` / `IFG_E2E_MODEL` 指向真实端点；脚本会自动清理供应商、路由与临时 Profile，失败时返回非零退出码，验证协议适配与会话级路由（planner/judge/coach 走 stub，interviewer 走 mock）。
- **供应商**：服务与密钥页读取真实供应商与能力路由，可创建供应商、更新或轮换 Key（保留历史并失效适配器缓存）、删除供应商、通过网关自检并保存路由变更。
- **接口**：会话、作答、提示、代码、暂停/恢复/结束、SSE 事件、报告、溯源、知识库检索/导入、记忆、热点图、供应商、用量。
- **考点（知识图谱）**：从知识库标题抽取考点后**自动聚合同类项**（归一化 + token 相似度，`HashMap 扩容` 与 `Hashmap 的扩容机制` 归为一条），并区分**技术考点**与**项目叙事**；自动合并只产出**待确认建议**，可逐条合并/忽略、一键合并高置信项，也能手动把任意两条合并、改名、隐藏，且**合并可撤销**（被合并的考点只是隐藏，撤销是精确回滚）。重建是幂等的，不会丢掉你改过的名字。
- **预热池**：默认保留 1 个已加载 Pyodide 的 Worker（`IFG_WARM_WORKERS`），重复运行毫秒级启动，同时每次运行仍是全新解释器。
- **代码配额**：`/code/run` 按 Profile 限制时间窗内运行次数（默认 30 次 / 5 分钟）与并发数，`GET /code/quota` 可查看用量。
- **Python**：Coding 默认在每次运行独立的 Pyodide Worker 中执行（内存上限 + 硬超时），并以内嵌 Pyodide 与子进程作为回退；`IFG_PYODIDE=0` 可强制使用子进程。
- **语音输出**：面试间点击朗读时调用 DeepSeek TTS（`/v1/tools/tts`，stella/tide），首次使用有计费提示（可在设置里关闭）；没有 Key 时回退到 macOS `say`。
- **语音识别**：只保留 DeepSeek `/v1/tools/asr`，与对话共用同一个 Key（自动识别语种、WAV/Ogg Opus、≤8 MiB）；不再内置本地 ASR，链路更单一。
- **ASR 术语纠错**：转写后做确定性纠正——合并被拆开的英文缩写、内置同音混淆表、可编辑的 `from=>to` 术语表，以及与知识库标题的模糊匹配；每次转写返回纠正明细。
- **语音**：真实面试间用 `MediaRecorder` 录音并上传到 `/asr/transcribe`；开启 record 后音频按题目关联存到 Profile 目录，可在报告中回放并受保留策略约束；转写本身是 DeepSeek 调用（`/v1/tools/asr`），只有按下麦克风时音频才会离开本机。
- **模型启用**：`POST /models/:id/activate` 会把已安装的向量模型接入 ONNX 运行时（需重建索引）；若语音模型带有 `run.sh`，会自动注册 `asrCommand`。
- **本地 ONNX 向量**：内置 `onnxruntime-node` 与 WordPiece 分词运行时（`tokenizer.json`），使用 mean pooling + L2 归一化；在管理后台配置 `embeddingModelDir`，用 `GET /embed/info` 检查、`POST /embed` 取向量；同步 Worker 桥让现有同步知识库管线在导入与检索时直接使用 ONNX 模型（模型缺失时回退哈希向量）。重建索引走**后台作业**：独立 worker 嵌入片段、主线程 await 完成消息，事件循环保持空闲（SSE 与直播面试照常），UI 轮询进度，末尾一次短事务原子换索引。
- **向量化**：默认使用本地哈希向量；可在管理后台配置并测试 `asrCommand` / `embedCommand`（或对应环境变量），把文本交给本地 bge-m3/ONNX 脚本并读取 JSON 向量（设置后需重建索引）。
- **联网工具**：智能体可使用 `web.search` 与 `web.fetch`；抓取正文写入本地 `web_snapshots`，生成 `W` 引用并记录外发；知识库页可查看快照列表与正文。
- **MCP**：支持 HTTP 与 **stdio**（基于 `command`，长驻进程会话；进程崩溃后下次调用自动重启，列表显示会话状态）两种外部服务；可发现工具、查看 schema、逐工具开关、手动调用并写审计。
- **MCP（HTTP）**：`/mcp` 提供 JSON-RPC 2.0 MCP Server，暴露 `start_interview`、`submit_answer`、`get_report`、`get_transcript`、`search_kb`、`list_sessions`。宿主同时是外部 HTTP MCP Server 的 Client，注册后的工具通过 `mcp.list` / `mcp.call` 提供给智能体；可配置为“需人工确认”，工具会阻塞等待真实面试间里的批准。
- **A2A** — `/.well-known/agent-card.json` 做发现（`/.well-known/agents` 下每个可委派智能体各有一张卡），`/a2a` 是 JSON-RPC 2.0 接口，提供 `message/send` / `tasks/get` / `tasks/cancel`。一个 task 就是一场面试：首条消息返回 `input-required` 与第一题，之后的消息视为作答，完成时把报告放进 artifact。流式与推送在卡片里声明为 `false`——没实现的不承诺。Director 的 `delegate` 工具走同一份 handler，内部委派与外部调用是同一条代码路径。
- **文档站的工具链有三条无法修复的通告**：VitePress 1.6 绑定 Vite 5、进而绑定 esbuild ^0.21，而 esbuild 的修复版本是 0.28.1，本项目能用的 Vite 版本都不接受它——所以 `website/` 下的 `esbuild` / `vite` / `vitepress` 会让 Dependabot 报 `security_update_not_possible`。这些通告针对的是 dev server，而这里从不对外暴露 dev server，CI 只做构建。应用本身单独审计，`pnpm audit --prod` 是 CI 门禁。
- **知识库**：知识库页面已读取真实集合/文档，走后端 FTS5 + 本地向量混合检索，并可直接导入 Markdown 到当前 Profile。独立共享集合按 `use/edit/admin` 做 ACL：`chen` 只读检索团队库，`lin` 可编辑；知识库页可打开来源查看片段，并可移除来源（同时删除片段与 FTS 行），也可增量导入 Profile 的 `inbox/` 或共享 `shared-inbox/` 目录，未变化文件按 hash 跳过；收件箱路径与包含/排除规则（逗号分隔 glob，不含 `/` 的规则匹配任意层级同名文件）可在设置中修改，界面内联合法语法说明并显示当前监听目录，并立即刷新监听。集合所有者可在知识库页面管理成员与权限、查看共享来源及其片段（审计支持动作筛选与 CSV 导出）、在拥有 `edit`/`admin` 时导入新来源，并以管理员身份移除、对比与恢复共享来源历史版本（集合历史包含已删除来源）；共享导入与 ACL 变更都会写入可见审计日志；管理员可重建共享集合的 FTS5 与向量索引，知识库页也可重建当前 Profile 的私有索引。
- **问教练**：`POST /sessions/:id/questions/:qid/coach` 基于该题评分要点与参考答案回答追问（为何扣分、如何改进、要提示、来源在哪），报告逐题卡片内即为对话弹窗。
- **错题本**：`/review/wrong-book?threshold=75` 汇总所有已结束会话中低于阈值的题目、缺失要点，并支持一键重练。
- **复习调度**：能力画像页分页展示复习队列与历史，支持评分筛选与聚合统计（评分分布、平均稳定度）；复习项记录来源会话并可按会话筛选（`GET /memory?sessionId=`）；完成复习时调用 `POST /memory/review/:id` 提交 rating，更新 stability/difficulty、计算下次到期时间并写入 `review_log`。
- **能力画像记忆**：核心记忆块、语义事实、反思与复习队列读取 Profile 的 `app.db`；记忆块编辑与手动反思通过 API 写回。
- **热点图**：读取真实 `learner_kp` 与 `kp_snapshots`，每场结束新增一个回放节点，包含覆盖率、掌握度与新点亮考点。
- **回顾中心**：真实会话、分数、时长与逐场入口来自 Agent Host；数据全部来自真实会话，没有数据源开关或演示行。
- **报告版本**：每份报告保存为版本快照，可在真实报告页重新评分、切换历史版本，并通过 diff 视图对比总分、类型分、维度雷达、逐题分与要点证据并排变化，同时生成自动变更摘要，并展示模型、对话档位/难度与引用覆盖率变化。

```bash
pnpm ifg demo        # 通过内核跑一场无头面试
pnpm test:server     # 内核、溯源、暂停/恢复、Profile Token 测试
pnpm eval            # 30 条轨迹不变量：答案泄露、引用、图谱完整性
pnpm check:server    # 后端严格 TypeScript 检查
```

真实面试间与报告已经端到端接到 API（SSE 作答、提示、代码、暂停/恢复、报告与溯源）。Agent Host 还会在 `http://127.0.0.1:8787` 直接托管生产构建。

| 真实面试间 | 真实报告 |
| --- | --- |
| ![真实面试间](docs/screenshots/live-room-light-zh.png) | ![真实报告](docs/screenshots/live-report-light-zh.png) |

完整架构、API 参考与设计文档映射：[`docs/BACKEND.md`](docs/BACKEND.md)。

## 架构

```mermaid
flowchart TB
  subgraph UI["浏览器 · React 19 + Vite"]
    pages["16 个页面<br/>面试间 · 报告 · 回顾 · 知识库<br/>热点图 · 溯源 · 服务与密钥 · 设置"]
    i18n["i18n 层<br/>__t / __tf + 词典"]
  end

  subgraph HOST["Agent Host · Hono · 127.0.0.1:8787"]
    api["REST + SSE<br/>按 Profile 校验 Token"]
    engine["面试引擎<br/>plan → ask → judge → report"]
    subgraph KERNEL["Agent Kernel"]
      loop["智能体循环<br/>step · tool · interrupt"]
      agents["8 个智能体<br/>director · planner · question-smith<br/>interviewer · turn-analyst · judge<br/>coach · memory-curator"]
      policy["策略<br/>步数 · 追问次数 · 单场预算"]
      ctx["上下文装配 + KV-Cache 前缀"]
    end
    tools["16 个工具<br/>kb.read · kb.search · web.search · web.fetch<br/>resume.read · memory.search · memory.propose<br/>notes.write · code.run · question.next<br/>round.close · session.query · ui.present<br/>mcp.list · mcp.call · delegate"]
    gateway["供应商网关<br/>DeepSeek · OpenAI · Anthropic · mock"]
    prove["溯源账本<br/>claim → citation → call"]
    runner["代码执行器<br/>Pyodide Worker · python3 · g++ · javac"]
    embed["向量模型<br/>bge-small-zh ONNX 512d"]
  end

  subgraph DATA["本地数据 · ~/.interviewforge"]
    appdb[("app.db<br/>会话 · 事件 · 知识库<br/>记忆 · 用量")]
    linedb[("lineage.db<br/>runs · claims · nodes · edges")]
    sysdb[("system.db<br/>Profile · 供应商 · Key")]
    sharedb[("shared.db<br/>共享集合")]
    files[["文件<br/>模型 · 录音<br/>网页快照 · 导出"]]
  end

  pages -->|HTTPS / SSE| api
  api --> engine --> loop
  loop --> agents --> tools
  loop --> policy
  loop --> ctx
  ctx --> gateway
  gateway -->|对话 · 工具| EXT(("DeepSeek /<br/>你配置的供应商"))
  tools --> runner
  tools --> embed
  tools --> prove
  engine --> prove
  api --> appdb
  engine --> appdb
  prove --> linedb
  api --> sysdb
  tools --> sharedb
  runner --> files
  embed --> files
  appdb --> files
```

界面上的每个数字都来自这些表——没有任何控件背后是预置的「演示模式」。一场面试结束后，作答与评分写入 `app.db`，调用图写入 `lineage.db`，报告带签名哈希，界面可随时重新校验。

## 设计取向

这不是一套通用后台模板。它刻意靠近「安静的精密仪器」：

- **纸与墨**：暖白纸面、墨色正文、黄铜色作为唯一强调色；中文标题用宋体，界面文字用系统无衬线，数据用等宽字体。
- **克制的层级**：1px 发丝线、极轻的纸纹噪声、几乎不动的渐变；靠字距、留白与数字对齐建立秩序。
- **信息密度**：一屏内放下结论、证据与下一步动作，不用折叠面板藏起关键信息。
- **确定性流程 + 生成式表达**：开场配置、计时、预算、评分规则是确定的；追问与教练语言是生成式的。

## 页面预览

| 面试间 | 报告 |
| --- | --- |
| ![面试间](docs/screenshots/live-room-light-zh.png) | ![回顾中心](docs/screenshots/review-light-zh.png) |

| 知识热点图 | 溯源调试台 |
| --- | --- |
| ![知识热点图](docs/screenshots/heatmap-light-zh.png) | ![溯源调试台](docs/screenshots/lineage-light-zh.png) |

| 新建面试 | 深色主题 |
| --- | --- |
| ![新建面试](docs/screenshots/new-light-zh.png) | ![深色主题](docs/screenshots/dashboard-dark-zh.png) |

所有截图由 `node scripts/shots-readme.mjs` 从真实界面生成（中英各一套）。

## 快速开始

要求 Node.js ≥ 22.13（`packageManager` 固定的 pnpm 11 要求这个版本）。首次 `pnpm install` 会编译带 FTS5 的 `better-sqlite3`；macOS 需要先安装 Xcode Command Line Tools。
Linux 上 `onnxruntime-node` 的 postinstall 还会尝试下载 CUDA 版本（1.20.1 的 GPU 包是 404，无 GPU 也用不上）；用 `ONNXRUNTIME_NODE_INSTALL_CUDA=skip pnpm install` 安装。
### 平台支持

应用本身跨平台（Node 22.13+ + SQLite + ONNX），**只有两处**能力与操作系统绑定。代码里也只有一处 `process.platform` 分支，就在沙箱：

| 能力 | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Web UI · Agent Host · SQLite FTS5 · 本地 ONNX 嵌入 | ✅ | ✅ | ✅ |
| 代码执行：独立进程组 · 清理环境变量 · 临时 HOME | ✅ | ✅ | ✅ |
| 代码执行：**内核级隔离**（禁网 / 禁读 Profile 数据目录） | ✅ seatbelt | ❌ | ❌ |
| 无 Key 时的本地语音合成 | ✅ `say` | 需指定 `IFG_TTS_CMD` | 同左 |
| 代码题可用语言 | 取决于本机 `python3` / `node` / `g++` / `javac` | 同左 | 同左 |

三条要知道的：

- **不是 macOS 专用**。除沙箱外的全部功能在 Linux / Windows 上一样跑；CI 本身就在 `ubuntu-latest` 上跑完整测试、e2e 与 eval。
- **最强的那层沙箱目前只有 macOS 有**。其他平台仍会隔离进程组、清空环境变量、把 `HOME` 指向临时目录，但**不阻止子进程联网或读数据目录**——所以「本机跑不可信代码」这件事，在非 macOS 上是有保留的。
- 想「没有内核隔离就拒绝运行」：`IFG_SANDBOX=require`（机制缺失变成硬错误，而不是静默降级）；调试时 `IFG_SANDBOX=off`。


```bash
pnpm install
pnpm dev       # 界面      → 以 Vite 打印的地址为准（偏好 5178）
pnpm server    # Agent Host → http://127.0.0.1:8787
```

首次启动没有预置 Profile：Web 界面会引导你创建第一个管理员（姓名 + 可选 PIN），之后进入 Profile 门禁，解锁后签发绑定该 Profile 的签名 Token。演示用的 `lin` / `chen` 与示例知识库只在 `IFG_SEED_DEMO=1` 时写入（测试、截图脚本与 `pnpm smoke` 使用）。直接调用 API 也需要该 Token，除非以 `IFG_REQUIRE_PROFILE_TOKEN=0` 启动宿主。

宿主启动后，打开侧栏的 **Agent 内核**（`/#/kernel`）即可启动真实运行；也可以一次启动两个进程：

```bash
pnpm dev:all
```

生产构建与预览：

```bash
pnpm build
pnpm preview
# http://127.0.0.1:5179
```

> 如果使用带 Hardened Runtime 的 Node 发行版时遇到 Rollup 原生模块签名错误，请改用标准 Node 发行版（nvm / Homebrew / 官方安装包）。

## 建议的演示路径

1. **总览**：看今日推荐、最近面试、知识面走势与本机状态。
2. **新建面试**：四步配置（方向与配比 → 范围与依据 → 本场服务 → 确认），右侧实时汇总外发范围。
3. **面试间**：输入作答（或点麦克风走一次真实 DeepSeek ASR）；观察追问流式生成、右侧考点与提示阶梯；切到「代码」手写实现并对隐藏用例运行；点「结束面试」生成报告。
4. **报告**：展开逐题要点命中、参考答案与来源；切换时间线、调用链与知识溯源。
5. **知识热点图**：拖动场次时间轴，看考点逐场点亮；切换旭日图；点击任意考点下钻。
6. **溯源调试台**：点瀑布图中的任一调用查看输入/输出；切到谱系图点节点高亮路径。
7. **右上角 EN / 中**：切换英文，检查侧栏、页头、表格与设置；再切回中文，页面状态不丢失。

## 页面与设计文档的对应

| 设计文档 | 本项目 |
| --- | --- |
| 3.5 Profile 与多人隔离 | `ProfilesPage`：真实 Profile 列表、创建、PIN 解锁、角色与隔离提示 |
| 4.13–4.15 运行可见性、事件协议 | 面试间：普通模式 / 调试面板、流式追问、工具事件 |
| 6.4 三类面试 | 新建面试：题型、配比、难度、面试官风格、模式；面试间按题型切换面板 |
| 6.5 Coding 与代码运行时 | 面试间「代码」：Monaco 风格的可编辑代码编辑器、运行结果与边界用例 |
| 6.10 评分 | 报告：量表、要点命中、证据引用、置信度、重评分 |
| 6.13 知识热点图 | 热点图：矩形树图 / 旭日图、场次回放、覆盖率与掌握度 |
| 7.7 溯源调试台 | 瀑布图、谱系图、引用校验、来源统计、全文搜索 |
| 10.1 页面清单 | 15 个页面全部实现 |
| 10.2 本场服务 | 服务路由、本地免费 / 云端计费标记、外发提示 |
| 10.3 面试间布局 | 对话区、语音控制、计时、代码/调试侧栏 |
| 10.4 前端架构要点 | 语言与主题状态、事件驱动渲染、命令面板、深浅色 |

## 双语实现

界面源语言是中文，通过构建期 i18n 做到「零样板」：

- `i18n-plugin.mjs` 是一个很小的 Babel 插件：在编译时把 JSX 文本和白名单展示属性（`title`、`placeholder`、`aria-label`、`label` 等）包成 `__t("中文原文")`。页面源码保持可读，翻译集中在字典里。
- `src/i18n.tsx` 持有语言状态、`__t` / `__tf` 与基础词条；`src/i18n.en.ts` 是扩展词条。切换语言时通过上下文让整棵树重渲染，**不 remount**，因此向导、面试间与筛选状态都不会丢。
- 动态文案用 `__tf("第 {n} 场", { n })` 做插值；日期用 `__date()` 按语言格式化。
- 界面语言与面试内容语言是两件事：英文界面下，示例面试内容仍以中文呈现，面试间顶部会明确标注 `Content language: Chinese`。这对应设计文档「第一阶段只做中文，全链路预留多语言」。
- 新增一种语言：复制 `i18n.en.ts` 的键，扩展 `Lang` 与切换按钮即可，不需要改页面。

## 目录结构

```text
InterviewForge/
├─ i18n-plugin.mjs           # 构建期 JSX i18n 插件
├─ server/                   # Agent Kernel、供应商网关、SQLite、API
├─ scripts/shots.mjs         # Playwright 截图脚本
├─ scripts/audit.mjs         # 各路由中文残留审计
├─ docs/screenshots/         # README 截图
├─ docs/design/              # 原始技术设计文档与附图
├─ src/
│  ├─ App.tsx                # Hash 路由与页面装配
│  ├─ i18n.tsx / i18n.en.ts  # 语言状态与英文字典
│  ├─ state.tsx              # 主题、Profile、路由
│  ├─ components/
│  │  ├─ Layout.tsx          # 侧栏、顶栏、命令面板、Profile 页
│  │  ├─ charts.tsx          # Radar / Ring / Line / Treemap / Sunburst / DAG
│  │  └─ ui.tsx              # Button、Chip、Select、Modal、Tabs…
│  ├─ pages/                 # 15 个页面
│  ├─ data/                  # 共享类型与初始化数据
│  └─ styles/                # 设计令牌与页面样式
└─ vite.config.ts
```

## 已知边界 —— 它不是什么

以下都是有意划定的边界，不是待办清单。

**运行与模型**

- **单用户、本地优先。** Profile 之间是**物理隔离**的（各自独立的 `app.db` 与 `lineage.db`，跨 Profile 读取一律 404），但这是隐私边界而不是对抗性多租户边界——拿到你的系统账号就能读这些文件。代码执行器（Pyodide Worker、`python3 -I` 子进程、时间与内存上限）只是合理的本地沙箱，不要拿它跑不可信代码。
- **默认供应商是 `mock`**，直到你配置 DeepSeek Key。它确定性运行，并会真实走工具、中断与评分路径，但它不是模型。
- **向量模型偏小**：`bge-small-zh-v1.5` ONNX（512 维）。没有 bge-m3/大模型选项；未设置 `IFG_RERANK_CMD` 时重排是词面重叠。
- **成本是估算**：按公开价目表计算（可用 `IFG_PRICING` 覆盖），接近账单但不是账单。

**Coding**

- **四种语言都支持函数 / 类 / 标准输入三种题型。** C++ 与 Java 由生成的执行器驱动（C++ 用带类型的字面量，Java 用反射），同一道 LeetCode 式题都能跑。
- **只有在存在压力用例时才评复杂度**（区间求和、排序输出、LRU）。两数之和没有压力用例，因为它的输出不唯一。
- **编辑器故意是纯文本框**：没有语法高亮，没有自动缩进——考的就是手写。

**语音、PDF、规模**

- **ASR 与 TTS 都是云端调用**（DeepSeek），音频会离开本机。**语音输出**在没有 Key 时会回退到 macOS `say`（16 位 WAV）；**语音输入**没有本地引擎，麦克风需要 Key。
- **PDF 导出依赖无头 Chromium**；缺失时仍可用 HTML、Markdown 与浏览器打印。
- **大规模成本与并发未验证**：目前只作为单用户本地部署运行过。

**安全**

- **PIN 保护的 Profile 不是面向公网的身份系统。** Token 有签名、可吊销、可轮换，Key 用 PIN 派生的密钥加密，连续输错会锁定——但威胁模型是「别人用你的笔记本」，不是「公开部署」。
- **MCP** 支持 HTTP 与 stdio 两类服务器；不支持把多个 stdio 服务器复用同一条传输。

## 下一阶段

1. 为输出不唯一的题目补语义校验的压力用例（先是两数之和）。
2. C++ / Java 的函数与类题型代码生成。
3. 可选的更大向量模型（bge-m3）与站内重建索引流程。
4. 覆盖率徽章与 CI 中的公开基准运行。

## 许可证

[MIT](LICENSE) · 数据、密钥、模型与溯源在设计中始终留在本机。

## 安全

威胁模型、关键默认值，以及**明确不保护**的部分都写在 [SECURITY.md](SECURITY.md) 里。放入真实面试数据前请先读一遍。

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)（本地开发自检命令与约定），发布历史见 [CHANGELOG.md](CHANGELOG.md)。

## 语言与本地化

- **代码**（注释、标识符、提交信息）使用英文。
- **UI 源语言**为简体中文；整个界面经 `__t()` 与 `src/i18n.tsx` / `src/i18n.en.ts` 的词典在编译期翻译为英文，右上角可切换。
- 真实安装从空开始，由第一个管理员创建自己的 Profile；测试与截图脚本用 `IFG_SEED_DEMO=1` 生成占位 Profile（张三 / 李四），领域内容按设计保持中文。
