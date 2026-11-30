# 鉴权与安全

安全模型的前提是**单机本地服务**：绑定 127.0.0.1，所有请求先过主机/来源护栏，再过 Profile token 与角色。密钥加密 at rest，报告与 token 都用 HMAC + 常量时间比较。

## 入口护栏

- **Host 头白名单**：只接受 `127.0.0.1` / `localhost`，其余 403 `forbidden_host`——防 DNS rebinding 把本地服务暴露给网页。
- **Origin 白名单**：自身 origin + 开发端口（5178/5179）+ 8787；跨源请求拒之门外。
- **bodyLimit**：请求体上限在中间件层强制，超大上传不会拖垮宿主。
- 内部错误细节只进宿主日志（按 requestId 关联），响应不泄露堆栈。

## PIN 与 Profile token

**PIN**：`scryptSync(pin, salt, 32)` 派生 + `timingSafeEqual` 比较；**重置 PIN 会 `token_version + 1`**，所有已发 token 立即失效。

**Profile token**（`ProfileAuth`）：

```text
token = base64url(payload) + "." + HMAC-SHA256(payload, secret)
payload = { sub, iat, exp, jti, ver }
```

- secret 为 `randomBytes(32)`，**加密存于 system.db 设置项**（密钥文件见 [供应商与路由](/architecture/providers)）；若备份恢复到另一台机器解不开，**重铸新 secret 并清空 `profile_tokens`**——旧设备 token 失效、数据不动，重新解锁即可。
- TTL = `max(1, profileTokenTtlHours) × 3600`（默认 12 小时）。
- `profile_tokens` 以 `jti` 为主键，记录 issued/expires/revoked/user_agent/ip/last_seen；`last_seen` 懒更新（至多每分钟一次），簿记失败不影响请求。

**verify 五道关**：签名 `timingSafeEqual` → `exp` 未过期 → Profile 存在 → `ver` 与当前 `token_version` 一致 → `jti` 未撤销。任一不过即 null。

**设备管理**：`listTokens` 列设备；`revokeDevice(jti)` 撤单台；`rotate` / `revoke` 提升 version 并撤全部；`POST /api/v1/auth/tokens/:jti/revoke` 供 UI 调用。

## 身份绑定与角色

- `profileOf` 只认**已验证 token 绑定的 Profile**；客户端 `x-ifg-profile` 头与绑定不符 → 403。头永远不能单独授予身份。
- 开发模式 `IFG_REQUIRE_PROFILE_TOKEN=0` 允许脚本按头选 **member** Profile；**点名 admin 必须持有已验证 token**，否则 403。
- **admin-only**：供应商/路由修改、probe、删除供应商、retention、后台 jobs、审计导出；member 只能轮换 private 供应商 Key。共享库的 use/edit/admin 三档见 [共享库与 ACL](/architecture/shared-kb)。

## 密钥、签名与出网

| 面 | 机制 |
| --- | --- |
| 供应商 Key | AES-256-GCM at rest，`master.key` 0600；API 只回 `hasKey` |
| 报告 | sha256 哈希 + HMAC-SHA256 签名，`timingSafeEqual` 校验（[评分与报告](/architecture/scoring)） |
| 联网 | SSRF 护栏 + 逐跳重定向复检（[能力层](/architecture/capabilities)） |
| 代码执行 | seatbelt / 资源限制沙箱（[代码沙箱](/architecture/sandbox)） |
| 出网 | `egress` / `capability_routes` 账本：谁、何时、向哪、花多少 |

## 审计

三条审计线互不替代：系统级 `audit`（admin 动作、Key 轮换、Profile 增删）、共享库 `shared_audit`（逐动作）、工具级 `tool_calls` + `tool_approvals`（MCP 审批与调用）。导出 CSV 时 actor 名字由服务端解析，客户端伪造不了身份。


## 结构总览

```mermaid
flowchart TB
  REQ["请求"] --> G1{"主机 / 来源护栏<br/>127.0.0.1 · Origin"}
  G1 -- 不通过 --> X1["403"]
  G1 -- 通过 --> G2{"Profile Token<br/>HMAC + 常量时间比较"}
  G2 -- 无效 / 过期 --> X2["401 invalid_profile_token"]
  G2 -- 有效 --> G3{"角色够吗<br/>admin / member"}
  G3 -- 不够 --> X3["403 forbidden"]
  G3 -- 够 --> OK["进入路由<br/>按 profileId 打开独立库"]
  OK --> DB[("profiles/(id)/app.db<br/>lineage.db")]
  classDef deny fill:#f43f5e1a,stroke:#f43f5e,stroke-width:1.5px
  classDef gate fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef ok fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class X1,X2,X3 deny
  class G1,G2,G3 gate
  class OK,DB ok
```

<p class="fig-cap">图 1 · 一道请求要过的三道门</p>
