# 供应商与路由

模型调用不写死在任何 Agent 里：每次请求按**档位 → 路由 → 供应商适配器**解析，路由表 `capability_routes` 是唯一事实来源。换模型、换 Key、断网降级都只改路由，不改代码。

## 路由解析

```mermaid
flowchart TB
  R["请求 · tier fast/strong/cheap"] --> RT["capability_routes<br/>chat.fast / chat.strong / chat.cheap"]
  RT --> AD{"供应商协议"}
  AD -->|"openai"| O["OpenAI 兼容适配器"]
  AD -->|"anthropic"| A["Anthropic 适配器"]
  AD -->|"mock"| M["本地确定性 mock"]
  O -->|"失败 · 未发字"| M
  O -->|"失败 · 已发字"| E["provider_midstream<br/>不重放 · 可手动重试"]
```

路由键：`chat.cheap` / `chat.fast` / `chat.strong` / `embedding` / `asr` / `search`。每条路由记录 provider / engine / model / **locality（local | cloud）**——出网与否在路由层就可见。

## 种子供应商与默认路由

| 供应商 | scope | 协议 | 默认模型 | 初始状态 |
| --- | --- | --- | --- | --- |
| `mock` | local | mock | — | 启用，不可删除 |
| `deepseek` | shared | openai | `deepseek-chat` | 启用 |
| `anthropic` | private | anthropic | `claude-sonnet-4-5` | 启用 |
| `ollama` | local | openai（127.0.0.1:11434） | `qwen2.5:7b` | 禁用 |

默认路由：`chat.cheap` → mock；`chat.fast` → deepseek（engine `deepseek-flash`，model 默认 `deepseek-chat`，`IFG_DEEPSEEK_FAST` 覆盖）；`chat.strong` → deepseek（engine `deepseek-v4-pro`，model 默认 `deepseek-reasoner`，`IFG_DEEPSEEK_STRONG` 覆盖）；`embedding` → 本地 `hashed-256` 兜底；`asr` / `search` → mock。**没有云 Key 时 fast/strong 自动落 mock**，产品仍可完整跑通。

## 密钥：加密 at rest，永不回显

- `SecretStore`：AES-256-GCM；主密钥 `dataDir/keys/master.key`（`randomBytes(32)`、`0600`），作为 macOS Keychain 的本地兜底。
- 密文格式 `v1.<iv>.<tag>.<cipher>`（base64url 三段），解密校验 auth tag，坏密文返回 undefined 而非抛错。
- **轮换留痕**：旧 Key 的掩码引用写入 `provider_key_history`（actor + 时间，查询上限 50 条）。
- API 只返回 `hasKey` / `available` 布尔量，**任何端点都不回显密钥明文或密文**。

## 权限边界

- **member** 只能轮换 *private* 供应商的 Key；**shared 供应商、路由修改、probe、删除**一律 admin-only——否则 member 能把 admin 的 Key 指向自己的服务器。
- Profile 身份由**已验证 token** 绑定（`profileOf`），不信客户端可控的 `x-ifg-profile` 头。
- **probe** 会把存储的 Key 发往配置的 base URL，因此仅 admin 可触发：发一条 `ping`、`maxTokens: 8`、8 秒超时，返回 `latencyMs` 与 ≤40 字样本；mock 协议直接 ok。
- **删除供应商**会把指向它的所有路由重置为 `mock / local`——不留悬空路由；mock 本身不可删。

## 失败与降级：三种情形三种处理

| 情形 | 处理 |
| --- | --- |
| 请求被 abort / 超时 | **直接抛错**，不重试 mock——重试会掩盖取消、白烧一步 |
| 已流出部分文字后失败 | `provider_midstream`，`retryable: false` + `partialChars`；重放会重复文本，交给用户显式重试 |
| 尚未发字即失败 | mock 兜底完成本步，带 `fallback` 原因（≤300 字） |

每次兜底写 `provider.fallback` 事件；报告组装时统计其数量，>0 即在报告里标 `degraded`——**本地规则生成的分不冒充模型分**。幂等与断流的会话级处理见 [Agent Kernel 与会话](/architecture/agent-kernel)。