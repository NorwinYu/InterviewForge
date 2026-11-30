# Quick Start

Run InterviewForge locally. All data stays on your machine; no cloud service is required.

## Prerequisites

- **Node.js ≥ 20**
- **pnpm** (version pinned by `package.json#packageManager`, so CI matches local)
- A native build toolchain: `better-sqlite3` and `onnxruntime` need compilation (built-in on macOS; Linux needs `build-essential` + `python3`)

## Install

```bash
pnpm install        # postinstall runs setup-sqlite to prepare native deps
```

## Run

Two processes: the server (Hono, `127.0.0.1:8787`) and the frontend (Vite, `:5178`).

```bash
pnpm server         # start the Agent Host; also serves dist/ in production
pnpm dev            # in another terminal, start the frontend dev server
```

Or bring up both with one command:

```bash
pnpm dev:all
```

Open `http://127.0.0.1:5178`. The server binds only to loopback and is not exposed externally.

## First use

1. **Create a profile**: set a PIN. Each profile has its own `profiles/<id>/{app,lineage}.db`; data is isolated.
2. **Download a local embedding model** (optional but recommended): from the Models page, with HF → mirror fallback and resumable downloads; once installed it auto-registers into the vector catalog. Without a local model, retrieval uses the FTS5 lexical leg and still works.
3. **Configure provider keys**: enter the keys needed for LLM / voice / OCR on the Providers page (encrypted at rest with AES-256-GCM).
   - **Note**: when a key is set but a capability route still points at mock, the UI says so explicitly — switch the route to a real provider to actually call it.
4. **Import knowledge / resume**: URL, file or inbox import; heading-less PDF resumes are structured by a model (merged, not overwritten).
5. **Start an interview**: first question up front, the rest filled in background; per-question scoring after each answer, ending in a traceable report.

The full path after setup — configuring difficulty and interviewer style, running code on coding questions, answering by voice, reading the report — is in [An Interview, End to End](/en/guide/interview-flow).

## Verify the install

```bash
pnpm ifg doctor --strict    # health: deps, data dir, native modules
pnpm run verify             # run all 14 gates (see "Testing & Gates")
```

## Common scripts

| Command | Purpose |
| --- | --- |
| `pnpm dev` / `pnpm server` | frontend / server |
| `pnpm build` | typecheck + frontend build to `dist/` |
| `pnpm test` | backend + frontend tests |
| `pnpm run eval` | 30 trajectory invariants |
| `pnpm perf` | build-output load baseline (see Operations) |
| `pnpm ifg …` | CLI: `doctor` / `sessions` / `kb` / `verify` / `export` / `import` etc. |

The data directory defaults to `~/.interviewforge`. Backup, migration and retention are covered in [Operations & Data Layout](/en/reference/operations).