# 快速开始

目标：**15 分钟内**在本机跑起来，走完「导入资料 → 建 Profile → 配 Key → 做完一场面试 → 读到报告」。

<div class="stat-strip">
  <div class="stat"><b>Node 22.13+</b><span>与 pnpm 11</span></div>
  <div class="stat"><b>8787</b><span>Agent Host 端口</span></div>
  <div class="stat"><b>自动</b><span>前端端口以终端打印为准</span></div>
  <div class="stat"><b>0</b><span>云端账号要求</span></div>
</div>

## 0 · 前置条件

| 项 | 要求 | 说明 |
| --- | --- | --- |
| Node.js | ≥ 22.13 | `packageManager` 固定 pnpm 11，它要求这个版本 |
| pnpm | ≥ 9 | 仓库用 workspace 管两个包 |
| Python 3 | 可选 | 无 Python 时代码题走 Pyodide |
| C++ / Java | 可选 | 编译运行代码题需要本机工具链 |

## 平台差异

应用跨平台，**只有沙箱与本地语音合成**和操作系统绑定。写下来是因为「本机能跑」和「本机安全」是两件事：

| 能力 | macOS | Linux | Windows |
| --- | --- | --- | --- |
| UI · Host · SQLite FTS5 · 本地嵌入 | ✅ | ✅ | ✅ |
| 代码执行：进程组 · 清洁环境 · 临时 HOME | ✅ | ✅ | ✅ |
| 代码执行：内核隔离（禁网 / 禁读数据目录） | ✅ seatbelt | ❌ | ❌ |
| 无 Key 的本地语音合成 | ✅ `say` | 需 `IFG_TTS_CMD` | 需 `IFG_TTS_CMD` |

- 想要「没有内核隔离就不跑」：`IFG_SANDBOX=require`。
- 想关掉隔离调试：`IFG_SANDBOX=off`。
- 非 macOS 上跑不可信代码属于**有保留的用法**：子进程仍被隔离在进程组与临时 HOME 里，但能联网、也能读数据目录。
- 验证范围：CI 在 `ubuntu-latest` 上跑全量测试与 e2e；本仓库的界面截图与人工验收在 macOS 上做；Windows 未经测试。


## 1 · 安装与启动

```bash
pnpm install          # 安装依赖（会检查 SQLite FTS5 是否可用）
pnpm dev:all          # 同时起 Host（:8787）与前端（Vite 自己选端口）
```

只想起后端：

```bash
pnpm server           # tsx server/index.ts
pnpm ifg doctor       # 自检：Profile / 知识库 / 模型 / ASR / 代码环境 / 供应商
```

::: tip 首次启动做了什么
Host 在 `~/.interviewforge/` 下创建 `system.db`（Profile 列表、模型、设置）、`shared.db`（共享库），
并为每个 Profile 建独立目录 `profiles/<id>/{app.db,lineage.db}`。两者物理隔离——跨 Profile 读写在**存储层**不成立，
不只是「接口不返回」。
:::

## 2 · 创建 Profile 与 PIN

打开 Vite 在终端打印的地址（默认 5178；端口被占用时会自动顺延），按引导创建 Profile：

- **PIN** 为 4–8 位数字，用于解锁本 Profile 的会话令牌（默认 12 小时有效，`IFG_PROFILE_TOKEN_TTL_HOURS`）。
- PIN 走 HMAC 比对，不是明文存放；忘记 PIN 只能由管理员在管理后台重置。
- 多个 Profile 之间互不可见：库存端口只认签名令牌里的 Profile id。

## 3 · 导入资料

三条入口，落到同一个知识库：

```mermaid
flowchart LR
  A["本地收件箱<br/>inbox/*.md"] --> S
  B["上传文件<br/>Markdown / TXT"] --> S
  C["网址 / PDF / 截图<br/>OCR 可选"] --> S
  S["结构感知切分<br/>按标题层级成段"] --> T["chunks<br/>+ 标题路径"]
  T --> F["FTS5 BM25<br/>标题权重 10×"]
  T --> V["向量<br/>bge ONNX 512d"]
  F --> R["检索：词面优先<br/>弱才上向量"]
  V --> R
  T --> TP["考点抽取<br/>合并 / 分层"]
  classDef ingest fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef index fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef use fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class A,B,C ingest
  class S,T,F,V index
  class R,TP use
```

<p class="fig-cap">图 1 · 导入到检索：一份资料的三条落点</p>

切分规则（`splitMarkdown`）：按 `#`~`####` 标题分段，标题全路径作为锚（`文档 › 小节`），
所以「找标题叫 X 的小节」是一条可精确命中的查询，而不是靠语义猜。**同标题片段在库里保持唯一**，检索时不会一堆重名互相稀释。

## 4 · 配置供应商（想要真实 AI 时）

进入「服务与密钥」：

| 项 | 说明 |
| --- | --- |
| DeepSeek Key | 一把 Key 同时驱动对话、ASR、TTS、搜索、视觉/OCR |
| 能力路由 | 每个能力可选具体供应商与模型；未配置则落在本地 mock |
| 预算 | Profile 总额度 + 单场额度，计费后立即复查，超限当场中止 |

::: warning mock 不是 AI
不配 Key 时系统跑的是**确定性本地 mock**：它让整条链路可跑通、可测试，但**不是真实模型**。
报告里会明确标注本次是否为 mock 运行；不要把 mock 输出当作练习反馈。
:::

## 5 · 装上向量模型（可选但推荐）

设置 → 本地模型 → 安装 `bge-small-zh`（约 25 MB）→ 启用 → **重建索引**。

- 重建现在跑在**独立 worker** 里：主线程不阻塞，SSE 与直播面试照常响应，页面能看到进度条。
- 安装/启用时会写入 `ifg-embed.json`（含池化方式），避免「同宽度但池化不同」导致索引静默失真。
- 换模型或换池化后，索引指纹会变，界面提示需要重建。

## 6 · 跑第一场

1. 新建面试 → 选配比/难度/风格 → 选考点 → 确认出网清单 → 开始。
2. 作答：文字 / 语音 / 截图 / 代码（代码题必须真的运行）。
3. 结束 → 评分 → 报告 → 需要时重评生成 v+1。

细节见 [一场面试的端到端](/guide/interview-flow)。

## 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `pnpm install` 报 FTS5 不可用 | `better-sqlite3` 未装好；`pnpm setup:sqlite` 重装并自检 |
| 打开页面一直转圈 | Host 没起或端口不对；看 `pnpm server` 输出与 8787 占用 |
| 提示 `invalid_profile_token` | 令牌过期或 Profile 已删；重新解锁（前端会自动清掉死令牌并跳登录） |
| 出题很慢 / 一直「准备中」 | 没配 Key 时是 mock 的确定性延迟；配了 Key 看「Agent 内核」页的 run 记录 |
| 语义检索没效果 | 没装向量模型，或换了模型没重建索引（界面会提示 `mismatch`） |
| 代码题跑不起来 | 缺 Python/编译器；`pnpm ifg doctor` 会列出四项检测结果 |

## 数据在哪

```
~/.interviewforge/
├── system.db          # Profile 列表、模型、全局设置
├── shared.db          # 共享知识库（跨 Profile，含 ACL）
├── models/            # 已安装的 ONNX 模型 + ifg-embed.json
├── exports/           # 后台导出（按保留策略清理）
└── profiles/<id>/
    ├── app.db         # 会话、事件、考点、记忆、用量
    └── lineage.db     # 调用、引用、谱系图（与业务库物理隔离）
```

备份、清理与保留策略见 [设置与管理](/guide/settings-admin)。
