# 端到端全流程

这一页把系统从**原始输入**到**可溯源报告与记忆沉淀**的完整链路画在一起：六个阶段、一条主数据流，以及贯穿全程的事件日志与出网审计。各阶段的实现细节见对应架构页。

## 全链路总览

```mermaid
flowchart TB
  subgraph S1["① 接入与导入"]
    R["简历 PDF/DOCX/MD/TXT<br/>解析 · 无标题模型结构化"]
    K["知识库 URL/文件/收件箱<br/>结构感知切分"]
    T["考点图谱<br/>标题抽取 · 归一化聚类"]
  end
  subgraph S2["② 索引 · 本地"]
    E["本地 ONNX 嵌入<br/>Async worker 不堵事件循环"]
    I[("FTS5 + 向量索引<br/>末尾短事务原子换")]
  end
  subgraph S3["③ 准备与出题"]
    PL["Planner 面试计划<br/>归一化主题去重"]
    RT["混合检索支撑<br/>BM25 + RRF · 救援门控"]
    QS["Question Smith<br/>首题先出 · 其余后台补齐"]
  end
  subgraph S4["④ 面试循环"]
    IV["Interviewer 提问<br/>TTS 播报 · 不见参考答案"]
    AN["候选人作答<br/>文本 / ASR 语音 / 代码"]
    SX["代码沙箱运行<br/>seatbelt · 超时杀进程组"]
    TA["Turn Analyst<br/>覆盖分析"]
    JU["Judge 面板评分<br/>temp 0 · 取中位数"]
  end
  subgraph S5["⑤ 报告与签名"]
    CO["Coach 复盘报告"]
    SG["哈希 + HMAC<br/>report-builder 唯一组装"]
    CV["引用校验<br/>/citations/verify"]
  end
  subgraph S6["⑥ 溯源与沉淀"]
    LX["outbox → 谱系图<br/>SAW / PRODUCED / CITES"]
    ME["Memory Curator 记忆<br/>间隔重复 · 错题本 · 热力图"]
  end
  R --> E
  K --> E
  E --> I
  I --> RT
  T --> PL
  PL --> QS
  RT --> QS
  QS --> IV
  IV --> AN
  AN --> SX
  AN --> TA
  SX --> JU
  TA --> JU
  JU -->|"followup / next"| IV
  JU -->|end| CO
  CO --> SG
  SG --> CV
  SG --> LX
  CV --> LX
  LX --> ME
  ME -.->|下次面试的上下文| RT
  classDef ingest fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef index fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  classDef prep fill:#0ea5e91a,stroke:#0ea5e9,stroke-width:1.5px
  classDef loop fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef report fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  classDef trace fill:#f43f5e1a,stroke:#f43f5e,stroke-width:1.5px
  class R,K,T ingest
  class E,I index
  class PL,RT,QS prep
  class IV,AN,SX,TA,JU loop
  class CO,SG,CV report
  class LX,ME trace
```

六个阶段的职责边界：

| 阶段 | 输入 → 输出 | 关键不变量 | 详见 |
| --- | --- | --- | --- |
| ① 接入与导入 | 简历 / 文档 / 标题 → 结构化片段与考点 | 解析失败不阻塞导入；结构化是合并而非覆盖 | [检索管线](/architecture/retrieval) |
| ② 索引 | 片段 → FTS5 + 向量 | 嵌入在独立 worker；旧索引始终可检索，末尾短事务原子换 | [后台重建索引](/architecture/reindex) |
| ③ 准备与出题 | 计划 + 检索 → 题目 | 首题先出；同场主题去重； coding 题必给测试 | [Agent Kernel](/architecture/agent-kernel) |
| ④ 面试循环 | 题目 + 作答 → 分数 | 提问与评分分离；沙箱禁网禁数据目录；失败标 `unavailable` | [代码沙箱](/architecture/sandbox) |
| ⑤ 报告与签名 | 分数 + 证据 → 签名报告 | 唯一组装点；签名前装满派生字段；引用可校验 | [溯源与存储](/architecture/provenance-storage) |
| ⑥ 溯源与沉淀 | 调用链 → 谱系图 + 记忆 | 每条结论可回原文；记忆反哺下次检索 | [溯源与存储](/architecture/provenance-storage) |

## 贯穿全程的两条副线

主数据流之外，有两条副线贯穿所有阶段：

- **事件日志（控制流）**：每个阶段的每次模型调用、工具调用、状态变更都写 append-only `events` / `runs` / `tool_calls`；检查点可重放，中断可恢复。会话状态是事件日志的投影，而非可变对象。
- **出网审计（证据流）**：任何阶段一旦调用真实供应商（③出题、④评分/语音、①简历结构化），先写 `egress` 记录（目标主机、数据类别、计费），再发请求；`/egress` 与 `/usage` 可查。存储与密钥始终在本机。

```mermaid
flowchart LR
  MAIN["主数据流<br/>① → ② → ③ → ④ → ⑤ → ⑥"]
  EV["append-only 事件日志<br/>检查点 · 中断 · 重放"]
  EG["egress 审计<br/>发了什么 · 给谁 · 计费"]
  MAIN -.->|每步写事件| EV
  MAIN -.->|每次出网写记录| EG
  EV --> CP["暂停 / 恢复 / 回放"]
  EG --> AUD["/egress · /usage 可查"]
  classDef main fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef side fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class MAIN main
  class EV,EG,CP,AUD side
```

## 一次完整面试的时序

从导入到报告落地，各组件之间的真实调用顺序（配真实供应商 Key 时；无 Key 走确定性 mock，顺序相同）：

```mermaid
sequenceDiagram
  participant U as UI
  participant H as Host
  participant K as Kernel
  participant R as 检索 / 嵌入
  participant X as 代码沙箱
  participant D as 存储 / 溯源
  participant P as 供应商
  U->>H: 导入简历 / 知识库
  H->>R: 结构感知切分 + 本地嵌入
  R->>D: 写 chunks · 原子换索引
  U->>H: start 面试
  H->>K: Planner 计划
  K->>R: kb.search 支撑出题
  K->>P: 出题 prompt（egress 记录）
  K-->>U: 首题（SSE 推送）
  U->>H: answer（文本 / 语音 / 代码）
  H->>X: code.run（seatbelt 隔离）
  X-->>H: 运行结果
  par 分析 ∥ 评分
    H->>K: Turn Analyst 覆盖分析
  and
    H->>K: Judge 面板
    K->>P: 评分 prompt（egress 记录）
  end
  K->>D: 写 events / runs / outbox
  K-->>U: 分数 + followup / next（SSE）
  U->>H: end
  H->>K: Coach 复盘报告
  K->>D: 报告哈希 + HMAC · 投影谱系图
  K->>D: Memory Curator 沉淀记忆
  D-->>U: 可溯源报告 + 谱系图
```

读图要点：

1. **索引与面试解耦**：导入触发的嵌入/换索引在后台 worker 完成，面试请求不被阻塞（[后台重建索引](/architecture/reindex)）。
2. **首题不等全量**：Planner 与首题先行，其余题目在会话锁内后台补齐（[Agent Kernel](/architecture/agent-kernel)）。
3. **分析与评分并行**：Turn Analyst 与 Judge 面板同时跑，代码运行结果只喂给 Judge（[代码沙箱](/architecture/sandbox)）。
4. **先记账后出网**：每次供应商调用前写 `egress`，调用本身写 outbox，最终投影成谱系图（[溯源与存储](/architecture/provenance-storage)）。

结构分层与模块清单见 [整体架构](/architecture/overview)。