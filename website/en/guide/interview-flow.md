# An Interview, End to End

From clicking "New Interview" to reading the report — this page walks the whole user path. The wording matches the actual UI buttons, so you can follow along click by click.

Prerequisites: the Host and frontend are running per the [Quick Start](/en/guide/quickstart), and a Profile exists. For real question generation and scoring, configure a Key on the Providers page and switch the capability routes to a real provider (see [Settings & Admin](/en/guide/settings-admin)).

## Step 1 · New Interview

New Interview has four steps; every option can be adjusted before starting.

### 1. Direction & Mix

- **Question type mix**: the ratio of knowledge questions, project deep-dives, and handwritten coding. Project deep-dives need a linked resume to have material.
- **Duration cap**: the session's minute limit.
- **Difficulty (1–5)**: the target difficulty, which directly shapes question generation — low difficulty tests direct implementation and basic edge cases; high difficulty demands better complexity, hidden stress cases, and more edge-case traps.
- **Interviewer style (three levels)**:
  | Level | Behavior |
  | --- | --- |
  | Calm | Even tone, encouraging; moves on once the key points land |
  | Standard | Default pacing and follow-up pressure |
  | Sharp | Direct tone, sustained pressure; probes edge cases and failure paths, with a higher coverage bar and more follow-ups allowed |

  Style is not just wording: it changes the threshold for "this round is covered" and the follow-up cap.

### 2. Scope & Basis

- **Question basis**: where questions come from — resume + JD only, knowledge base, or knowledge base + web.
- **Knowledge topics**: topics extracted from the knowledge base; pick up to 8. Selected topics drive this session's knowledge questions; unselected means auto-picked from the resume and JD. Where topics come from and how to curate them: [Knowledge Base & Resume](/en/guide/knowledge-resume).
- **Target JD** (optional): paste the job description; the planner references it when planning and generating questions, and the report shows keyword coverage against your resume.
- **Linked resume** (optional): project questions follow the projects on your resume and fact-check consistency. You can start without one.

### 3. Session Services

- **Model tiers**: fast (follow-ups, summaries) and strong (question generation, scoring, coach review), selectable per provider model.
- **Budget**: this session's cost cap. When exhausted, answering stops and the UI says so explicitly.
- **Speech recognition**: DeepSeek ASR (cloud — audio leaves the machine) or off (keyboard only, no audio egress).
- **Web search**: off / agent-decided / prepare-only / live. Search terms go to the search service; page bodies are snapshotted locally.
- **Privacy manifest**: this step lists exactly what leaves the machine for this session (conversation content, audio, search terms) before you confirm.

### 4. Confirm & Start

Review the config summary (types, count, duration, difficulty, style, voice, web) and start.

## Step 2 · The Live Room

Once started, **the first question arrives immediately while the rest are generated in the background** — you never wait for the full set.

### Answering

- **Text**: type directly. Extreme lengths, emoji, and code blocks are all stored verbatim.
- **Voice**: click the record button to start, click again to stop; the transcript fills the input box and **remains editable before submitting**. Too-short or silent recordings prompt a retry. Recording archives stay on this machine.
- **Vision**: upload a screenshot / architecture diagram for the model to read; the result can be inserted into your answer as interviewer-visible context.
- **Read aloud**: questions and follow-ups can be read via TTS; synthesis happens only when you click. Manage under Settings → Voice & Recording.

### Coding questions: you must actually run code

Coding questions come with a code editor and a "Run Code" button on the right, executing in an isolated sandbox (no network; fixed timeout and output caps).

One explicit rule: **describing a solution verbally does not close the round**. Until you have run code in the editor, the interviewer will not move on — it explicitly asks you to implement and click "Run Code", pass the samples, and only then discuss the approach. Run records (status, samples passed) feed into scoring.

### Follow-ups, Hints, Pause

- **Follow-ups**: after each answer, an analyzer judges whether the round is covered; if not, it follows up (cap varies by style), otherwise it moves to the next question.
- **Hints**: when stuck, ask for a hint — up to 3 levels, progressively deeper. Hints stay in the transcript as "Hint · L1/L2/L3" and are visible to scoring.
- **Pause / Resume**: pausing stops the clock.
- **Leaving the page**: session state persists in the local Host; leave anytime and resume from "In progress" on the dashboard.

### Debug feed

The live room has an event feed (answer length, round decisions, follow-up reasons). When something looks off, read the events instead of guessing.

## Step 3 · End & Score

Clicking "End interview" first shows statistics (answers, elapsed time, model calls); confirming enters "Scoring". When done, you are redirected to the report; even if you refresh or disconnect at that moment, re-entering fetches the generated report — nothing is lost.

If scoring fails for an individual question, that question is marked `unavailable` rather than given a fabricated score; the total averages only successfully scored questions.

## Step 4 · Reading the Report

- **Total score**: the ring score equals the mean of per-question scores; unanswered questions are excluded and listed explicitly.
- **Per-question review**: each question is scored by an independent Judge panel (median); evidence must come from your answer text. Coding questions include a codeReview (style, complexity, edge cases).
- **Knowledge trace**: the call chain and citations behind every conclusion; clicking a citation marker jumps to the lineage console at the source.
- **Citation check**: coverage plus verified / partial / unsupported counts. If a session had no citable local material, the report says so plainly: conclusions came from the model's own knowledge, unchecked.
- **Rescore & versions**: rescore to produce v+1; old versions are kept and comparable. Reports carry a hash and signature, verifiable after export.
- **Export**: Markdown (with per-question evidence and reference answers) and JSON.

## After the Session

Each finished session deposits memories (facts, reflections, knowledge-point mastery) that surface in the heatmap, the wrong-question book, and the review queue; you can also take the report to the coach assistant for a review. See [Knowledge Base & Resume · Memory & Review](/en/guide/knowledge-resume#memory-review).

## Next

- [Knowledge Base & Resume](/en/guide/knowledge-resume): make questions evidence-based
- [Settings & Admin](/en/guide/settings-admin): providers, models, retention, admin console
- [End-to-End Flow (architecture view)](/en/architecture/full-flow): what every agent does behind the scenes
