# Security Policy

InterviewForge stores interview transcripts, résumés and knowledge-base material. It is
designed to run **on one machine, for one person at a time**, and the threat model follows
from that. Please read the scope before reporting.

## Supported versions

| Version | Supported |
| --- | --- |
| `0.6.x` (current `main`) | ✅ |
| anything older | ❌ |

## Reporting a vulnerability

Report it through GitHub's private vulnerability reporting: open the repository's **Security**
tab and choose **Report a vulnerability**. That opens a private advisory visible only to the
maintainers. **Do not open a public issue, and do not paste exploit details into a discussion.**

There is no security email address yet; if the repository is not yet public, send the report to
whoever handed you a copy and it will be routed to the maintainer.

Please include: what you did, what happened, what you expected, and the version
(`pnpm ifg doctor --json` prints it). We aim to acknowledge within 72 hours.

## Scope

In scope:

- Reading another Profile's sessions, memories, résumés or knowledge base.
- Escalating a member to admin, or reaching `/api/v1/admin/*` as a member.
- Leaking API keys, tokens, embeddings or raw prompts through any response or export.
- Code execution escaping the sandbox (host filesystem, network, other processes).
- Anything that lets a remote web page drive the local API (CSRF, DNS rebinding, CORS).

Out of scope:

- Anything requiring an attacker who already has your OS user account or your
  `~/.interviewforge` directory. The data is not encrypted at rest beyond API keys.
- Running the host on a public interface. It binds `127.0.0.1` and refuses non-local
  `Host` headers; putting it behind a proxy that rewrites those headers voids the design.
- Model output being wrong, biased or unhelpful. That is a product-quality issue, not a
  vulnerability — use the report's citation controls to check it.

## Defaults that matter

These are deliberate and load-bearing; changing them changes the security model.

| Control | Default | Where |
| --- | --- | --- |
| Bind address | `127.0.0.1` only | `IFG_HOST` |
| Non-local `Host` header | rejected with 403 | `server/api.ts` |
| Foreign `Origin` | rejected with 403 | `server/api.ts` |
| Profile isolation | one SQLite database per Profile | `~/.interviewforge/profiles/<id>` |
| API keys at rest | AES-256-GCM, `keys/master.key` (0600) | `server/store/system-store.ts` |
| API keys in responses | write-only; only `hasKey` is returned | `/providers` |
| Profile token | HMAC, TTL-bounded, revocable, per-device | `server/auth.ts` |
| Egress | every external call recorded with destination + size | `egress` table |
| Reports | SHA-256 + HMAC signature per version | `/versions/:v/verify` |

## What is *not* protected

Be honest with yourself about these before putting real data in:

1. **Local disk is trusted.** Anyone with your account can read the databases.
2. **The model provider sees your content.** Whatever you send to DeepSeek (or any
   configured provider) leaves the machine. The egress log tells you exactly what.
3. **No multi-tenant hardening.** Profiles are a privacy boundary for convenience, not a
   security boundary against a determined local attacker.
4. **Code execution is a subprocess with a timeout**, not a hardened sandbox. Do not run
   untrusted code you did not write.
