# Background Reindex

Reindex runs embeddings over all chunks — a large batch job that can take minutes. The system runs it as a **background job**: embeddings happen in a dedicated worker thread, the main-thread event loop stays free, and SSE, live interviews and every other request keep responding.

## Design: dedicated worker + async bridge

`AsyncOnnxEmbedder` (`server/capabilities/async-embed.ts`) moves ONNX inference into a dedicated worker:

- A dedicated worker runs ONNX (`local-embed-worker.mjs`); the model is loaded once;
- The main thread `postMessage`s then **awaits a completion message**, never blocking the event loop;
- Requests are queue-serialized (`this.queue.then(...)`) to exclusively own the shared buffer (`SharedArrayBuffer`);
- On success the worker returns `{ dims, count }` and the main thread slices vectors out of the buffer; on failure it rejects.

There are three embedding bridges, each with a role:

| Bridge | File | Mechanism | Use |
| --- | --- | --- | --- |
| `SyncOnnxEmbedder` | `sync-embed.ts` | Sync bridge (worker + shared buffer) | Synchronous search path (~17 ms per call) |
| `LocalOnnxEmbedder` | `local-embed.ts` | Main-thread ORT | Small embeddings for import / search |
| **`AsyncOnnxEmbedder`** | `async-embed.ts` | Dedicated worker + await message | **Reindex** (large batches, non-blocking) |

> ONNX inference is a CPU-intensive native call. Placing it in a dedicated worker thread while the main thread only awaits a completion message is what keeps large-batch embedding from freezing the event loop — `await`ing a native inference that runs on the main thread does not itself yield the loop.

## Performance

On an isolated copy of 4000 chunks, probing event-loop responsiveness at a 25 ms interval:

| Metric | Value |
| --- | --- |
| Max event-loop pause | **43 ms** |
| Probe ticks | 2241 (near the ideal interval) |
| Service during rebuild | Keeps responding (SSE / live interviews uninterrupted) |

A max pause close to the probe interval means the UI and service stay fluid throughout the rebuild.

> The benchmark runs on an **isolated temp copy** of the live data (a chunk subset, with the model copied to a temp dir); it never touches the day-to-day data directory.

## Job + polling pattern

The UI uses the same "return a job immediately + poll progress" pattern as model download:

```mermaid
sequenceDiagram
  participant UI as Knowledge page
  participant H as Host main thread
  participant W as Embed worker
  UI->>H: POST /kb/reindex
  H->>H: reindexScope 403 check · running-join
  H-->>UI: { ok, job } returned immediately
  loop each chunk batch
    H->>W: postMessage (shared buffer)
    W-->>H: await completion { dims, count }
  end
  UI->>H: GET /kb/reindex/status (every second)
  H-->>UI: { status, done, total }
  H->>H: short transaction swaps index (DELETE/UPDATE/INSERT fts)
  UI->>H: GET status
  H-->>UI: done · { chunks, collections }
```

- **Job registry**: a Map per profile for the private KB, a single field for the shared KB; a repeated POST joins the running job rather than starting another.
- **Short final transaction swaps the index atomically**: the old index stays searchable during embedding; once all vectors are computed, one short transaction does `DELETE kb_fts` + per-chunk `UPDATE embedding` + `INSERT fts`, an atomic swap.
- **Consistent state**: when UI / CLI polling gets `job = null` (e.g. a server restart), it errors explicitly rather than falsely reporting success.
- **Shared-KB permission first**: `startReindex` does the `reindexScope` 403 check before the running-join.

The synchronous `reindexKb` is kept for CLI and tests. In attached mode the CLI polls GET status every second, throws on failure, and prints `{ chunks, collections }` on success.

## Frontend interaction

After triggering a rebuild on the Knowledge page, the button enters loading and shows `Rebuilding {done}/{total}`, polling every second; on completion a toast reads `N chunks · FTS5 + local vectors`. The shared library shows per-collection progress by ID. Throughout, the user can keep operating other screens — which is exactly what "never blocks the event loop" means in the UI.

For the retrieval design itself see [Retrieval Pipeline](/en/architecture/retrieval); for design rationale and benchmarks see [Decisions & Benchmarks](/en/research).