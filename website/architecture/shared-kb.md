# 共享库与 ACL

共享知识库是**跨 Profile 的团队协作面**：集合（collection）→ 文档 → 版本 → 片段，权限按 Profile 授予，审计逐动作留痕。私有库与共享库物理分表，检索时按权限合并。

## 存储与权限模型

| 表 | 职责 |
| --- | --- |
| `shared_collections` | 集合元数据 + `owner` |
| `shared_acl` | `(collection, profile) → permission` |
| `shared_documents` | 当前版本文档 |
| `shared_doc_versions` | 历史版本快照（含全文） |
| `shared_chunks` | 当前版本片段（FTS + 向量） |
| `shared_audit` | 逐动作审计 |

权限三档：

| 权限 | 能做 |
| --- | --- |
| `use` | 检索、读文档、看版本与 diff |
| `edit` | `use` + 导入文档、恢复版本 |
| `admin` | `edit` + 同步 inbox、改 ACL、转移所有权、删文档、重建索引 |

**撤权立即生效**：`permission()` 每次调用直读 `shared_acl`，无缓存——admin 移除某 Profile 后，它的下一次检索就读不到该集合。

两条所有权 invariant：

- **owner 必须保留 admin**：把 owner 降级为 use/edit 直接 400。
- **转移所有权双方都拿 admin**：仅 owner 或 admin 可发起；目标与旧 owner 的 ACL 都 upsert 为 admin，审计记 `acl.transfer`（含 from）。

## 版本：diff 与恢复

- 每次导入把旧全文存进 `shared_doc_versions`；单文档历史查询上限 50、单集合上限 200。
- `versionDiff` 用行级 diff（`lineDiff`）对比**历史版本 vs 当前全文**。
- `restoreVersion` 需要 edit/admin（use → 403）：以历史全文重新走导入（整篇替换），审计记 `restore`。恢复不是「回滚指针」，而是产生一个新的当前版本——历史链不断。

## 检索：共享腿的融合权重

共享库检索独立于私有库，融合权重不同：

```text
score = 0.55 × bm25_norm + 0.45 × cosine
```

（私有库救援式融合见 [检索管线](/architecture/retrieval)。）两库结果按调用者权限合并去重；无权限的集合在合并前就被过滤，不会漏进 Top-K。

## 审计与导出

每个写动作落 `shared_audit`：`reindex` / `sync` / `acl.update` / `acl.transfer` / `acl.remove` / `restore` / `delete`，带 actor、target、detail。

`GET /api/v1/kb/audit/export` 导出 CSV（上限 5000 行）：`at, actor, actor_name, action, collection, target, detail`——actor 名字由服务端解析，客户端伪造不了身份。

## 索引一致性

共享库只索引**当前版本**：导入即删旧片段重建 FTS 与向量；重建可走后台 jobs（见 [后台重建索引](/architecture/reindex)），审计 detail 区分同步/后台两种路径。