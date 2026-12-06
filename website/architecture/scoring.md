# 评分与报告

评分与报告各只有**一个代码入口**：逐题评分走 `scoring.ts`，报告组装走 `report-builder.ts`。首评与重评共用同一条路径，保证「同一个分数无论从哪来，算法一致」。

## 评分管线

```mermaid
flowchart TB
  Q["题目 + 量表 + 作答原文"] --> P["Judge 面板<br/>1–3 名 · temp 0"]
  P --> M{"输出可解析 ?"}
  M -->|"致命缺陷"| R["一次格式修复重跑<br/>带上次输出 ≤1500 字"]
  R --> M2{"修复后可解析 ?"}
  M -->|"是"| AGG["中位数 + 极差"]
  M2 -->|"是"| AGG
  M2 -->|"否"| PART["keyPoints 按 partial 处理"]
  P -->|"运行失败"| UN["unavailable<br/>不伪造分数"]
  AGG --> REP["report-builder 组装"]
  PART --> REP
  UN --> REP
  REP --> SIG["sha256 哈希 + HMAC 签名"]
```

## Judge 面板：中位数而非平均

- 面板大小 `clamp(1, 3, config.services.judgePanel)`；**默认按题型**：`project` 与 `coding` 3 席，`fundamentals` 1 席——要点多、证据链长的题，一个评委的判断太不稳。每名评委是一次独立 run，`temperature: 0`，**并行启动**（串行会让 3 席变成 3 倍墙钟）。
- **某个评委抛错（预算、断流）不沉没整场评分**：取实际回答者的中位数，`panelScored` 记录有效人数。
- **分歧会触发一次追加采样**：极差 `spread > 15`，或主评委自评 `confidence: 'low'`，就再跑一席（最多 3 席），并记 `judge.disagreement`。这个信号过去算了却丢掉。
- `median` 四舍五入为整数分；`spread = max − min` 暴露评委分歧，供 UI 与复核参考。
- 量表版本固定 `backend-p6 v1.4`，prompt 版本 `judge.v1`，写入每条评分的 meta。

## 评分输出结构

| 字段 | 含义 |
| --- | --- |
| `score` | 整数总分（面板中位数） |
| `keyPoints[]` | 每个评分要点：`point` / `verdict`（`hit` / `partial` / `miss`）/ `evidence` / `basis`（要点出处） |
| `dimensions[]` | 模型给出的维度分（名称 + 数值），原样保留 |
| `codeReview` | coding 题：`testsPassed` / `testsTotal` / `hintsUsed` / `durationSec`，来自真实沙箱运行 |
| `meta` | `judgeEngine` / `promptVersion` / `rubricVersion` / `panel` |

证据必须来自作答原文或代码运行结果；`basis` 把每个要点挂回知识库出处，供 [引用校验](/architecture/provenance-storage) 锚定。

## 格式修复与降级：不伪造分数

真实模型偶尔输出散文或漏字段。处理顺序是**先修一次，再保守降级**，而不是替换成中性 50 分：

1. 致命缺陷 → 带 `previousOutput`（≤1500 字）与问题清单重跑一次修复指令；成功记 `judge.repaired` 事件。
2. 仅维度字段 cosmetic 缺陷 → 清空 `dimensions`，保留其余判断。
3. 修复仍失败 → 所有要点按 `partial` 处理，evidence 写明「评分输出不完整，按部分命中处理」。
4. 运行本身失败 → `unavailable: { reason }`（≤160 字），要点全 `miss`、evidence「评分未执行」，`judgeEngine: 'none'`，并发 `judge_unavailable` 事件（`retryable: false`）。
5. 未作答 → 要点 `miss`、evidence「（未作答）」。

## 报告：单一组装点

`buildReport` 装满所有派生字段后才落盘：

- **总分可复算**：`meanScore = round(各题卡片分数均值)`——报告分必须能从自己的卡片重算出来。
- `progress`：`planned` / `scored` / `skipped`（提前结束时由 `markIncomplete` 补齐）。
- `typeScores`：八股 / 项目 / Coding 三个类型桶，从明细行派生。
- `citationCoverage` 与 `citationCounts`（`verified` / `partial` / `unsupported` / `claims`）+ 逐题引用明细。
- **降级标记**：统计 `provider.fallback` 事件数；>0 时报告自带 `degraded: { steps, reason }`——本地 mock 产生的分不是模型分，报告里明说。
- 重评时沿用上一版 `citationCoverage` / `citationCounts`，直到引用重算完成。

`assembleAndSave` **先组装、后落盘**：被哈希签名的副本必须与用户看到的完全一致。

## 哈希与签名

```text
hash      = sha256(JSON.stringify(report))
signature = HMAC-SHA256(hash, signingKey)
```

- 签名密钥：`dataDir/keys/report-signing.key`，首次生成 `randomBytes(32)`、权限 `0600`。
- 校验用 `timingSafeEqual` 比较期望签名与提交签名，防时序侧信道。
- 每个版本写入 `report_versions`（id `rv_<sessionId>_<version>`），存 score / verdict / report / hash / signature / model / note。
- 校验端点从**存储的报告原文**重算哈希再比对——改过一个字就验不过。