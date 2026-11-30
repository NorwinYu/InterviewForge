# 考点图谱

考点图谱（Topic Graph）把私有知识库里的「小节标题」提炼成一张**可聚焦、可治理**的考点网：自动抽取 → 归一化 → 聚类 → 置信度打分 → 合并建议 → 人工决策，最终供面试规划与出题聚焦。它不是静态标签，而是带来源计数、_kind_ 区分、层级与可撤销合并的活图谱。

## 管线总览

```mermaid
flowchart TB
  DOC["文档小节标题<br/>H1–H4 · title › section"] --> CAND["候选过滤<br/>长度 /  junk / 技术词表"]
  CAND --> NORM["归一化<br/>NFKC · 别名 · 去后缀"]
  NORM --> CLU["聚类 · union-find<br/>sameTopic 五条规则"]
  CLU --> SCORE["置信度<br/>chunks × 来源系数"]
  SCORE --> G["kb_topics 图谱<br/>kind · parent · importance"]
  G --> SUG["合并建议 · pending<br/>sameTopic 0.8 / 重叠 ≥0.45"]
  SUG --> DEC["人工决策<br/>accept / reject / undo"]
  G --> PLAN["规划 / 出题聚焦<br/>focusKps · 去重"]
  classDef ingest fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef loop fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef store fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  classDef job fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  class DOC,CAND,NORM ingest
  class CLU,SCORE loop
  class G store
  class SUG,DEC,PLAN job
```

## 存储模型

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `kb_topics` | `id` `collection_id` `theme` `name` `canonical_name` `kind` `parent_id` `status` `importance` `chunks` `merged_from` `note` | `importance` 默认 **0.6**；`kind` 默认 `technical`；`parent_id` 指向 `kind='group'` 的父行；`merged_from` 为 JSON 别名数组 |
| `kb_topic_sources` | PK `(topic_id, heading)` · `path` `document_id` `chunks` | 考点↔原文小节的多对多来源计数 |
| `kb_topic_merges` | `into_topic` `from_name` `score` `reason` `decision` `decided_at` | `decision` ∈ `pending / accepted / rejected / reverted` |
| `kb_topic_proposals` | 模型策展提案 | 供 `/curate` / `/proposals` 决策流 |

索引覆盖 `(theme,status)` `(collection_id,status)` `(kind,status)` `(parent_id,status)` `sources(topic_id)` `merges(decision,into_topic)`。

## 抽取与候选过滤

- 切分复用结构感知切分：按 `^(#{1,4})\s+` 切 H1–H4，片段 heading 存为 `title › section`。
- 每个文档标题之后的小节都是候选；跳过 theme 为 `原始素材` 的集合；无标题的问答卡取**首行 ≤30 字**作候选。
- 两道过滤：`isJunkTopic`（长度 2–24 + 垃圾正则）与 `looksLikeTopic`（≤26 字符 / ≤16 个 CJK + 技术词表 `TECH_TERMS`）。

## 归一化

`normalizeTopic` 做 NFKC + 小写，再经 **16 条词边界别名映射**（如 `mvcc → 多版本并发控制`），并剥离尾部括号注释、编号、标点、后缀（`详解|机制|原理…`）与所有「的」。归一化键是聚类与重建匹配的依据。

## 聚类：sameTopic 五条规则

对归一化桶做 **union-find**（token 索引加速），两考点判同当且仅当满足其一：

1. 归一化名相等；
2. 排序后字符多重集相等；
3. 前缀关系：双方长度 ≥3 且后缀 ≤2 字或落在限定词白名单（`机制|原理|参数…`），且拉丁主体一致；
4. 字符 bigram **Dice ≥ 0.85**;
5. token **Jaccard ≥ 0.75 且共享 ≥3**。

簇名取**支持度最高**的 heading，平票取更短者。

## kind 与层级

`topicKind`：theme 以 `复盘|求职材料|面试` 结尾、或命中叙事正则 → `project`（项目叙事），否则 `technical`（技术考点）。`parent_id` 支持把考点挂到 `kind='group'` 的父节点下形成层级。

## 置信度

`score = chunks × 系数`，系数按来源路径：策展路径（`src/(data|chapters)` 或 `qa|八股|考点`）**1.6**、噪声路径 **0.4**、其余 **1**。来源计数让「被多份材料反复讲到」的考点自然浮顶。

## 合并生命周期

- **重建保改名**：`rebuildTopics` 按 `collection_id | normalizeTopic(name)` 匹配旧行——用户改过的名字与笔记在重建后保留，只更新计数与来源。
- **建议生成**：同 theme、不同归一化名之间，`sameTopic` 命中记 **0.8**，否则 token 重叠 `shared/min` **≥0.45** 才保留；每个目标最多 **3** 条、全局取 top **300** 入 `pending`。
- **接受**：追加别名、迁移来源、被并置 `status='ignored'`、decision→`accepted`；**撤销**恢复被并行 `active`、扣回 chunks、decision→`reverted`。
- **批量接受**默认阈值 `minScore 0.8`；**人工合并**记 score 1、reason `人工合并`。
- **改名/治理**：PATCH 写 `canonical_name`（≤60 字）、`importance` 夹到 [0,1]、`note` ≤200；原始 `name` 始终保留，改名可 PATCH 回退。

## 面试如何消费图谱

- 客户端 picker 传 `config.focusKps`（≤20 条、每条 ≤200 字）给 **Planner**；若焦点来自策展考点则**跳过规划 run**（`PlanSkipped`），否则规划deadline `IFG_PLAN_DEADLINE_MS` 默认 **12000ms**（下限 4000）。
- **计划去重**：key = 小写并去空白/标点；相等或互前缀（双方 key ≥4 字）判重；重复项先从 `focusKps` 再 `jdFocus` 补未占用主题。
- **出题后去重**：同 key/前缀规则；重复题替换为同类型未占用计划项，否则加后缀「（追问）」；策展考点覆盖基础题的 `q.topic`。

## API

| 路由 | 作用 |
| --- | --- |
| `GET /kb/topics` | 列表（`collections` / `kind` 过滤） |
| `POST /kb/topics/rebuild` | 重建图谱 + 生成合并建议 |
| `PATCH /kb/topics/:id` | 改名 / importance / note |
| `GET /kb/topics/merges` · `POST /merges/batch` · `POST /merges/:id/decision` · `POST /merges/:id/undo` · `GET /merges/recent` · `POST /merge` | 合并建议决策 / 批量 / 撤销 / 人工合并 |
| `GET /curate/preview` · `POST /curate` · `GET /hierarchy/preview` · `POST /hierarchy` · `GET /proposals` · `POST /proposals/:id/decision` | 模型策展与层级提案（带预算闸门） |

全部经 `profileOf` 校验 Profile Token；`x-ifg-profile` 不匹配 → 403。

## 测试

归一化 / sameTopic 常量、重建保留改名、策展校验、嵌入聚类等见 `server/tests/kernel.test.ts`；focusKps 驱动出题见 `server/tests/api.test.ts`。