# 运维与数据布局

## 优雅停机

`SIGTERM` / `SIGINT` 触发 **drain**，而不是立即退出：

1. 停止接受新连接（最多 1 s）；
2. 等待在跑的 agent run 结束——它们正在写报告，掐断会留下半截状态；
3. 等待请求处理器把响应写完（客户端拿到结果，而不是连接被重置）；
4. 仍有未完成的才 `abort` 并记日志；
5. 关闭数据库、删除 `host.json`。

总预算由 `IFG_SHUTDOWN_GRACE_MS` 控制（默认 8000）。用 `systemd` / `launchd` 时把 `TimeoutStopSec` 设得比它大一点。

## 数据布局

```text
~/.interviewforge/
├── system.db            # 全局：profiles / providers / capability_routes / mcp_servers / models / job_runs / audit …
├── shared.db            # 共享知识库：collections / documents / chunks / versions / ACL / audit
├── keys/
│   ├── master.key       # 0600，AES-256-GCM 主密钥（供应商 Key 加密）
│   └── report-signing.key # 0600，HMAC 报告签名
├── profiles/<id>/
│   ├── app.db           # 业务库：sessions / events / runs / checkpoints / kb_* / resumes / memory_* …
│   └── lineage.db       # 溯源库：calls / claims / nodes / edges / payloads
├── models/<modelId>/    # 模型文件（可恢复下载）
├── exports/             # 后台导出 CSV
├── inbox/               # 每 Profile 收件箱（可配置到别处）
├── shared-inbox/        # 共享收件箱
└── host.json            # 端口/令牌握手，0600
```

- **隔离**：每 Profile 独立目录与 DB；接口按 Profile Token 绑定，工具与 CLI 都无法跨 Profile 读取。
- **加密**：供应商 Key 为 `v1.<iv>.<tag>.<ciphertext>`（AES-256-GCM），接口只回 `hasKey`。
- **完整性**：报告版本存 SHA-256 与 HMAC，`ifg verify` 或 `GET /versions/:v/verify` 校验。
- **保留**：默认负载/调试 90 天、录音 30 天、导出 30 天、快照可永久；每日作业清理。

查看占用：`GET /system/storage`（UI：设置 → 数据与备份，或仪表盘「磁盘占用」）。

## 接真实供应商

1. `#/providers` → 供应商卡片 → 更新 → 粘贴 Key → 保存（加密入库）；
2. 点「测试」：返回 `ok · xxx ms · 样本` 表示 Key 与网络可用；
3. 在「能力路由」把 `chat.fast` / `chat.strong` 指向该供应商；
4. 回 `#/dashboard` 新建一场验证：报告应出现真实分数，`#/lineage` 应出现真实调用。

> **配了 Key 但路由仍指向 mock** 时界面会明确提示，点「切到真实供应商」一次改完三档。只加 Key 不改路由，出题仍是 mock 质量。

供应商权限：`private`（管理员 Key）对成员不可见、不可用；`shared` 全 Profile 可用。429/5xx 走 `fetchWithRetry` 指数退避并尊重 `Retry-After`（`IFG_PROVIDER_RETRIES` 默认 3）。

## 预算（两层同时生效）

| 层级 | 字段 | 行为 |
| --- | --- | --- |
| 单场 | `sessionBudgetUsd` | 内核 `policy.assertBudget` 按场次 `costUsd` 硬停 |
| Profile | `budget.usd`（缺省用系统 `costBudgetUsd`） | 累计花费 ≥ 上限后，开始/作答/提示/重评/教练/结束一律 `402 budget_exceeded` |

`GET /usage` 返回 `budget{limit,spent,remaining,usedPct,exceeded,source}`；新建面试遇到 402 直接跳设置页。另有 `IFG_MAX_CONCURRENT_SESSIONS` 限制跨会话并发。

## 安全与身份

- **PIN 防爆破**：同一 Profile 连续错 5 次后锁定，锁定时长指数增长（15 s → 5 min 上限），期间即使 PIN 正确也返回 `429 pin_locked`；正确解锁清零计数，失败次数写入审计。
- **请求 ID**：每个响应带 `x-request-id`（客户端可用同名请求头传入），错误体里也有 `requestId`，拿去 grep 日志即可定位整次请求。
- **逐请求日志**：默认关闭，`IFG_LOG_REQUESTS=1` 启动后每条请求一行 `[req] <id> <method> <path> <status> <ms>`；4xx 一行、5xx 才打堆栈。

## 备份 / 恢复

`ifg export` 打包当前 Profile，`ifg import` 校验后整目录原子替换。备份包**有意不含** `keys/master.key`、供应商 Key、`shared.db` / `system.db`——避免「备份即泄露凭据」。换机器后 Host 自动生成新令牌签名密钥、旧设备令牌失效（数据不受影响，重新用 PIN 解锁）。详见 [CLI 参考](/reference/cli)。

## 性能基线

`pnpm perf`（`scripts/perf-report.mjs`）为每条路由开干净浏览器上下文，读 `navigation` 与 `first-contentful-paint`，统计实际传输字节。关注**趋势**而非单次绝对值（同一路由两次测量可能差 200 ms）。

服务端 gzip 让接口 JSON 压缩约 9.5×（`/lineage/graph` 单次 2.1 MB → 224 KB）；图谱接口默认最多 800 节点（`?limit=` 可调，上限 5000），返回 `total` 与 `truncated`，页面据此提示而非静默截断。

## 常见问题排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 题目千篇一律 | 没配 Key 或路由仍指向 mock | 配 Key + 切路由 |
| 第一题要等很久 | 规划器一次调用 ~30 s | 指定考点会跳过规划器；否则受 `IFG_PLAN_DEADLINE_MS`（默认 12 s）约束，超时用确定性计划 |
| 简历导入后 skills/projects 为空 | PDF 无 Markdown 标题 | 导入时用模型结构化（合并而非覆盖）；失败看日志 `[resume] structuring failed` |
| 检索总命中同样几条 | 默认哈希向量 + 词面兜底 | 装向量模型后重建索引；先看 [检索管线](/architecture/retrieval) 的实测再决定 |
| 报告结论没有引用 | 模型未给 sources 或未启用引用校验 | 开场勾选「蕴含校验」，或报告页点「校验引用」 |
| 某些图/表为空 | API 无数据时显示空状态 | 先产生真实会话/文档（不填演示数据） |
| 测试跑完进程不退出 | 后台出题/会话仍在生成 | 确认 `Runtime.close()` 已调用（`engine.dispose()` + 定时器 `unref()`）；必要时 `ps` 查看后台 run 状态 |
| 文件大小正常但读出来是空 | 磁盘坏块（inode 大小还在） | `pnpm fs:health`；按提示 `git cat-file -p HEAD:<path> > <path>` 恢复 |