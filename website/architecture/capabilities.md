# 能力层 · 语音 / 识图 / 联网 / MCP

能力层把「模型之外的感官与手脚」统一收口：TTS、ASR、OCR、视觉、联网搜索/抓取、MCP 外部工具。每条能力都有**明确的引擎选择、硬上限与出网记录**——配置了云 Key 才出网，没配置就用本地引擎或明确报错，不静默返回假数据。

## 语音合成（TTS）

| 引擎 | 触发 | 细节 |
| --- | --- | --- |
| `deepseek-tts` | 配置 DeepSeek Key | `POST /v1/tools/tts`；音色 `stella` / `tide`；格式 `wav` / `pcm`；`filter_markdown: true`；120 秒超时 |
| `IFG_TTS_CMD` | 环境变量自定义命令 | 本地合成端口，命令自行决定引擎 |
| `macos-say` | macOS 兜底 | `say --data-format=LEI16@22050` 输出 16-bit PCM WAV（所有浏览器可解码），60 秒超时 |
| 无引擎 | 以上皆无 | **503**「no TTS engine configured」，不假合成 |

计费字符 `billingChars`：**CJK 字符按 2 计**、其余按 1；单次上限 **10,000 计费字符**、请求体 **64 KiB**。用量按 `chars / 1000 × ttsPer1kChars` 计费（默认 0.0208，可在服务设置改），写入用量与出网账本。

## 语音识别（ASR）

- 云引擎仅 DeepSeek ASR：单段音频 **≤8 MiB**；multipart 上传整体 **≤12 MB**。
- 未配置 Key → **400 `asr_not_configured`**（提示去「服务与密钥」配置），不静默转写。
- 本地/演示引擎标记为 `mock-asr`，转写结果带 `engine` 字段，UI 与报告可区分真假引擎。
- **术语表纠错**（`asr-glossary`）：转写后按岗位术语表做替换，返回 `corrections.applied` 明细。
- 语言 `IFG_ASR_LANGUAGE`（默认 `zh-CN`）；录音落 `recordings` 表，转写可编辑（`editable: true`）。
- 计费按 `seconds / 60 × asrPerMinute`（默认 0.006）。

## 识图（OCR）与视觉

- **OCR**：单文件 **≤100 MiB**；`purpose` 白名单 `text_recognition` / `rich_layout_recognition`；本地端口 `IFG_OCR_CMD`（以 `{file}` 接收图片路径），未配置即报错。
- **视觉**：`deepseek-flash`，OpenAI 风格 `image_url` content block；MIME 白名单 `jpeg / png / gif / webp`；图片 **≤32 MiB**；`max_tokens: 1200`。

## 联网搜索与抓取

- **搜索**：`count` 夹在 1–50；`need_content: false` 只要命中摘要；无云搜索时回落 Bing（`IFG_SEARCH_ENDPOINT` 可换）。
- **抓取**：返回 Markdown 正文，截断 **200,000 字符**；落 `web_snapshots` 快照，id = `W + sha256(text)[0:12]`——同文同 id，引用可回指快照。
- **SSRF 防护**：`assertFetchableUrl` 拒绝私网/环回/元数据地址；重定向**逐跳手动跟随**（`redirect: 'manual'`），每一跳 Location 重新过护栏，上限 5 跳——公网页 302 进内网也被拦。`IFG_ALLOW_PRIVATE_FETCH=1` 是显式 opt-out。
- 联网时机由 `webTiming`（`off / prepare / live / auto`）在工具层强制放行或拒绝。

## MCP 外部工具

- 传输：`http`（URL）与 `stdio`（command，`/bin/sh -c` 拉起、detached）。
- 握手：`protocolVersion: 2024-11-05`，`clientInfo: interviewforge-agent-host 0.4.0`。
- stdio stdout 缓冲 **8 MiB 护栏**，超限即失败，防恶意服务器灌爆内存。
- `disabled_tools` 按服务器禁用工具；`approval_mode: auto | confirm`——confirm 模式下调用前需用户审批（`tool_approvals`）。
- 每次 `mcp.list` / `mcp.call` 写审计；MCP 调用本身的出网由服务器地址决定，账本记录目标。

## 出网边界

所有能力调用经能力路由（`capability_routes`）与出网账本（`egress`）记录：谁、何时、向哪个目标、花了多少。**本地优先 ≠ 纯本地**：配置了云 Key 的能力会出网；未配置时走本地引擎或明确 4xx/5xx，绝不伪造结果。详见 [鉴权与安全](/architecture/auth-security) 与 [供应商与路由](/architecture/providers)。


## 结构总览

```mermaid
flowchart LR
  ENG["Engine / 路由 / 工具"] --> TTS & ASR & OCR & WEB & MCP
  subgraph cap["能力层（统一收口）"]
    TTS["TTS"]:::c
    ASR["ASR"]:::c
    OCR["OCR / 视觉"]:::c
    WEB["联网搜索 / 抓取"]:::c
    MCP["MCP 外部工具"]:::c
  end
  TTS --> LOCAL["本地引擎"]
  ASR --> CLOUD["DeepSeek ASR"]
  OCR --> CLOUD2["云视觉模型"]
  WEB --> SEARCH["搜索服务"]
  MCP --> EXT["外部 MCP Server"]
  CLOUD --> EG[("egress 记录")]
  CLOUD2 --> EG
  SEARCH --> EG
  classDef c fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef LOCAL fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  classDef EG fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
```

<p class="fig-cap">图 1 · 能力层：统一入口，逐条能力决定引擎与出网</p>
