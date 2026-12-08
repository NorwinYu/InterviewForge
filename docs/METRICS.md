# 度量体系

这份文档固化**指标的定义与目标**，不记录任何一次运行的具体数值——真实数据在用户目录里，
由 `pnpm metrics` 现场计算。指标一律从数据库与事件流现算，不接受手工填写。

```bash
pnpm metrics                    # 打印人类可读的报告（含 SLO 判定）
pnpm metrics -- --json          # 机器可读，便于接看板
pnpm metrics -- --out ./m.md    # 存一份
pnpm metrics -- --since 2026-12-08T00:00:00Z   # 只看某时刻之后（改动前后对比）
pnpm metrics:check              # 校验本文件的指标清单与脚本一致
```

## 口径的三个原则

1. **可复算**：每个指标都写清楚算法与数据来源，换个人从同一个库能算出同一个数。
2. **不混池**：不同评测集不合并成一个平均数，按 golden 条数加权，并在报告里逐集列出。
3. **不美化**：不达标就写不达标。评分不可用时标 `judge_unavailable`，不补一个中性分。

## 1. LLM 调用

对标推理服务口径：首 token 时长、输出吞吐、成本/千 token、缓存命中、结构化输出修复率。

| 指标 | 名称 | 单位 | 算法 | 数据源 | 目标 |
| --- | --- | --- | --- | --- | --- |
| `llm.calls` | 模型调用次数 | 次 | count(usage) | usage | — |
| `llm.tokens.in` | 输入 token | tok | sum(usage.input_tokens) | usage | — |
| `llm.tokens.out` | 输出 token | tok | sum(usage.output_tokens) | usage | — |
| `llm.cost` | 累计成本 | USD | sum(usage.cost) | usage | — |
| `llm.cost.per_1k_out` | 每千输出 token 成本 | USD | cost / (output_tokens / 1000) | usage | ≤ 0.06 USD |
| `llm.ttft.p50` | 首 token 延迟 p50 | s | p50(run.started_at → 该 run 第一条 text.delta) | runs + events | ≤ 3 s |
| `llm.ttft.p95` | 首 token 延迟 p95 | s | p95(同上) | runs + events | ≤ 8 s |
| `llm.tps.p50` | 输出吞吐 p50 | tok/s | p50(output_tokens / (最后一条 delta − 第一条 delta)) | usage + events | — |
| `llm.latency.p95` | 端到端延迟 p95 | s | p95(run.ended_at − run.started_at) | runs | — |
| `llm.error_rate` | 调用失败率 | % | status≠finished 的 run / 全部 run | runs | ≤ 2% |
| `llm.cache_hit_ratio` | 前缀缓存命中率 | % | cache_hit / (cache_hit + cache_miss) | usage | — |
| `llm.cache.ceiling` | 可缓存前缀占比（命中率的结构参照） | % | sum(可缓存前缀层 token) / sum(全部输入层 token)，取自 context.assembled | events:context.assembled | — |
| `llm.repair_rate` | 输出修复率 | % | judge.repaired 事件数 / judge 运行数 | events + runs | ≤ 10% |

## 2. 检索 / RAG

对标检索评测口径：recall@k、MRR、命中文档率、分块规模、检索延迟与空结果率。

| 指标 | 名称 | 单位 | 算法 | 数据源 | 目标 |
| --- | --- | --- | --- | --- | --- |
| `kb.documents` | 文档数 | 篇 | count(kb_documents) | kb_documents | — |
| `kb.chunks` | 片段数 | 片 | count(kb_chunks) | kb_chunks | — |
| `kb.chunk_tokens.p50` | 片段长度 p50 | tok | p50(kb_chunks.tokens) | kb_chunks | ≤ 512 tok |
| `kb.search.calls` | 检索调用次数 | 次 | count(tool_calls where name='kb.search') | tool_calls | — |
| `kb.search.latency.p95` | 检索延迟 p95 | ms | p95(tool_calls.duration_ms) | tool_calls | ≤ 800 ms |
| `kb.search.empty_rate` | 检索空结果率 | % | 返回空数组的 kb.search / kb.search 总数 | tool_calls | ≤ 10% |
| `kb.eval.recall` | 检索召回率 recall@k | % | 最近一次 kb_eval_runs.recall | kb_eval_runs | ≥ 80% |
| `kb.eval.mrr` | MRR | — | 最近一次 kb_eval_runs.mrr | kb_eval_runs | ≥ 0.7 |
| `kb.eval.hit_rate` | 命中率 | % | 最近一次 kb_eval_runs.hit_rate | kb_eval_runs | — |

## 3. Agent 任务

回答「这条 Agent 到底有没有把活干完」：完成率、追问率、通过率、早停率、计划兑现率。

| 指标 | 名称 | 单位 | 算法 | 数据源 | 目标 |
| --- | --- | --- | --- | --- | --- |
| `task.sessions` | 会话数 | 场 | count(sessions) | sessions | — |
| `task.completion_rate` | 会话完成率 | % | status=completed / 全部会话 | sessions | — |
| `task.questions` | 题目数 | 题 | sum(每场 questions.length) | sessions.state | — |
| `task.questions_per_session` | 每场题数 | 题 | 题目 / 会话 | sessions.state | — |
| `task.followup_rate` | 追问率 | % | (作答数 − 题目数) / 题目数 | sessions.state | ≤ 40% |
| `task.pass_rate` | 单题通过率 | % | score ≥ 60 的题 / 有分数的题 | sessions.state | — |
| `task.score.p50` | 单题得分 p50 | 分 | p50(score) | sessions.state | — |
| `task.coverage.p50` | 覆盖度 p50 | — | p50(round coverage) | events:RoundClosed | — |
| `task.early_end_rate` | 早停率 | % | 未走到最后一题就结束的会话 / 已结束会话 | sessions.state | ≤ 5% |
| `task.plan_fulfillment` | 计划兑现率 | % | 实际生成题数 / 计划题数 | sessions.state | ≥ 98% |
| `task.first_question.p50` | 首题延迟 p50 | s | p50(会话开始 → 第一条 QuestionAsked) | events | ≤ 25 s |

## 4. 记忆

记忆只有被写进去、被召回才有价值：写入密度与召回命中率是这条链路的两个观测点。

| 指标 | 名称 | 单位 | 算法 | 数据源 | 目标 |
| --- | --- | --- | --- | --- | --- |
| `memory.episodes` | 情节记忆 | 条 | count(episodes) | episodes | — |
| `memory.facts` | 事实记忆 | 条 | count(facts) | facts | — |
| `memory.reflections` | 反思 | 条 | count(reflections) | reflections | — |
| `memory.writes_per_session` | 每场写入条数 | 条 | episodes / 已结束会话 | episodes + sessions | ≥ 0.8 条 |
| `memory.search.calls` | 记忆检索次数 | 次 | count(tool_calls where name='memory.search') | tool_calls | — |
| `memory.search.hit_rate` | 记忆召回命中率 | % | 返回非空的 memory.search / 全部 memory.search | tool_calls | — |

## 5. 可靠性与成本

错误预算、工具可靠性、单场/单题成本。

| 指标 | 名称 | 单位 | 算法 | 数据源 | 目标 |
| --- | --- | --- | --- | --- | --- |
| `reliability.error_rate` | 错误事件密度 | /千次运行 | count(events type=error) / runs * 1000 | events + runs | — |
| `reliability.tool_success` | 工具成功率 | % | ok=1 的 tool_calls / 全部 | tool_calls | ≥ 99% |
| `reliability.prepare_incomplete` | 出题不完整率 | % | PrepareIncomplete 事件 / 会话 | events + sessions | ≤ 2% |
| `reliability.judge_unavailable` | 评分不可用率 | % | judge_unavailable / judge 运行 | events | ≤ 1% |
| `cost.per_session` | 单场成本 | USD | cost / 会话 | usage | — |
| `cost.per_question` | 单题成本 | USD | cost / 题目 | usage | — |

## 已知口径限制

- **TTFT** 由 `run.started_at` 到该 run 第一条 `text.delta`/`reasoning.delta` 推算，包含排队与首轮工具调用。
- **吞吐** 只统计有 token 输出的 run；极短回答（跨度 < 0.5s）不计入，避免除以接近零的分母。
- **召回率** 取每个评测集最近一次运行，按 golden 条数加权；困难改写集（条数少）会单独出现在 `kb.eval.sets` 里，不会被平均掉。
- **追问率** 用「作答数 − 题目数」推算，不区分主动追问与重答。
- **早停率** 以「结束时 index 未到最后一道题」判定，不包含用户主动结束的场次以外的情形（当前数据里两者无法完全区分）。
