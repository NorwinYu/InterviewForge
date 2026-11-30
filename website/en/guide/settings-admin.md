# Settings & Admin

This page covers day-to-day configuration: providers and capability routes, local model downloads, retention, backups, and the Admin console.

## Providers & Capability Routes

The Providers page manages Keys and **capability routes** — who executes each capability. This is the most important switch in the product.

- **Keys**: stored on this machine encrypted with AES-256-GCM. The API only ever returns `hasKey`; plaintext is unrecoverable. Key rotations keep a history.
- **Capability routes**: three chat tiers (cheap / fast / strong), embedding, rerank, ASR, TTS, OCR, web search, and web fetch — each switchable individually. Every route shows its locality (local · free / cloud · billed / not configured), so what leaves the machine is visible at a glance.
- **What mock means**: a route pointing at mock uses the **offline deterministic model** — the workflow really executes, but it is not real AI. Hence the "configured a Key but nothing changed" trap: **when a Key exists but chat routes still point at mock, the UI says so explicitly**. Switch the routes to a real provider for real calls.
- **Probe**: test provider connectivity before switching, instead of finding out mid-interview.

## Settings Page

Settings has six tabs:

| Tab | Manages |
| --- | --- |
| General & UI | Theme, interface preferences |
| Retention | Per-category retention periods and overrides; daily automatic cleanup |
| Local Models | Download queue and activation for embedding / voice models (next section) |
| Voice & Recording | TTS read-aloud switch, recording settings; the "don't remind me again" choice resets here |
| Data & Backup | Export / import the full-site backup (tar.gz), covering sessions, resumes, documents, reports, and lineage; import is a complete round-trip |
| Skills & MCP | Skill directories loaded by the host; adding / removing MCP servers and toggling their tools |

### Local Model Downloads

- **Recommended models** install with one click into the download queue; manual model URLs are supported too.
- The **download source** switches between "Official" and "China mirror" — the mirror uses hf-mirror addresses and takes effect immediately.
- Downloads support **pause and resume**; files land in the machine-level model directory, shared by all Profiles.
- After a vector model finishes downloading, click "Activate", then **reindex on the Knowledge page** — only then does semantic retrieval actually use it.

## Admin Console

Visible to the admin role; manages machine-wide data:

- **Overview & stats**: machine-wide usage; audit records filterable by all / Profile / provider / system.
- **Profile management**: add Profiles (member / admin roles), edit name and **target position**, reset PIN, rotate or revoke tokens, delete a Profile (directory and databases removed together). Note: **you cannot delete yourself here**; deleting the current Profile happens under Settings, which requires the PIN again.
- **System settings**: machine-wide switches such as the model download source (official / China mirror).
- **Retention & jobs**: retention cleanup runs daily and can be triggered manually with history; failed jobs can be retried.
- **Runtime info**: version, data directory, health.

New Interview has no "position" field — the **long-term position target is edited in the Admin Profile details**; per-session job requirements go in New Interview's "Target JD".

## Budget & Usage

- Each session can set a budget; when exhausted, the session cannot continue and the UI says so explicitly.
- Usage pages and APIs record cost and egress detail: every outbound call leaves a record, auditable as "what was sent to whom".

## Data & Security Quick Reference

| Item | Behavior |
| --- | --- |
| Profile isolation | Each Profile has its own database directory; mutually invisible |
| PIN | scrypt with per-profile salt |
| Server exposure | Binds `127.0.0.1` only |
| Backup | Export tar.gz; importing into an empty directory restores everything (including the PIN) |
| Legacy upgrades | Missing columns / tables are repaired on startup, data preserved |

For the full mechanisms see [Auth & Security](/en/architecture/auth-security) and [Operations & Data](/en/reference/operations).
