# A2A 互操作

MCP 让**模型**把 InterviewForge 当工具调用；A2A（Agent2Agent）让**另一个 agent**发现它、把任务交给它。两者的区别不是协议细节，而是复用方式：一个说 A2A 的 ATS 需要的是「卡片能发现、任务能轮询」，而不是一套私有 HTTP。

## 发现

```text
GET /.well-known/agent-card.json        主机卡：名称、版本、能力、技能
GET /.well-known/agents                 可委派智能体的索引
GET /.well-known/agents/planner.json    单个智能体的卡片
```

卡片是**公开**的——它说明这台主机能做什么，不说明谁可以调用；RPC 仍然需要 Profile token。

```json
{
  "name": "InterviewForge",
  "protocolVersion": "0.2.5",
  "capabilities": { "streaming": false, "pushNotifications": false },
  "skills": [{ "id": "run-interview", "name": "开始一场面试", "tags": ["interview", "hiring"] }]
}
```

`streaming` 与 `pushNotifications` 明确声明为 `false`：**没实现的不承诺**。一个撒谎的卡片比一个朴素的卡片更糟——客户端会按卡片写代码。

## 任务生命周期

一个 A2A task 就是一场面试：

```mermaid
sequenceDiagram
  participant C as 外部 Agent
  participant H as InterviewForge
  C->>H: message/send（"帮我面试一个后端候选人"）
  H-->>C: task · input-required · 第一题
  C->>H: message/send（作答）
  H-->>C: task · input-required · 下一题
  C->>H: message/send（最后一题作答）
  H-->>C: task · completed · artifacts[报告]
  C->>H: tasks/get（随时轮询）
```

- **`input-required`** 表示轮到候选人说话；同一个 `contextId` 的后续消息都当作作答。
- **`completed`** 的 `artifacts[0]` 是报告的精简 JSON（总分、结论、逐题、改进项），不是整个 transcript。
- **`tasks/cancel`** 会中止该会话在飞的 run，并把任务标为 `canceled`；已结束的任务返回 `-32002`。

任务落在 `a2a_tasks` 表（迁移 18），所以 `tasks/get` 在重连、重启后仍然有效——这正是轮询语义要的东西。

## 委派也是 A2A

Director 的 `delegate` 工具**不是**一个私有快捷方式：它构造标准 `message/send`，用 `metadata.agent` 指定目标，拿到的是一个真实 task。

```mermaid
flowchart LR
  D[Director] -->|delegate| T[A2A · message/send]
  T --> H[handleA2A]
  H --> K[kernel.start]
  K --> A[planner / question-smith / interviewer / coach]
  A -->|artifact| T
```

这样做的好处不是整洁，而是**约束**：Director 通过 `delegate` 能做的事，和外部 A2A 客户端能做的事完全一致；委派路径的回归会在对外接口的测试里暴露。

- RPC 逻辑在 `server/a2a-handler.ts`，与传输无关。
- HTTP 路由（`server/routes/a2a.ts`）与进程内客户端（`server/a2a-client.ts`）共用它。
- 白名单外的 agent 返回 `-32602`，不会被静默执行——**协议里写了个名字不等于授权**。

## 错误形状

JSON-RPC 2.0：

| code | 含义 |
| --- | --- |
| `-32600` | `jsonrpc` 不是 `"2.0"` |
| `-32601` | 未知方法 |
| `-32602` | 参数错误（缺 text part、agent 不在白名单、委派缺 sessionId） |
| `-32001` | 任务不存在 |
| `-32002` | 任务已结束，不能取消 |

## 边界

- 不实现流式：任务状态轮询即可；`message/stream` 返回 `-32601`。
- 一个 `contextId` 对应一场面试；并发多场请用不同 `contextId`。
- A2A 入口同样受 Profile 鉴权与并发上限约束（与 UI 一致）。
