# Agent Kernel 与会话生命周期

InterviewForge 不用「一个巨型 prompt 包打天下」，而是一套自研 Kernel：**8 个职责单一的 Agent + 16 个 zod 校验工具 + append-only 事件日志 + 检查点 + 中断 + 溯源**。没有假界面或预设值，每个数字来自真实运行。

## 编排总览

Director 有两个角色：默认路径下它不参与，面试流程由 `InterviewEngine` 的**声明式阶段**驱动（准备 → 提问 → 分析/评分 → 收尾 → 记忆沉淀）；设置 `IFG_DIRECTOR=1` 时它先编排，用 `delegate` 工具把计划交给 Planner，失败自动回退。下面这张图是「谁可以被谁调用」，不是每一步的必经路径。


```mermaid
flowchart TB
  D["Director · fast<br/>理解意图 · 分派"]
  subgraph Strong["strong 档"]
    P["Planner<br/>面试计划"]
    QS["Question Smith<br/>出题"]
    J["Judge<br/>评分 · temp 0"]
    CO["Coach<br/>复盘报告"]
  end
  subgraph Fast["fast 档"]
    IV["Interviewer<br/>提问"]
    TA["Turn Analyst<br/>覆盖分析"]
  end
  MC["Memory Curator · cheap<br/>记忆沉淀"]
  D --> Strong
  D --> Fast
  D --> MC
  Strong ~~~ Fast
```

### 阶段是声明的，不是缩进出来的

每个阶段是一组步骤，每步带失败策略：`abort`（整段失败）、`degrade`（记录后继续）、`background`（尽力而为）；`when` 可以让某步按条件跳过。执行器 `runPhase()` 返回 completed / skipped / failed，所以「哪一步被跳过了」是可查的，而不是靠读缩进猜。

单个 agent 步骤统一走 `runStep()`：截止时间到了就**取消在飞 run**，失败按 `timeout / aborted / budget / provider / error` 分类，并且**恰好记一条事件**。这是审查里「每个调用点各自 catch，行为各不相同」的收口。

## 8 个 Agent

每个 Agent 有独立的 system prompt、工具白名单、上下文开关、步数上限与模型档位（`fast` / `strong` / `cheap`）。

| Agent | 档位 | 职责 | 关键约束 |
| --- | --- | --- | --- |
| **Director** | fast | 总控：理解意图、决定由谁处理 | 不亲自面试、不评分；可交互、流式 |
| **Planner** | strong | 据岗位/简历/考点生成结构化面试计划 | 只输出一个 JSON 对象；items ≥ 1 |
| **Question Smith** | strong | 基于考点与知识库片段出一道题 | 附评分要点、参考答案、出处；coding 题必给用例（≥3，含 hidden） |
| **Interviewer** | fast | 面试官：一次只问一个问题 | **上下文里没有参考答案**；可追问，不给答案、不透露评分 |
| **Turn Analyst** | fast | 分析作答是否覆盖评分要点 | 只输出 JSON；不生成问题、不向候选人说话 |
| **Judge** | strong | 独立评委：据题目/量表/作答原文/运行结果评分 | `temperature: 0`；每条证据必须来自原文或代码 |
| **Coach** | strong | 复盘教练：据评分与证据生成报告 | 只输出 JSON |
| **Memory Curator** | cheap | 会后从事件与评分抽取记忆候选 | 与已有记忆比对后提出新增/更新/失效/忽略 |

几个刻意的设计：

- **Interviewer 看不到参考答案**——防止面试官泄题，评分与提问彻底分离。
- **Judge 只保留 `code.run`**：评分需要的是作答原文与代码运行结果，而不是语料；精简工具白名单让评委聚焦证据、稳定输出 JSON。
- **Question Smith 的 coding 题**支持 `function` / `class` / `stdin` 三种模式，语言限本机可用运行时；cpp/java 只支持 stdin。

### 运行规格

每个 Agent 的步数上限、输出 token 上限、工具白名单与上下文注入都是声明式的（`agents.ts`）：

| Agent | 档位 | 步数 | maxTokens | 工具白名单 | 上下文 |
| --- | --- | --- | --- | --- | --- |
| Director | fast | 4 | — | `kb.search` `memory.search` `session.query` | 会话状态 |
| Planner | strong | 6 | 2600 | `kb.search` `resume.read` `memory.search` `mcp.*` `web.*` | 岗位/简历/考点 |
| Question Smith | strong | 6 | 4200 | `kb.search` `kb.read` `mcp.*` `web.*` | 考点 + 知识库片段 |
| Interviewer | fast | 8 | — | `kb.search` `question.next` `notes.write` `round.close` `code.run` `mcp.*` `web.*` | **无参考答案** |
| Turn Analyst | fast | 2 | 900 | 无工具 | 仅会话状态 |
| Judge | strong | 4 | 3000 | `code.run` | 题目/量表/作答/运行结果，temp 0 |
| Coach | strong | 4 | 3000 | `kb.search` `memory.search` `mcp.*` `web.*` | 评分 + 证据 |
| Memory Curator | cheap | 4 | 900 | `memory.propose` | 事件 + 评分 |

`ui.present` 在工具注册表里，但**没有任何 Agent 把它列入白名单**——前端呈现由引擎驱动，不交给模型自由调用。

### 追问决策是确定性的

每轮作答后走一张固定决策图（`graph.ts`），不靠模型自由发挥：

```text
coding 题且候选人还没运行过任何代码  →  followup（明确要求先在编辑器实现并「运行代码」）
action === 'next' 或 覆盖率 ≥ 阈值  →  next
followUps ≥ 追问上限                →  next
否则                                →  followup
```

覆盖率阈值与追问上限由**面试官风格**（`roundPolicy`）决定：稳健 0.55 / 2 次，标准 0.62 / 2 次，犀利 0.75 / 3 次——风格只是换常量，「同一题不会无限追问」的保证不变。**难度**（1–5）则作用在出题侧：低难度考直接实现与基本边界，高难度要求更优复杂度、隐藏压力用例与更多边界陷阱。

## 16 个工具

全部用 zod 校验入参，按 Agent 白名单授权：

```text
kb.search   kb.read     resume.read   session.query
memory.search  memory.propose         notes.write
question.next  round.close            code.run
web.search  web.fetch                 mcp.list   mcp.call
delegate     ui.present
```

- **委派**（`delegate`）只给总控（Director）用：把一个子任务交给 `planner` / `question-smith` / `interviewer` / `coach`，走标准 A2A `message/send`（见 [A2A](/architecture/a2a)）。

- **检索类**（`kb.search` / `kb.read` / `memory.search` / `resume.read`）走 [检索管线](/architecture/retrieval)。
- **代码类**（`code.run`）走 [沙箱](/architecture/sandbox)。
- **联网类**（`web.search` / `web.fetch`）按 `webTiming`（`off / prepare / live / auto`）强制放行或拒绝。
- **MCP 类**（`mcp.list` / `mcp.call`）接入外部 MCP 服务器，带工具开关、审批与审计。
- **会话控制类**（`question.next` / `round.close` / `notes.write` / `session.query` / `ui.present`）驱动状态机与前端呈现。

工具运行时（`ToolRuntime`）有四道护栏：**参数 schema 校验**（失败时返回字段路径让模型自己改正，并记 `tool.schema_rejected`）、**幂等缓存**（同参重复调用返回首次结果）、**20 秒超时**、**同工具重复 >3 次直接跳过**——防止模型陷入工具循环烧钱。

同一轮里，**只读且无副作用的工具并行执行**（`kb.search` + `memory.search` + `resume.read` 是一次往返的延迟，不是三次）；有副作用的按模型给出的顺序串行，结果消息也按原顺序回填，保证检查点可读。

## 事件溯源与检查点

会话状态不是「一个可变对象」，而是 **append-only 事件日志**的投影：

- `events` 表只追加，不就地改写；`runs` / `checkpoints` / `interrupts` / `tool_calls` 记录每次运行与工具调用。
- **检查点恢复**：每步落一个检查点，从任意检查点重放**事件**即可重建状态；但 `runs` 本身**绝不重放**——恢复的是状态投影，不是重新调用模型。启动时 `reconcileInterrupted` / `reconcileUnscoredAnswers` 把中断与未评分作答收敛到一致状态。
- **中断**：用户或系统可在任意步打断，状态一致地落盘。
- **溯源**：每次模型调用与工具调用写入 [溯源账本](/architecture/provenance-storage)，每条结论可回到原文。

## 会话生命周期

```mermaid
sequenceDiagram
  participant U as 候选人 / UI
  participant E as Engine
  participant K as Kernel Agents
  U->>E: start
  E->>K: 规划（可跳过）
  K-->>E: 计划
  E-->>U: 第一题（先出）
  E->>K: 后台补齐其余题
  U->>E: answer
  par 分析 ∥ 评分
    E->>K: Turn Analyst
  and
    E->>K: Judge 面板
  end
  K-->>E: 分数 / 分析
  E-->>U: followup / next
  U->>E: end
  E->>K: Coach 报告
  K-->>E: 报告
  E-->>U: 可溯源报告
```

三条设计保证：

1. **第一题不等全部题目**。首题先出、其余后台补齐，用户即刻进入面试，无需等待全量准备（真实模型下全量准备需 26–42 秒）。
2. **同一主题不重复**。规划与出题都按归一化 topic 去重（前缀匹配），重复的先用未占用的主题替换。
3. **后台生成与新状态一致**。追加题目走 `withSessionLock`，等待正在进行的评分而不是返回 409；宿主关闭时 `engine.dispose()` 让后台立即停手，进程干净退出。

## 并发与计费闸门

- **会话状态按字段更新**：`cost` / `tokens` 在同一条语句里派生，`expectedVersion` 是真正的 CAS（compare-and-swap），冲突有界重试——并发写不同字段互不覆盖。
- **预算在计费时刻生效**，不是事前估算。
- **`IFG_MAX_CONCURRENT_SESSIONS`**（默认 4）限制跨会话并发，是预算之外的第二道闸门；`IFG_PREPARE_CONCURRENCY`（默认 3）限制后台补题并发。
- **`withSessionLock`** 串行化同会话写：轮询 2 秒、上限 120 秒，等待正在进行的评分而不是返回 409。
- **分阶段超时**：单题准备 240 秒、作答 180 秒、规划 12 秒——慢模型不会无限挂起会话。
- **断流保守处理**：provider 断流带 `partialChars` 明确告知（UI 显示「生成 N 字后断开，本题未计分，可重试」）；昂贵的 POST 支持 `Idempotency-Key`，重放返回首次结果、不重复作答与计费。真正的续写仍需 provider 级支持。

## 评分与报告的唯一入口

- **逐题评分**只有 `scoring.ts` 一个入口：Judge 面板（1–3 名评委，默认 1）取中位数；失败的运行标 `unavailable`，而不是伪造分数。量表、维度与报告签名的完整机制见 [评分与报告](/architecture/scoring)。
- **报告**只有 `report-builder.ts` 一个组装点：首评与重评共用，签名前先装满派生字段，再算哈希 + HMAC。

这保证「同一个分数无论从哪条路径来，算法一致」，也让 [引用校验](/architecture/provenance-storage) 有确定的锚点。