# Architecture Overview

> This page records **structure** and **invariants** only. Runtime data (document counts, store size, session counts) is returned live by `GET /kb/collections`, `GET /system/storage` and `GET /health`, and is never transcribed here.

## Layers

<div class="layer-stack">
  <div class="layer ui">
    <span class="layer-name">Client · React 19 + Vite 6</span>
    <div class="chips"><span>16 screens</span><span>fetch + SSE</span><span>Bearer profile token</span></div>
  </div>
  <div class="layer api">
    <span class="layer-name">Agent Host · Hono 127.0.0.1:8787 · single process</span>
    <div class="chips"><span>API + auth · 214 routes · PIN/scrypt · Idempotency-Key</span><span class="hot">Agent Kernel · 8 agents · 16 zod tools · event log / checkpoints / interrupts</span><span class="job">Background jobs · reindex worker · retention / inbox / audit</span></div>
  </div>
  <div class="layer cap">
    <span class="layer-name">Capabilities</span>
    <div class="chips"><span>Hybrid retrieval · FTS5 BM25 + vector RRF</span><span>Local ONNX embedding · Sync / Local / Async</span><span>Code sandbox · seatbelt · process group</span><span>Voice TTS/ASR · OCR / vision</span><span>Web search/fetch · MCP</span></div>
  </div>
  <div class="layer store">
    <span class="layer-name">Local storage · SQLite + files only</span>
    <div class="chips"><span>system.db · profiles / providers</span><span>shared.db · shared KB ACL</span><span>profiles/&lt;id&gt;/ · app.db + lineage.db</span></div>
  </div>
  <div class="layer ext">
    <span class="layer-name">External · egress with a key</span>
    <div class="chips"><span>Provider LLM / voice / OCR</span><span>MCP servers · Web</span><span>egress audit</span></div>
  </div>
</div>

The frontend talks to the server over `fetch` and **SSE** (Server-Sent Events), authenticated with a Bearer profile token. The server is a single-process Hono app, routes split by domain into `routes/*`, with `api.ts` handling only assembly and middleware. Colors encode layers: violet=client, indigo=Host/Kernel, sky=capabilities, green=local storage, amber=background jobs, rose=external egress.

For the **complete chain** from input to report (import → index → question → interview → score → report → provenance → consolidation) see [End-to-End Flow](/en/architecture/full-flow).

## Module map

| Module | Storage (tables) | API (main) | Key logic |
| --- | --- | --- | --- |
| **Auth / Profile** | `system.db`: `profiles` `profile_tokens` `audit` | `/profiles` `/profiles/:id/{unlock,lock,pin,reset-pin}` `/me` `/tokens` | scrypt PIN; HMAC profile token (`ver`/`jti`, rotatable & revocable); per-profile directory |
| **Providers / routing** | `providers` `provider_key_history` `capability_routes` | `/providers*` `/capability-routes/:key` `/probe` | Keys AES-256-GCM encrypted; members can't rewrite routes or probes; UI must warn when a key is set but the route still points at mock |
| **Sessions / interviews** | `app.db`: `sessions` `events` `runs` `checkpoints` `interrupts` `tool_calls` | `/sessions*` | append-only events; checkpoint recovery; pause/resume; first question up front, rest in background; topic dedup within a session |
| **Scoring / reports** | `report_versions` (hash+HMAC+meta) | `/versions*` `/rescore` `/citations/verify` | Judge panel median; failed runs marked `unavailable`; reports assembled only in `report-builder` |
| **Knowledge base (private)** | `kb_collections/documents/chunks/fts` `kb_eval_sets/runs` `web_snapshots` | `/kb/*` | Structure-aware chunking; FTS5 + vector RRF; URL/file/inbox import; eval recall/MRR; background reindex |
| **Topics (graph)** | `kb_topics` `kb_topic_sources` `kb_topic_merges` | `/kb/topics` (incl. `/rebuild`, `/merges*`, `/merge`, `PATCH /:id`) | Heading extraction → normalize & cluster → merge suggestions awaiting confirmation; `kind` separates technical topics from project narratives; rename/merge undoable |
| **Shared library** | `shared.db`: `shared_collections/documents/chunks/versions/acl/audit` | `/kb/shared/*` `/kb/collections/:id/{acl,transfer}` | `use/edit/admin`; revocation immediate; ownership transfer; audit CSV |
| **Resume** | `resumes` | `/resumes*` | PDF/DOCX/MD/TXT parsing; heading-less PDFs structured by a model (merged, not overwritten); version compare & activate |
| **OCR / vision** | `egress`, `events(vision.analyzed)` | `/ocr` `/vision/analyze` | Paginated OCR; vision results insertable into answers; configurable command fallback without a key |
| **Voice** | `settings.tts.*` `settings.asr.*` `recordings` | `/tts` `/asr/transcribe` `/asr/bench` | TTS/ASR only via real providers; missing key errors explicitly, never fakes text |
| **Code** | `tool_calls` + events | `/code/run` `/code/quota` `/code/pool` | Sandbox inherits only PATH/LANG/TMPDIR, HOME points at a temp dir, timeout & output caps hardcoded; Pyodide in an isolated subprocess |
| **Memory / review** | `memory_blocks` `facts` `episodes` `reflections` `learner_kp` `review_queue/log` `kp_snapshots` | `/memory*` `/review/wrong-book` `/heatmap` | Post-session consolidation; spaced repetition; wrong-book; ask the coach |
| **Web** | `web_snapshots` `egress` | `/kb/web/snapshots`, tools `web.search` / `web.fetch` | Forced allow/deny by `webTiming` |
| **Provenance** | `lineage.db`: `calls` `claims` `nodes` `edges` `payloads` | `/lineage/*` | outbox → projection; SAW/PRODUCED/CITES; citation verification; every conclusion leads back to source |
| **Models** | `models` | `/models/catalog` `/models/:id/{download,pause,activate}` | Recommended catalog; HF→mirror; resumable; auto-registers vector catalog on install |
| **MCP** | `mcp_servers` | `/mcp/servers*` `/mcp` | HTTP + stdio long connections; tool toggles; approval; audit |
| **Jobs / retention** | `job_runs` `retention_overrides` | `/admin/jobs*` `/settings/retention` | Daily cleanup + inbox sync + audit export; retryable on failure |
| **Observability** | `usage` `egress` `audit` | `/usage` `/egress` `/system/storage` `/admin/runtime/info` | Cost/budget; egress records; runtime probes |
| **CLI** | Same DBs (attached or `--standalone`) | — | `ifg doctor/sessions/verify/export/kb*/asr bench/judge calibrate/lineage gc` |

## Server file layout

```text
server/
  api.ts           middleware, error mapping, health, profile & MCP entry, mounts routes
  http.ts          shared deps: runtime, token issuance, profileOf, sessionDto, readJson
  routes/
    sessions.ts    start/answer/hint/pause/code/score/report/export
    knowledge.ts   private KB, topics, shared KB, eval sets, import, audit, background reindex
    runs.ts        run checkpoints, replay, SSE
    providers.ts   providers, capability routes, TTS/ASR settings, port
    provenance.ts  call chains, citations, lineage graph, redacted export JSON
    memory.ts      memory blocks, facts, reflections, review, resume
  interview/
    engine.ts      session state machine, per-question scoring, end & rescore, pause/resume, code run
    scoring.ts     the single entry for per-question scoring (panel, repair, failed → unavailable)
    report-builder.ts  the single report assembly point (shared by first score & rescore; fills derived fields before signing)
  capabilities/
    kb.ts                retrieval, embedding bridges, background reindex jobs
    kb-topics.ts         topic extraction: filter, normalize, cluster, kind decision
    kb-topics-store.ts   topic persistence, rebuild (idempotent), merge suggestions & undo
    resume-structure.ts  model structuring of PDF resumes (failure doesn't block import)
    async-embed.ts       dedicated-worker async embedding bridge (for reindex)
```

Each route module depends only on `http.ts`, with no cross-references; `register*(app)` mounts them in order in `api.ts`. This domain split keeps each route's responsibility clear and independently testable.

## Session lifecycle

```mermaid
flowchart TB
  S["start"] --> P["plan<br/>optional skip"]
  P --> Q1["first question"]
  Q1 --> Ask["ask it<br/>answerable"]
  Q1 -.->|"append under session lock"| BG["background fill<br/>remaining questions"]
  Ask --> A["answer"]
  A --> AS["analyze ∥ score"]
  AS -->|"followup (style-capped)"| Ask
  AS -->|"next"| Ask
  AS -->|"end"| R["report"]
```

Three design guarantees:

1. **The first question doesn't wait for all questions.** The first question is ready up front and the rest fill in in the background, so the user enters the interview immediately without waiting for full preparation.
2. **No repeated topic.** Planning and question generation both dedup by normalized topic (prefix match); duplicates are replaced with an unused topic first.
3. **Background generation stays consistent with new state.** Appending questions goes through `withSessionLock`, waiting for an in-progress scoring rather than returning 409; on host shutdown `engine.dispose()` stops the background immediately so the process exits cleanly.

See [Agent Kernel & Sessions](/en/architecture/agent-kernel).

## Data isolation (measured)

| Check | Result |
| --- | --- |
| New profile imports a private document | Visible to itself |
| Another profile reads that document list | **Not visible** |
| Another profile reads by session ID | **404** |
| File system | Each profile has its own `profiles/<id>/{app,lineage}.db` |
| Delete profile | Directory and DBs removed together, verified |
| Provider keys | Machine-shared but encrypted; API returns only `hasKey` |
| Profile creation response | Contains no `pin_hash`/`pin_salt` |

See [Provenance & Storage](/en/architecture/provenance-storage).

## Engineering quality

The system is guarded by **14 `verify` gates**: file-system health, privacy scan, lint, strict types, reachability, doc endpoint/claim checks, Mermaid parsing, i18n completeness, backend tests & coverage (272 tests, thresholds 75/60/65), frontend unit tests, 30 trajectory-invariant evals, and the frontend build. See [Testing & Gates](/en/reference/testing).

## Module deep-dive index

| Module | Deep dive |
| --- | --- |
| Data model & four-database isolation | [Data Model](/en/architecture/data-model) |
| Auth, tokens, keys & egress guards | [Auth & Security](/en/architecture/auth-security) |
| Lexical + semantic rescue retrieval | [Retrieval Pipeline](/en/architecture/retrieval) |
| Local embeddings, pooling & vector index | [Embedding & Vector Index](/en/architecture/embedding) |
| Topic extraction, clustering & merges | [Topic Graph](/en/architecture/topics) |
| 8 agents / 16 tools / event sourcing | [Agent Kernel & Sessions](/en/architecture/agent-kernel) |
| Judge panel, reports & signing | [Scoring & Reports](/en/architecture/scoring) |
| Voice / vision / web / MCP | [Capabilities](/en/architecture/capabilities) |
| Providers, routing & degradation | [Providers & Routing](/en/architecture/providers) |
| Shared collections, ACL & versions | [Shared Library & ACL](/en/architecture/shared-kb) |
| Memory consolidation, BKT & spaced review | [Memory & Review](/en/architecture/memory) |
| Provenance ledger & storage isolation | [Provenance & Storage](/en/architecture/provenance-storage) |
| Multi-language sandbox & quotas | [Code Sandbox](/en/architecture/sandbox) |
| Worker-based background rebuild | [Background Reindex](/en/architecture/reindex) |
| Full-chain timing | [End-to-End Flow](/en/architecture/full-flow) |
| All 214 routes | [API Reference](/en/reference/api) |