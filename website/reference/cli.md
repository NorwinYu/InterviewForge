# CLI 参考

`ifg` 是与 Host 同一套代码的命令行入口（`tsx server/cli.ts`，或 `pnpm ifg …`）。它有两种工作模式：

- **attached**：连接正在运行的 Host（读 `host.json` 握手），复用其打开的 DB；
- **`--standalone`**：自己打开 DB，不依赖 Host 进程。

两种模式都已验证。attached 模式下做恢复类操作会提示「重启 Host 才加载」。

## 命令一览

| 命令 | 作用 |
| --- | --- |
| `ifg doctor [--strict]` | 环境自检：依赖、数据目录、原生模块、代码运行时（独立 `code` 行） |
| `ifg sessions` | 列出会话 |
| `ifg profile ls` | 列出 Profile |
| `ifg kb ls` | 列出知识库集合 |
| `ifg kb search "查询" [--explain]` | 检索，`--explain` 展示两腿分工 |
| `ifg kb add <path\|dir\|url> -c <collection>` | 导入文档（目前 md/txt，不涉及 OCR） |
| `ifg kb sync` | 收件箱同步 |
| `ifg kb reindex` | 重建索引（attached 模式轮询后台作业进度） |
| `ifg kb eval golden.jsonl` | 跑检索评测 |
| `ifg eval sets` / `eval run` / `eval rm` | 评测集管理 |
| `ifg asr bench <音频目录>` | ASR 基准：真实 CER / 术语 / 延迟（需 DeepSeek Key，同名 `.txt` 作参考） |
| `ifg judge calibrate labels.jsonl` | 评委校准 |
| `ifg verify <sessionId>` / `verify-file` | 校验报告哈希 + HMAC |
| `ifg export <sessionId>` | 导出会话 / 打包 Profile |
| `ifg import <file.tar.gz> [--force]` | 从导出包恢复（`--force` 覆盖同名，保留身份与 PIN） |
| `ifg lineage gc [--days 30]` | 清理孤儿溯源记录 |

## 重建索引的 CLI 行为

attached 模式下 `ifg kb reindex` 不再同步阻塞：它 POST 启动后台作业，然后每秒轮询 `GET /kb/reindex/status`：

- 拿到 `job = null` → 抛 `reindex job lost (server restarted?)`；
- `status = failed` → 抛错；
- `status = success` → 打印 `{ chunks, collections }`。

详见 [后台重建索引](/architecture/reindex)。

## 备份 / 恢复闭环

```bash
ifg export <sessionId>          # 打包 app.db / lineage.db / inbox/ / 身份与 PIN 校验值
ifg import backup.tar.gz        # 校验 Schema 版本与完整性 → 整目录原子替换
ifg import backup.tar.gz --force  # 覆盖同名数据，但保留既有身份与 PIN
```

- 导入前校验备份包 Schema 版本与完整性（高于当前程序或损坏直接拒绝），然后**整目录原子替换**——中途失败不会留下半新半旧的 Profile。
- Host 运行时禁止 CLI `--force`，改用界面恢复。
- 备份包**有意不含**：`keys/master.key`、供应商 API Key、`shared.db` / `system.db`——避免「备份即泄露凭据」。换机器后重新填 Key、用 PIN 解锁即可。

详见 [运维与数据布局](/reference/operations)。

## 典型排查

```bash
ifg doctor --strict             # 先看环境
ifg kb search "AOF 重写" --explain   # 看检索两腿怎么分工
ifg verify <sessionId>          # 报告完整性
ifg lineage gc --days 30        # 清理溯源
```