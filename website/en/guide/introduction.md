# Introduction

InterviewForge is a **local-first** AI interview studio. It combines your resume, a private knowledge base, a topic graph, voice, a code sandbox and a real Agent Kernel into **traceable, reviewable** technical-interview practice.

## What it solves

- **Questions with grounds**: generated from your resume and private knowledge base, deduplicated by topic within a session — never fabricated.
- **Trustworthy scoring**: a judge panel takes the median; failed runs are marked `unavailable` rather than faking a score.
- **Auditable conclusions**: every conclusion leads back to its source — call chains, citations and a lineage graph form a complete evidence chain.
- **Storage stays local**: SQLite and local files are the only storage; keys are encrypted at rest; there is no multi-machine path and no cloud database. **But "local-first" is not "fully offline"** — with a real provider key configured, inference content egresses; see [What stays local, what leaves](#what-stays-local-what-leaves).

## System overview

```mermaid
flowchart TB
  subgraph In["Inputs"]
    R["Resume"]
    KB["Private KB"]
    TG["Topic graph"]
    V["Voice"]
  end
  subgraph Core["Agent Kernel · 8 agents · 15 tools"]
    K["plan · question · ask<br/>analyze · score · review"]
  end
  subgraph Out["Outputs"]
    I["Per-question interview"]
    RP["Traceable report"]
    M["Memory · review"]
  end
  In --> Core --> Out
  Core -.->|inference egress with a key| P["Provider<br/>LLM / voice / OCR"]
  Core --> ST[("Local storage<br/>SQLite + files")]
```

## What stays local, what leaves

**"Local-first" ≠ "purely local / fully offline".** The precise meaning: **storage and keys stay on your machine, inference egresses on demand, and everything is auditable.**

- **Stays local**: all persisted data (sessions, KB, resume, reports, provenance), encrypted provider keys, the local ONNX embedding model and vectors, and code-sandbox execution. The storage layer is only SQLite + local files — no cloud database.
- **Leaves the machine**: once a real provider key is configured, real AI capabilities send the corresponding content to that provider — this is the price of "real models". You cannot both call a cloud LLM and claim data never leaves.
- **The only fully-offline path**: configure no key → a deterministic mock model (still performs real tool calls, interrupts and scoring, but **not real AI — demo quality**); embeddings use local ONNX or a hash fallback; TTS falls back to macOS `say`.

| Stage | Egresses? | Notes |
| --- | --- | --- |
| Data storage (sessions / KB / resume / reports / provenance) | No | SQLite + local files, no cloud database |
| Provider keys | No | AES-256-GCM encrypted at rest; API returns only `hasKey` |
| Vector embeddings | No | Local ONNX (or hash fallback); only the one-time model download needs network |
| Code sandbox | No | Local process, seatbelt denies network |
| **LLM chat / scoring / planning / questions / coach** | **Yes (with a key)** | Prompt includes resume, KB chunks, questions, your answers — sent to the provider |
| Resume structuring / topic naming | **Yes (with a key)** | Resume text / topic names sent to the provider (topic naming never sends body text) |
| Voice TTS / ASR | **Yes (with a key)** | Text / audio sent to the provider |
| OCR / vision | **Yes (when cloud opted-in)** | Files / images sent to the provider; local path by default |
| Web search / fetch | **Yes (when enabled)** | Queries / URLs sent to the provider |
| Keyless mock mode | No | Deterministic offline model, demo quality, not real AI |

**Transparent & auditable**: every egress writes an `egress` record (what, to whom, billed how much), queryable via `/egress` and `/usage`. The new-interview page shows an egress notice stating which providers a session will call. See [Provenance & Storage](/en/architecture/provenance-storage).

> In one line: **data is stored on your machine, but whichever LLM you configure receives the inference content.** For fully offline, configure no key (accept mock demo quality), or point capability routes at a locally-deployed model endpoint.

## Core capabilities

| Capability | Description |
| --- | --- |
| Sessions / interviews | First question up front, the rest filled in background; pause / resume; per-question scoring; checkpoint replay |
| Knowledge base | Structure-aware chunking; FTS5 + local-vector hybrid retrieval; URL / file / inbox import; eval sets with recall/MRR |
| Topic graph | Extract from headings → normalize & cluster → merge suggestions awaiting confirmation; technical topics vs project narratives |
| Resume | PDF / DOCX / MD / TXT parsing; heading-less PDFs structured by a model (merged, not overwritten); version compare & activate |
| Voice | TTS / ASR only via real providers; a missing key errors explicitly, never fakes text |
| Code sandbox | Process group + seatbelt (no network, no data-dir access); four languages; Pyodide in an isolated subprocess |
| Memory / review | Post-session facts & reflections; spaced repetition; wrong-book; heatmap |
| Provenance | outbox → projection; SAW / PRODUCED / CITES; citation verification; report hash + HMAC |

## Design principles

1. **No fake UI / preset values.** Every number comes from a real run — without a key it uses a deterministic mock model, but still performs real tool calls, interrupts and scoring (see [What stays local, what leaves](#what-stays-local-what-leaves)); when a key is set but a route still points at mock, the UI must say so.
2. **Structure, not snapshots.** Docs record invariants; runtime data is returned live — transcribed numbers always drift.
3. **Isolation is measured.** Cross-profile reads returning 404, and profile deletion removing the whole directory, are verified behaviors, not claims.
4. **Decisions are documented.** Key design decisions and measured benchmarks are recorded in [Architecture](/en/architecture/overview) and [Design Rationale](/en/research); docs stay in sync with the implementation.

## Tech stack

- **Frontend**: React 19 + Vite 6, 16 screens, compile-time i18n (`__t` / `__tf`), bilingual Chinese/English.
- **Server**: Hono (bound to `127.0.0.1:8787`), better-sqlite3 (WAL + FTS5), per-profile `app.db` / `lineage.db`.
- **Agents**: a custom Kernel — 8 agents · 15 tools (zod-validated) · append-only event log · checkpoints · interrupts · provenance.
- **Models**: local ONNX embeddings (worker bridge); LLM / voice / OCR / web via configurable providers, keys encrypted with AES-256-GCM.
- **Engineering**: 272 backend tests + 30 trajectory invariants + 14 `verify` gates.

Next: [Quick Start](/en/guide/quickstart) to actually run it locally.