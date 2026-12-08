# 运维手册

### 检索重排（可选）

`IFG_KB_RERANK=1` 时，`kb.search` 先从更宽的候选池取结果，再交给便宜模型重排后截回 topK。
每次约 1.2s、约 $0.0002，计入 usage 可见。

**在生产路径上实测没有提升**（改写类 recall@5 33% → 33%）：9 条里有 6 条的目标片段
根本不在候选池里，重排只能在池内换序。离线实验里看到的 44% 来自「池内恰好有目标」的那一条，
换成真实工具路径后没有复现——所以默认关闭，它解决的是排序，不是召回。

`IFG_KB_RERANK_POOL` 控制候选池大小（默认 12）。

同一次实验里**没有**采用的三个做法，都有数字支撑：

| 做法 | 结果 |
|---|---|
| bge 官方查询指令前缀 | 改写类向量召回 22% → **11%**（负收益，默认关闭） |
| 标题并入片段嵌入 | 中性（数字不变），保留因为它对长标题语料更有信息量 |
| HyDE（先生成假设文档再检索） | recall 22% 持平，MRR 0.139 → 0.148（不值得每次调用） |

## 检索评测

融合参数、分块、嵌入模型任一变更都要重跑评测，否则指标会停在旧数字上：

```bash
node --import tsx scripts/kb-eval.mjs          # 跑全部评测集并写回 kb_eval_runs
node --import tsx scripts/kb-sweep.mjs         # 融合参数网格搜索（wFts / k / bonus）
```

`pnpm metrics` 读的就是 `kb_eval_runs` 里最近一次的结果。

## 度量

`pnpm metrics` 把运行情况变成可复算的数字：LLM 调用（TTFT、tokens/s、成本/千 token、缓存命中、修复率）、
检索（recall@k、MRR、分块规模、延迟、空结果率）、Agent 任务（完成率、追问率、早停率、计划兑现率）、
记忆（写入密度、召回命中率）、可靠性与成本。指标定义与目标在 [METRICS](METRICS.md)，
`pnpm metrics:check` 会校验文档与脚本一致（已接入 `pnpm verify`）。

数据来自 profile 库，只读；报告默认打印，`--json` 给看板，`--out` 存文件。

## 停机

`SIGTERM` / `SIGINT` 会触发 drain，而不是立即退出：

1. 停止接受新连接（最多 1s，更长时间留给后面）；
2. 等待在跑的 agent run 结束——它们正在写报告，掐断会留下半截状态；
3. 等待请求处理器把响应写完（客户端能拿到结果，而不是连接被重置）；
4. 仍有未完成的才 `abort`，并记日志；
5. 关闭数据库、删除 `host.json`。

总预算由 `IFG_SHUTDOWN_GRACE_MS` 控制（默认 `8000`）。生产部署若用 `systemd`/`launchd`，
把 `TimeoutStopSec` 设得比它大一点。

## 4. 日常操作

### 4.1 接真实模型（DeepSeek 为例）

1. 打开 `#/providers` → DeepSeek 卡片 → **更新** → 粘贴 `sk-...` → 保存（加密入库）。
2. 点 **测试**：返回 `ok · xxx ms · 样本` 表示 Key 与网络可用。
3. 在「能力路由」把 `chat.fast` / `chat.strong` 指向 `deepseek`（模型 `deepseek-chat` / `deepseek-reasoner`）。
4. 回 `#/dashboard` 新建一场验证：报告应出现真实分数，`#/lineage` 应出现真实调用。

### 4.2 检索：两条腿怎么分工（以黄金集实测为准）

测量是产品内建能力，不是一个需要跑脚本的东西：

- 知识库页 →「重建基准集」：从当前语料自动抽 60 条唯一标题查询，跑分并入库（< 1 s，纯本地）；
- 知识库页 →「检索评测」：把当前检索的命中保存成标注集；语义腿需要你自己写改写问句；
- 「最近检索评测」列出每次结果，可一键重跑。

基准集两种查询各测一面：标题自检索（词面可解，测排序质量）与人工改写问句（词面无重合，测语义腿）。
完整的方法论、实测数值与结论见 [`docs/RESEARCH.md`](./RESEARCH.md)。

当前设计（2026-11-29 实测，bge-small-zh-v1.5 · 512 维已启用）：

| 设计 | 标题自检索 | 人工改写问句 |
| --- | --- | --- |
| 旧行为（单列 FTS + 平权 RRF） | 21% | — |
| 标题加权 bm25（heading 10× / body 1×） | **81%** | 纯词面 11% |
| 平权混合（0.6/0.4，向量腿常开） | 32% | 22% |
| **当前：词面可信走纯词面，弱才上向量**（覆盖率 ≥ 0.7 判可信） | **81%** | **22%** |

三条结论，全部来自上面的表：

1. **标题加权是最大的单项收益**（21.3% → 81.4%）。`kb_fts` 拆出 `heading`/`text` 两列，
   `bm25` 标题权重 10×——「找标题叫 X 的小节」不再被正文里高频复述某个词的片段压过。
2. **平权 RRF 是错误耦合**：向量腿的噪声会把 81.4% 拖到 32.2%。哈希嵌入更是纯噪声
   （改写集上一分未挣），所以嵌入为哈希时向量腿整个关闭。
3. **向量腿是救援信号，不是第二票**：词面覆盖率 < 0.7 时才允许参与，真模型（onnx/command）
   在改写集上把 11.1% 救到 22.2%。bge-small 的上限也在这里——24 MB 的小模型只能救回
   强改写（如「长视频关键帧 → 3D VAE 时间压缩」），更大的收益需要更大的模型。

安装真向量（可选但推荐）：

```bash
# 模型页（设置 → 本地模型）点 bge-small-zh-v1.5 的下载 → 启用；或
curl -X POST localhost:8787/api/v1/models/bge-small-zh/download -H "authorization: Bearer $T"
curl -X POST localhost:8787/api/v1/models/<id>/activate -H "authorization: Bearer $T"
curl -X POST localhost:8787/api/v1/kb/reindex -H "authorization: Bearer $T"   # 14k 片段约 3.5 分钟
# 然后在知识库页点「重建基准集」即可用新模型重测
```

### 4.2a 考点分层（学科组）

考点默认是**平铺**的（按主题分组）。「分层整理」把它们组织成 领域 → 学科组 → 考点：

1. **聚类是确定性的、纯本地**：用当前向量模型嵌入每个考点名，在主题内做贪心凝聚
   （余弦阈值 0.55，组至少 3 个成员）。同一份数据每次跑出的分组完全一致，可复现。
2. **模型只负责起名**：每批最多 60 个组、只发成员**考点名**（不发正文），
   `reasoningEffort: off`；六十来个组约 7 秒。
3. **先提案后应用**：结果存进 `kb_topic_proposals`（kind = `hierarchy`），
   在知识库页确认后才写入 `kb_topics.parent_id`；重复接受同名组不会堆出重复父级。
4. **嵌入为哈希兜底时直接拒绝**：按拼写聚类没有意义，UI 会提示先启用向量模型。

父级组本身也是 `kb_topics` 行（`kind='group'`），所以改名 / 忽略 / 合并的操作对它们同样生效；
它们不进选题列表，只在选题页作为可展开的分组标题出现。

### 4.3 语音输入（只有 DeepSeek ASR）

语音识别与对话**共用同一个 DeepSeek Key**，在「服务与密钥」配置一次即可。

- 端点：`POST https://api.deepseek.com/v1/tools/asr`，multipart `file`
- 格式：16 位 PCM WAV 或 Ogg Opus；≤ 8 MiB、≤ 120 秒；语种自动识别
- 路由：`asr → deepseek / deepseek-asr`（配好 Key 后自动成为默认）
- 浏览器录制优先 `audio/ogg;codecs=opus`；只有 webm 时会收到明确的 400（“expected 16-bit PCM WAV or Ogg Opus”），不会静默失败
- 未配置 Key 时：`400 asr_not_configured`，提示去「服务与密钥」填写
- 想只录音不转写：语音设置里选「关闭语音识别」

本机实测（TTS 生成的中文样本，参考文本 31 字）：原始 CER **21.88%**，经内置术语纠错（`Register→Redis`、拆开的 `a o f→AOF`）后 **3.13%**。复现：`ifg asr bench <音频目录>`（同名 `.txt` 作参考）。

> 已移除本地 whisper 集成（命令适配、模型清单、`asrCommand`、`asr bench` 的本地分支）。若之后要恢复离线识别，只要在 `server/capabilities/asr.ts` 再加一个实现，并在 `POST /asr/transcribe` 里按路由选择即可。

### 4.3a-2 开场选择模型与思考强度

新建面试「步骤 3 · 模型与能力」现在**直接读全局能力路由与供应商**，不再是硬编码：

- **对话 · 快档 / 强档**：下拉列出所有非 mock 供应商的可用模型（含是否已配 Key）。选中的值形如 `{provider}:{model}`，提交时拆回服务名，走既有能力路由解析。
- **思考强度**：`自动（按档位）` / `高` / `低` / `最大` / `关闭`，对应 DeepSeek `reasoning_effort` 或 `thinking:{type:disabled}`；Anthropic 映射为 `reasoning.effort=none|low|high|max`。
  - 默认「自动」沿用档位规则（strong=high、fast=low、cheap=off）
  - 本场服务的 `chatStrong` 仍是最终出题/评分/教练的模型；「思考强度」只影响思考量，不换模型

提交后写入 `services.reasoningEffort`，随 `ChatRequest.meta` 传到适配器。

### 4.3a 思考模式（Thinking）

DeepSeek 思考模式默认开启、effort 默认 high；带工具时 API **强制要求回传上一轮的 `reasoning_content`，否则返回 400**。已按此实现：

- `ChatMessage` 增加 `reasoning` 字段；agent 循环把每轮 `gatewayResult.reasoning` 存进 `toolMessages`
- OpenAI 适配器在 assistant 消息上原样回传 `reasoning_content`；Anthropic 用 `thinking` + `signature` 块
- **effort 按 Agent 档位映射**：`strong` → high、`fast` → low、`cheap` → `thinking:{type:disabled}`（省钱省延迟；planner/QS/judge/coach 是 strong，面试官/分析是 fast，记忆整理是 cheap）
- 思维链已随调用记入 `lineage.calls.thinking`，可在溯源调试台查看模型当时的思考

真实验证（`chat.strong → deepseek-reasoner`，7 次调用）：**7 次全部返回 reasoning，全程无 400**；长度从 23 到 1148 tokens 不等（出题/评分最长）。

> 提示：把 strong 指向 reasoner 会更慢更贵，但分数/出题质量更稳；默认仍用 deepseek-chat。

### 4.3b 联网（Search / Fetch）

联网与对话、语音**共用同一个 DeepSeek Key**，后端是 DeepSeek 官方接口：

- `POST https://api.deepseek.com/v1/tools/search`（query / count / need_content，返回 title·url·snippet·summary·authority）
- `POST https://api.deepseek.com/v1/tools/fetch`（url → Markdown 正文），抓取后存为本地 `W…` 快照

**是否联网由谁决定**：新建面试 → 出题依据选「知识库 + 联网」，再选联网时机：

| 时机 | 行为 |
| --- | --- |
| 关闭 | 拒绝所有 web 工具调用（事件 `decision: deny_web`） |
| 由 Agent 决定（默认） | 把 `web.search` / `web.fetch` 交给模型，由它判断是否需要查（DSH 风格） |
| 仅备题 | 只有 Planner / Question Smith 可用 |
| 实时 | Planner / QS / Interviewer / Coach 都可用 |

判定在 Kernel 里强制：`basis` 不含 `kb_web` 或 `webTiming=off` 时一律拒绝，并把错误作为工具结果返回，不中断面试。

本机实测（真实 Key）：搜索 `DeepSeek V4 模型` → 421ms、3 条结果；抓取 `example.com` → 83ms、916 字。
管理后台「运行时信息 → 联网（DeepSeek）」有「测试搜索 / 测试抓取」两个探针。

> 计费：Search / Fetch 按成功请求计费（约 ¥5/千次），失败与无结果不计费；每次调用会写 `egress` 记录。

### 4.3c 面试官语音（TTS）

面试官每条消息旁有「朗读」按钮，**只有点它**才会调用 DeepSeek TTS：

- 端点：`POST https://api.deepseek.com/v1/tools/tts`（JSON：`text`、`voice_id: stella|tide`、`format: wav`），与对话共用 Key
- 单次上限 10,000 计费字符 / 64 KiB；汉字按 2 字符计费；约 ¥1.5/万字符（限时价）
- 首次点击（**每场面试一次**）会弹费用确认：显示计费字符与估算费用，可勾选「以后不再提示」
- 设置 → 语音与录音 → 「语音合成前提示计费」可随时重新打开/关闭
- 没有 Key 时自动回退到 macOS `say`，不产生费用
- 合成结果不落盘，只播放；每次调用写 `egress`（`api.deepseek.com/tts`）

本机实测：222,764 字节 WAV / 1.4 秒（24 kHz 单声道 PCM）。

### 4.3d 文档 / 图片 OCR（默认关闭，可选）

导入简历 / 知识库时，**默认不调用任何云端 API**——图片/扫描件走本地方案（`IFG_OCR_CMD`），没有本地命令则明确报「未配置」。

如需调用 DeepSeek OCR，在导入时**手动勾选**：

- 知识库：添加来源 → 「调用 DeepSeek OCR（云端）」开关
- 简历：导入弹窗选到图片文件后出现同款开关
- 后端：表单字段 `useCloudOcr=true`；CLI `ifg kb add` 目前只导入 md/txt，不涉及 OCR

勾选后走 `POST /v1/tools/ocr`，外发文件并按页计费；未勾选则**绝不外发**。


简历与知识库导入里的图片/扫描件现在**优先走 DeepSeek OCR**（与对话共用 Key），不再要求本地 `IFG_OCR_CMD`：

- 端点 `POST https://api.deepseek.com/v1/tools/ocr`（multipart `file` + `purpose`）
- 支持 PDF / Word / PPT / PNG / JPEG / WebP / GIF / BMP / TIFF，≤100 MiB、≤1000 页
- `text_recognition`（默认）：纯文本文件直接提取，其余逐页识别；`rich_layout_recognition`：全部逐页
- 按「识别成功的页数」计费（¥1.5/千页）；本地无 Key 时回退 `IFG_OCR_CMD`
- 扫描版 PDF（`pdftotext` 结果近乎为空）也会自动转入 OCR

本机实测：一张英文截图 → 正确读出 `Redis AOF rewrite uses fork / with copy-on-write semantics`（简历导入 `format: ocr:png`）。

### 4.3e 上下文缓存（KV Cache）与工具调用

DeepSeek 的**上下文硬盘缓存**默认开启、无需显式开关，命中条件只看「请求前缀是否字节一致」。为了尽量命中，做了三件事：

1. **稳定前缀**：把 `内核规则 + 角色 + Skill/量表 + 简历 + 核心记忆` 固定在 system 前缀；把每轮变化的 `state_card`、`conversation_summary`、`相关记忆`、`TASK_JSON` 全部移到末尾的任务消息。这样同一会话、同一 Agent 的多次调用，前缀完全一致，从第二次起命中缓存。
2. **工具 schema 字节稳定**：重写了 zod→JSON Schema 转换（zod v4 用 `type`/`checks`/`entries`，不是旧的 `typeName`），保证每次拼出的 `tools` 数组完全一致；并显式 `tool_choice=auto`、`parallel_tool_calls=true`，避免逐轮差异打断前缀。
3. **缓存观测**：`usage` 新增 `cache_hit`/`cache_miss`；`/usage` 返回聚合的命中率；成本按「命中 token 约 10% 输入价」估算。

**实测**（真实 DeepSeek，2 题基础场，11 次调用）：

```text
总命中 5888 tokens / 未命中 14495，命中率 28.9%
question-smith  命中 2688 · 未命中 6742
interviewer     命中 2176 · 未命中 2986
planner         命中 1024 · 未命中 2333
judge / turn-analyst  0（它们不共享前缀）
```

> 命中率上限受 Agent 数量影响：Planner/QS/Judge/Coach 各自前缀不同，只有同一 Agent 的多轮/tool 往返能互相命中。真实场景下 25–30% 属正常；纯多轮对话（system+历史固定）可更高。

### 4.3f 图片理解（Vision）

面试间底部工具栏有「识图」按钮，**只有手动点开并上传图片**才会调用：

- 模型：`deepseek-flash`（DeepSeek 官方视觉模型），OpenAI 兼容的 content 数组（text + image_url data URL）
- 支持 PNG / JPEG / WebP / GIF；单张 ≤ 8 MB（接口层限制；官方上限 32 MB）
- 结果可编辑，再点「插入作答」把图片内容作为作答上下文发给面试官——这样 Agent 在评分/追问时“看到”了图
- 每次调用写 `egress`（`api.deepseek.com/vision`，data_class=image）与调试事件 `vision.analyzed`
- 没有 Key 时返回 `400 vision_not_configured`，不做本地伪装

本机实测：一张含两行文字的截图（3.4 KB）→ 正确读出 `AOF rewrite: fork + COW` 与 `rewrite buffer 32MB->64MB`。

> 边界：Agent Kernel 的对话消息仍是纯文本；图片需要先经「识图」转成文字再进入上下文，不走端到端多模态消息。

### 4.4 关于 bge 向量（重要）

**它是什么**：`BAAI/bge-small-zh-v1.5` 的中文句向量模型（512 维，ONNX 量化约 24 MB + `tokenizer.json`）。
它把「一句话」映射成向量，让检索能按**语义**匹配，而不只是关键词。

**扩增语料后的实测（2026-11-22）**：除种子语料外，又导入了两个本地项目的文档作为知识库集合（**不进入本仓库**，只落在 `~/.interviewforge`；下表按量级给规模，不列具体项目与集合名）：

| 来源 | 规模 | 文档 | 片段 |
| --- | --- | --- | --- |
| 种子语料 | 小 | 5 | 15 |
| 生成长文（章节片段） | 数十篇 | ~55 | ~290 |
| 结构化笔记（Markdown） | 二百余篇 | ~207 | ~840 |
| 合计 | 4 个集合 | **267** | **1147** |

重建索引（bge 512 维）约 53 秒；之后向量全部为 2048 字节/片段。

**A/B 结论（诚实版）**：用 8 条刻意与目标标题**词面不重合**的查询做纯向量排序：

```text
bge   ：top1 4/8 · top5 5/8
哈希  ：top1 5/8 · top5 5/8
```

在这批查询上 bge **没有明显优势**。原因：语料仍是中文技术文档，查询里的「缓存/上下文/幂等」等词与正文高度重合，哈希的字符特征已足够；且 bge-small 是 8 层小模型。更大的模型（bge-base）已实测：产品路径无 recall 收益、重建约 6 倍耗时，见 `RESEARCH.md` §1.4。

**现在的状态（本机已实测装好）**：`bge-small-zh-v1.5` 已通过「推荐模型」下载、启用并重建索引：

```text
GET /embed/info → identity: onnx / 512 · indexedDims: 512 · mismatch: false
POST /embed     → 512 维，首次调用 272ms（含模型加载）
ifg kb reindex  → 15 个片段，1.2 秒
```

在装好之前，知识库用**哈希 256 维**兜底：

- 优点：零依赖、离线、快
- 缺点：本质是词面/字符特征；查询与原文没有共同词时召回很差
- 知识库页「向量引擎」卡片会显示当前实际使用的引擎与维度（现在应为「哈希 256 维」）

**装好之后会发生什么**（已按下列步骤实跑）：

1. 安装：设置 → 本地模型 → 推荐模型 → `bge-small-zh-v1.5`（约 24 MB，断点续传，HF 不通自动走镜像）
2. 启用：自动写入 `embeddingModelDir`，并加载 ONNX 会话（`onnxruntime-node`）
3. **必须重建索引**：`ifg kb reindex`（或知识库页「重建索引」）。原因是旧片段是 256 维哈希向量，和新模型 512 维不在同一空间；混用会得到无意义相似度
4. 之后：导入/检索都走 bge；`GET /embed/info` 的 `identity.dims` 与 `indexedDims` 都应为 512，`mismatch=false`
5. 维度不一致时，知识库页会提示「索引维度与当前模型不一致，请重建索引」

**实现细节**：

- 分词：读取 `tokenizer.json` 的 WordPiece 词表，中文按字切分，`##` 续接
- 池化：bge 用 **CLS**（首 token），其它模型用 mean pooling；随后 L2 归一化
- 同步桥：`onnxruntime-node` 只有异步 API，而 KB 的导入/检索是同步函数，因此用一个 Worker + `SharedArrayBuffer` + `Atomics.wait` 做同步调用；模型只加载一次
- 成本：每片段 512×4B=2 KB；单条编码在 M 系列芯片约 5–20 ms
- 重建索引按长度排序后 32 条一批编码（比逐条快约 10 倍）；更大的模型重建与检索耗时相应增加

**如果网络一直不好**：可以手动把 `model_quantized.onnx` 与 `tokenizer.json` 放进任意目录，在管理后台设 `embeddingModelDir` 指向它，再 `ifg kb reindex`。

### 4.5 模型安装（一键）

设置 → 本地模型 → **推荐模型** → 点「下载」即可：

| 条目 | 大小 | 安装后 |
| --- | --- | --- |
| bge-small-zh-v1.5 · ONNX | ≈25 MB | 自动设为 `embeddingModelDir`（需重建索引） |
| bge-base-zh-v1.5 · ONNX | ≈98 MB | 同上；768 维，本机基准产品路径无 recall 收益、重建约 6 倍耗时（见 RESEARCH.md §1.4） |

- 目前清单只保留向量模型；ASR 已统一走 DeepSeek
- HuggingFace 不可达时会自动改用 `hf-mirror.com` 重试一次
- 也支持手动「添加模型 URL」；可暂停/续传；服务端忽略 `Range` 时从头下载；45 秒无数据判失败
- 安装完成后在模型列表点「启用」可重新注册运行时

实测（本机）：tiny 77.7 MB 通过系统下载完成 → 自动写入 `asrCommand` → `POST /asr/transcribe` 返回真实转写；
对一段 TTS 生成的中文样本，tiny 的 CER 为 **65.6%**（模型太小 + 合成音），建议用 base/small 或云端 ASR。

### 4.5a 排查问题时的两层线索

- **请求 ID**：每个响应都带 `x-request-id`（客户端可以用同名请求头传入自己的 ID），错误响应体里也有 `requestId`。把截图上的这个 ID 拿去 `grep` 服务端日志即可定位那一整次请求。
- **逐请求日志**：默认关闭，`IFG_LOG_REQUESTS=1` 启动后每条请求输出一行 `[req] <id> <method> <path> <status> <ms>`；5xx 走 stderr。4xx 只打一行（不打堆栈），5xx 才打堆栈。

### 4.5b 备份 / 恢复、权限与导出

- **备份闭环**：`ifg export` 打包当前 Profile（`app.db`、`lineage.db`、`inbox/` 与 `profile.json` 里的身份和 PIN 校验值）；`ifg import <file.tar.gz>` 恢复，`--force` 覆盖同名数据但**保留既有身份与 PIN**（Host 运行时禁止 CLI --force，改用界面恢复）。导入前先校验备份包的 Schema 版本与完整性（高于当前程序或损坏直接拒绝），然后整目录原子替换——中途失败不会留下半新半旧的 Profile。导入后需重启 Host。
- **备份包里没有的东西（有意为之）**：
  - `keys/master.key` —— 本机密钥文件。换机器后 Host 会**自动生成新的令牌签名密钥**并让旧设备令牌失效（数据不受影响，重新用 PIN 解锁即可）。
  - 供应商 API Key —— 保存在本机密钥环 / `keys/` 下，跟着数据走会变成「备份即泄露凭据」。换机器后需要重新填写。
  - `shared.db` 与 `system.db` 本身 —— 共享知识库与全机设置不在 Profile 包内。
- **恢复演练的实测结果**：13 MB 的包导入全新数据目录后，2 场会话（73 / 60 分）、1 份简历、267 个文档、1147 个片段、6 个报告版本、119 次调用、183 条声明、3865 个谱系节点全部一致，两个库 `integrity_check` 均为 ok，原 PIN 仍可解锁。
- **供应商权限**：`private` 供应商（管理员 Key）对成员不可见、不可用——网关、`/providers`、以及 ASR/TTS/OCR/识别等所有媒体端点统一按 Profile 角色放行；`shared` 供应商全 Profile 可用。方法 `SystemStore.providerKeyFor(id, profileId)`。
- **429 退避**：`fetchWithRetry` 对 429/5xx 指数退避并尊重 `Retry-After`（`IFG_PROVIDER_RETRIES` 默认 3），失败后网关回退 Mock。
- **报告导出**：`GET /sessions/:id/report.html`（自包含 HTML）与 `/report.pdf`（headless Chromium，A4）；无 Chrome 返回 501 并提示用 HTML/打印。

### 4.5b-3 四种语言的执行方式

| 语言 | 函数 / 类题型 | 标准输入 |
| --- | --- | --- |
| Python | 内嵌执行器，直接调用函数 | 子进程 + stdin |
| JavaScript | Node 执行器，`eval` 取函数/类 | `node main.mjs` |
| C++ | 生成 `harness.cpp`：按 JSON 值推断类型并生成字面量，`if constexpr` 处理 void 返回，每例打印 `__IFG_CASE__` 行 | `g++` 编译后逐例喂 stdin |
| Java | 生成 `Harness.java`：用户代码合并进文件，反射按形参类型转换，类模式用构造器 + 方法名调用 | `javac` 编译后逐例喂 stdin |

大输入走旁路数据文件，避免编译器体积上限：Java 超过 512 个元素的数组、C++/Java 超过 200 步的类操作序列都会写成 `*.txt`，由生成的循环逐条读取并回放。两种语言都以临时目录为工作目录运行。结果统一由 Node 侧比较：普通题按 JSON 深比较，`check` 题走语义校验。

### 4.5b-2 压力用例与语义校验

部分题目的正确答案不唯一（两数之和可以返回任意一组合法下标），无法用字符串比对。这类用例带 `check` 字段，由执行器**语义校验**而不是比对输出：

| `check` | 校验内容 |
| --- | --- |
| `two_sum` | 返回两个整数下标：互不相同、在范围内、`nums[i] + nums[j] == target` |

压力用例由 `perf.kind` 在运行时生成（不落库、不随会话存储）：

| kind | 规模 | 说明 |
| --- | --- | --- |
| `range_sum` | n=q=200k | 前缀和 O(n+q) 通过，逐次求和超时 |
| `sorted_array` | n=100k | O(n log n) 通过，冒泡超时 |
| `lru_ops` | n=20k | O(1) 通过，逐次线性扫描超时 |
| `two_sum` | n=200k | O(n) 哈希通过，O(n²) 超时；背景值 ≤1e6，目标 3e6+1，暴力必须扫到末尾 |

失败时返回具体原因，例如 `the same element was used twice: [0, 0]` 或 `nums[0] + nums[2] = 5, expected 9`。

### 4.5c 手撕代码（Coding）

支持两种题型形态，**执行 → 判分** 全链路打通：

| 模式 | 说明 | 判题方式 |
| --- | --- | --- |
| `function`（LeetCode） | 候选人只写函数（`def two_sum(nums, target)`） | 调用函数、与 `expected` 深度比较 |
| `class`（LeetCode 类题型） | 写一个类，按操作序列驱动，如 `LRUCache` | `tests` 用 `ops` + `arguments` + `expected` 驱动构造函数与方法调用 |
| `stdin`（ACM / 竞赛） | 候选人写完整程序，从 stdin 读、print 写 | 每个用例注入 stdin，stdout 与 `expected` 容错比较（去行尾空白、浮点 1e-6） |

**多语言**：`python | javascript | cpp | java`（本机已检测 node / g++ / javac 均可用）。

| 语言 | 支持模式 | 运行方式 |
| --- | --- | --- |
| Python | function / class / stdin | Pyodide 沙箱子进程（可超时终止） |
| JavaScript | function / class / stdin | `node` 子进程（函数/类模式生成 JS harness） |
| C++ | stdin | `g++ -O2 -std=c++17` 编译后运行 |
| Java | stdin | `javac` + `java Main` |

C++/Java 只支持 ACM 标准输入输出模式（函数/类题型需要语言级反射或代码生成，暂不做）。前端编码面板可切换语言并自动替换起始模板。

**出题与执行的语言一致性**：
- 出题任务上下文带上 `languages`（本机可用运行时），prompt 要求只从中选择
- `normalizeQuestion` 会把不可用的语言**自动收敛为 Python**，并用对应语言的 `starters[lang]` 起始模板
- 每种语言有独立默认时限：python/js 3s、C++ 4s、Java 6s（编译时间不计入）

**启动即检查运行时**：
- Host 启动横幅打印 `code python ✓ · js ✓ · cpp ✓ · java ✓`，缺哪个会列 `missing: java`
- `ifg doctor` 有独立 `code` 行
- `GET /api/v1/code/languages` 与 `/health` 的 `languages` 字段对外暴露
- 编码面板的语言下拉标注每种的运行时（`node` / `g++` / `javac`），若本机缺失会显示红色提示「运行会失败，可换 Python 或安装后再试」

- 题目由 `CodingSpec` 承载（`mode` / `signature` / `starter` / `tests[{input,args,expected,hidden}]`）。
- Mock 模式确定性出题：内置「两数之和」（function，4 用例，含 1 隐藏）与「区间求和」（stdin/ACM，3 用例，含 1 隐藏）。
- 真实模型出题：question-smith 的 prompt 要求输出 `coding` 字段；**若模型只给题干不给可运行 spec，引擎自动回退到内置题库**，保证每道 coding 题都能跑。
- 执行沙箱：Pyodide 沙箱子进程（512MB 堆、预热池）→ `python3 -I` 子进程（进程内 Pyodide 仅在 spawn 失败且 `IFG_PYODIDE_INPROCESS=1` 时）；配额 30 次/5 分钟、并发 2。
- 判分：`state.codeRuns` 记录每次运行；judge 拿到最后一次 `codeRun`、`codeAttempts`（运行次数）与 `codeHistory`（最近 5 次结果），并写入 `objective{testsPassed,testsTotal}`；prompt 要求把「多次失败后修好」作为排错能力的正面证据。
- 编辑器就是纯文本 textarea（**不做语法高亮/自动缩进**，保持手撕现场感）；代码**按「题目 × 语言」分别保存**，切题/切语言/切 tab 都不丢、不串；面板下方显示最近几次运行的结果（`3/4 · 4/4`）。
- Judge 任务还带 `question.coding{language,mode,timeLimitMs,testCount,hiddenCount,hasStress}`，`hasStress` 为真时要求重点判断复杂度是否达标。
- 隐藏用例：session 返回前会剥离隐藏用例的 `expected`，候选人看不到答案。

实测：function 模式 4/4 通过；stdin 模式（ACM）正确解 2/2 通过；提交后 judge 记录 `objective: {testsPassed:1, testsTotal:4}`。

**复杂度可被真实测出（压力用例）**：内置三类确定性压力用例，**不写进 session 状态**，运行时按种子现场生成（大输入/大期望输出）。

| kind | 题目 | 区分点 | 实测 |
| --- | --- | --- | --- |
| `range_sum` | 区间求和（ACM） | O(n+q) vs O(nq) | 前缀和 PASS(1.3s) / 暴力 timeout |
| `sorted_array` | 排序输出（ACM） | O(n log n) vs O(n²) | 内置排序 PASS(0.2s) / 冒泡 timeout |
| `lru_ops` | LRU 缓存（类题型） | O(1) vs 每次 O(n) 扫描 | OrderedDict PASS(0.1s) / list 扫描 timeout |

C++/Java 的 ACM 解在 10 万级压力用例上同样通过（C++ 2.9s / Java 1.2s，含编译）。

**判分是 LLM 的，不是只看用例**：judge 同时拿到代码与运行结果，prompt 要求额外输出 `codeReview{verdict,style,approach,edgeCases,issues}` 与一句话 `review`，评估命名、结构、复杂度、边界与可维护性；用例通过数只是客观证据之一。实测一场 4/4 通过的解答，judge 给出 86 分并指出「缺少类型注解、`return []` 语义不自明、口述过简」等风格问题。

**超时保护**：所有代码执行路径都有硬超时，防止死循环拖垮宿主——
- 默认走 Pyodide **沙箱子进程**：超时后连进程组一起 SIGKILL（实测 1.5s 限制在 ~1.5s 内返回 `timeout`）。子进程同时套 seatbelt + 环境清洗——此前它是宿主内的 worker 线程，Pyodide 的 `js` bridge 能读宿主全部环境变量与文件（`js.process.getBuiltinModule('fs')`），现已封死并有回归测试
- 子进程兜底：`spawnSync` 的 `timeout` 生效
- **进程内 Pyodide 不再作为默认兜底**：`while True: pass` 无法被 `setInterruptBuffer` 中断（实测会阻塞事件循环），因此改为仅在 `IFG_PYODIDE_INPROCESS=1` 时显式开启

### 4.5d-0 预算

两套预算同时生效：

| 层级 | 字段 | 行为 |
| --- | --- | --- |
| 单场 | `sessionBudgetUsd` | 内核 `policy.assertBudget` 按场次 `costUsd` 硬停 |
| Profile | `budget.usd`（缺省用系统 `costBudgetUsd`） | 累计花费 ≥ 上限后，开始/作答/提示/重评/教练/结束一律返回 `402 budget_exceeded` |

`GET /usage` 返回 `budget{limit,spent,remaining,usedPct,exceeded,source}`；设置页用量卡显示已用比例并在超限时给出红字提示；新建面试遇到 402 会直接跳到设置页。

### 4.5d 安全与身份

- **PIN 防爆破**：同一 Profile 连续错 5 次后锁定，锁定时长指数增长（15s → 5min 上限），期间即使 PIN 正确也返回 `429 pin_locked`；正确解锁会清零计数，失败次数写入管理审计。
- **身份同步**：前端外壳在挂载时会重新读取 `/profiles` 的真实资料，改名（onboarding / 管理后台）后刷新即生效，不再显示 mock 里的旧名字。

### 4.6 命令行

```bash
ifg doctor                     # 环境自检
ifg kb add <path|dir|url> -c backend
ifg kb sync / ifg kb search "AOF 重写" --explain / ifg kb eval golden.jsonl
ifg sessions / ifg export <sessionId> / ifg verify <sessionId>
ifg judge calibrate labels.jsonl
ifg lineage gc --days 30
```

### 4.7 常见“看起来像预设值”的情况

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 题目千篇一律 | 没配 Key，走 Mock | 配 Key；「服务与密钥」会自动提示「已配置 Key，但对话路由仍指向 mock」，点「切到 DeepSeek」一次改完三档 |
| 配了 Key，出题还是 mock 质量 | 只加了 Key，`capability_routes` 仍指向 mock | 同上；`GET /providers` 的 `routes` 能看到真实路由 |
| 第一题要等很久 | 规划器一次调用 ~30 秒 | 指定考点时规划器会被跳过；否则受 `IFG_PLAN_DEADLINE_MS`（默认 12 秒）约束，超时用确定性计划 |
| 同一场出现两道同题 | 规划/出题重复了主题 | 已修：建计划后按归一化 topic 去重；仍出现则看 `PlanDeduped` 事件 |
| 简历导入后 skills/projects 为空 | PDF 没有 Markdown 标题，确定性解析只能把全文放进 summary | 已修：导入时用模型结构化（`maxTokens 3000`，合并而非覆盖）；失败看日志 `[resume] structuring failed` |
| 知识库页显示 0 个文档 | 曾经是 `/kb/collections` 的 N+1 查询（1900 文档时 21–42 秒） | 已修：两条 GROUP BY + 文档分页（0.07 秒）。若再现，先量这个接口的耗时 |
| 检索总是命中同样几条 | 默认 256 维哈希向量 + 词面兜底 | 装向量模型后 `ifg kb reindex`；但 A/B 显示 bge-small 未必更好，先看 §4.2 的实测再决定 |
| 转写报 400 音频格式 | 浏览器只给了 webm | 用 Chrome/Safari 的 Ogg Opus 录音，或上传 16-bit WAV |
| 报告结论没有引用 | 模型未给 sources 或未启用引用校验 | 开场勾选「蕴含校验」，或在报告页点「校验引用」 |
| 某些图/表为空 | API 无数据时显示空状态（不再填演示数据） | 先产生真实会话/文档 |
| 测试跑完进程不退出 | 后台出题仍在生成题目 | 已修：`Runtime.close()` 调 `engine.dispose()`，所有超时定时器 `unref()`；若再现，`ps` 看是不是后台 run 卡在 provider 上 |
| 文件大小正常但读出来是空的 | 磁盘坏了（数据块丢失，inode 大小还在） | `pnpm fs:health`（`--strict` 连 git 对象也查）；按提示 `git cat-file -p HEAD:<path> > <path>` 恢复，并跑磁盘急救 |

---

## 5. 已验证

- 脚本（均需 `node --import tsx`）：

| 脚本 | 用途 |
| --- | --- |
| `scripts/calibrate-live.mjs --count N` | 用真实供应商跑 N 场面试，供阈值回放（花真实 token） |
| `scripts/calibrate-coverage.mjs` | 回放轮次阈值，报告「阈值是否落在空带」 |
| `scripts/harvest-fundamentals.mjs --count N` | 按 JD 话题批量跑八股面试，产出题库；`--rebuild-only` 中途重建 |

`pnpm verify`：15 道门禁全绿（后端测试 323 项、前端单测 29 项、eval 30/30、构建通过）
- `pnpm e2e`：10 项浏览器检查
- 真实 DeepSeek 会话：题干、评分（88 分）、维度与改进建议均来自模型；调用链 17 次，单次 0.6–3.6s
- 报告哈希与 HMAC 校验：`VALID`

### 2.1 主要页面

| 页面 | 数据来源 API |
| --- | --- |
| 仪表盘 `#/dashboard` | `GET /overview`、`GET /usage`、`GET /system/storage`、`GET /models`、`GET /egress` |
| 新建面试 `#/new` | `GET /kb`（集合）、`GET /resumes`、`POST /jd/analyze`、`POST /sessions` |
| 面试间 `#/live/:id` | `GET /sessions/:id`、`GET /sessions/:id/events`（SSE）、`POST /sessions/:id/answers`、`/hints`、`/code/run`、`/pause`、`/resume`、`/end`、`POST /asr/transcribe`、`POST /tts` |
| 报告 `#/live-report/:id` | `GET /sessions/:id`、`/versions`、`/versions/:v`、`POST /versions/compare`、`/activate`、`/rescore`、`POST /citations/verify`、`GET /claims`、`POST /questions/:qid/coach`、`GET /recordings` |
| 回顾中心 `#/review` | `GET /sessions`、`POST /sessions/:id/retry`、`GET /review/wrong-book` |
| 知识库 `#/knowledge` | `GET /kb`、`POST /kb/search`、`/kb/import`、`/kb/import-file`、`/kb/import-url`、`POST /kb/sync`、`/kb/reindex`、`POST /kb/eval`、`/kb/eval/sets`、`GET /kb/shared/*`、`/kb/collections/:id/acl`、`/kb/audit` |
| 能力画像 `#/profile` | `GET /memory`、`PATCH /memory/blocks/:id`、`POST /memory/reflections`、`POST /memory/review/:id`、`GET /review/wrong-book` |
| 热点图 `#/heatmap` | `GET /heatmap` |
| 溯源调试台 `#/lineage` | `GET /lineage/calls`、`/claims`、`/stats`、`/graph`、`/search`、`/export`、`GET /lineage/nodes/:id` |
| 服务与密钥 `#/providers` | `GET/POST/PUT /providers`、`POST /providers/:id/probe`、`GET/PUT /capability-routes/:key`、`GET /egress` |
| 简历 `#/resume` | `GET /resumes`、`POST /resumes/import`、`GET /resumes/:id`、`POST /resumes/{:id}/activate`、`POST /resumes`（表单编辑建新版本）、`GET /resumes/compare` |
| 设置 `#/settings` | `/settings/inbox`、`/settings/retention`、`/settings/budget`、`/settings/asr-glossary`、`/admin/settings`、`/models`、`/system/storage`、`/admin/exports` |
| 管理后台 `#/admin` | `/admin/profiles`、`/admin/audit`、`/admin/jobs`、`/admin/runtime/info`、`/kb/audit/export`、`POST /admin/profiles/:id/reset-pin` |
| 助手 `#/assistant` | `POST /assistant/chat`、`GET /overview`、`GET /memory` |
| 内核控制台 `#/kernel` | `GET /agents`、`POST /kernel/run`、`GET /lineage/*` |

### 2.2 关键接口清单（节选）

```text
认证     POST /profiles/:id/unlock · POST /profiles/:id/lock · GET /me · GET /metrics
会话     POST /sessions · GET /sessions · GET /sessions/:id · POST /sessions/:id/{answers,hints,pause,resume,end,retry,rescore}
事件     GET  /sessions/:id/events?audience=candidate|debug（SSE，支持 Last-Event-ID）
报告     GET  /sessions/:id/versions · GET /sessions/:id/versions/:v · POST /sessions/:id/versions/compare
         POST /sessions/:id/versions/:v/activate · GET /sessions/:id/versions/:v/verify
知识库   GET  /kb · POST /kb/search · POST /kb/import{,-file,-url} · POST /kb/sync · POST /kb/reindex
         POST /kb/eval · GET/POST/DELETE /kb/eval/sets(/:id)(/run)
共享库   GET  /kb/shared/documents · POST /kb/shared/documents · DELETE /kb/shared/documents/:id
         GET/POST/PUT/DELETE /kb/collections/:id/acl(/:profileId) · POST /kb/collections/:id/transfer
溯源     GET  /lineage/{calls,claims,stats,graph,search,export,nodes/:id}
模型     GET/POST /models · POST /models/:id/{download,pause,activate} · DELETE /models/:id
作业     GET  /admin/jobs · POST /admin/jobs/run · POST /admin/jobs/inbox · POST /admin/jobs/:id/retry
系统     GET  /system/storage · GET /admin/runtime/info · POST /admin/runtime/probe · GET /health
```

### 2.3 仍然是 mock 的能力（服务端）

| 能力 | 现状 | 怎么变真 |
| --- | --- | --- |
| 对话 | 有 Key 时走真实供应商；无 Key 时 Mock | 「服务与密钥」填 Key → 路由指向该供应商 |
| 向量 | 默认哈希 256 维（离线兜底） | 模型目录放 `model.onnx` + `tokenizer.json`，设 `embeddingModelDir`，`ifg kb reindex` |
| ASR | DeepSeek ASR（与对话共用 Key） | 只需在「服务与密钥」填 DeepSeek Key |
| TTS | 真实 macOS `say`（无需配置） | 也可设 `ttsCommand` |
| 重排 | 词面重叠兜底 | 设 `rerankCommand` |
| OCR | 未配置时报错 | 设 `ocrCommand` |
| 代码 | 真实 Pyodide | — |

---

## 3. 数据存储

```
~/.interviewforge/
├── system.db            # 全局：profiles / providers / capability_routes / mcp_servers /
│                        #       models / job_runs / audit / admin_settings / provider_key_history
├── shared.db            # 共享知识库：collections / documents / chunks / versions / ACL / audit
├── keys/
│   ├── master.key       # 0600，AES-256-GCM 主密钥（供应商 Key 加密）
│   └── report-signing.key # 0600，HMAC 报告签名
├── profiles/<id>/
│   ├── app.db           # 业务库（见下）
│   └── lineage.db       # 溯源库（见下）
├── models/<modelId>/    # 模型文件（可恢复下载）
├── exports/             # 后台导出的 CSV
├── inbox/               # 每个 Profile 的收件箱（可配置到别处）
├── shared-inbox/        # 共享收件箱
└── host.json            # 端口/令牌握手，0600
```

`app.db` 主要表：`sessions`、`events`（append-only 事件流）、`runs`、`checkpoints`、`interrupts`、
`report_versions`（哈希 + HMAC 签名 + 元数据）、`kb_collections/documents/chunks/fts`、
`resumes`、`facts`、`episodes`、`reflections`、`memory_blocks`、`learner_kp`、`review_queue/log`、
`usage`、`egress`、`recordings`、`web_snapshots`、`lineage_outbox`、`settings`、`tool_calls`。

`lineage.db`：`calls`（每次模型/工具调用）、`claims`（结论与证据）、`nodes`/`edges`（图谱）、
`payloads`（压缩后的请求/响应，受保留策略约束）。

**隔离**：每个 Profile 独立目录与 DB；接口按 Profile Token 绑定，工具与 CLI 都无法跨 Profile 读取。
**加密**：供应商 Key 为 `v1.<iv>.<tag>.<ciphertext>`（AES-256-GCM），接口只回 `hasKey`。
**完整性**：报告版本存 SHA-256 与 HMAC，`ifg verify <sessionId>` 或 `GET /versions/:v/verify` 可校验。
**保留**：默认负载/调试 90 天、录音 30 天、导出 30 天、快照可永久；每日作业清理。

查看占用：`GET /system/storage`（UI：设置 → 数据与备份，或仪表盘「磁盘占用」）。

---

## 4. 怎么“真实操作”
