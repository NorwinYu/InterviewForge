# 一场面试的端到端

从点「新建面试」到读完报告，这一页把整条使用路径走一遍，并给出每一步**背后真正发生了什么**：哪个 Agent 在跑、写了哪些事件、失败时状态落在哪里。所有按钮文案与界面一一对应，照着点即可。

前提：已按 [快速开始](/guide/quickstart) 装好并启动了 Host 与前端，且已创建 Profile。想要真实的出题与评分，需在「供应商」页配置 Key 并把能力路由切到真实供应商（见 [设置与管理](/guide/settings-admin)）。

<div class="stat-strip">
  <div class="stat"><b>4 步</b><span>配置 → 面试 → 评分 → 报告</span></div>
  <div class="stat"><b>8 Agent</b><span>出题 / 追问 / 评分 / 复盘 / 记忆各有专职</span></div>
  <div class="stat"><b>先出 1 题</b><span>其余题目后台补齐</span></div>
  <div class="stat"><b>3 级提示</b><span>逐级加深，进入评分依据</span></div>
</div>

```mermaid
sequenceDiagram
  autonumber
  participant U as 候选人
  participant W as 面试间（前端）
  participant H as Host API
  participant E as InterviewEngine
  participant K as Agent Kernel

  U->>W: 确认配置，开始
  W->>H: POST /sessions
  H->>E: start(config)
  E->>K: planner + question-smith（第 1 题）
  Note over K: PlanGenerated · QuestionAsked
  E-->>W: 返回第 1 题（SSE 同时推流）
  Note over E,K: 其余题目后台继续生成<br/>state.prepare = {done,total}
  U->>W: 提交作答
  W->>H: POST /answers（Idempotency-Key）
  H->>E: answer()
  E->>K: turn-analyst ∥ judge × panel（取中位数）
  Note over K: RoundDecision · ScoreSubmitted
  alt 题目已收尾且后台还在写下一题
    E->>E: waitForNextQuestion（最多 20s）
    Note over E: WaitingForQuestion
  end
  E-->>W: 下一题 / 追问 / 结束
  U->>W: 结束本场
  W->>H: POST /end
  H->>E: end() → coach 复盘
  E->>K: coach + memory-curator
  Note over K: ReportReady
  E-->>W: 报告（可重评 → v+1）
```

<p class="fig-cap">图 1 · 一场面试的时间线</p>

## 第一步 · 新建面试

新建面试分四步，每一步都可以在开始前调整。

### 1. 方向与配比

- **题型配比**：八股文、项目深挖、手写代码三类题目的比例。项目深挖需要关联简历才有素材。
- **时长上限**：本场面试的分钟数上限。
- **难度（1–5）**：目标难度，直接影响出题——低难度考直接实现与基本边界，高难度要求更优复杂度、隐藏压力用例与更多边界陷阱。
- **面试官风格（三档）**：风格不只是措辞，它改变「一轮什么时候算聊透」的**判定阈值**与**追问次数上限**：

| 档位 | 收尾阈值 `coverageNext` | 追问上限 `maxFollowUps` | 行为 |
| --- | --- | --- | --- |
| 稳健 `calm` | 0.55 | 2 | 语气平和；答出大半要点即推进 |
| 标准 `standard` | 0.62 | 2 | 默认节奏与追问强度 |
| 犀利 `sharp` | 0.75 | 3 | 持续施压；追问边界与失败路径 |

> 这三个数字来自 `server/interview/engine.ts` 的 `roundPolicy()`，不是文案描述。轮次判定由确定性代码执行，模型只负责「聊到什么程度」的判断输入。

### 2. 范围与依据

- **出题依据**：决定题目从哪里来——仅简历与 JD、知识库、或知识库 + 联网。
- **八股考点**：从知识库抽取的考点清单，最多选 8 个；选中后这一场的八股题按你选的考点出，不选则按简历与 JD 自动挑。考点如何抽取、合并与分层，见 [知识库与简历](/guide/knowledge-resume)。
- **目标 JD**（可选）：粘贴目标岗位 JD，规划器会在计划与出题时参考，报告里也会给出岗位关键词与简历的覆盖情况。
- **关联简历**（可选）：项目题会沿简历中的项目追问，并核对事实一致性。不关联也能开始。

### 3. 本场服务

- **模型档位**：快档（追问与摘要）与强档（出题、评分与教练复盘），可按供应商的具体模型选择。
- **预算**：本场的成本上限与 Profile 的总额度**双重生效**。计费调用完成后立即复查预算，超限当场中止本轮，而不是等下一次请求才发现。
- **语音识别**：DeepSeek ASR（云端，音频会外发）或关闭（只用键盘作答，音频不外发）。
- **联网搜索**：关闭 / 由 Agent 决定 / 仅备题 / 实时。搜索词会发给搜索服务，网页正文落本地快照。
- **隐私清单**：这一步会明确列出本场哪些内容会出网（对话内容、音频、搜索词），确认后才开始。

### 4. 确认开始

核对配置摘要（题型、题数、时长、难度、风格、语音、联网）后开始。开始前 Host 会写入一条 `SessionConfigured` 事件——**配置本身也是可溯源的事实**，报告与谱系图都能回溯到它。

## 第二步 · 面试间

开始后**第一题先出，其余题目在后台补齐**——不需要等全部题目生成完。

补齐期间有一件事必须说清楚：**答完当前题不等于面试结束**。如果计划里还欠题、而下一题正在生成，引擎会等你（最多 20 秒，`IFG_NEXT_QUESTION_WAIT_MS`），期间界面显示「正在准备下一题」并推一条 `WaitingForQuestion` 事件。后台出题与作答路径不争同一把锁：题目生成好就**在内存里交接**给正在等待的作答，由它落库。没有这层交接时，两者会互等到超时——真实运行里 6 场有 3 场因此只答了 1 题就收尾。

```mermaid
flowchart LR
  subgraph front["面试间（浏览器）"]
    SSE["SSE 事件流<br/>fromSeq 断点续传"]
    DRAFT["作答草稿 + 录音"]
  end
  subgraph host["Host（单进程）"]
    API["Hono API"]
    ENG["InterviewEngine<br/>每会话串行锁"]
    PREP["后台备题<br/>state.prepare.done/total"]
  end
  subgraph kernel["Agent Kernel"]
    RUNS["一次 run = 一个 Agent<br/>+ 上下文装配 + 工具调用"]
  end
  LOG[("events<br/>append-only")]
  SSE <--> API
  DRAFT --> API
  API --> ENG
  ENG --> PREP
  ENG --> RUNS
  RUNS --> LOG
  LOG --> SSE
  classDef front fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef eng fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef log fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class SSE,DRAFT front
  class API,ENG,PREP,RUNS eng
  class LOG log
```

<p class="fig-cap">图 3 · 会话的三条并行链路</p>

![面试间](/screenshots/live-room-light-zh.png)

<p class="fig-cap">图 2 · 面试间：题目、作答区、右侧事件流与调试入口</p>

### 作答

- **文字**：直接在输入框作答。极端长度、emoji、代码块都会原样保存。
- **语音**：点录音按钮开始，再次点击结束；转写结果会填进输入框，**可以继续编辑后再提交**。录音太短或没声音会提示重试。录音存档只存本机。
- **识图**：上传截图 / 架构图让模型读图，识别结果可一键「插入作答」，作为面试官可见的上下文。
- **朗读**：题目与追问可以点「朗读」用 TTS 听题；只有你点了才会合成。可在「设置 → 语音与录音」管理。
- **幂等提交**：每次提交带一个 `Idempotency-Key`。网络超时后重试**不会**再追加一条作答、也不会再计费一次——服务端返回第一次的结果并标记 `replayed: true`。

### 代码题：必须真的运行代码

代码题右侧有代码编辑器与「运行代码」按钮。运行环境是**独立进程组**：清理环境变量、`HOME` 指向临时目录，macOS 上再套一层内核 sandbox——**禁网**、**禁止读写 Profile 数据目录**。Python 走 Pyodide 或子进程（源码经 stdin 传入，候选代码无法 `open()` 读走隐藏测试的期望值）。

一条明确的规则：**口头描述解法不算完成**。如果你还没有在编辑器里运行过任何代码，面试官不会给这一轮收尾，而是明确要求你先实现并点「运行代码」，通过样例后再讨论思路。运行记录（状态、通过样例数）会进入评分依据。

### 追问、提示与暂停

- **追问**：每题作答后由分析器判定「聊透了没有」；没聊透会追问（上限随风格档位变化），聊透或到达上限则进入下一题。
- **要提示**：卡住时可以要提示，最多 3 级，逐级加深；提示会以「提示 · L1/L2/L3」的形式留在对话流里，并被评分参考。
- **暂停 / 继续**：暂停后计时停止——暂停时长被服务端从 `durationSec` 里扣掉，界面显示的时长不会因为挂机而虚高。
- **离开页面**：会话状态在本地 Host 持久化，可以离开；回来后从总览的「进行中」继续。Host 重启时，正在评分的会话会被标记为暂停，报告可重建，而不是死在那里。

### 调试面板

面试间带事件流（作答字数、轮次判定、追问原因等）。断线重连时前端带 `fromSeq` 续传，不会重放整场；事件按批写入 SSE（一次 flush 一个批），而不是每个 token 一次。

## 第三步 · 结束并评分

点「结束本场面试」会先弹出统计（作答题数、用时、模型调用次数），确认后进入「正在评分」。评分完成后自动跳转报告页；就算这时刷新或断线，报告生成后重新进入也能拿到，不会丢。

```mermaid
flowchart TB
  A["结束本场"] --> B{"逐题已有评分？"}
  B -- 否 --> C["judge 逐题评分<br/>面板取中位数"]
  B -- 是 --> D["按已有评分汇总"]
  C --> E["coach 复盘<br/>总评 / 亮点 / 改进 / 维度"]
  D --> E
  E --> F["引用校验<br/>verified / partial / unsupported"]
  F --> G["报告 v1<br/>哈希 + HMAC 签名"]
  G --> H{"满意吗？"}
  H -- 否 --> I["重评 → v+1<br/>旧版本保留可对比"]
  I --> G
  H -- 是 --> J["Markdown / JSON 导出"]
  classDef judge fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef report fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  class C,E judge
  class G,I,J report
```

<p class="fig-cap">图 4 · 评分与报告生成</p>

个别题评分失败时，那一题标记为 `unavailable`（不可用）而不是伪造一个分数，总分只按成功评分的题目计算。若某次评分输出形状不对，只会丢掉那个字段，不会把整题判成 50 分。

## 第四步 · 读报告

![报告页](/screenshots/live-report-light-zh.png)

<p class="fig-cap">图 5 · 报告：总分、逐题证据、引用角标与版本对比</p>

- **总分**：环形分数，等于逐题评分的均值；未作答的题目不计入，会明确列出。
- **逐题回顾**：每题由独立 Judge 面板评分（取中位数），证据必须来自你的作答原文；代码题附 codeReview（风格、复杂度、边界）与测试通过数。
- **知识溯源**：本场每一条结论对应的调用链与引用；点引用角标可跳到溯源调试台定位原文。角标来自报告自带的 source 列表，解析不到的 id 会原样保留而不是悄悄丢掉。
- **引用校验**：给出覆盖率与 verified / partial / unsupported 统计。如果这一场没有可引用的本地资料，报告会直说「结论全部来自模型自身知识，未做引用校验」。
- **重评与版本**：对结果不满意可以重评，生成 v+1 新版本，旧版本保留、可对比。报告带哈希与签名，导出后可校验未被篡改。
- **导出**：Markdown（含逐题证据与参考答案）与 JSON。

## 会后

结束一场面试后，系统会沉淀记忆（事实、反思、知识点掌握度），出现在热力图、错题本与复习队列里；也可以带着报告去「问教练」做复盘。详见 [知识库与简历 · 记忆与复习](/guide/knowledge-resume#记忆与复习)。

## 下一步

- [知识库与简历](/guide/knowledge-resume)：让出题有据可查
- [设置与管理](/guide/settings-admin)：供应商、模型、保留策略与管理后台
- [端到端全流程（架构视角）](/architecture/full-flow)：想知道背后每个 Agent 做了什么
