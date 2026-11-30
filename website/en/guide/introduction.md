# Introduction

InterviewForge is a **local-first, fully traceable** AI interview studio: your résumé, knowledge base and API keys stay on your machine. Reasoning leaves the machine only when you configure a provider, and every outbound call is recorded.

<div class="stat-strip">
  <div class="stat"><b>8 Agents</b><span>planning · asking · scoring · coaching</span></div>
  <div class="stat"><b>15 Tools</b><span>zod-validated, permission-tiered</span></div>
  <div class="stat"><b>14 Gates</b><span>run on every commit</span></div>
  <div class="stat"><b>3 Layers</b><span>claim → citation → call</span></div>
</div>

## The problem it solves

Interview practice usually ends with "I did a lot of questions" and no answer to *why the score was low*. InterviewForge turns that into three verifiable things:

1. **Questions have provenance.** They come from your knowledge base and résumé, not a random question bank — every question traces back to a section.
2. **Scores have evidence.** Each question is judged independently; key points must cite your own answer text. Claims that cannot be grounded are marked `partial` / `unsupported`.
3. **Reviews are traceable.** Every conclusion maps to the call chain (which Agent, which call, which context) and jumps to the provenance console.

![Overview](/screenshots/dashboard-light-en.png)

<p class="fig-cap">Figure 0 · Overview: today's recommendation, session config, egress notice</p>

## System at a glance

```mermaid
flowchart LR
  subgraph input["Your local material"]
    R["Résumé"]
    KB["Knowledge base<br/>Markdown / docs"]
    JD["Target JD"]
  end
  subgraph kernel["Agent Kernel (local process)"]
    P["planner"] --> Q["question-smith"]
    Q --> I["interviewer"]
    I --> A["turn-analyst"]
    A --> J["judge"]
    J --> C["coach"]
    C --> M["memory-curator"]
  end
  subgraph out["Output"]
    REP["Traceable report<br/>hash + HMAC"]
    LIN["Lineage graph<br/>SAW · PRODUCED · CITES"]
  end
  R --> P
  KB --> Q
  JD --> P
  J --> REP
  REP --> LIN
  M --> KB
  classDef input fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef kernel fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef out fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  class R,KB,JD input
  class P,Q,I,A,J,C,M kernel
  class REP,LIN out
```

<p class="fig-cap">Figure 1 · Material → Agent Kernel → report and lineage</p>

## Three design rules

### 1. Local-first, without pretending

"Local-first" means **storage and keys live on your machine**, not that nothing ever leaves it. Once a real provider key is configured, LLM inference sends résumé text, KB chunks, questions and your answers **to that provider**; voice, OCR, vision and web search behave the same way. Only the keyless mock mode is fully offline — and the mock is a deterministic harness, **not** a model.

Every outbound call is recorded in `egress`, so "what was sent to whom" is auditable. The last step of session setup lists exactly what will leave the machine.

### 2. Deterministic shell, model judgement inside

Flow control, budgets, round closing and state transitions are **code**. The model only answers questions that need judgement — "was this answer explored far enough", "how good was it". Practical consequences:

- the same input produces the same flow behaviour, even if you swap models;
- a failure can be localised to "the flow was wrong" or "the model judged wrong";
- cost is predictable, because the model cannot silently add a round.

### 3. Every number is traceable

A conclusion travels **claim → citation → call → payload**. The report signature covers that chain; changing anything breaks the hash. That is what "report hash + HMAC signature" is for: after export you can verify it yourself.

## Boundaries

| It does | It does not |
| --- | --- |
| Local hybrid retrieval (lexical + vector), topic extraction and hierarchy | Replace the pressure of a real interview |
| Per-question scoring with citations and citation verification | Guarantee agreement with a human interviewer |
| Real code execution (Python / JS / C++ / Java) | Arbitrary languages and dependencies |
| ASR, TTS, vision, web search | Run a real LLM fully offline |
| Report versioning, re-scoring, signature verification | Cloud collaboration or multi-user live sessions |

## Where to read next

- **Get it running** → [Quick Start](/en/guide/quickstart)
- **What happens when you click** → [An Interview, End to End](/en/guide/interview-flow)
- **How the code is layered** → [Layers & Modules](/en/architecture/overview)
- **Measurements and trade-offs** → [Decisions & Benchmarks](/en/research)
