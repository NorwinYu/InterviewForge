# Settings & Admin

Settings has six tabs that do not overlap — **general / models / voice / extensions / retention / data** — plus a separate admin console. This page is organised by *why you would open them*.

## The configuration surface

```mermaid
flowchart LR
  subgraph p["Profile scope (only you)"]
    S1["General<br/>language · theme · shortcuts"]
    S2["Models<br/>download source · local ONNX"]
    S3["Voice<br/>ASR · TTS · recordings"]
    S4["Retention<br/>payload / debug / recordings / sessions"]
    S5["Data<br/>export · restore · reindex"]
  end
  subgraph g["System scope (admin)"]
    A1["Providers & routes"]
    A2["Model catalog / install"]
    A3["Budget & usage"]
    A4["Device tokens · audit"]
    A5["Jobs & runtime probes"]
  end
  S1 --> DB[("profiles/<id>/app.db")]
  S4 --> DB
  A1 --> SYS[("system.db")]
  A2 --> SYS
  classDef prof fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef admin fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  class S1,S2,S3,S4,S5 prof
  class A1,A2,A3,A4,A5 admin
```

<p class="fig-cap">Figure 1 · Profile-scoped settings versus system-scoped settings</p>

## Providers and routing

| Concept | Meaning |
| --- | --- |
| Provider | base URL + protocol (deepseek / anthropic / OpenAI-compatible) + an encrypted key |
| Capability route | one provider and model per capability (fast chat, strong chat, ASR, TTS, vision, OCR, search) |
| Service override | a session can pin `chatService` to a specific model |
| Fallback | a provider that fails **before emitting any token** falls back to the local mock, recorded as `provider.fallback` |

::: warning Fallback is never silent
Once tokens have streamed, the system does **not** fall back — that would append mock text after a real answer.
A mid-stream failure says exactly how many characters arrived and that the question was not scored.
:::

## Models

- **Download source**: Hugging Face or a mirror — a real setting, applied at install time.
- **Local models** live in `~/.interviewforge/models/<id>/`; enabling writes `ifg-embed.json` (including pooling).
- **Reindex** runs as a background job in a worker thread; progress is visible and the main thread stays free.

| Model | Dims | Size | When |
| --- | --- | --- | --- |
| bge-small-zh-v1.5 (default) | 512 | ≈25 MB | everyday retrieval; limited on hard paraphrases |
| bge-base-zh-v1.5 (optional) | 768 | ≈110 MB | better semantics, ~6x the reindex cost |

Changing the model requires a rebuild, and the UI reports `mismatch` until then — **same width with a different pooling counts as stale**, which a width check cannot see.

## Voice

- **ASR**: DeepSeek `/v1/tools/asr` (audio leaves the machine); off means keyboard only.
- **TTS**: synthesises only when you press read-aloud; leaving the room stops playback and revokes blob URLs.
- **Recordings**: stored locally, cleaned by retention (30 days by default), deleted with the session.

## Retention

| Category | Default | Content |
| --- | --- | --- |
| Full call payloads | 90 days | prompts, outputs, thinking (lineage.db) |
| Debug events | 90 days | `audience=debug` |
| Topic snapshots | forever | heatmap and profile reconstruction |
| Web snapshots | forever | fetched text (title, URL, hash kept) |
| Recordings | 30 days | local files |
| Exports | 30 days | background exports |
| **Sessions** | **off** | completed sessions older than N days; **locked and running sessions are never touched** |

Cleanup happens two ways:

1. **Daily job** applies the policy (`retention.daily`).
2. **Manual cleanup previews first**: the dialog lists candidate titles, dates, scores and estimated size, plus
   locked/running counts. The confirmed number must match the preview, otherwise the server returns `409 plan_changed` —
   a dialog left open while a session completed must not delete a different set.

## Data

- **Export**: whole-database tarball via a `VACUUM INTO` snapshot (consistent without a WAL checkpoint), streamed rather than buffered.
- **Restore**: schema version and integrity are checked before anything moves, then the directory is swapped atomically with rollback. The CLI refuses to overwrite while a Host holds the databases open.
- **Reindex** and **cleanup** as described above.

## Device tokens

Profile tokens are paginated and revocable:

- Pagination is not cosmetic — shipping every device token to the client widens the token surface to every page that renders it.
- Revocation takes effect immediately (validated per request, not cached).

## Admin console

| Panel | What you can do |
| --- | --- |
| Overview | profile count, session count, storage (shows `—` when disk capacity is unknown, never NaN) |
| Jobs | trigger retention/inbox jobs, inspect recent runs |
| Runtime probes | live checks for databases, models, embeddings, providers |
| Usage & budget | per-profile spend, cap, exceeded state |
| Audit | setting changes, model activation, job runs |

## Next

- [Layers & Modules](/en/architecture/overview)
- [Decisions & Benchmarks](/en/research)
- [Operations & Data](/en/reference/operations)
