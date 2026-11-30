# Data Model

Storage is **4 SQLite databases, 56 base tables + 2 FTS5 virtual tables**, all in WAL mode. Machine-wide state and Profile-level data live in separate databases; Profiles cannot see each other. The provenance ledger is its own database, trimmed by retention.

## The four databases

| Database | Scope | Contents |
| --- | --- | --- |
| `system.db` | machine | Profiles, tokens, providers, routes, model catalog, MCP servers, jobs, audit, admin settings (10 tables) |
| `shared.db` | machine | shared collections / ACL / documents / versions / chunks / audit + `shared_fts` (7 tables) |
| `profiles/<id>/app.db` | Profile | sessions, events, KB, resumes, memory, review, usage, evals, settings + `kb_fts` (31 tables) |
| `profiles/<id>/lineage.db` | Profile | provenance graph, call ledger, payloads, topic graph, idempotency keys (10 tables) |

`openProfileDbs` runs **additive migrations** on open (`migrateAppDb` adds columns, `ensureAppIndexes` adds indexes), so old databases upgrade without data loss; lineage's `claims.session_id` is likewise added at open.

## app.db: grouped by domain

| Domain | Tables |
| --- | --- |
| Sessions & event sourcing | `sessions` `events` `runs` `checkpoints` `interrupts` `tool_calls` `tool_approvals` `report_versions` |
| Knowledge base | `kb_collections` `kb_documents` `kb_chunks` `kb_meta` `kb_fts`(virtual) |
| Resumes | `resumes` |
| Memory & learner | `memory_blocks` `episodes` `facts` `reflections` `learner_kp` `kp_snapshots` |
| Review | `review_queue` `review_log` |
| Media & snapshots | `recordings` `web_snapshots` |
| Usage & egress | `usage` `egress` |
| Evals | `kb_eval_sets` `kb_eval_runs` |
| Operations | `settings` `retention_overrides` `lineage_outbox` |

Key designs:

- **`events` is append-only**; session state is an event projection, `sessions.state` a materialized view updated per field with CAS (see [Agent Kernel](/en/architecture/agent-kernel)).
- **`lineage_outbox` is a work queue, not a log**: the app transaction writes the outbox; once projected into lineage.db the **row is deleted** — the two databases converge via outbox, not distributed transactions.
- **`kb_meta` stores the index fingerprint** (engine + width + pooling), deciding vector staleness (see [Embedding & Vector Index](/en/architecture/embedding)).

## lineage.db: provenance and topics

| Table | Role |
| --- | --- |
| `nodes` / `edges` | provenance graph: SAW / PRODUCED / CITES edges (see [Provenance & Storage](/en/architecture/provenance-storage)) |
| `calls` | one ledger row per model/tool call |
| `claims` | report conclusions → evidence anchors (with session_id) |
| `payloads` | full prompt/output text, **trimmed by retention** (`IFG_PAYLOAD_RETENTION_DAYS`, default 90 days) |
| `kb_topics` / `kb_topic_sources` / `kb_topic_merges` / `kb_topic_proposals` | topic graph and merge lifecycle (see [Topic Graph](/en/architecture/topics)) |
| `idempotency_keys` | idempotency key → first result for expensive POSTs |

## system.db and shared.db

- system: `profiles` (role admin/member), `profile_tokens` (jti primary key), `providers` / `capability_routes` / `provider_key_history` / `models`, `mcp_servers`, `job_runs`, `audit`, `admin_settings`.
- shared: see [Shared Library & ACL](/en/architecture/shared-kb).

## Retention and cleanup

- **Payload retention**: lineage raw text is trimmed past its window while graph and ledger rows remain — the provenance chain stays intact, disk stays bounded.
- **Session retention**: `retention_overrides` exempts individual sessions; cleanup previews before confirming, and the confirmed count must equal the previewed count (a changed plan returns 409 asking for a re-preview).
- **Backup**: per-Profile bundles of app.db / lineage.db plus directory files; on restore, an undecryptable token secret is re-minted (see [Auth & Security](/en/architecture/auth-security)).


## Structure at a glance

```mermaid
flowchart TB
  subgraph sys["system.db (machine)"]
    P["profiles"]
    M["models"]
    ST["settings"]
  end
  subgraph shared["shared.db (cross-profile)"]
    SC["shared_collections"]
    SD["shared_documents"]
    SV["shared_doc_versions"]
    SA["shared_acl"]
  end
  subgraph prof["profiles/(id)/"]
    APP["app.db<br/>sessions · events · runs · topics<br/>memory · usage · review"]
    LIN["lineage.db<br/>calls · claims · citations<br/>nodes · edges · payloads"]
  end
  P --> APP
  P --> LIN
  P -.reads.-> SC
  APP -.cites.-> LIN
  classDef sysdb fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  classDef shdb fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef pdb fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  class P,M,ST sysdb
  class SC,SD,SV,SA shdb
  class APP,LIN pdb
```

<p class="fig-cap">Figure 1 · Four databases: machine scope, shared scope, one pair per profile</p>
