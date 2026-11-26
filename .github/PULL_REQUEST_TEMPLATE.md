## What changed

<!-- One or two sentences. Link the issue if there is one. -->

## Why

<!-- The problem this solves. If it changes behaviour, say what breaks for whom. -->

## Verification

- [ ] `pnpm verify` passes locally (lint · typecheck · a11y · docs · mermaid · i18n · coverage · eval · build)
- [ ] New behaviour is covered by a test, or I explain why it cannot be
- [ ] If this touches `server/`, `pnpm ifg doctor --strict` still passes
- [ ] If this adds UI text, it is translated (`pnpm i18n:check` reports 0 missing)

## Notes for the reviewer

<!-- Trade-offs, follow-ups, anything you are unsure about. -->
