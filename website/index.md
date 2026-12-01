---
layout: home

hero:
  name: InterviewForge
  text: 本地优先的 AI 面试工作室
  tagline: 存储与密钥留在本机 · 推理按需出网 · 全程可溯源
  image:
    src: /hero.svg
    alt: "InterviewForge 管线示意：简历 / 知识库 / 考点 → Agent Kernel → 报告与谱系图"
  actions:
    - theme: brand
      text: 项目介绍
      link: /guide/introduction
    - theme: alt
      text: 整体架构
      link: /architecture/overview
    - theme: alt
      text: 端到端全流程
      link: /architecture/full-flow
    - theme: alt
      text: English
      link: /en/

features:
  - icon: 🧠
    title: 真实 Agent Kernel
    details: 8 个 Agent、15 个 zod 校验工具、append-only 事件日志、检查点恢复、中断与溯源。没有假界面或预设值，每个数字都来自真实运行。
  - icon: 🔎
    title: 混合检索
    details: 结构感知切分 + FTS5 BM25（标题 10× 权重）与本地向量 RRF 融合；词面置信门控跳过向量腿。标题集 recall@5 达 81%。
  - icon: 🔗
    title: 全程可溯源
    details: 每条结论可回到原文。outbox 投影到谱系图，SAW/PRODUCED/CITES 关系，引用校验，报告哈希 + HMAC 签名。
  - icon: 🔒
    title: 数据隔离
    details: 每 Profile 独立 app.db / lineage.db；PIN + HMAC Profile Token；密钥 AES-256-GCM 加密；跨 Profile 读取实测 404。
  - icon: ⚡
    title: 不堵事件循环
    details: 重建索引在独立 worker 跑 ONNX，主线程 await 完成消息；4000 片段基准最长停顿 43ms，SSE 与直播面试照常响应。
  - icon: 🧪
    title: 工程门禁
    details: 279 项后端测试、29 项前端单测、30 条轨迹不变量、14 道 verify 门禁（覆盖率 / 隐私 / i18n / 文档声明 / 可达性 / 构建）。
---

::: warning 本地优先 ≠ 纯本地
「本地优先」指**存储与密钥在本机**，不是「数据绝不出网」。一旦配置真实供应商 Key，LLM 推理会把简历、知识库片段、题目与你的作答**发给该供应商**；语音、OCR、识图、联网同理。只有不配任何 Key 的 mock 模式才完全离线（确定性演示，非真实 AI）。每次出网都写 `egress` 记录，可审计「发了什么给谁」。完整边界见 [项目介绍 · 本地与出网的边界](/guide/introduction#本地与出网的边界)。
:::

<div class="stat-strip">
  <div class="stat"><b>279</b><span>后端测试 · 29 前端</span></div>
  <div class="stat"><b>81%+</b><span>标题检索 recall@5</span></div>
  <div class="stat"><b>70</b><span>张可解析的架构图</span></div>
  <div class="stat"><b>0</b><span>云端账号依赖</span></div>
</div>

## 三条阅读路径

<div class="path-grid">
  <a class="path-card" href="./guide/quickstart.html">
    <span class="path-kicker">动手</span>
    <strong>15 分钟跑起来</strong>
    <em>安装 → 建 Profile → 配 Key → 做完一场</em>
  </a>
  <a class="path-card" href="./architecture/full-flow.html">
    <span class="path-kicker">读懂</span>
    <strong>端到端全流程</strong>
    <em>每个 Agent 做什么、写了哪些事件</em>
  </a>
  <a class="path-card" href="./research.html">
    <span class="path-kicker">判断</span>
    <strong>实测与取舍</strong>
    <em>检索质量、模型选择、被否决的方案</em>
  </a>
</div>

## 系统一览

```mermaid
flowchart LR
  R["简历"] --> K
  KB["私有知识库"] --> K
  T["考点图谱"] --> K
  K["Agent Kernel<br/>8 Agent · 15 工具"] --> I["面试 · 逐题评分"]
  I --> RP["可溯源报告"]
  RP --> L["谱系图<br/>SAW · PRODUCED · CITES"]
  classDef ingest fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef loop fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef report fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  classDef trace fill:#f43f5e1a,stroke:#f43f5e,stroke-width:1.5px
  class R,KB,T ingest
  class K,I loop
  class RP report
  class L trace
```

## 这份文档讲什么

本站是 InterviewForge 的**架构与实现细节**文档，面向想理解「它是怎么搭起来的」的读者：

- **指南** —— 项目是什么、如何在本地真正跑起来。
- **整体架构** —— 分层、模块清单、**端到端全流程**、检索管线、Agent Kernel、溯源与存储、代码沙箱、后台重建索引。
- **设计依据** —— 关键设计决策与实测基准：检索质量、模型选择、主题层级、后台重建索引。
- **参考** —— CLI、测试与门禁、运维与数据布局。

> 运行期数据（文档数、库大小、会话数）由接口现场返回，不在文档里抄写——抄写过的数字必然漂移。
> 本站只写**结构**与**不变量**，基准数据均为可复现的实测快照。