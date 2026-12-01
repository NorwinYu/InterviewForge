# Agent Kernel & Backend

This document describes the local Agent Kernel behind InterviewForge: how it is wired, what is real today, and how it maps to the technical design document (v0.4).

The UI in `src/` talks to the local host for every piece of business data — there is no demo dataset in the frontend. The backend in `server/` is a **running, persistent, tool-using agent system** with an event log, checkpoints, provenance, memory and an HTTP/SSE API. It calls a real OpenAI-compatible or Anthropic endpoint when a key is configured and falls back to a deterministic offline model otherwise.

---

## 1. Run it

```bash
# terminal 1 — UI (Vite; prints its own port, 5178 preferred)
pnpm dev

# terminal 2 — Agent Host + API (http://127.0.0.1:8787)
pnpm server
```

Or run both:

```bash
pnpm dev:all
```

The UI proxies `/api` to `127.0.0.1:8787`. Open **Agent kernel** in the sidebar (`/#/kernel`) to start a real run and watch the event stream. Without an API key the host uses `MockProvider` — a deterministic, offline model that still exercises the full loop: tool calls, retrieval, context assembly, interrupts, scoring, provenance and memory.

Headless demo:

```bash
pnpm ifg demo
```

It creates a session, runs Planner → Question Smith → Interviewer → Turn Analyst → Judge → Coach → Memory Curator, and prints the report and provenance summary.

Tests and evaluation:

```bash
pnpm verify          # 14 gates: fs health, privacy, lint, types, a11y, docs check/claims/review, mermaid, i18n, coverage, web tests, eval, build
pnpm test:coverage   # 241 backend tests
pnpm test:server     # kernel, provenance, pause/resume and token tests
pnpm eval            # 30 deterministic trajectory checks
pnpm smoke           # temporary host + real browser, 5 checks
pnpm e2e             # browser walk of 10 user-facing flows
```

`server/eval.ts` runs three deterministic trajectories (fundamentals, project, mixed) and checks context isolation (the interviewer never sees key points or the reference answer), candidate-event leakage, citation validity, per-role separation, tool calls and provenance graph integrity. It exits non-zero on any failure.

Data lives in `~/.interviewforge` by default (`IFG_DATA_DIR` overrides):

```text
~/.interviewforge/
├─ system.db                 # profiles, providers, routes, audit
├─ keys/master.key           # 32-byte AES-256-GCM key (0600)
└─ profiles/<id>/
   ├─ app.db                 # business DB: sessions/events/runs/kb/memory/usage
   └─ lineage.db             # provenance graph, calls, claims, payloads
```

A fresh install has **no Profiles**: the first person to open the UI creates the admin account
(首次设置). Seeded demo Profiles (`lin` admin / PIN `1234`, `chen` member) exist only when
`IFG_SEED_DEMO=1` is set — the test suite, `pnpm smoke`, `pnpm e2e` and the screenshot scripts
do that; a real host does not.

> The native SQLite binding is compiled by `scripts/setup-sqlite.mjs` during `pnpm install` (with LTO disabled, which current Apple command-line tools require). It needs Xcode Command Line Tools on macOS.

---

## 2. Architecture

```text
Web UI / Kernel console / CLI / MCP (future)
        │  REST + SSE
        ▼
Agent Host (Hono, 127.0.0.1)
        │
        ▼
Agent Kernel ─────────────────────────────────────────────┐
  Agent Loop          Session Graph       Subagents        │
  Context Engine      Tool Runtime        Skill Loader     │
  Policy / Guardrails Hooks               Memory Manager   │
  Event Log + Checkpointer                Provenance Ledger│
  Model Router                                            │
        │                                                  │
        ├── Provider Gateway ── OpenAI Chat / Anthropic Messages / Mock
        ├── Capabilities ────── KB (FTS5 + vectors), résumé, memory, code
        └── Storage ─────────── app.db + lineage.db per Profile
```

### 2.1 Agent Loop

`server/kernel/kernel.ts` implements the loop from §4.3:

```ts
while (step < maxSteps) {
  policy.assertBudget(...)                    // steps, tokens, cost
  const { messages, manifest } = context.assemble(def, state, task)
  const result = await gateway.stream(...)    // text deltas, tool calls
  ledger.recordCall(manifest, request, result) // provenance
  checkpoint.save(state, messages, step)
  if (!result.toolCalls.length) break          // interactive → interrupt
  for (const call of result.toolCalls) {
    hooks.preToolUse(call)
    const out = await tools.execute(call)      // zod validation, timeout, idempotency
    hooks.postToolUse(call, out)
    appendToolResult(call, out)                // refs enter the next manifest
  }
}
```

Implemented guards:

- **Budget** — max steps, per-session token/cost ceilings, 60s per model call.
- **Tool safety** — per-agent allowlist, zod schema validation, 20s timeout, `callId` idempotency, repeated-call guard, result clipping hook.
- **Interrupt** — interactive agents end a turn with `interrupt.requested` (`await_answer`); the run and its checkpoint are persisted.
- **Checkpoint** — written after every model step and every tool result; event-sourced state can be replayed.
- **Visibility** — every event carries `audience: candidate | debug`; the SSE gateway filters before sending, not in the client.

### 2.2 Session Graph

`server/interview/graph.ts` defines the legal deterministic transitions:

```text
planning → round → (round | paused | judging)
paused → round | ended
judging → coaching → consolidating → ended
```

`InterviewEngine` (`server/interview/engine.ts`) drives the graph:

1. **Planning** — Planner (strong tier, tools: kb.search, resume.read, memory.search) returns a structured `InterviewPlan`.
2. **Question Smith** (outputs validated: stem, type, difficulty, ≥2 key points, sources, reference answer); **Planner** plan items validated; **Judge** scores normalized when invalid; **Coach** reports normalized when invalid; **Turn Analyst** and **Memory Curator** output normalized when invalid — one isolated run per item; asks the KB for grounding, returns `Question` with key points, reference answer and sources.
3. **Round** — Interviewer streams one question (with a KB tool call), creates `await_answer`.
4. **Answer** — Turn Analyst reads the rubric and answer, returns coverage/action/direction. Policy decides follow-up vs next.
5. **Judging** — Judge gets question + rubric + answer + code results, returns scored key points with evidence; citations are checked against the judge's context manifest.
6. **Coaching** — Coach produces the report.
7. **Consolidating** — Memory Curator extracts an episode/facts/reflection; code updates the learner model, review queue and snapshots.

The Interviewer never receives `referenceAnswer` or `keyPoints`; the Turn Analyst does. This is the structural answer-leak prevention from §4.4.

### 2.3 Context Engine

`server/kernel/context.ts` assembles layers and a **context manifest**:

| Layer | Content | Used by |
| --- | --- | --- |
| L0 | Kernel rules (untrusted data, citation IDs, secrets) | all |
| L1 | Agent definition | all |
| L2 | Activated Skill body (fundamentals / project / coding) | Interviewer, Question Smith |
| L2m | Core memory blocks + relevant memories, résumé | Planner, Interviewer, Coach |
| L3 | State card: phase, index, remaining time, follow-ups | all |
| L4 | Recent answers, answer excerpts | Interviewer, Analyst, Judge |
| L5 | Tool results and `TASK_JSON` | all |

Every reference that appears in the prompt is recorded in the manifest. Tool results contribute `K`/`R`/`A` refs on the next turn. `state_card` is computed by code, never inferred from chat history.

### 2.4 Agents & tools

Agents: `director`, `planner`, `question-smith`, `interviewer`, `turn-analyst`, `judge`, `coach`, `memory-curator` (`server/kernel/agents.ts`).

Tools (`server/kernel/tools.ts`):

| Tool | Kind | Notes |
| --- | --- | --- |
| `kb.search` | read-only | FTS5 + local embeddings hybrid search, returns `K` refs |
| `kb.read` | read-only | full chunk by ref |
| `resume.read` | read-only | structured résumé / a project, returns `R` refs |
| `memory.search` | read-only | relevance × recency × importance |
| `question.next` | read-only | current stem only — no reference answer |
| `notes.write` | write | interviewer's private notes |
| `round.close` | write | close the current question |
| `code.run` | sandbox | Python subprocess with timeout and test harness |
| `memory.propose` | write | curation proposal (post-session) |
| `ui.present` | UI | whitelisted component intent |

Skills are directories with `SKILL.md` frontmatter and a `rubric.yaml`; `server/kernel/skills.ts` reads only metadata at startup and loads the body when a session activates the skill.

### 2.5 Model gateway

`scripts/provider-e2e.mjs` (parameterised: `--protocol openai|anthropic`, or `IFG_E2E_BASE_URL`/`IFG_E2E_KEY`/`IFG_E2E_MODEL` for a real endpoint) provides the end-to-end adapter + routing check and cleans up after itself that the OpenAI adapter, streaming SSE parsing, tool-less JSON responses and per-session service routing all work against a live HTTP endpoint.

`server/providers/`:

- `gateway.ts` — resolves `chat.fast/strong/cheap` from `capability_routes`, picks a provider, falls back to mock on missing key/error, records egress and usage at the kernel.
- `openai.ts` — Chat Completions with SSE streaming, tool calls, usage.
- `anthropic.ts` — Messages with SSE streaming and tool use.
- `mock.ts` — deterministic offline model. It emits real tool calls for `kb.search`, parses the task JSON, and produces structured plan/questions/analysis/judgement/report, so the whole architecture is exercised without a network.

Configure a key:

```bash
export DEEPSEEK_API_KEY=sk-...
pnpm server
```

The seed will route `chat.fast` → `deepseek-chat` and `chat.strong` → `deepseek-reasoner` when the key is present. Keys can also be written through `PUT /api/v1/providers/:id`; values are encrypted with AES-256-GCM and never returned by the API. `IFG_MOCK=1` forces offline mode.

### 2.6 Storage & provenance

- **Event log** — `events(seq, session_id, run_id, audience, type, at, payload)`; all state is a projection. `GET /sessions/:id/events` streams by `Last-Event-ID` and filters by audience.
- **Runs / checkpoints** — each agent run and step is persisted; `checkpoints` stores state + message/tool state for recovery. On boot, `running` runs become `interrupted`.
- **Outbox projection** — lineage ops are written to `lineage_outbox` in `app.db`, then projected to `lineage.db` idempotently (immediate plus a background sweeper). The graph model is nodes (`LlmCall`, `Artifact`, `Claim`, `Source`, `Document`) and edges (`SAW`, `PRODUCED`, `CONTAINS`, `CITES`).
- **Citation validation** — a claim's source must appear in the producing call's context manifest; otherwise it is recorded as `invalid` and the claim is downgraded. `POST /sessions/:id/verify-citations` (returns verified/partial/unsupported, per-question counts and coverage; persists coverage into the latest report version) runs an entailment pass over the claims against the source chunks.
- **Memory** — core blocks are read into context; facts have validity windows; the curator writes episode/facts/reflection after the session; the learner model is updated by code from key-point hits, never by the model.

### 2.7 Profiles & isolation

The host writes `~/.interviewforge/host.json` (`port`, `host`, `pid`, `profile`, short-lived `token`, `tokenExpiresAt`) on startup and removes it on shutdown. The `ifg` CLI uses it for attached mode.

Each Profile gets its own `app.db` and `lineage.db` directory, and all SQLite files carry `user_version = 1`. Restore accepts only a tar.gz containing the active Profile directory, checks both database versions, keeps a timestamped backup of the previous directory, and reopens the Profile runtime. `ProfileStore` is constructed per request scope; there is no API to query another Profile's DB. Shared knowledge lives in `shared.db` with `shared_collections`, `shared_acl`, `shared_documents`, `shared_chunks` and `shared_fts`; the service filters every search/read/write by the requesting Profile's ACL (`use`, `edit`, `admin`). Admins can manage members from the Knowledge page or the ACL endpoints; only the owner is guaranteed to retain `admin`. Shared imports and ACL changes are written to `shared_audit` and exposed through `GET /kb/audit`, `GET /kb/audit/export` (CSV); the UI filters by action. Admins can rebuild shared FTS5 + embeddings with `POST /kb/shared/reindex`. `GET/PUT /settings/inbox` configures the Profile inbox path and `inbox.include` / `inbox.exclude` globs and returns the watched directories; `POST /kb/sync` and `POST /kb/shared/sync` incrementally import Markdown/TXT files from the Profile/shared inbox directories and skip unchanged content hashes. Admin operations are in `system.db` with an `audit` table exposed through `GET /admin/audit` (`limit`, `offset`, `q`, `from`, `to`), `GET /admin/audit/export` (CSV), `POST /admin/audit/export-job`, `GET /admin/exports`, `GET /admin/exports/:name` and rendered in the Admin page. PINs use scrypt.

Unlock issues a stateless **Profile token**: `base64url(payload).HMAC-SHA256`, payload `{sub, iat, exp, jti, ver}`, signed with an encrypted secret in `system.db`. `ver` is checked against `profiles.token_version`, so rotation/revocation invalidates every earlier token. Each issue also writes a `profile_tokens` device row (`user_agent`, `ip`, `issued_at`, `expires_at`, `revoked_at`); individual devices can be revoked without invalidating the rest. The API accepts `Authorization: Bearer <token>` (or `x-ifg-profile-token`) and rejects a token used against another Profile. Profile tokens are mandatory by default for every scoped route and `/mcp`. Set `IFG_REQUIRE_PROFILE_TOKEN=0` only for local script/dev mode; then requests without a token fall back to `x-ifg-profile`. A supplied but invalid/revoked token is always rejected.

---

## 3. HTTP API (implemented)

Base: `/api/v1`. Local-only host check; optional `IFG_REQUIRE_TOKEN=1` with `x-ifg-token`; Profile token via `Authorization: Bearer` or `x-ifg-profile-token`.

| Area | Endpoints |
| --- | --- |
| JD | `POST /jd/analyze` — deterministic resume/JD keyword match and gap suggestions; gaps become Planner `jdFocus` items |
| Health / agents | `GET /health`, `GET /agents`, `GET/POST /profiles`, `GET/PUT /admin/settings` (safe allowlist incl. `costBudgetUsd`, `asrCommand`, `embedCommand`), `GET /admin/runtime/info`, `POST /admin/runtime/probe` (`asr` / `embed` / `tts`), `PATCH/DELETE /profiles/:id`, `POST /profiles/:id/unlock`, `POST /profiles/:id/reset-pin`, `GET /profiles/:id/export`, `POST /profiles/:id/restore`, `GET /auth/me`, `GET /auth/tokens`, `POST /auth/tokens/:jti/revoke`, `POST /auth/rotate`, `POST /auth/revoke` |
| Sessions | `GET/POST /sessions`, `GET /sessions/:id`, `GET /sessions/:id/options` |
| Session flow | `POST /sessions/:id/answers`, `/hints`, `/code`, `/pause`, `/resume`, `/end` |
| Events | `GET /sessions/:id/events?audience=candidate|debug&fromSeq=` (SSE, `Last-Event-ID`) |
| Reports | `GET /sessions/:id/report`, `GET /sessions/:id/timeline`, `POST /sessions/:id/verify-citations` (returns verified/partial/unsupported, per-question counts and coverage; persists coverage into the latest report version), `GET /sessions/:id/versions`, `GET /sessions/:id/versions/:version`, `GET /sessions/:id/versions/compare`, `GET /sessions/:id/versions/:version/verify`, `POST /sessions/:id/versions/:version/activate`, `POST /sessions/:id/rescore` |
| Runs | `POST /runs`, `GET /runs/:id`, `GET /runs/:id/events`, `POST /runs/:id/resume|cancel` |
| MCP | `POST /mcp` (JSON-RPC 2.0), `GET /mcp` (discovery) |
| Code pool | `GET /code/pool`; `IFG_WARM_WORKERS` (default 1) keeps a pre-loaded worker ready |
| Code quota | `GET /code/quota`, `POST /code/quota/reset`; `IFG_CODE_MAX_RUNS`, `IFG_CODE_WINDOW_MS`, `IFG_CODE_MAX_CONCURRENT` |
| Code sandbox | 候选代码在**独立进程组**里跑（超时连同子进程一起杀），环境变量只保留 `PATH/LANG/TZ/TMPDIR`，`HOME` 指向临时目录；macOS 上再套一层 seatbelt：**禁网** + **禁止读写 Profile 数据目录**（含 realpath 变体），解释器/编译工具链照常工作。`GET /code/languages` 返回 `sandbox{enabled,kind}`，`IFG_SANDBOX=off` 可关（调试），`IFG_SANDBOX=require` 让缺失机制变成硬错误 |
| Session retention | 保留策略里的 `session` 默认关闭；开启后每日作业清理「完成后超过 N 天」的场次。**锁定的场次与进行中的场次永不清理**；手动清理走「先预览 → 确认数必须与预览一致」（`GET/POST /sessions/cleanup`，CLI `ifg sessions prune --days N [--apply]`） |
| Session concurrency | `IFG_MAX_CONCURRENT_SESSIONS`（默认 4）；超出返回 429 `too_many_sessions`。每场面试各自可能花预算并占用一个 provider 请求，per-session 锁表达不了这个上限 |
| ASR glossary | `GET/PUT /settings/asr-glossary`; `POST /asr/transcribe` returns `corrections[]` |
| ASR bench | `GET /asr/bench?dir=`, `POST /asr/cer` (Levenshtein CER) |
| Web | `web.search` (Bing HTML by default, `IFG_SEARCH_ENDPOINT` override), `web.fetch` (stores `web_snapshots`, records egress), `GET /web/snapshots`, `GET /web/snapshots/:id` |
| Embeddings | `GET /embed/info`, `POST /embed` (local ONNX bge-m3-compatible runtime + sync worker bridge for KB);  `IFG_EMBED_CMD` optional local embedding command (stdin text → JSON vector); default hashed vectors after KB reindex |
| Knowledge | `GET /kb/collections` (private + ACL-visible shared), `GET /kb/search`, `GET /kb/refs/:id`, `POST /kb/eval` (recall@k/MRR), `GET/POST/DELETE /kb/eval/sets/:id`, `POST /kb/eval/sets/:id/run`, `POST /kb/import`, `GET /kb/documents/:id/chunks`, `DELETE /kb/documents/:id`, `GET /kb/collections/:id/acl`, `PUT|DELETE /kb/collections/:id/acl/:profileId`, `GET /kb/audit`, `GET /kb/audit/export` (CSV); the UI filters by action, `POST /kb/reindex`, `POST /kb/sync`, `POST /kb/shared/sync`, `POST /kb/shared/reindex`, `GET/POST /kb/shared/documents`, `GET /kb/shared/documents/:id/chunks`, `GET /kb/shared/versions`, `GET /kb/shared/versions/:id/diff`, `GET /kb/shared/documents/:id/history`, `POST /kb/shared/versions/:id/restore`, `DELETE /kb/shared/documents/:id` |
| Résumé / memory | `GET /resumes`, `/resumes/current`, `GET /resumes/:id`, `POST /resumes`, `POST /resumes/import` (multipart MD/TXT/PDF/DOCX), `GET /resumes/compare`, `POST /resumes/:id/versions`, `PATCH /resumes/:id`, `POST /resumes/:id/activate`; `GET /memory?sessionId=&limit=&offset=` (returns `reviewTotal` / `reviewLogTotal`), `GET /memory/search`, `GET /heatmap`; `PATCH /memory/blocks/:id`, `POST /memory/reflections`, `POST /memory/review/:id`; session consolidation adds up to two JD gaps to `review_queue` |
| Provenance | `GET /lineage/export` (sanitized), `GET /lineage/calls`, `/lineage/claims`, `/lineage/stats`, `/lineage/graph`, `/lineage/nodes/:id`, `/llm-calls/:id` |
| Providers | `GET/POST /providers`, `PUT/DELETE /providers/:id`, `POST /providers/:id/probe`, `GET /providers/:id/key-history`, `PUT /capability-routes/:key` |
| MCP client | `GET/POST /mcp/servers`, `PATCH/DELETE /mcp/servers/:id`, `POST /mcp/servers/:id/probe`, `PUT /mcp/servers/:id/tools/:tool`, `POST /mcp/servers/:id/call` (audited), `POST /mcp/servers/:id/call`, `GET /approvals`, `POST /approvals/:id/approve|reject` |
| Ops | `GET /usage?since=` (by agent / day / session + budget) , `/egress`, `/admin/audit`, `/models`, `POST /code/run` |
| Retention | `GET/PUT /settings/retention`, `POST /admin/retention/run`, `GET /admin/jobs?limit=&job=`, `POST /admin/jobs/:id/retry`, `POST /admin/jobs/run`, `POST /admin/jobs/inbox` |
| Models | `GET/POST /models`, `POST /models/:id/download|pause`, `DELETE /models/:id` |
| Voice | `POST /asr/transcribe` (JSON text or multipart audio; OpenAI Whisper when `OPENAI_API_KEY` is set, mock fallback) |

MCP discovery and a tool call:

```bash
curl -s http://127.0.0.1:8787/mcp | jq

curl -s http://127.0.0.1:8787/mcp \
  -H 'content-type: application/json' -H 'x-ifg-profile: lin' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools[].name'

curl -s http://127.0.0.1:8787/mcp \
  -H 'content-type: application/json' -H 'x-ifg-profile: lin' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"start_interview","arguments":{"type":"fundamentals","counts":{"fundamentals":1,"project":0,"coding":0}}}}' | jq
```

`scripts/mcp-check.mjs` runs the full `initialize → tools/list → start_interview → submit_answer → get_report → search_kb` flow.

Example: run a complete interview from the shell:

```bash
SID=$(curl -s -X POST http://127.0.0.1:8787/api/v1/sessions \
  -H 'content-type: application/json' -H 'x-ifg-profile: lin' \
  -d '{"config":{"type":"mixed","counts":{"fundamentals":1,"project":1,"coding":0}}}' \
  | jq -r .sessionId)

curl -sN "http://127.0.0.1:8787/api/v1/sessions/$SID/events?audience=debug" &

curl -s -X POST "http://127.0.0.1:8787/api/v1/sessions/$SID/answers" \
  -H 'content-type: application/json' -H 'x-ifg-profile: lin' \
  -d '{"text":"结论先行：本地消息表记录双写任务……"}' | jq '{done, phase:.state.phase}'

curl -s "http://127.0.0.1:8787/api/v1/sessions/$SID/report" | jq '.report | {score, verdict}'
```

---

## 4. Design mapping

| Design | Backend implementation |
| --- | --- |
| §4.2 Kernel components | `server/kernel/*` (loop, context, tools, policy, hooks, provenance, skills, agents) |
| §4.3 Agent Loop | `kernel.ts` |
| §4.4 Multi-agent topology | `agents.ts` + per-role runs; Interviewer/Analyst/Judge separation |
| §4.5 Session graph & persistent execution | `interview/graph.ts`, `interview/engine.ts`, event log, checkpoints |
| §4.6 Interrupt/resume | `interrupts` table, `interrupt.requested`, session pause/resume, run recovery on boot |
| §4.7 Tools & MCP | Tool runtime, per-agent allowlists, an MCP JSON-RPC server (`/mcp`), an MCP client for external HTTP servers (`mcp.list` / `mcp.call`), and an approval queue for high-risk calls, and `web.search` / `web.fetch` with local `web_snapshots` and `W` refs |
| §4.8 Rubrics | `loadRubric` / `rubricPrompt` parse `rubric.yaml` and inject weighted, locale-aware dimension labels into the skill context |
| §4.8 Skills | `server/skills/*`, frontmatter + rubric loader |
| §4.9 Context engineering | layered prompt, state card, context manifest, L5 tool refs |
| §4.10 Memory | core blocks, facts with validity, episodes, reflections, learner model, review queue |
| §4.11 Policy & guardrails | budgets, follow-up decision, tool allowlists, untrusted wrapping |
| §4.12 Hooks | `hooks.ts` pre/post tool use |
| §4.13–4.14 Events | audience-tagged events, SSE with `Last-Event-ID` |
| §5 Ports | 8 capability routes incl. `rerank` (lexical fallback + `IFG_RERANK_CMD`) and `ocr` (`IFG_OCR_CMD`, used by résumé and KB image import); admin settings keys `rerankCommand` / `ocrCommand` apply at boot and on save |
| §5 Providers | protocol adapters (OpenAI-compatible + Anthropic Messages) + capability routing + mock fallback; `scripts/provider-e2e.mjs` verifies both against local SSE stubs |
| §7 Provenance | outbox → lineage.db, SAW/PRODUCED/CONTAINS/CITES, invalid-citation handling |
| Report history | `report_versions` stores every report; judge + coach can re-score without touching the event log, and `versions/compare` returns score/type/dimension/question/key-point diffs plus a deterministic change summary, model and citation coverage |
| §6.1 ACL | shared collections with `use`/`edit`/`admin`, immediate revocation, ownership transfer, audit + CSV export |
| §6.1 Retrieval eval | `POST /kb/eval`, `/kb/eval/sets`, `ifg kb eval` (recall@k / MRR / hit-rate) with persisted golden sets |
| §6.5 Code runtime | Pyodide sandboxed child process (512 MB cap, hard timeout), warm pool, per-Profile quota (`/code/quota`) |
| §6.6–6.8 Voice | local/OpenAI ASR adapters, deterministic term correction + glossary, CER/term/latency bench, macOS `say` / command TTS |
| §6.14 Locale | session `locale` flows to skills (`i18n/<locale>.md`), rubric labels, prompt task and the mock question/report banks |
| §6.15 Models | resumable downloads, checksum install, `POST /models/:id/activate` wiring ONNX embeddings or an ASR `run.sh` |
| §8 Storage | system/app/lineage SQLite per profile; WAL; per-Profile retention overrides and cleanup; daily job scheduler; resumable model file downloads; multi-version résumé storage and PDF/DOCX text extraction |
| §9 API | aligned REST + SSE surface |
| §12 Judge calibration | `POST /eval/judge`, `ifg judge calibrate`, and a report trace-tab panel (MAE / bias / Spearman) |
| §12 Judge panel | `services.judgePanel` (1–3) → median + spread stored in `QuestionScore.meta.panel` |
| §12 Session cap | `Policy.maxSessionCostUsd`, set from `sessionBudgetUsd` at boot and on save, enforced every step |
| §12 Budget | system default plus per-Profile override (`/settings/budget`), shown in the usage panel |
| §12 Evaluation | `server/eval.ts`: trajectory checks for leakage, citations and graph integrity |

---

## 5. What is intentionally not production-ready

| Area | Status | Notes |
| --- | --- | --- |
| Local ASR | removed | Voice is DeepSeek `/v1/tools/asr` only (same key as chat); `asrCommand`/whisper gone |
| Embeddings | real but small | `bge-small-zh-v1.5` ONNX (512d) installed; reindex 1147 chunks ≈ 53s; catalog also offers `bge-base-zh-v1.5` (768d, ≈98 MB) |
| Rerank | fallback only | lexical overlap unless `IFG_RERANK_CMD` is set |
| OCR | real, opt-in | DeepSeek `/v1/tools/ocr` (default off; per-import toggle) + `IFG_OCR_CMD` fallback |
| TTS | real | DeepSeek `/v1/tools/tts` on click, first-use cost prompt; macOS `say` only as no-key fallback |
| Cost accounting | approximate | public list prices in `config.ts`, override with `IFG_PRICING`; `ifg usage recalc` fixes history |
| Profile budget | enforced | start/answer/hint/rescore/coach/end return `402 budget_exceeded` once lifetime spend ≥ limit; `/usage.budget` exposes limit/spent/remaining |
| Provider scope | enforced | private providers masked for members at gateway + `/providers` + media endpoints |
| Judge panel | full | `services.judgePanel` 1–3 with median scoring and a UI toggle in new-interview |
| PDF export | server-side | `/report.html` + `/report.pdf` (headless Chromium), plus browser print |
| Rate limiting | basic | `fetchWithRetry` backoff + per-provider token bucket (`IFG_PROVIDER_QPS`, default 20/s); PIN unlock locks after 5 misses |
| Import/restore | full | `ifg export` (tar.gz, embeds PIN) + `ifg import` (--force, keeps existing role/PIN) round-trip; bundles are schema-version + integrity checked before any file moves, and the profile directory is swapped atomically (old dir kept until the swap succeeds) |
| Coding runtime | python/js/cpp/java | all four: function / class / stdin; stress cases for complexity; non-unique answers validated semantically (`two_sum`) |
| Multi-Profile identity | reconciled | shell re-reads the live Profile row on mount (rename/onboarding reflected after reload) |
| Cost/concurrency at scale | untested | single-user local deployment so far |
| Sandbox | child process + caps | Pyodide sandboxed child process, 512 MB, timeout, quota, warm pool — not a hardened multi-tenant sandbox |
| MCP | HTTP + stdio | long-lived stdio sessions, no stdio multiplexing across servers |

## 6. Next steps

Done since the first draft: `ifg import`, DeepSeek OCR/TTS adapters, `judgePanel` toggle in the new-interview UI, server-side PDF export, session-level cost/token budgets (`kernel/policy.ts`), provider retry/backoff (`fetchWithRetry`), per-provider QPS cap and provider `scope` enforcement (private providers resolve to Mock for members).

Still open:

1. Per-Profile (cross-session) budget — today the budget is per session.
2. A cross-provider aggregate rate cap — the token bucket is per provider, so N configured providers can emit N × QPS.
