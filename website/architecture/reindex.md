# 后台重建索引

重建索引对全部片段跑嵌入，是一个可能耗时数分钟的大批量任务。系统把它设计成**后台作业**：嵌入在独立 worker 线程进行，主线程事件循环始终自由，SSE、直播面试与其它请求照常响应。

## 设计：独立 worker + 异步桥

`AsyncOnnxEmbedder`（`server/capabilities/async-embed.ts`）把 ONNX 推理放到独立 worker：

- 独立 worker 跑 ONNX（`local-embed-worker.mjs`），模型只加载一次；
- 主线程 `postMessage` 后 **await 完成消息**，不阻塞事件循环；
- 请求队列串行化（`this.queue.then(...)`），独占共享缓冲（`SharedArrayBuffer`）；
- worker 成功时回传 `{ dims, count }`，主线程从缓冲 slice 出向量；失败则 reject。

系统有三个嵌入桥，按场景分工：

| 桥 | 文件 | 机制 | 用途 |
| --- | --- | --- | --- |
| `SyncOnnxEmbedder` | `sync-embed.ts` | 同步桥（Worker + 共享缓冲） | 同步检索路径（单次 ~17 ms） |
| `LocalOnnxEmbedder` | `local-embed.ts` | 主线程 ORT | 导入 / 搜索的少量嵌入 |
| **`AsyncOnnxEmbedder`** | `async-embed.ts` | 独立 worker + await 消息 | **重建索引**（大批量，非阻塞） |

> ONNX 推理是 CPU 密集的原生调用。把它放进独立 worker 线程、主线程只 await 完成消息，是保证大批量嵌入不冻结事件循环的关键——`await` 一个主线程上的原生推理本身并不会让出事件循环。

## 性能

在 4000 片段的隔离副本上，以 25 ms 间隔探测事件循环响应：

| 指标 | 数值 |
| --- | --- |
| 事件循环最长停顿 | **43 ms** |
| 探测 tick 数 | 2241（接近理想间隔） |
| 重建期间服务 | 照常响应（SSE / 直播面试不中断） |

最长停顿接近探测间隔，意味着重建期间界面与服务保持流畅。

> 基准在 live 数据的**隔离临时副本**上运行（取片段子集，模型复制到临时目录），不触碰日常使用的数据目录。

## 作业 + 轮询范式

UI 采用与模型下载一致的「立即返回作业 + 轮询进度」范式：

```mermaid
sequenceDiagram
  participant UI as Knowledge 页
  participant H as Host 主线程
  participant W as 嵌入 Worker
  UI->>H: POST /kb/reindex
  H->>H: reindexScope 403 校验 · running-join
  H-->>UI: { ok, job } 立即返回
  loop 每批片段
    H->>W: postMessage（共享缓冲）
    W-->>H: await 完成 { dims, count }
  end
  UI->>H: GET /kb/reindex/status（每秒）
  H-->>UI: { status, done, total }
  H->>H: 短事务原子换索引（DELETE/UPDATE/INSERT fts）
  UI->>H: GET status
  H-->>UI: done · { chunks, collections }
```

- **作业注册表**：私有库按 Profile 一个 Map，共享库单字段；重复 POST 加入正在跑的作业，而不是再起一个。
- **末尾短事务原子换索引**：嵌入阶段旧索引始终可检索；全部向量算完后，一次短事务 `DELETE kb_fts` + 逐片段 `UPDATE embedding` + `INSERT fts`，原子切换。
- **状态一致**：UI / CLI 轮询拿到 `job = null`（如服务重启）时明确报错，而不是误报成功。
- **共享库权限先行**：`startReindex` 先做 `reindexScope` 的 403 校验，再判断 running-join。

同步 `reindexKb` 保留给 CLI 与测试。CLI attached 模式每秒轮询 GET status，失败抛错，成功打印 `{ chunks, collections }`。

## 前端交互

Knowledge 页发起重建后，按钮进入 loading 并显示 `重建中 {done}/{total}`，每秒轮询；完成后 toast `N 个片段 · FTS5 + 本地向量`。共享库按集合 ID 显示各自进度。整个过程用户可继续操作其它界面——这正是「不堵事件循环」在 UI 上的体现。

检索本身的设计见 [检索管线](/architecture/retrieval)，设计依据与基准见 [设计决策与基准](/research)。