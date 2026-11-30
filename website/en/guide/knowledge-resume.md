# Knowledge Base & Resume

Evidence-based questions and traceable conclusions come from the knowledge base you import, the topic graph you curate, and the resume you link. This page covers how to feed the system, how to curate it, and how data flows back after an interview.

## Importing Knowledge

The Knowledge page accepts four intake paths, all going through the same structure-aware chunking pipeline:

- **URL import**: fetches the body and stores a local snapshot (`web_snapshots`), so citations still resolve to the content as it was even if the page later changes.
- **File import**: PDF / Markdown / plain text and more; a PDF without Markdown headings is structured by the model, and the result is **merged into** the original text, never overwriting it.
- **Paste**: Markdown or plain text directly.
- **Inbox / directory sync**: drop files into the inbox directory and run "Sync directory" for batch import (scanned / imported / skipped are reported individually).

An FTS5 index is built on import; if a local embedding model is installed, the vector index catches up in the background.

## Collections, Indexes, Retrieval Eval

- **Collections**: material is organized in collections; a session can scope retrieval to a subset, plus there is a cross-collection unified search.
- **Index status**: collection cards state the current retrieval capability plainly — e.g. "weak semantics, install bge-small-zh and reindex" or "index dimensions do not match the current model, please reindex". Follow the hint; nothing is guessed.
- **Reindex**: runs asynchronously in the background (the UI shows "Reindexing done/total" progress) without freezing the page. Reindex once after switching embedding models.
- **Retrieval eval**: measure recall / MRR against a golden set the product generates itself — run it before and after tuning retrieval to know whether things improved.

The pipeline itself (FTS5 + vector RRF, heading-weighted) is described in [Retrieval Pipeline](/en/architecture/retrieval).

## Topic Graph

Topics are a knowledge graph extracted from knowledge-base headings, normalized and clustered; they power the "knowledge topics" picker and the heatmap.

- **Rebuild**: "Rebuild topics" reports created / updated / pending-merge counts; rebuilds are idempotent.
- **Merge suggestions**: the system only proposes merges **pending your confirmation** — accept or ignore each; high-confidence ones can be batch-applied. Every merge is undoable.
- **Hierarchy**: apply a parent-topic hierarchy to group scattered topics.
- **Rename**: topics support a display name, used by the interview picker and the heatmap.

In New Interview, selected topics (up to 8) become the basis for that session's knowledge questions.

## Shared Library

Collections can be shared with other Profiles at three permission levels — `use / edit / admin` — managed per collection; revocation takes effect immediately, ownership can be transferred, and operations are audited. Shared libraries have their own index and reindex entry point. Details: [Shared Library & ACL](/en/architecture/shared-kb).

## Resumes

The Resume page imports PDF / Markdown / plain text, or accepts pasted content. Original files are not stored — only the parsed text and structure.

- **Versions**: each import creates a version; compare two versions' structured fields, skills, projects, and experience. The activated version is what New Interview's "Linked resume" uses.
- **Unconfirmed fields**: fields the model was unsure about after structuring are marked for you to verify.
- **Usage**: with a linked resume, project questions follow your resume's projects and fact-check consistency; the report also shows job-keyword coverage against the resume.

## Memory & Review

After each session the system deposits memories: facts, reflections, and knowledge-point mastery.

- **Heatmap**: mastery and confidence per topic; mastery is updated by the learner model from each answer's key-point hits, and stale topics fade along a forgetting curve. Snapshots can be viewed per session ("after session n").
- **Review queue & wrong-question book**: faded and missed topics enter a spaced-repetition queue.
- **Ask the coach**: the assistant page answers questions like "summarize my weak spots from recent sessions" or "plan a week of review", grounded in your reports, review queue, and heatmap; it only reads the current Profile's data.

All of this belongs to the current Profile only — another Profile sees none of it.

## Next

- [An Interview, End to End](/en/guide/interview-flow): how this material gets used in a session
- [Settings & Admin](/en/guide/settings-admin): model downloads, providers, retention
