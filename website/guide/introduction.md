# 项目介绍

InterviewForge 是一个**本地优先、全程可溯源**的 AI 面试工作室：简历、知识库、密钥都留在你自己的机器上；需要推理时才把必要内容发给供应商，并留下一条可审计的出网记录。

<div class="stat-strip">
  <div class="stat"><b>8 Agent</b><span>出题 / 追问 / 评分 / 复盘 / 记忆</span></div>
  <div class="stat"><b>15 工具</b><span>zod 校验 · 权限分级</span></div>
  <div class="stat"><b>14 道门禁</b><span>每次提交全量跑</span></div>
  <div class="stat"><b>3 层溯源</b><span>claim → citation → call</span></div>
</div>

## 它解决什么问题

面试准备的通病是「练了很多，但不知道为什么差」：答案对不对、证据在哪、下一次该改什么，全靠感觉。InterviewForge 把这件事拆成**可验证的三件事**：

1. **出题有据**：题目来自你的知识库与简历，不是随机题库；每一道都能回溯到具体段落。
2. **评分可查**：逐题由 Judge 独立评分，关键要点必须引用你的作答原文；引用不到位会标成 `partial` / `unsupported`。
3. **复盘能追**：报告里的每条结论对应调用链（哪个 Agent、哪次调用、用了什么上下文），可一键跳到溯源调试台。

![总览页](/screenshots/dashboard-light-zh.png)

<p class="fig-cap">图 0 · 总览：今日推荐、本场配置与外发提示</p>

## 系统一览

```mermaid
flowchart LR
  subgraph input["你的本地资料"]
    R["简历"]
    KB["知识库<br/>Markdown / 文档"]
    JD["目标 JD"]
  end
  subgraph kernel["Agent Kernel（本机进程）"]
    P["planner<br/>制定计划"] --> Q["question-smith<br/>出题"]
    Q --> I["interviewer<br/>追问 / 提示"]
    I --> A["turn-analyst<br/>轮次判定"]
    A --> J["judge<br/>逐题评分"]
    J --> C["coach<br/>复盘"]
    C --> M["memory-curator<br/>沉淀记忆"]
  end
  subgraph out["产出"]
    REP["可溯源报告<br/>哈希 + HMAC 签名"]
    LIN["谱系图<br/>SAW · PRODUCED · CITES"]
  end
  R --> P
  KB --> Q
  JD --> P
  J --> REP
  REP --> LIN
  M --> KB
  classDef input fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef kernel fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef out fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  class R,KB,JD input
  class P,Q,I,A,J,C,M kernel
  class REP,LIN out
```

<p class="fig-cap">图 1 · 资料 → Agent Kernel → 报告与谱系图</p>

## 三条设计原则

### 1. 本地优先，但不说谎

「本地优先」指**存储与密钥在本机**，不是「数据绝不出网」。一旦配置真实供应商 Key，LLM 推理会把简历、知识库片段、题目与你的作答**发给该供应商**；语音、OCR、识图、联网同理。只有不配任何 Key 的 mock 模式才完全离线（确定性演示，**不是**真实 AI）。

每次出网都写 `egress` 记录，可以审计「发了什么给谁」。新建面试的最后一步会列出本场的出网清单，确认后才开始。

### 2. 确定性打底，模型只做判断

流程、预算、轮次判定、状态流转由**代码**控制；模型只负责「这段回答聊透了没」「这道题答得怎么样」这类需要判断的事。这样做的原因很实际：

- 同一份输入，流程行为可复现（换模型不会让流程变形）；
- 出问题能定位到「是流程错了还是模型判错了」；
- 成本可预测——不会因为模型多说了两句就多跑一轮。

### 3. 每个数字都能回溯

一条结论的完整链路是：**claim（结论）→ citation（引用）→ call（模型调用）→ payload（提示词与输出）**。报告签名覆盖这条链；改了任何一处，哈希就不再匹配。这也是「报告哈希 + HMAC 签名」存在的意义：导出之后你可以自查有无被篡改。

## 能力边界

| 能做 | 不做（或做不到） |
| --- | --- |
| 本地知识库检索（词面 + 向量混合）、考点抽取与分层 | 替代真实面试的临场压力与双向沟通 |
| 逐题评分 + 证据引用 + 引用校验 | 保证评分与「真实面试官」完全一致（它是参考，不是裁决） |
| 代码题真运行（Python / JS / C++ / Java） | 任意语言与任意依赖的沙箱执行 |
| 语音转写、朗读、识图、联网检索 | 完全离线地跑真实大模型 |
| 报告版本对比、重评、签名校验 | 云端协作、多人实时同场 |

## 接下来读什么

- **想跑起来** → [快速开始](/guide/quickstart)
- **想知道点下去发生什么** → [一场面试的端到端](/guide/interview-flow)
- **想知道代码怎么分层** → [分层与模块](/architecture/overview)
- **想看实测数据与取舍** → [设计决策与基准](/research)
