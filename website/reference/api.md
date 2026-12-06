# API 参考

HTTP API 共 **214 条路由**（含 SPA 回退 `GET *`），全部挂在 `/api/v1` 下，服务绑定 `127.0.0.1:8787`。

## 通用约定

- **鉴权**：`Authorization: Bearer <Profile token>`；Host/Origin 护栏见 [鉴权与安全](/architecture/auth-security)。admin-only 路由对 member 返回 403。
- **错误形状**：`{ code, message, retryable }` + 对应 HTTP 状态；`retryable` 告诉 UI 能否直接重试。
- **幂等**：昂贵 POST（作答、评分、重评等）支持 `Idempotency-Key` 头，重放返回首次结果。
- **SSE**：`GET /sessions/:id/events` 与 `GET /runs/:id/events` 为事件流；断线重连按事件序号续传。
- **Profile 绑定**：`x-ifg-profile` 头只能与 token 绑定一致，否则 403。

## 会话与报告（33）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/assistant/chat` | Director 对话入口（流式） |
| GET | `/overview` | 首页概览 |
| GET | `/sessions` · `/sessions/search` | 列表 / 搜索 |
| POST | `/sessions` | 创建会话 |
| GET | `/sessions/:id` · `/sessions/:id/options` | 状态 / 可选项 |
| GET | `/sessions/:id/events` | SSE 事件流 |
| POST | `/sessions/:id/answers` · `/hints` · `/code` | 作答 / 提示 / 代码提交 |
| POST | `/sessions/:id/pause` · `/resume` · `/end` | 暂停 / 恢复 / 结束 |
| POST | `/sessions/:id/retry` | 断流重试 |
| PATCH | `/sessions/:id/lock` | 锁定/解锁 |
| POST | `/sessions/:id/archive` · DELETE `/sessions/:id/purge` | 归档 / 清除 |
| GET/POST | `/sessions/cleanup` | 清理预览 / 确认（确认数须等于预览数） |
| GET | `/sessions/:id/report` · `/report.html` · `/report.pdf` | 报告三格式 |
| POST | `/sessions/:id/rescore` | 重评（新版本） |
| GET | `/sessions/:id/versions` · `/versions/:version` | 版本列表 / 单版本 |
| GET | `/sessions/:id/versions/:version/verify` | 哈希 + 签名校验 |
| POST | `/sessions/:id/versions/:version/activate` | 激活历史版本 |
| GET | `/sessions/:id/versions/compare` · `/compare/:otherId` | 版本间 / 场次间对比 |
| POST | `/sessions/:id/verify-citations` | 引用校验 |
| GET | `/sessions/:id/validation` · `/timeline` | 校验明细 / 时间线 |

## 知识库与考点（59）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/kb/collections` · `/kb/search` · `/kb/refs/:id` | 集合 / 检索 / 引用回指 |
| POST | `/kb/import` · `/kb/import-file` · `/kb/import-url` · `/kb/sync` | 导入三通道 / 目录同步 |
| GET | `/kb/documents/:id/chunks` · DELETE `/kb/documents/:id` | 片段 / 删文档 |
| POST | `/kb/reindex` · GET `/kb/reindex/status` | 后台重建 / 进度 |
| GET | `/kb/topics` · POST `/kb/topics/rebuild` | 考点图谱 / 重建 |
| GET | `/kb/topics/curate/preview` · POST `/kb/topics/curate` | 策展预览 / 执行 |
| GET | `/kb/topics/hierarchy/preview` · POST `/kb/topics/hierarchy` | 层级预览 / 应用 |
| GET | `/kb/topics/proposals` · POST `/kb/topics/proposals/:id/decision` | 提案 / 决策 |
| POST | `/kb/topics/merge` · `/kb/topics/merges/batch` | 单合并 / 批合并 |
| GET | `/kb/topics/merges` · `/merges/recent` · POST `/merges/:id/undo` · `/merges/:id/decision` | 合并记录 / 撤销 / 决策 |
| PATCH | `/kb/topics/:id` | 改考点 |
| GET/POST | `/kb/eval/sets` · POST `/kb/eval/golden` · `/kb/eval` | 评测集 / 黄金集生成 / 跑分 |
| GET/DELETE | `/kb/eval/sets/:id` · POST `/kb/eval/sets/:id/run` | 集详情 / 删除 / 跑分 |
| GET | `/kb/audit` · `/kb/audit/export` | 共享审计 / CSV |
| GET/POST | `/kb/shared/documents` · GET `/kb/shared/documents/:id/chunks` | 共享文档 / 片段 |
| POST | `/kb/shared/import-file` · `/kb/shared/sync` · DELETE `/kb/shared/documents/:id` | 共享导入 / 同步 / 删除 |
| GET | `/kb/shared/versions` · `/documents/:id/history` · `/versions/:id/diff` | 版本 / 历史 / diff |
| POST | `/kb/shared/versions/:id/restore` | 恢复版本 |
| POST | `/kb/shared/reindex` · GET `/kb/shared/reindex/status` | 共享重建 / 进度 |
| GET | `/kb/collections/:id/acl` · PUT/DELETE `/kb/collections/:id/acl/:profileId` | ACL 查 / 改 / 撤 |
| POST | `/kb/collections/:id/transfer` | 转移所有权 |
| GET/PUT | `/settings/asr-glossary` · `/settings/budget` · `/settings/inbox` | 术语表 / 预算 / inbox |
| GET | `/review/wrong-book` | 错题本（阈值默认 70） |
| POST | `/sessions/:id/questions/:qid/coach` | 逐题教练追问 |

## 运行与能力（34）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/runs` · GET `/runs/:id` · `/runs/:id/events` | 发起 run / 状态 / SSE |
| POST | `/runs/:id/cancel` · `/runs/:id/resume` | 取消 / 恢复 |
| POST | `/asr/transcribe` · `/asr/cer` | 转写 / 字错率评测 |
| GET | `/asr/bench` · `/asr/bench/last` · PUT `/asr/bench/last` | ASR 基准 |
| GET | `/sessions/:id/recordings` · `/recordings/:id/audio` | 录音列表 / 音频 |
| POST | `/ocr` · `/vision/analyze` | 识图 / 视觉 |
| GET/PUT | `/settings/tts` · `/settings/pricing` · POST `/tts` | TTS 设置 / 定价 / 合成 |
| GET | `/code/languages` · `/code/pool` · `/code/quota` | 沙箱语言 / 池 / 配额 |
| POST | `/code/run` · `/code/quota/reset` | 运行代码 / 重置配额 |
| GET | `/models` · `/models/catalog` | 已装模型 / 目录 |
| POST | `/models` · `/models/:id/download` · `/models/:id/activate` · `/models/:id/pause` · DELETE `/models/:id` | 模型生命周期 |
| POST | `/models/catalog/:id/install` | 目录安装 |
| GET | `/embed/info` · POST `/embed` | 嵌入引擎信息 / 同步嵌入 |

## 供应商与运维（22）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET/POST | `/providers` · PUT/DELETE `/providers/:id` | 供应商 CRUD |
| GET | `/providers/:id/key-history` · POST `/providers/:id/probe` | Key 轮换史 / 探活 |
| PUT | `/capability-routes/:key` | 改路由 |
| POST | `/eval/judge` | 评委校准 |
| GET | `/usage` · `/egress` | 用量 / 出网账本 |
| GET/PUT | `/settings/retention` · POST `/admin/retention/run` | 保留设置 / 执行 |
| GET | `/admin/jobs` · POST `/admin/jobs/:id/retry` · `/admin/jobs/inbox` · `/admin/jobs/run` | 后台 jobs |
| POST | `/admin/audit/export-job` · GET `/admin/exports` · `/admin/exports/:name` | 审计导出 job / 产物 |
| GET | `/admin/audit` · `/admin/audit/export` | 系统审计 / CSV |

## 简历与记忆（16）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET/POST | `/resumes` · POST `/resumes/import` | 简历列表 / 导入 |
| POST | `/resumes/:id/versions` · PATCH `/resumes/:id` · POST `/resumes/:id/activate` | 版本 / 编辑 / 激活 |
| GET | `/resumes/current` · `/resumes/compare` · `/resumes/:id` | 当前 / 对比 / 详情 |
| GET | `/memory` · `/memory/search` | 记忆块 / 检索 |
| PATCH/DELETE | `/memory/blocks/:id` | 核心块编辑 / 删除 |
| POST | `/memory/reflections` · `/memory/review/:id` | 反思 / 完成复习 |
| GET | `/heatmap` | 掌握度热力图 |

## 溯源（8）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/lineage/calls` · `/lineage/claims` · `/lineage/stats` | 调用账本 / 结论 / 统计 |
| GET | `/lineage/graph` · `/lineage/search` · `/lineage/nodes/:id` | 图 / 搜索 / 节点 |
| GET | `/lineage/export` · `/llm-calls/:id` | 导出 / 单次调用原文 |

## 系统、Profile 与 MCP（35，含 SPA 回退）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/health` · `/bootstrap` · `/system/storage` | 健康 / 启动状态 / 磁盘 |
| GET/PUT | `/admin/settings` · GET `/admin/runtime/info` · POST `/admin/runtime/probe` | 管理员设置 / 运行时 |
| GET/POST | `/profiles` · PATCH/DELETE `/profiles/:id` | Profile CRUD |
| POST | `/profiles/:id/unlock` · `/profiles/:id/reset-pin` · `/onboarding` | 解锁 / 重置 PIN / 引导 |
| GET | `/profiles/:id/export` · POST `/profiles/:id/restore` | 备份 / 恢复 |
| GET | `/auth/me` · `/auth/tokens` | 当前身份 / 设备列表 |
| POST | `/auth/tokens/:jti/revoke` · `/auth/rotate` · `/auth/revoke` | 撤单台 / 轮换 / 全撤 |
| GET/POST | `/mcp/servers` · PATCH/DELETE `/mcp/servers/:id` | MCP 服务器 CRUD |
| PUT | `/mcp/servers/:id/tools/:tool` · POST `/mcp/servers/:id/probe` · `/mcp/servers/:id/call` | 工具开关 / 探活 / 调用 |
| GET | `/approvals` · POST `/approvals/:id/approve` · `/approvals/:id/reject` | MCP 审批 |
| POST | `/jd/analyze` | JD 缺口分析 |
| GET | `/web/snapshots` · `/web/snapshots/:id` | 网页快照 |
| GET | `*` | SPA 回退（非 API） |