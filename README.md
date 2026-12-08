# InterviewForge

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![Docs](../../actions/workflows/pages.yml/badge.svg)](../../actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A local-first, fully traceable interview studio.**

[中文说明](README.zh-CN.md) · English

React 19 · TypeScript 5.7 · Vite 6 · Bilingual UI · Local-first · No cloud account

![Overview · light](docs/screenshots/dashboard-light-en.png)

---

## What it is

Keep your résumé, knowledge base and API keys on your machine. Meet an interviewer who knows your projects and keeps digging — with every question, score and claim traceable to its source.

> **Local-first ≠ fully offline.** "On your machine" refers to **storage and keys**: data persists in SQLite + local files, keys are encrypted at rest, embeddings run on local ONNX, and the code sandbox denies network. But once you configure a real provider key, LLM inference sends your résumé, KB chunks, questions and answers **to that provider** (voice / OCR / vision / web likewise) — calling a cloud LLM cannot keep data from leaving. Only the keyless deterministic mock mode is fully offline (demo quality, not real AI). Every egress is recorded in the `egress` ledger, so "what was sent to whom" is auditable.

InterviewForge is a **local-first, fully traceable** AI interview studio: your résumé, knowledge base and API keys stay on your machine; reasoning reaches a provider only when you configure one, and every outbound call is recorded in `egress`. It is not a shell — every screen reads and writes the real API, with no offline demo mode, no mocked page and no preset value behind a control. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the module/storage/API inventory and isolation test, [`docs/BACKEND.md`](docs/BACKEND.md) for the design-to-code map and the honest list of what is not production-ready, [`docs/OPERATIONS.md`](docs/OPERATIONS.md) for the data-source/API map, on-disk layout and a step-by-step guide to running it for real, and [`docs/TESTING.md`](docs/TESTING.md) for test coverage and the boundaries it does not cover. [`docs/RESEARCH.md`](docs/RESEARCH.md) records which external work informed the retrieval and topic-hierarchy design, what was measured, and what was evaluated and rejected.

**Status** — 323 backend tests, 29 web unit tests, 30 trajectory checks, report hash + HMAC signature verified, `ifg doctor` green. What is *not* bundled: cloud API keys and larger embedding models — configure the DeepSeek key in Providers (one key drives chat/ASR/TTS/Search/Vision/OCR), and install `bge-small-zh` (or a larger bge) for semantic search. 

UI highlights:

- **16 screens** — overview, new interview, interview room, reviews, report, knowledge map, knowledge base, résumé, learner profile, assistant, lineage console, agent kernel, providers, settings, admin, profile selection.
- **Two themes** — light “Paper” by default, switchable to dark “Graphite”.
- **Bilingual UI** — toggle `EN / 中` in the top bar without losing the current screen state.
- **Genuinely interactive** — streamed follow-ups, a hint ladder, a real code runner (Python / JavaScript / C++ / Java with hidden and stress cases), opt-in DeepSeek ASR and TTS, a knowledge map with treemap / sunburst drill-down, and a lineage console with waterfall, graph and citation checks.
- **Real backend, local data** — SQLite (WAL + FTS5) per profile, an SSE event log, a provenance ledger and a provider gateway. Nothing is preset: every number you see was written by a real run. Your data, keys and models stay under `~/.interviewforge`.

## Agent Kernel backend

The backend in `server/` is not a mock: it persists sessions, events, checkpoints, provenance and memory in SQLite, runs an agent loop with zod-validated tools, routes model calls through protocol adapters, and streams audience-filtered events over SSE. Without an API key it uses a deterministic offline model that still performs real tool calls, interrupts and scoring.

![Agent kernel console](docs/screenshots/kernel-light-zh.png)

- **Kernel** — agent loop, deterministic session graph, context assembly with manifests, tool runtime, hooks, policy, checkpoints, per-agent runs.
- **Agents** — Director, Planner, Question Smith, Interviewer, Turn Analyst, Judge, Coach and Memory Curator, with structurally isolated contexts (the interviewer never sees reference answers).
- **Tools** — 16 zod-validated tools: `kb.search`, `kb.read`, `resume.read`, `memory.search`, `memory.propose`, `question.next`, `notes.write`, `round.close`, `code.run`, `session.query`, `web.search`, `web.fetch`, `mcp.list`, `mcp.call`, `delegate` (Director → sub-agent), `ui.present` (declared but not assigned to any agent yet).
- **Storage** — `system.db`, one `app.db` and one `lineage.db` per Profile; append-only events; outbox projection into the provenance graph.
- **Admin audit** — the Admin audit panel reads real `admin_audit` entries (profile, provider/MCP and system actions) filters them by scope, and supports server-side search, date range filtering, paginated loading, CSV export (synchronous or as a recorded background job written under `~/.interviewforge/exports`).
- **Profiles** — admins can create/update/delete Profiles; each gets an isolated seeded `app.db` + `lineage.db`. The last admin cannot be demoted or deleted. The Admin page can reset a Profile PIN (revoking its device tokens), export the active Profile's `.tar.gz` backup, and delete other Profiles with an explicit confirmation. The active Profile can delete itself from Settings after re-entering its PIN.
- **Profile security** — PIN unlock issues an HMAC-SHA256 signed, expiring Profile token; API and SSE requests carry it as a Bearer token. Tokens are versioned, can be rotated or revoked from Settings, and every unlock is registered as a device token (user agent, IP, issue/expiry, revocation) that can be revoked individually. Profile tokens are mandatory by default; set `IFG_REQUIRE_PROFILE_TOKEN=0` only for local script/dev mode.
- **Retention** — payloads, debug events, snapshots, web snapshots, recordings and exported files have per-Profile retention policy (7/30/90/180 days or forever), with a manual and idempotent cleanup endpoint. A daily scheduler persists maintenance runs and a 5-minute inbox job imports changed files; `fs.watch` also triggers an immediate debounced sync when a file lands in an inbox, and the Admin page can trigger both jobs manually, shows durations and per-job detail summaries, can expand to the last 50 runs, and failed runs expose a retry action.
- **Résumé versions** — Markdown/TXT/PDF/DOCX import is parsed into structured name/headline/skills/projects/experiences, creates a new active version, supports activation/confirmation and form-based editing of name, headline, summary, skills, projects and experiences; structured edits create a new version instead of overwriting history, with required-field validation, a changed-field preview before saving, and a version comparison view; résumé fields enter the provenance namespace as `R` refs.
- **Model downloads** — a real resumable HTTP download manager stores models under the shared model directory, with progress, pause/resume, sha256 verification and admin APIs; the Settings model tab manages the queue.
- **Providers** — OpenAI Chat Completions and Anthropic Messages adapters, capability routing, encrypted keys, mock fallback, egress and usage metering.
- **Ports** — chat, embedding, ASR, TTS, search, fetch, plus `rerank` (command adapter with a deterministic lexical fallback, opt-in via `IFG_RERANK=1`) and `ocr` (`IFG_OCR_CMD`) — both appear in the routing table and are configurable in Admin → runtime commands.
- **Provider E2E** — `scripts/mock-openai-server.mjs` is an OpenAI-compatible SSE stub; `scripts/provider-e2e.mjs` runs a full session against it and accepts `--protocol anthropic` (or `IFG_E2E_BASE_URL` / `IFG_E2E_KEY` / `IFG_E2E_MODEL`) to target a real endpoint; it cleans up its provider, route and Profile and exits non-zero on failure and per-session service routing (`planner/judge/coach` on the stub, `interviewer` on mock).
- **Providers** — the Providers page reads live providers and capability routes, creates providers with encrypted keys, updates keys with rotation history (adapter cache invalidated), removes providers, probes them through the gateway, and saves route changes.
- **API** — sessions, answers, hints, code, pause/resume/end, SSE events, reports, lineage, KB search/import, memory, heatmap, providers, usage.
- **Warm pool** — a pre-loaded Pyodide worker is kept ready (`IFG_WARM_WORKERS`, default 1) so repeat runs start in milliseconds while each run still gets a fresh interpreter.
- **Code quota** — `/code/run` enforces a per-Profile window (default 30 runs / 5 min) and a concurrency cap; `GET /code/quota` reports usage.
- **Python** — Coding runs in an isolated Pyodide worker per run (memory cap + hard timeout), with in-process Pyodide and a subprocess as fallbacks (`IFG_PYODIDE=0` forces the subprocess).
- **TTS** — the live room reads messages aloud on click via DeepSeek TTS (`/v1/tools/tts`, stella/tide) with an opt-in first-use cost prompt (toggle in Settings); local macOS `say` is the no-key fallback.
- **ASR** — DeepSeek `/v1/tools/asr` only, sharing the chat API key (auto language, WAV/Ogg Opus, ≤8 MiB); no local ASR engine ships, which keeps the voice path single and simple.
- **ASR term correction** — deterministic post-ASR pass: collapsed spaced acronyms, a curated homophone map, an editable `from=>to` glossary and fuzzy matches against KB headings; corrections are returned with each transcription.
- **Voice** — the live room records via `MediaRecorder` and uploads audio to `/asr/transcribe`; when `record` is enabled, audio is stored under the Profile with its question ID and can be played in the report (retention applies); transcription itself is a DeepSeek call (`/v1/tools/asr`), so audio leaves the machine only when you press the microphone button.
- **Model activation** — `POST /models/:id/activate` wires an installed embedding model into the ONNX runtime (reindex required) and auto-registers `asrCommand` when an ASR model ships a `run.sh`.
- **Local ONNX embeddings** — `onnxruntime-node` + a WordPiece tokenizer runtime (`tokenizer.json`) with mean pooling and L2 normalization; configure `embeddingModelDir` in Admin, probe with `GET /embed/info`, embed with `POST /embed`; a blocking worker bridge lets the existing synchronous KB pipeline use the ONNX model for import and search (falls back to hashed vectors when the model is missing). Reindex runs as a **background job**: a separate worker embeds chunks while the main thread awaits its reply, so the event loop stays free (SSE and live interviews keep working), with progress polled by the UI and an atomic index swap at the end.
- **Embeddings** — default embeddings are local hashed vectors; set `IFG_EMBED_CMD` to pipe text into a local bge-m3/ONNX script and use its JSON vector (run a KB reindex afterward).
- **Web tools** — agents can use `web.search` and `web.fetch`; fetched pages become local `web_snapshots` with `W` provenance refs and egress accounting; the Knowledge page lists snapshots and opens their stored text.
- **MCP** — external servers over streamable HTTP **or stdio** (`command` based); tools can be discovered, inspected, toggled per tool, called manually and are audited.
- **MCP (HTTP)** — a JSON-RPC 2.0 MCP server at `/mcp` exposing `start_interview`, `submit_answer`, `get_report`, `get_transcript`, `search_kb`, and `list_sessions` to MCP clients. The host is also an MCP **client** for external HTTP servers; registered tools are available to agents as `mcp.list` / `mcp.call`. A server can require human approval, in which case the tool blocks until the approval is granted from the live interview UI.
- **A2A** — discovery at `/.well-known/agent-card.json` (plus per-agent cards under `/.well-known/agents`), and a JSON-RPC 2.0 surface at `/a2a` with `message/send`, `tasks/get` and `tasks/cancel`. One task is one interview: the first message returns `input-required` with the first question, later messages are answers, and a completed task carries the report as an artifact. Streaming and push are declared `false` in the card because they are not implemented. The Director's `delegate` tool goes through the same handler, so delegation and external calls share one code path.
- **Knowledge base** — the Knowledge page now reads real collections/documents, runs hybrid FTS5 + local-vector search against the backend, and imports Markdown directly into the active Profile. A separate shared collection is ACL-scoped (`use` / `edit` / `admin`): `chen` can retrieve the team collection read-only while `lin` can edit it. The Knowledge page can open a source to inspect its chunks and remove it (chunks + FTS rows are deleted together) and can incrementally import files dropped into the Profile `inbox/` or the shared `shared-inbox/` directory, skipping unchanged hashes; the Profile inbox path is configurable in Settings with comma-separated include/exclude globs (patterns without `/` match basenames at any depth), documents the glob syntax inline, shows the currently watched directories, and the watcher refreshes immediately. The collection owner can manage members and permissions from the Knowledge page, list shared sources, inspect their chunks, import new sources when they have `edit`/`admin`, remove them as an admin, compare and restore previous shared-source versions (including deleted sources through collection history); every shared import and ACL change is recorded in a visible audit log; admins can also rebuild FTS5 + embeddings for a shared collection, and the private Knowledge page can rebuild its own index.
- **Knowledge points** — the topics the interview drills are extracted from KB headings and **clustered automatically** (normalised + token overlap, so "HashMap 扩容" and "Hashmap 的扩容机制" collapse into one), split into drillable *technical* topics and *project-story* headings. Clustering only produces **reviewable suggestions**: merge or ignore one at a time, merge every high-confidence pair, merge two topics by hand, rename or hide them — and **undo** a merge (the absorbed topic is hidden, not deleted, so the rollback is exact). Rebuilding is idempotent and keeps your renames.
- **Ask the coach** — `POST /sessions/:id/questions/:qid/coach` answers grounded follow-ups (why this score, how to improve, give a hint, where the sources are) and is exposed as a chat dialog on each question card.
- **Wrong-answer book** — `/review/wrong-book?threshold=75` lists sub-threshold questions from every finished session with the missing key points and a one-click retry.
- **Review scheduling** — the profile page paginates the review queue and history, with rating filters and aggregate stats (rating counts, average stability); reviews carry their source session and can be filtered (`GET /memory?sessionId=`); completing a review calls `POST /memory/review/:id` with a rating; stability/difficulty are updated, the next due date is computed, and the review is written to `review_log`.
- **Profile memory** — core blocks, semantic facts, reflections and the review queue load from the Profile's `app.db`; block edits and manual reflections write back through the API.
- **Heatmap** — the heatmap reads real `learner_kp` state and `kp_snapshots`, so each finished session adds a replay step with coverage, mastery and newly lit knowledge points.
- **Review center** — real sessions, scores, duration and per-session links come from the Agent Host; sessions are real, with no demo rows behind a data-source switch.
- **Report versions** — each report is stored as a versioned snapshot; the live report can be re-scored, previous versions remain selectable, and a diff view compares score, type scores, dimensions radar, per-question scores, and key-point evidence side by side, with an automatic change summary plus model, chat-service/difficulty and citation-coverage metadata.

```bash
pnpm ifg demo        # headless end-to-end interview through the kernel
pnpm lint            # ESLint (0 errors, 0 warnings)
pnpm a11y            # icon-only buttons and unlabelled form controls
pnpm docs:check      # every /api/v1/* named in the docs must exist
pnpm docs:claims     # README counts must match the source
pnpm i18n:check      # every Chinese UI string has an en-US entry
pnpm check:mermaid   # every docs diagram parses
pnpm test:coverage   # backend tests + coverage gate (75% lines / 60% branches)
pnpm test:server     # kernel, provenance, pause/resume and token tests
pnpm eval            # 30 trajectory invariants: leakage, citations, graph integrity
pnpm check:server    # strict TypeScript check for the backend
pnpm smoke           # boot a throwaway host and open the UI in a real browser
pnpm verify          # all of the above, in the order CI runs them
```

The real interview room and report are wired to the API end to end (SSE answers, hints, code, pause/resume, report, provenance). The Agent Host also serves the production UI at `http://127.0.0.1:8787`.

| Live interview room | Live report |
| --- | --- |
| ![Live room](docs/screenshots/live-room-light-zh.png) | ![Live report](docs/screenshots/live-report-light-zh.png) |

Full architecture, API reference and design mapping: [`docs/BACKEND.md`](docs/BACKEND.md).

## Architecture

```mermaid
flowchart TB
  subgraph UI["Browser · React 19 + Vite"]
    pages["16 screens<br/>live room · report · reviews · knowledge<br/>heatmap · lineage · providers · settings"]
    i18n["i18n layer<br/>__t / __tf + dictionaries"]
  end

  subgraph HOST["Agent Host · Hono · 127.0.0.1:8787"]
    api["REST + SSE  <br/>token-gated per Profile"]
    engine["Interview engine<br/>plan → ask → judge → report"]
    subgraph KERNEL["Agent Kernel"]
      loop["agent loop<br/>step · tool · interrupt"]
      agents["8 agents<br/>director · planner · question-smith<br/>interviewer · turn-analyst · judge<br/>coach · memory-curator"]
      policy["policy<br/>steps · follow-ups · session budget"]
      ctx["context assembly + KV-cache prefix"]
    end
    tools["16 tools<br/>kb.read · kb.search · web.search · web.fetch<br/>resume.read · memory.search · memory.propose<br/>notes.write · code.run · question.next<br/>round.close · session.query · ui.present<br/>mcp.list · mcp.call · delegate"]
    gateway["Provider gateway<br/>DeepSeek · OpenAI · Anthropic · mock"]
    prove["Provenance ledger<br/>claim → citation → call"]
    runner["Code runner<br/>Pyodide worker · python3 · g++ · javac"]
    embed["Embeddings<br/>bge-small-zh ONNX 512d"]
  end

  subgraph DATA["Local data · ~/.interviewforge"]
    appdb[("app.db<br/>sessions · events · KB<br/>memory · usage")]
    linedb[("lineage.db<br/>runs · claims · nodes · edges")]
    sysdb[("system.db<br/>profiles · providers · keys")]
    sharedb[("shared.db<br/>shared collections")]
    files[["files<br/>models · recordings<br/>snapshots · exports"]]
  end

  pages -->|HTTPS/SSE| api
  api --> engine --> loop
  loop --> agents --> tools
  loop --> policy
  loop --> ctx
  ctx --> gateway
  gateway -->|chat · tools| EXT(("DeepSeek /<br/>your provider"))
  tools --> runner
  tools --> embed
  tools --> prove
  engine --> prove
  api --> appdb
  engine --> appdb
  prove --> linedb
  api --> sysdb
  tools --> sharedb
  runner --> files
  embed --> files
  appdb --> files
```

Every number the UI shows comes from these tables — there is no seeded “demo mode” behind a control. A finished session writes its answers, scores and claims to `app.db`, its call graph to `lineage.db`, and a signed report hash the UI can re-verify.

## Design intent

Not another admin template. The goal is a quiet, precise instrument:

- **Paper and ink** — warm paper, ink text, brass as the only accent; Songti for Chinese display, system sans for UI, mono for numbers.
- **Restrained hierarchy** — 1px hairlines, a faint paper grain, almost-still gradients; order comes from spacing, letter-spacing and numeric alignment.
- **Information density** — conclusion, evidence and next action on one screen, without hiding the point behind a disclosure triangle.
- **Deterministic flow, generative voice** — setup, timing, budget and scoring rules are deterministic; follow-ups and coaching language are generated.

## Preview

| Interview room | Report |
| --- | --- |
| ![Live room](docs/screenshots/live-room-light-en.png) | ![Reviews](docs/screenshots/review-light-en.png) |

| Knowledge map | Lineage console |
| --- | --- |
| ![Knowledge map](docs/screenshots/heatmap-light-en.png) | ![Lineage console](docs/screenshots/lineage-light-zh.png) |

| New interview | Dark theme |
| --- | --- |
| ![New interview](docs/screenshots/new-light-en.png) | ![Dark theme](docs/screenshots/dashboard-dark-zh.png) |

All screenshots are captured from the real UI by `node scripts/shots-readme.mjs` (Chinese + English).

## Quick start

Node.js ≥ 22.13 (the pinned pnpm needs it). The first `pnpm install` compiles `better-sqlite3` with FTS5; on macOS install Xcode Command Line Tools first.
On Linux, `onnxruntime-node`'s postinstall also tries to download the CUDA build (a 404 on 1.20.1 and useless without a GPU); install with `ONNXRUNTIME_NODE_INSTALL_CUDA=skip pnpm install`.
### Platform support

The app itself is cross-platform (Node 22.13+ + SQLite + ONNX). **Only two** capabilities are tied to the
operating system, and the codebase has exactly one `process.platform` branch — in the sandbox:

| Capability | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Web UI · Agent Host · SQLite FTS5 · local ONNX embeddings | ✅ | ✅ | ✅ |
| Code execution: separate process group · cleaned env · scratch HOME | ✅ | ✅ | ✅ |
| Code execution: **kernel isolation** (no network / no profile-dir reads) | ✅ seatbelt | ❌ | ❌ |
| Local speech synthesis without a key | ✅ `say` | set `IFG_TTS_CMD` | same |
| Languages available for code questions | whatever `python3` / `node` / `g++` / `javac` you have | same | same |

Three things worth knowing:

- **This is not a macOS-only app.** Everything except the sandbox runs the same on Linux and Windows;
  CI runs the full test suite, e2e and eval on `ubuntu-latest`.
- **The strongest sandbox layer is macOS-only today.** Elsewhere a child still gets its own process
  group, a cleaned environment and a scratch `HOME`, but **nothing stops it from reaching the network
  or reading the profile data directory** — so running untrusted code locally is a qualified claim there.
- To refuse to run without kernel isolation, set `IFG_SANDBOX=require`; `IFG_SANDBOX=off` disables it for debugging.


```bash
pnpm install
pnpm dev       # UI      → whatever Vite prints (5178 preferred)
pnpm server    # Agent Host → http://127.0.0.1:8787
```

On first launch the app walks you through setup: choose your own name, title and an optional PIN (stored only in `~/.interviewforge`). A demo member `chen` (PIN **1234**) is seeded so you can try the multi-Persona / shared-knowledge features. The web app opens the Profile gate first, then unlocks a signed Profile token. Direct API calls need that token unless you start the host with `IFG_REQUIRE_PROFILE_TOKEN=0`.

Once the host is running, open **Agent kernel** in the sidebar (`/#/kernel`) to start a real run, or use both processes at once:

```bash
pnpm dev:all
```

Build and preview:

```bash
pnpm build
pnpm preview
# http://127.0.0.1:5179
```

> If a hardened Node distribution reports a Rollup native-module signature error, use a standard Node distribution (nvm / Homebrew / official installer).

## Suggested walkthrough

1. **Overview** — today’s pick, recent sessions, knowledge trend, machine status.
2. **New interview** — four steps (focus & mix → scope & grounding → services → review), with a live summary of egress.
3. **Interview room** — type an answer (or click the mic for a real DeepSeek ASR pass); watch the follow-up stream, key points and hint ladder; open the code tab, write a solution and run it against hidden cases; end and score.
4. **Report** — expand per-question key points, reference answers and sources; switch between timeline, trace and provenance.
5. **Knowledge map** — drag the session timeline, switch to sunburst, click a point to drill down.
6. **Lineage console** — open a call in the waterfall, then highlight a path in the graph.
7. **EN / 中** — switch the whole UI, including settings and tables, without losing state.

## Design → implementation map

| Design doc | In this repo |
| --- | --- |
| 3.5 Profiles & isolation | `ProfilesPage`: live profile list, creation, PIN unlock, roles, isolation notes |
| 4.13–4.15 Visibility & event protocol | Interview room: normal/debug panels, streamed turns, tool events |
| 6.4 Three interview types | New interview: type, mix, difficulty, interviewer style, mode; room switches panels by type |
| 6.5 Coding runtime | “Code” panel: Monaco-like editor, run output, edge-case results |
| 6.10 Scoring | Report: rubric, key-point verdicts, evidence, confidence, re-score |
| 6.13 Knowledge heatmap | Map: treemap/sunburst, session replay, coverage & mastery |
| 7.7 Provenance console | Waterfall, lineage graph, citation checks, source stats, search |
| 10.1 Page inventory | All 16 screens |
| 10.2 Per-session services | Provider routing, local/cloud-cost badges, egress notice |
| 10.3 Interview layout | Conversation, voice control, timers, code/debug rail |
| 10.4 Frontend architecture | Language/theme state, event-driven UI, command palette, light/dark |

## How bilingual works

Chinese is the source language. A tiny Babel plugin (`i18n-plugin.mjs`) wraps JSX text and a whitelist of display attributes in `__t("中文原文")` at build time, so page code stays readable and translations live in dictionaries:

- `src/i18n.tsx` — language state, `__t` / `__tf`, base dictionary.
- `src/i18n.en.ts` — extended English dictionary.
- Switching language re-renders the tree through context without remounting, so the wizard, interview and filters keep their state.
- Dynamic copy uses `__tf("第 {n} 场", { n })`; dates use `__date()`.
- UI language and interview content language are separate. In English mode, sample interview content remains Chinese and the room labels it `Content language: Chinese` — matching the design’s “Chinese first, i18n plumbing ready” decision.
- Adding another language means adding keys and a toggle, not editing pages.

## Project structure

```text
InterviewForge/
├─ i18n-plugin.mjs           # build-time JSX i18n plugin
├─ server/                   # Agent Kernel, provider gateway, SQLite, API
├─ scripts/shots.mjs         # Playwright screenshot script
├─ scripts/audit.mjs         # Chinese-text audit across routes
├─ docs/screenshots/         # README screenshots
├─ docs/design/              # source design document & figures
├─ src/
│  ├─ App.tsx                # hash routes and page wiring
│  ├─ i18n.tsx / i18n.en.ts  # language state and dictionaries
│  ├─ state.tsx              # theme, profile, routing
│  ├─ components/
│  │  ├─ Layout.tsx          # sidebar, top bar, palette, profile gate
│  │  ├─ charts.tsx          # radar / ring / line / treemap / sunburst / DAG
│  │  └─ ui.tsx              # buttons, chips, select, modal, tabs…
│  ├─ pages/                 # 16 screens
│  ├─ data/                  # shared types and bootstrap data
│  └─ styles/                # tokens and page styles
└─ vite.config.ts
```

## Known limits — what it is not

Everything below is a deliberate boundary, not a roadmap promise.

**Runtime & models**

- **Single user, local-first.** Profiles are physically isolated (one `app.db` + `lineage.db` each, cross-profile reads return 404), but that is a privacy boundary, not a hardened multi-tenant one — anyone with your OS account can read the files. The code runner (Pyodide worker, `python3 -I` subprocess, capped time and memory) is a sane local sandbox; do not point it at hostile code.
- **`mock` is the default provider** until you add a DeepSeek key. It is deterministic and drives the same tool, interrupt and scoring paths, but it is not a model.
- **Embeddings are small**: `bge-small-zh-v1.5` ONNX (512d). No bge-m3/large option; rerank is lexical overlap unless `IFG_RERANK_CMD` is set.
- **Costs are estimates** from public list prices (override with `IFG_PRICING`). They approximate an invoice, not a bill.

**Coding**

- **All four languages support function / class / stdin.** C++ and Java get a generated harness (typed literals for C++, reflection for Java), so the same LeetCode-style problem runs in any of them.
- **Complexity is judged only where stress cases exist** (区间求和, 排序输出, LRU). Two-sum has no stress case because its output is not unique.
- **The editor is a plain textarea on purpose** — no syntax highlighting, no auto-indent. You are being asked to hand-write code.

**Where it has not been proven**

[`docs/TESTING.md`](docs/TESTING.md) records exactly what has been verified and what has not. In short: only macOS, only a single process, no load testing, only the DeepSeek provider against the real API, no real audio-device matrix, accessibility checked statically rather than with a screen reader, and no migration tests for databases written by older versions.

**Cost and context**

- **Long answers are expensive, not broken.** Measured with the real model: a 5k-character answer costs ~$0.009 (55k tokens), 20k ~$0.018 (90k), 60k ~$0.042 (195k). Answers are stored in full and scored in full; nothing is truncated. A session budget (default 1M tokens, `IFG_SESSION_TOKEN_BUDGET`) is a per-step guard, so a single answer may overshoot it once before later steps stop.

**Voice, PDF, scale**

- **ASR and TTS are cloud calls** to DeepSeek; audio leaves the machine. Speech *output* falls back to macOS `say` (16-bit WAV) when no key is configured; speech *input* has no local engine, so the microphone requires a key.
- **PDF export needs headless Chromium**; without it you still get HTML, Markdown and browser print.
- **Cost and concurrency at scale are untested** — this has only ever run as a single-user local deployment.

**Security**

- **PIN-gated profiles are not an internet-facing auth system.** Tokens are signed, revocable and rotate, provider keys are encrypted at rest with AES-256-GCM (the key lives in `keys/master.key`, mode 0600, next to the databases), and unlock locks out after repeated misses — but the threat model is "other people using your laptop", not "public deployment".
- **MCP** supports HTTP and stdio servers; there is no multiplexing of several stdio servers over one transport.
- **A2A** has no streaming (`message/stream` returns `-32601`) and no push notifications; clients poll `tasks/get`. One `contextId` is one interview.
- **The docs site's toolchain has three unfixable advisories.** VitePress 1.6 pins Vite 5, which pins esbuild ^0.21; the patched esbuild is 0.28.1 and no Vite release this project can use accepts it, so `Dependabot` reports `security_update_not_possible` for `esbuild`, `vite` and `vitepress` under `website/`. The advisories concern the dev server, which is never exposed here — CI only builds the site. The app itself is audited separately, and `pnpm audit --prod` is a CI gate.

## Next

1. Stress cases with semantic checks for problems whose output is not unique (starting with two-sum).
2. C++/Java code generation for function and class problems.
3. Optional larger embedding model (bge-m3) with an in-app reindex flow.
4. Coverage badges and a published benchmark run in CI.

## License

[MIT](LICENSE) · data, keys, models and lineage stay on your machine by design.

## Security

The threat model, the defaults that matter, and what is deliberately **not** protected are
written down in [SECURITY.md](SECURITY.md). Read it before putting real interview data in.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the local dev loop, self-check commands, and conventions. Release history lives in [CHANGELOG.md](CHANGELOG.md).

## Language & localization

- **Code** (comments, identifiers, commit messages) is English.
- **UI source** is Simplified Chinese; the whole interface is localized to English at build time via `__t()` + the dictionaries in `src/i18n.tsx` / `src/i18n.en.ts`. Toggle it with the language switch in the top bar.
- A real install starts empty and the first administrator creates their own Profile. Tests and screenshot scripts opt into placeholder profiles (张三 / 李四) with `IFG_SEED_DEMO=1`; domain content stays in Chinese by design.
