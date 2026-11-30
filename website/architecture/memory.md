# 记忆与复习

记忆不是「把聊天记录存起来」：会后由 Memory Curator 提炼**带证据的结构化记忆**，学习者模型按 BKT 式更新掌握度，复习队列按间隔重复调度。所有数字都是写死的常量，可复算。

## 记忆的四种类别

| kind | 表 | 语义 |
| --- | --- | --- |
| `core` | `memory_blocks` | 用户/岗位核心块，检索命中固定分 0.75 |
| `fact` | `facts` | 带实体与**有效期**（`valid_from` / `valid_to`）的事实；检索只取 `valid_to IS NULL` |
| `episode` | `episodes` | 场次摘要，检索取最近 40 条 |
| `reflection` | `reflections` | 复盘反思，curator 产出打 `curator` tag |

检索打分（`scoreText`）：

```text
score = 0.55 × 文本相关 + 0.25 × importance + 0.2 × recency
```

## Memory Curator：只在会后、best-effort

- 触发点唯一：**报告落盘之后**的 finish 流程；curator 挂掉记 `curator_failed` 事件，但会话**仍然到达 `ended`**——记忆沉淀不许卡死主流程。
- 提案经 `memory.propose`（zod：`kind ∈ fact|episode|reflection` + 可选 evidence），引擎侧落地：
  - episode → `episodes`，importance 默认 **0.6**；
  - fact → `facts`，confidence 默认 **0.7**，source = sessionId；
  - reflection → `reflections`，tags `['curator']`。
- 同一步还做：逐题 `updateLearnerModel`、`consolidateSession`（带 JD 缺口 top-2）、`snapshotLearner` 快照。

## 学习者模型：BKT 式掌握度

`learner_kp` 初始 importance 0.6 / mastery 0.5 / confidence 0.3。每次作答更新：

```text
pCorrect  = prior × (1 − slip) + (1 − prior) × guess      slip 0.1 · guess 0.2
posterior = 贝叶斯后验（observed ≥ 0.5 视为答对）
mastery   = clamp(posterior × (1 − learn) + observed × learn, 0.05, 0.98)   learn 0.12
confidence = min(0.95, confidence + 0.08)
```

每场**最弱主题**额外 mastery −0.03（下限 0.05）——弱项不会被一次高分抹平。

## 复习队列：间隔重复

入队两条来源：

| 来源 | due | stability | difficulty | 去重 |
| --- | --- | --- | --- | --- |
| 本场最弱题 | +1 天 | 1.2 | 6 | 同 kp 已有**未来 due** 不再入队（重评不刷屏） |
| JD 缺口 top-2（`JD · <gap>`） | +2 天 | 1 | 5 | 同 kp 已有任意记录不再入队 |

完成复习（`completeReview`，rating `again / hard / good / easy`）：

```text
stability  = max(0.4, stability × {again 0.3, hard 1.2, good 2.2, easy 3.2})
difficulty = clamp(difficulty + {again +0.6, hard +0.2, good 0, easy −0.4}, 1, 10)
interval   = again → 0.2 天；否则 max(1, round(stability)) 天
```

每次复习写 `review_log`（rating / stability / difficulty / due），并按 observed（again 0.15 / hard 0.45 / good 0.8 / easy 0.95）再做一次 BKT 式 mastery 更新（confidence +0.05）。

## 热力图与错题本

- **热力图**（`GET /api/v1/heatmap`）：按 theme 分组 `learner_kp`，掌握度/置信度按 importance 加权（只统计练过的），附 `kp_snapshots` 场次时间线——进步可见。
- **错题本**（`GET /api/v1/review/wrong-book`）：阈值默认 **70**（query 可调，夹 1–100），低于阈值的题进错题本复习。


## 结构总览

```mermaid
flowchart LR
  SES["会话结束"] --> CUR["memory-curator<br/>会后 · best-effort"]
  CUR --> F["facts<br/>项目 · 技术栈 · 决策"]
  CUR --> R["reflections<br/>本场薄弱点"]
  CUR --> K["mastery<br/>每考点 hit / partial / miss"]
  F --> NEXT["下次出题的事实依据"]
  R --> COACH["教练复盘 / 专项建议"]
  K --> HEAT["热力图"]
  K --> WRONG["错题本"]
  K --> REV["复习队列<br/>间隔重复"]
  REV --> SES
  classDef src fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef mem fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef out fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class SES src
  class CUR,F,R,K mem
  class NEXT,COACH,HEAT,WRONG,REV out
```

<p class="fig-cap">图 1 · 记忆的三条落点与它们的回路</p>
