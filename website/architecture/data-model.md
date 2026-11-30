# 数据模型

存储是 **4 个 SQLite 库、56 张基表 + 2 张 FTS5 虚表**，全部 WAL 模式。机器级状态与 Profile 级数据物理分库，Profile 之间互不可见；溯源账本独立成库，按保留期裁剪。

## 四个库

| 库 | 范围 | 内容 |
| --- | --- | --- |
| `system.db` | 机器级 | Profile、token、供应商、路由、模型目录、MCP 服务器、jobs、审计、管理员设置（10 表） |
| `shared.db` | 机器级 | 共享集合 / ACL / 文档 / 版本 / 片段 / 审计 + `shared_fts`（7 表） |
| `profiles/<id>/app.db` | Profile 级 | 会话、事件、知识库、简历、记忆、复习、用量、评测、设置 + `kb_fts`（31 表） |
| `profiles/<id>/lineage.db` | Profile 级 | 溯源图、调用账本、payload、考点图谱、幂等键（10 表） |

`openProfileDbs` 打开时跑**增量迁移**（`migrateAppDb` 补列、`ensureAppIndexes` 补索引），旧库升级不丢数据；lineage 的 `claims.session_id` 也是开库时补列。

## app.db：按域分组

| 域 | 表 |
| --- | --- |
| 会话与事件溯源 | `sessions` `events` `runs` `checkpoints` `interrupts` `tool_calls` `tool_approvals` `report_versions` |
| 知识库 | `kb_collections` `kb_documents` `kb_chunks` `kb_meta` `kb_fts`(虚表) |
| 简历 | `resumes` |
| 记忆与学习者 | `memory_blocks` `episodes` `facts` `reflections` `learner_kp` `kp_snapshots` |
| 复习 | `review_queue` `review_log` |
| 多媒体与快照 | `recordings` `web_snapshots` |
| 用量与出网 | `usage` `egress` |
| 评测 | `kb_eval_sets` `kb_eval_runs` |
| 运维 | `settings` `retention_overrides` `lineage_outbox` |

关键设计：

- **`events` 只追加**；会话状态是事件投影，`sessions.state` 是物化视图，按字段 CAS 更新（见 [Agent Kernel](/architecture/agent-kernel)）。
- **`lineage_outbox` 是工作队列而非日志**：app 事务里写 outbox，投影进 lineage.db 后**行即删除**——两库之间不靠分布式事务，靠 outbox 收敛。
- **`kb_meta` 存索引指纹**（引擎 + 宽度 + 池化），决定向量是否过期（见 [嵌入与向量索引](/architecture/embedding)）。

## lineage.db：溯源与考点

| 表 | 职责 |
| --- | --- |
| `nodes` / `edges` | 溯源图：SAW / PRODUCED / CITES 边（见 [溯源与存储隔离](/architecture/provenance-storage)） |
| `calls` | 每次模型/工具调用的账本行 |
| `claims` | 报告结论 → 证据锚点（带 session_id） |
| `payloads` | 完整 prompt/输出原文，**按保留期裁剪**（`IFG_PAYLOAD_RETENTION_DAYS`，默认 90 天） |
| `kb_topics` / `kb_topic_sources` / `kb_topic_merges` / `kb_topic_proposals` | 考点图谱与合并生命周期（见 [考点图谱](/architecture/topics)） |
| `idempotency_keys` | 昂贵 POST 的幂等键 → 首次结果 |

## system.db 与 shared.db

- system：`profiles`（role admin/member）、`profile_tokens`（jti 主键）、`providers` / `capability_routes` / `provider_key_history` / `models`、`mcp_servers`、`job_runs`、`audit`、`admin_settings`。
- shared：见 [共享库与 ACL](/architecture/shared-kb)。

## 保留与清理

- **payload 保留期**：lineage 原文超期裁剪，图与账本行保留——溯源链不断，磁盘有界。
- **会话保留**：`retention_overrides` 允许单场豁免；清理先预览后确认，确认数必须等于预览数（计划变了就 409 要求重预览）。
- **备份**：按 Profile 打包 app.db / lineage.db 与目录文件；恢复时 token secret 解不开即重铸（见 [鉴权与安全](/architecture/auth-security)）。