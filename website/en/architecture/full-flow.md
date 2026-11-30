# End-to-End Flow

This page draws the complete chain from **raw input** to **traceable report and memory consolidation** in one place: six stages, one main data flow, plus the event log and egress audit that run through all of them. Implementation details for each stage live on the corresponding architecture page.

## The full chain

```mermaid
flowchart TB
  subgraph S1["① Ingest & import"]
    R["Resume PDF/DOCX/MD/TXT<br/>parse · model-structure heading-less"]
    K["KB URL / file / inbox<br/>structure-aware chunking"]
    T["Topic graph<br/>heading extraction · normalize & cluster"]
  end
  subgraph S2["② Index · local"]
    E["Local ONNX embedding<br/>async worker, loop never blocked"]
    I[("FTS5 + vector index<br/>short final tx, atomic swap")]
  end
  subgraph S3["③ Prepare & question"]
    PL["Planner interview plan<br/>normalized-topic dedup"]
    RT["Hybrid retrieval support<br/>BM25 + RRF · rescue gate"]
    QS["Question Smith<br/>first question up front · rest in background"]
  end
  subgraph S4["④ Interview loop"]
    IV["Interviewer asks<br/>TTS · never sees reference answer"]
    AN["Candidate answers<br/>text / ASR voice / code"]
    SX["Code sandbox run<br/>seatbelt · timeout kills group"]
    TA["Turn Analyst<br/>coverage analysis"]
    JU["Judge panel scoring<br/>temp 0 · median"]
  end
  subgraph S5["⑤ Report & sign"]
    CO["Coach review report"]
    SG["Hash + HMAC<br/>report-builder single assembly"]
    CV["Citation verification<br/>/citations/verify"]
  end
  subgraph S6["⑥ Provenance & consolidation"]
    LX["outbox → lineage graph<br/>SAW / PRODUCED / CITES"]
    ME["Memory Curator<br/>spaced repetition · wrong-book · heatmap"]
  end
  R --> E
  K --> E
  E --> I
  I --> RT
  T --> PL
  PL --> QS
  RT --> QS
  QS --> IV
  IV --> AN
  AN --> SX
  AN --> TA
  SX --> JU
  TA --> JU
  JU -->|"followup / next"| IV
  JU -->|end| CO
  CO --> SG
  SG --> CV
  SG --> LX
  CV --> LX
  LX --> ME
  ME -.->|context for the next interview| RT
  classDef ingest fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef index fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  classDef prep fill:#0ea5e91a,stroke:#0ea5e9,stroke-width:1.5px
  classDef loop fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef report fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  classDef trace fill:#f43f5e1a,stroke:#f43f5e,stroke-width:1.5px
  class R,K,T ingest
  class E,I index
  class PL,RT,QS prep
  class IV,AN,SX,TA,JU loop
  class CO,SG,CV report
  class LX,ME trace
```

Responsibility boundaries of the six stages:

| Stage | Input → output | Key invariant | Details |
| --- | --- | --- | --- |
| ① Ingest & import | resume / docs / headings → structured chunks & topics | parse failure never blocks import; structuring merges, not overwrites | [Retrieval](/en/architecture/retrieval) |
| ② Index | chunks → FTS5 + vectors | embedding in a dedicated worker; old index stays searchable, short final tx swaps atomically | [Background Reindex](/en/architecture/reindex) |
| ③ Prepare & question | plan + retrieval → questions | first question up front; topic dedup within a session; coding questions must give tests | [Agent Kernel](/en/architecture/agent-kernel) |
| ④ Interview loop | question + answer → score | asking and scoring separated; sandbox denies network & data dir; failed runs marked `unavailable` | [Code Sandbox](/en/architecture/sandbox) |
| ⑤ Report & sign | scores + evidence → signed report | single assembly point; derived fields filled before signing; citations verifiable | [Provenance & Storage](/en/architecture/provenance-storage) |
| ⑥ Provenance & consolidation | call chain → lineage graph + memory | every conclusion leads back to source; memory feeds the next retrieval | [Provenance & Storage](/en/architecture/provenance-storage) |

## Two side-lines that run through everything

Beyond the main data flow, two side-lines span every stage:

- **Event log (control flow)**: every model call, tool call and state change in every stage writes append-only `events` / `runs` / `tool_calls`; checkpoints replay, interrupts resume. Session state is a projection of the event log, not a mutable object.
- **Egress audit (evidence flow)**: whenever any stage calls a real provider (③ question gen, ④ scoring/voice, ① resume structuring), it first writes an `egress` record (target host, data class, billing), then sends the request; queryable via `/egress` and `/usage`. Storage and keys always stay on your machine.

```mermaid
flowchart LR
  MAIN["Main data flow<br/>① → ② → ③ → ④ → ⑤ → ⑥"]
  EV["append-only event log<br/>checkpoints · interrupts · replay"]
  EG["egress audit<br/>what · to whom · billed"]
  MAIN -.->|write event per step| EV
  MAIN -.->|write record per egress| EG
  EV --> CP["pause / resume / replay"]
  EG --> AUD["/egress · /usage queryable"]
  classDef main fill:#6366f126,stroke:#6366f1,stroke-width:2px
  classDef side fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class MAIN main
  class EV,EG,CP,AUD side
```

## Sequence of one complete interview

The real call order between components from import to a landed report (with a real provider key; keyless mock follows the same order):

```mermaid
sequenceDiagram
  participant U as UI
  participant H as Host
  participant K as Kernel
  participant R as Retrieval / embed
  participant X as Code sandbox
  participant D as Storage / provenance
  participant P as Provider
  U->>H: import resume / KB
  H->>R: structure-aware chunking + local embed
  R->>D: write chunks · atomic index swap
  U->>H: start interview
  H->>K: Planner plan
  K->>R: kb.search to ground questions
  K->>P: question prompt (egress record)
  K-->>U: first question (SSE push)
  U->>H: answer (text / voice / code)
  H->>X: code.run (seatbelt isolation)
  X-->>H: run result
  par analyze ∥ score
    H->>K: Turn Analyst coverage
  and
    H->>K: Judge panel
    K->>P: scoring prompt (egress record)
  end
  K->>D: write events / runs / outbox
  K-->>U: score + followup / next (SSE)
  U->>H: end
  H->>K: Coach review report
  K->>D: report hash + HMAC · project lineage graph
  K->>D: Memory Curator consolidate
  D-->>U: traceable report + lineage graph
```

How to read it:

1. **Indexing is decoupled from interviewing**: import-triggered embedding / index swap happens in a background worker; interview requests are never blocked ([Background Reindex](/en/architecture/reindex)).
2. **The first question doesn't wait for all**: Planner and the first question go first; the rest fill in in the background under the session lock ([Agent Kernel](/en/architecture/agent-kernel)).
3. **Analysis and scoring run in parallel**: Turn Analyst and the Judge panel run together; code-run results feed only the Judge ([Code Sandbox](/en/architecture/sandbox)).
4. **Record before egress**: every provider call writes `egress` first and the call itself writes outbox, finally projected into the lineage graph ([Provenance & Storage](/en/architecture/provenance-storage)).

For the structural layers and module map see [Architecture Overview](/en/architecture/overview).