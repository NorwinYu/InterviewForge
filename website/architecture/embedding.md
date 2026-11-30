# 嵌入与向量索引

语义腿的质量取决于**模型、池化、执行桥与索引结构**四件事。本页记录它们的实现与不变量；融合与门控见 [检索管线](/architecture/retrieval)，重建调度见 [后台重建索引](/architecture/reindex)。

## 模型目录

| 模型 | 维度 | 体积 | 说明 |
| --- | --- | --- | --- |
| `bge-small-zh-v1.5` | 512 | ≈25 MB | 默认；Xenova 量化 ONNX |
| `bge-base-zh-v1.5` | 768 | ≈98 MB | 可选；产品路径无增益、重建更慢，默认不启用 |

运行时为 `onnxruntime-node`（`InferenceSession.create`），分词用模型自带 `tokenizer.json`（WordPiece）。模型文件候选：`model.onnx / model_quantized.onnx / model_int8.onnx / bge-m3.onnx`。

## 池化：由元数据决定

`resolvePooling` 读安装/启用时写入的 `ifg-embed.json`：**bge 系列 ⇒ CLS 池化**；其余模型对 attention-mask 内 token 做 mean-pool 再 L2 归一。路径启发式（`/bge/i`）仅作旧安装兜底。池化与训练一致是向量语义正确的前提——同语料下 CLS vs mean：标题集 88.3% vs 85.0%，改写集 33.3%/MRR 0.167 vs 22.2%/0.093。

## 三条执行桥

同一份 ONNX 图有三种调用方式，按「是否允许堵主线程」选择：

| 桥 | 机制 | 主线程 | 用途 |
| --- | --- | --- | --- |
| `SyncOnnxEmbedder` | worker + `SharedArrayBuffer`（4 MiB 数据 + 16 B 信号），`Atomics.wait` 250 ms 切片、120 s 超时 | **阻塞** | 同步检索 `embed()`、CLI/测试同步重建、考点层级 |
| `LocalOnnxEmbedder` | 主线程 `await session.run()`（图本身同步执行） | 短时阻塞 | 导入/小批量检索 |
| `AsyncOnnxEmbedder` | 同 worker，但 `postMessage` 应答 + 串行 promise 队列 | **不阻塞** | 后台重建 `reindexKbAsync` |

worker 协议（`local-embed-worker.mjs`）：收 `{type:'embed', texts}` → 写 L2 归一向量进共享缓冲 → 置 `flag[1]=dims, flag[2]=count, flag[0]=1` → `Atomics.notify` **并** `postMessage({dims,count})`；错误置 `flag[3]`。同步桥靠 Atomics、异步桥靠消息，互不干扰。

## 兜底链

`embed()` 依次：同步 ONNX → `IFG_EMBED_CMD` 子进程（20 s 超时）→ **FNV-1a 哈希 n-gram 向量（256 维）**，signed hashing-trick + L2 归一，身份 `{kind:'hashed', dims:256}`。哈希兜底保证无模型时仍可检索，但**不参与 RRF 融合**（它是词面/字符特征，语义改写上无额外信号）。

## 向量索引结构

- 向量以 **Float32 原始 BLOB** 存 `kb_chunks.embedding`；维度 = `blob.length / 4`。
- **暴力 cosine**（归一化向量点积），**无 ANN**——14k 片段下小模型 17–20 ms、base 24–29 ms，ANN 的复杂度不值得。
- 每 Profile 一个 `WeakMap` 缓存，按 `kb_meta.version` 校验失效；缓存是**连续扁平 `VectorMatrix`**，不为每片段建对象。
- `topVectors` 用**有界 top-K 缓冲 + 原地最小替换**，不全表排序；候选只在水化两腿并集时展开。

## 指纹与过期

索引指纹 = **引擎 + 宽度 + 池化**。同宽但换池化/引擎时旧向量与新查询不可比 → `indexIsStale` 为真 → 语义腿关闭并提示重建。重建按 **32 条/批**、按长度排序减少 padding，嵌入 `heading + ' ' + text`，最后**单事务原子换索引**（旧索引在 commit 前仍可搜）。

## 评测挂钩

`vectorOnly` 选项让评测 harness 单跑语义腿，与产品路径（带救援门控）分开度量，避免「门控掩盖模型差异」的误判。基准与模型选择依据见 [设计决策与基准](/research)。


## 结构总览

```mermaid
flowchart LR
  META["ifg-embed.json<br/>id · name · pooling"] --> SYNC & ASYNC & MAIN
  subgraph bridges["三条执行桥"]
    SYNC["SyncOnnxEmbedder<br/>Atomics 阻塞"]
    ASYNC["AsyncOnnxEmbedder<br/>worker + await"]
    MAIN["LocalOnnxEmbedder<br/>主线程 await"]
  end
  SYNC --> IDX["索引写入（CLI / 测试）"]
  ASYNC --> BG["后台重建<br/>主线程不阻塞"]
  MAIN --> Q["查询期编码"]
  IDX --> FP["指纹：引擎 + 宽度 + 池化"]
  BG --> FP
  Q --> GATE{"覆盖率 ≥ 0.7"}
  GATE -- 是 --> LEX["只走词面"]
  GATE -- 否 --> VEC["向量救援"]
  classDef m fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  classDef b fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  class META,FP m
  class SYNC,ASYNC,MAIN,IDX,BG,Q b
```

<p class="fig-cap">图 1 · 元数据 → 执行桥 → 索引与查询</p>
