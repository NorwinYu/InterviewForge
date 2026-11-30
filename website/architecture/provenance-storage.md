# 溯源与存储

数据层只有 **SQLite + 本地文件**，没有多进程/多机部署路径。这一页讲存储布局、鉴权与加密、以及让「每条结论可回到原文」的溯源账本。

## 存储布局

```text
~/.interviewforge/
  system.db                 profiles · profile_tokens · audit · providers · capability_routes · models · mcp_servers …
  shared.db                 shared_collections/documents/chunks/versions/acl/audit
  keys/master.key           AES-256-GCM 主密钥（加密供应商 Key）
  profiles/<id>/
    app.db                  sessions · events · runs · checkpoints · interrupts · tool_calls · kb_* · resumes · memory_* …
    lineage.db              calls · claims · nodes · edges · payloads
```

- **每 Profile 独立目录与 DB**：`app.db` 装会话与私有知识库，`lineage.db` 装溯源账本。
- **WAL 模式**：better-sqlite3 开 WAL，读写并发不互相阻塞；FTS5 提供全文索引。
- **全机共享但加密**：供应商 Key 存在 `system.db`，用 `keys/master.key` 做 AES-256-GCM 加密；接口只返回 `hasKey`，绝不回传明文。

## 鉴权

| 机制 | 说明 |
| --- | --- |
| **PIN** | scrypt 哈希 + 盐；Profile 创建响应**不含** `pin_hash` / `pin_salt` |
| **Profile Token** | HMAC 签名，含 `ver` / `jti`，可轮换、可撤销；前端以 Bearer 携带 |
| **锁定 / 解锁** | `/profiles/:id/{unlock,lock,pin,reset-pin}`；成员不能改写能力路由或探针 |

## 数据隔离（已实测）

```mermaid
flowchart TB
  subgraph Sys["全机共享"]
    SYS[("system.db<br/>profiles · tokens · providers")]
    SH[("shared.db<br/>共享库 · ACL")]
    MK["keys/master.key<br/>AES-256-GCM"]
  end
  subgraph PA["Profile A"]
    A1[("app.db<br/>会话 · 私有 KB")]
    A2[("lineage.db<br/>溯源账本")]
  end
  subgraph PB["Profile B"]
    B1[("app.db")]
    B2[("lineage.db")]
  end
  MK -.->|加密 Key| SYS
  SH -->|ACL use/edit/admin| PA
  SH -->|ACL use/edit/admin| PB
  PA x--x PB
  Sys ~~~ PA
  Sys ~~~ PB
```

| 检查 | 结果 |
| --- | --- |
| 新 Profile 导入私有文档 | 自己可见 |
| 另一个 Profile 读取该文档列表 | **不可见** |
| 另一个 Profile 用会话 ID 读取 | **404** |
| 文件系统 | 每个 Profile 独立 `profiles/<id>/{app,lineage}.db` |
| 删除 Profile | 目录与 DB 一并删除，已核对 |
| 供应商 Key | 全机共享但加密存储；接口只返回 `hasKey` |

共享库是隔离的例外，但受 ACL 约束：`use / edit / admin` 三级权限，撤销即生效，所有权可转交，操作进审计 CSV。

## 溯源账本

溯源不是事后补的日志，而是 **outbox → 投影** 的账本：

1. **outbox**：每次模型调用、工具调用、结论产生，先写一条不可变记录（`calls` / `claims` / `payloads`）。
2. **投影**：异步投影成图（`nodes` / `edges`），供 `/lineage/*` 查询与谱系图渲染。
3. **关系语义**：
   - `SAW` —— 某次运行**看到**了哪些上下文/片段；
   - `PRODUCED` —— 某次调用**产出**了哪条结论；
   - `CITES` —— 结论**引用**了哪个原文片段。

由此每条结论都能沿 `PRODUCED → SAW / CITES` 回到原文。`/citations/verify` 校验引用是否真实存在、是否对得上。

```mermaid
flowchart TB
  C["模型 / 工具调用<br/>结论产生"] --> OB["outbox<br/>calls · claims · payloads<br/>不可变"]
  OB --> PJ["异步投影"]
  PJ --> G["谱系图<br/>nodes · edges"]
  G --> SAW["SAW<br/>看到的上下文"]
  G --> PROD["PRODUCED<br/>产出的结论"]
  G --> CITE["CITES<br/>引用的原文"]
  CITE --> V["/citations/verify<br/>引用校验"]
```

## 报告完整性

报告版本（`report_versions`）带 **哈希 + HMAC + meta**：

- 组装只有 `report-builder.ts` 一个点，首评与重评共用；
- 签名前先装满派生字段，再算哈希与 HMAC——任何事后篡改都会破坏签名；
- `ifg verify` / `verify-file` 可离线校验导出报告的完整性。

## 导出 / 导入与清理

- **`ifg export`** 导出脱敏 JSON / 打包；**`ifg import <file.tar.gz>`** 从包恢复（`--force` 覆盖同名），与 export 往返一致。attached 模式下会提示重启 Host 才加载。
- **`ifg lineage gc`** 清理孤儿溯源记录。
- **保留策略**：`/settings/retention` + 每日作业（`job_runs`），失败可重试；`retention_overrides` 允许对特定对象豁免。

## 出网与审计

**本地优先不等于纯本地**：存储在本机，但配了真实供应商 Key 后，LLM 推理（简历、知识库片段、题目、作答）、语音、OCR、识图、联网都会把相应内容发给供应商。完整边界见 [项目介绍 · 本地与出网的边界](/guide/introduction#本地与出网的边界)。

外发记录（`egress`）与成本（`usage`）让「发了什么给谁、花了多少」可审计：每次出网写一条 `egress`（目标主机、数据类别、计费），`/egress` 与 `/usage` 可查。这是对「调用真实供应商」这一事实的透明化——数据落盘在本机，但推理内容发给你配置的那家供应商。