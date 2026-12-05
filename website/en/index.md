---
layout: home

hero:
  name: InterviewForge
  text: A local-first AI interview studio
  tagline: Storage & keys stay local · inference egresses on demand · fully traceable
  image:
    src: /hero.svg
    alt: "InterviewForge pipeline: resume / KB / topics → Agent Kernel → report and lineage graph"
  actions:
    - theme: brand
      text: Introduction
      link: /en/guide/introduction
    - theme: alt
      text: Architecture
      link: /en/architecture/overview
    - theme: alt
      text: End-to-End Flow
      link: /en/architecture/full-flow
    - theme: alt
      text: 简体中文
      link: /

features:
  - icon: 🧠
    title: A real Agent Kernel
    details: 8 agents, 15 zod-validated tools, an append-only event log, checkpoints, interrupts and provenance. No fake UI or preset values — every number comes from a real run.
  - icon: 🔎
    title: Hybrid retrieval
    details: Structure-aware chunking + FTS5 BM25 (10× heading weight) fused with local vectors via RRF; a lexical-confidence gate skips the vector leg. Heading-set recall@5 reaches 81%.
  - icon: 🔗
    title: Fully traceable
    details: Every conclusion leads back to its source. An outbox projects into a lineage graph with SAW/PRODUCED/CITES relations, citation verification, and hash + HMAC signed reports.
  - icon: 🔒
    title: Data isolation
    details: Per-profile app.db / lineage.db; PIN + HMAC profile tokens; AES-256-GCM encrypted keys; cross-profile reads verified to return 404.
  - icon: ⚡
    title: Never blocks the loop
    details: Reindex runs ONNX in a dedicated worker while the main thread awaits a completion message; a 4000-chunk benchmark shows a 43 ms max pause — SSE and live interviews keep responding.
  - icon: 🧪
    title: Engineering gates
    details: 297 backend tests, 29 web unit tests, 30 trajectory invariants, and 14 verify gates (coverage / privacy / i18n / doc claims / accessibility / build).
---

::: warning Local-first ≠ fully offline
"Local-first" means **storage and keys stay on your machine** — not "data never leaves". Once you configure a real provider key, LLM inference sends your resume, KB chunks, questions and answers **to that provider**; voice, OCR, vision and web tools likewise. Only the keyless mock mode is fully offline (deterministic demo, not real AI). Every egress is recorded in the `egress` ledger, so "what was sent to whom" is auditable. See the full boundary in [Introduction · What stays local, what leaves](/en/guide/introduction#what-stays-local-what-leaves).
:::

<div class="stat-strip">
  <div class="stat"><b>297</b><span>backend tests · 29 web</span></div>
  <div class="stat"><b>81%+</b><span>heading recall@5</span></div>
  <div class="stat"><b>70</b><span>parsed diagrams</span></div>
  <div class="stat"><b>0</b><span>cloud accounts</span></div>
</div>

## Three reading paths

<div class="path-grid">
  <a class="path-card" href="./en/guide/quickstart.html">
    <span class="path-kicker">Build</span>
    <strong>Running in 15 minutes</strong>
    <em>install → profile → key → first interview</em>
  </a>
  <a class="path-card" href="./en/architecture/full-flow.html">
    <span class="path-kicker">Understand</span>
    <strong>End-to-end flow</strong>
    <em>what each Agent does, which events it writes</em>
  </a>
  <a class="path-card" href="./en/research.html">
    <span class="path-kicker">Judge</span>
    <strong>Measurements & trade-offs</strong>
    <em>retrieval quality, model choice, rejected designs</em>
  </a>
</div>

## System at a glance

```mermaid
flowchart LR
  R["Resume"] --> K
  KB["Private KB"] --> K
  T["Topic graph"] --> K
  K["Agent Kernel<br/>8 agents · 15 tools"] --> I["Interview · per-question scoring"]
  I --> RP["Traceable report"]
  RP --> L["Lineage graph<br/>SAW · PRODUCED · CITES"]
  classDef ingest fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef loop fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef report fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  classDef trace fill:#f43f5e1a,stroke:#f43f5e,stroke-width:1.5px
  class R,KB,T ingest
  class K,I loop
  class RP report
  class L trace
```

## What this site covers

This is the **architecture and implementation** documentation for InterviewForge, for readers who want to understand *how it is built*:

- **Guide** — what the project is and how to actually run it locally.
- **Architecture** — layers, module map, **end-to-end flow**, retrieval pipeline, Agent Kernel, provenance & storage, code sandbox, background reindex.
- **Design Rationale** — key design decisions and measured benchmarks: retrieval quality, model choice, topic hierarchy, background reindex.
- **Reference** — CLI, testing & gates, operations & data layout.

> Runtime data (document counts, store size, session counts) is returned live by the API and never transcribed into docs — transcribed numbers always drift.
> This site records **structure** and **invariants**; benchmark figures are reproducible measurement snapshots.