# An Interview, End to End

From clicking "New interview" to reading the report: what you click, and what actually happens behind each click — which Agent runs, which events are written, where the state lands if something fails.

Prerequisite: a running Host and UI ([Quick Start](/en/guide/quickstart)) and a Profile. Real generation and scoring also need a provider key routed to a real provider ([Settings & Admin](/en/guide/settings-admin)).

<div class="stat-strip">
  <div class="stat"><b>4 steps</b><span>configure → interview → score → report</span></div>
  <div class="stat"><b>8 Agents</b><span>plan / ask / follow up / score / coach / remember</span></div>
  <div class="stat"><b>1st question first</b><span>the rest are prepared in the background</span></div>
  <div class="stat"><b>3 hint levels</b><span>each level feeds into scoring</span></div>
</div>

```mermaid
sequenceDiagram
  autonumber
  participant U as Candidate
  participant W as Interview room
  participant H as Host API
  participant E as InterviewEngine
  participant K as Agent Kernel

  U->>W: confirm config, start
  W->>H: POST /sessions
  H->>E: start(config)
  E->>K: planner + question-smith (first question)
  Note over K: PlanGenerated · QuestionAsked
  E-->>W: first question (SSE keeps streaming)
  Note over E,K: remaining questions prepared in the background<br/>state.prepare = {done,total}
  U->>W: submit an answer
  W->>H: POST /answers (Idempotency-Key)
  H->>E: answer()
  E->>K: interviewer (follow-up when needed)
  E->>K: judge x panel (median)
  Note over K: RoundDecision · ScoreSubmitted
  E-->>W: follow-up / next question / done
  U->>W: end the session
  W->>H: POST /end
  H->>E: end() -> coach review
  E->>K: coach + memory-curator
  Note over K: ReportReady
  E-->>W: report (re-score -> v+1)
```

<p class="fig-cap">Figure 1 · The timeline of one interview</p>

## Step 1 · Configure

### Mix and difficulty

- **Question mix**: fundamentals / project deep-dive / coding. Project deep-dives need a linked résumé.
- **Duration cap** and **difficulty (1–5)**: difficulty drives generation himself — low asks for direct implementation and basic edges, high demands better complexity, hidden stress cases and more edge traps.
- **Interviewer style** changes the *closing rule*, not just the tone:

| Style | `coverageNext` | `maxFollowUps` | Behaviour |
| --- | --- | --- | --- |
| Calm | 0.55 | 2 | relaxed; advances once most points are covered |
| Standard | 0.62 | 2 | default pace |
| Sharp | 0.75 | 3 | keeps pushing; probes edges and failure paths |

> These numbers come from `roundPolicy()` in `server/interview/engine.ts`. Round closing is deterministic code; the model only supplies the judgement input.

### Scope

- **Grounding**: résumé/JD only, knowledge base, or knowledge base plus web.
- **Topics**: up to 8 knowledge points picked from your KB; empty means the planner chooses from the résumé and JD.
- **Target JD** and **linked résumé** are optional; both sharpen generation and appear in the report.

### Services

- **Model tiers**: fast (follow-ups, summaries) and strong (generation, scoring, coaching).
- **Budget**: the session cap and the profile cap both apply, and are re-checked right after each billable call.
- **ASR**: DeepSeek ASR (audio leaves the machine) or off.
- **Web search**: off / agent-decided / prepare-only / live.
- **Egress list**: the last step names exactly what will be sent, before anything starts.

## Step 2 · The room

The first question appears immediately; the rest are prepared in the background.

```mermaid
flowchart LR
  subgraph front["Interview room (browser)"]
    SSE["SSE stream<br/>resumes from fromSeq"]
    DRAFT["Draft answers + recordings"]
  end
  subgraph host["Host (single process)"]
    API["Hono API"]
    ENG["InterviewEngine<br/>one serial lock per session"]
    PREP["Background prepare<br/>state.prepare.done/total"]
  end
  subgraph kernel["Agent Kernel"]
    RUNS["one run = one Agent<br/>context assembly + tools"]
  end
  LOG[("events<br/>append-only")]
  SSE <--> API
  DRAFT --> API
  API --> ENG
  ENG --> PREP
  ENG --> RUNS
  RUNS --> LOG
  LOG --> SSE
  classDef front fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef eng fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef log fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class SSE,DRAFT front
  class API,ENG,PREP,RUNS eng
  class LOG log
```

<p class="fig-cap">Figure 3 · Three concurrent paths: the stream, the engine, the event log</p>

![Interview room](/screenshots/live-room-light-en.png)

<p class="fig-cap">Figure 2 · The room: question, answer area, event stream, debug entry</p>

### Answering

- **Text**: saved verbatim, including fenced code and emoji.
- **Voice**: record, stop, then edit the transcript before submitting. Recordings stay local.
- **Screenshots**: attach an image; the extracted text can be inserted into the answer.
- **Read aloud**: TTS only when you ask for it.
- **Idempotent submit**: every submit carries an `Idempotency-Key`; a retry after a timeout returns the first result and is marked `replayed` instead of appending a second answer and billing twice.

### Coding questions must run

The sandbox is a separate process group with a cleaned environment and `HOME` pointed at a scratch directory; on macOS a kernel sandbox additionally **blocks the network** and **blocks the profile data directory**. Python runs from stdin, so candidate code cannot open the harness and read hidden expectations.

Saying the algorithm out loud does not close the round: until the code has run and passed samples, the interviewer asks you to implement and run it. The run record feeds scoring.

### Follow-ups, hints, pause

- **Follow-up** while coverage is below the style's threshold, up to its cap.
- **Hints** at three levels; each is kept in the transcript and visible to the judge.
- **Pause** stops the clock — paused time is subtracted from `durationSec`, so a long pause does not inflate the session.
- **Leave the page**: state lives in the Host; a restart during scoring marks the session paused so the report can be rebuilt.

### Debug surface

The room streams events (answer length, round decisions, why a follow-up happened). Reconnects resume from `fromSeq`, and events are flushed in batches rather than per token.

## Step 3 · End and score

```mermaid
flowchart TB
  A["End session"] --> B{"every question scored?"}
  B -- no --> C["judge per question<br/>panel median"]
  B -- yes --> D["aggregate existing scores"]
  C --> E["coach: summary / strengths / improvements / dimensions"]
  D --> E
  E --> F["citation verification<br/>verified / partial / unsupported"]
  F --> G["report v1<br/>hash + HMAC"]
  G --> H{"happy?"}
  H -- no --> I["re-score -> v+1<br/>old version kept for diff"]
  I --> G
  H -- yes --> J["export Markdown / JSON"]
  classDef judge fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef report fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
  class C,E judge
  class G,I,J report
```

<p class="fig-cap">Figure 4 · Scoring, verification and report versioning</p>

A question that fails to score is marked `unavailable` rather than given a fabricated score; the total averages only scored questions. A malformed judge field is dropped, not turned into a 50.

## Step 4 · Read the report

![Report](/screenshots/live-report-light-en.png)

<p class="fig-cap">Figure 5 · The report: score, per-question evidence, citation chips, version diff</p>

- **Score**: the mean of per-question scores; unscored questions are listed, not silently counted.
- **Per question**: evidence must come from your answer text; coding questions add test results and a code review.
- **Provenance**: every conclusion maps to a call chain; citation chips jump to the provenance console.
- **Citation verification**: coverage plus verified / partial / unsupported counts, or an explicit "model knowledge only".
- **Versions**: re-score into v+1, compare versions, verify hash and signature after export.

## After the session

Memory is distilled (facts, reflections, per-topic mastery) into the heatmap, wrong-answer book and review queue. See [Knowledge Base & Résumé](/en/guide/knowledge-resume#memory-and-review).

## Next

- [Knowledge Base & Résumé](/en/guide/knowledge-resume)
- [Settings & Admin](/en/guide/settings-admin)
- [End-to-End Flow (architecture)](/en/architecture/full-flow)
