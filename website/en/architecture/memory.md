# Memory & Review

Memory is not "store the chat log": after each session the Memory Curator distills **evidence-backed structured memory**, the learner model updates mastery BKT-style, and a review queue schedules spaced repetition. Every number is a hard constant, recomputable.

## Four memory kinds

| Kind | Table | Semantics |
| --- | --- | --- |
| `core` | `memory_blocks` | user/role core blocks; retrieval hits score a fixed 0.75 |
| `fact` | `facts` | facts with entity and **validity window** (`valid_from` / `valid_to`); retrieval only takes `valid_to IS NULL` |
| `episode` | `episodes` | session summaries; retrieval takes the latest 40 |
| `reflection` | `reflections` | review reflections; curator output tagged `curator` |

Retrieval scoring (`scoreText`):

```text
score = 0.55 × text relevance + 0.25 × importance + 0.2 × recency
```

## Memory Curator: post-session only, best-effort

- Single trigger: the finish flow **after the report is persisted**; a curator outage emits `curator_failed` but the session **still reaches `ended`** — memory consolidation must never block the main flow.
- Proposals go through `memory.propose` (zod: `kind ∈ fact|episode|reflection` + optional evidence); the engine applies them:
  - episode → `episodes`, importance default **0.6**;
  - fact → `facts`, confidence default **0.7**, source = sessionId;
  - reflection → `reflections`, tags `['curator']`.
- The same step also runs per-question `updateLearnerModel`, `consolidateSession` (with JD gaps top-2) and a `snapshotLearner` snapshot.

## Learner model: BKT-style mastery

`learner_kp` starts at importance 0.6 / mastery 0.5 / confidence 0.3. Each answer updates:

```text
pCorrect  = prior × (1 − slip) + (1 − prior) × guess      slip 0.1 · guess 0.2
posterior = Bayesian posterior (observed ≥ 0.5 counts as correct)
mastery   = clamp(posterior × (1 − learn) + observed × learn, 0.05, 0.98)   learn 0.12
confidence = min(0.95, confidence + 0.08)
```

The session's **weakest topic** additionally loses 0.03 mastery (floor 0.05) — a weak spot is not erased by one high score.

## Review queue: spaced repetition

Two enqueue sources:

| Source | Due | Stability | Difficulty | Dedup |
| --- | --- | --- | --- | --- |
| session's weakest question | +1 day | 1.2 | 6 | skip if the kp already has a **future due** (rescores don't flood) |
| JD gaps top-2 (`JD · <gap>`) | +2 days | 1 | 5 | skip if any row exists for the kp |

Completing a review (`completeReview`, rating `again / hard / good / easy`):

```text
stability  = max(0.4, stability × {again 0.3, hard 1.2, good 2.2, easy 3.2})
difficulty = clamp(difficulty + {again +0.6, hard +0.2, good 0, easy −0.4}, 1, 10)
interval   = again → 0.2 day; otherwise max(1, round(stability)) days
```

Each review writes `review_log` (rating / stability / difficulty / due) and runs another BKT-style mastery update with observed (again 0.15 / hard 0.45 / good 0.8 / easy 0.95), confidence +0.05.

## Heatmap and wrong-book

- **Heatmap** (`GET /api/v1/heatmap`): `learner_kp` grouped by theme, mastery/confidence weighted by importance (practised only), plus a `kp_snapshots` session timeline — progress is visible.
- **Wrong-book** (`GET /api/v1/review/wrong-book`): threshold default **70** (query-tunable, clamped 1–100); questions below it enter the wrong-book for review.


## Structure at a glance

```mermaid
flowchart LR
  SES["Session ends"] --> CUR["memory-curator<br/>after the session"]
  CUR --> F["facts<br/>projects · stack · decisions"]
  CUR --> R["reflections<br/>weak spots exposed"]
  CUR --> K["mastery<br/>hit / partial / miss"]
  F --> NEXT["grounding for the next session"]
  R --> COACH["coaching and targeted advice"]
  K --> HEAT["heatmap"]
  K --> WRONG["wrong-answer book"]
  K --> REV["review queue<br/>spaced repetition"]
  REV --> SES
  classDef src fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
  classDef mem fill:#6366f126,stroke:#6366f1,stroke-width:1.5px
  classDef out fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
  class SES src
  class CUR,F,R,K mem
  class NEXT,COACH,HEAT,WRONG,REV out
```

<p class="fig-cap">Figure 1 · Three destinations for memory, and the loop back</p>
