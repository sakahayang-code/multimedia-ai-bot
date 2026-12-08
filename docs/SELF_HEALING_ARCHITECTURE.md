# Multimedia AI Self-Healing Architecture

Status: implementation proposal and cloud-native foundation. This PR does not merge or deploy to production.

## Goal

Use the Gemini integration already installed in Multimedia AI Bot as the reasoning engine for a full-mode, hybrid-policy Self-Healing Core. The core runs in Cloudflare Workers and does not depend on Termux for cloud-side monitoring.

## Architecture

1. Cloudflare Worker wrapper: preserves the existing application entry point and adds scheduled Self-Healing execution plus protected admin API routes.
2. Health monitor: checks D1, Gemini credential/binding configuration, Telegram Bot API, and the configured WhatsApp Gateway HTTPS ping.
3. Incident manager: deduplicates failures, stores state and evidence, recognizes recovery, and applies notification cooldowns.
4. Gemini incident analyst: analyzes bounded diagnostic evidence and returns a constrained JSON assessment.
5. Deterministic policy engine: validates AI-suggested action IDs and assigns risk independently of AI output. AI text is never executable.
6. Approval manager: creates expiring D1 approval requests for high/critical proposals and exposes administrator-only Telegram approve/reject callbacks.
7. Safe recovery runner: performs bounded retries and subsequent verification. After approval, the only high-risk executor enabled is the existing HTTPS WhatsApp Gateway /restart API, guarded by a fresh /ping preflight. Other approved actions remain queued until dedicated authenticated executors are reviewed.
8. Audit and notification: persists checks, incidents, approvals, decisions, and safe actions in D1; sends incident/recovery reports to configured Telegram administrators.
8. Optional local adapters: Termux or Windows agents may later expose authenticated, allowlisted capabilities. They are not required for the cloud core and must never accept arbitrary shell commands.

## Full mode / Hybrid policy

Full mode means the core continuously monitors supported components, diagnoses incidents, attempts safe recovery, verifies outcomes, learns from retained incident history, and reports status.

Hybrid policy:
- Automatic: bounded retries, health rechecks, incident deduplication, cooldown, and verification.
- Approval required: local service restarts, source changes, dependency changes, database migrations, credential/security/network changes, destructive operations, rollback, and production deployment. The current approval flow records approval and queues the action; it does not yet execute these operations.

The implementation currently provides the cloud monitor, Gemini diagnosis, D1 incident/action/approval audit, Telegram administrator approval buttons, protected status/scan/config API, bounded retries, and an approval-gated WhatsApp session restart through the existing Gateway API. It does not restart the Termux/Node process or execute arbitrary commands. It does not pretend to restart processes on devices it cannot reach.

## Monitored scope and limitations

- Cloudflare D1: direct query check.
- Gemini: credential/binding configuration check; live model availability is exercised only when Gemini is asked to analyze an incident.
- Telegram: Bot API connectivity.
- WhatsApp Gateway: configured public HTTPS /ping endpoint.
- CCTV: only indirectly observable through the Gateway; private camera IPs are not reachable from the Cloudflare edge without a secure network connector.
- Local Termux/Windows processes: detection requires a reachable authenticated agent. Restart requires an explicit allowlisted executor and approval policy.
- GitHub code repair: future work should create a branch and Pull Request, run CI, and wait for owner approval. No production deployment is automated.

## Security requirements

- AI output is untrusted diagnostic data, never shell/SQL/JavaScript.
- Action IDs must be deterministic and allowlisted.
- Bound every timeout, retry count, notification rate, and job lifetime.
- Keep credentials out of logs and AI prompts.
- Authenticate admin API routes with the existing dashboard Basic credentials.
- Use HTTPS, replay protection, idempotency, per-agent authorization, and audit records before enabling any remote local-agent action.
- Never auto-merge or auto-deploy code.

## Rollout

1. Cloud-native monitoring, incident tracking, Gemini analysis, safe retries, and protected admin API (this PR).
2. Local adapter registration and authenticated heartbeat, initially read-only.
3. Explicit allowlisted local recovery actions with verification and approval gates.
4. GitHub PR-based code remediation with tests and owner-controlled merge/deployment.

## Production boundary

No production branch modification, D1 remote migration, secret change, merge, or deployment is part of this PR. Review and owner approval are required before any release.


## Phase 2: Cloudflare Doctor and GitHub Repair Advisor

The second implementation phase adds two administrator-only, read-only workflows:

### Cloudflare Doctor

- Route: `POST /admin/api/self-healing/cloudflare-doctor`
- Rechecks Worker binding/secret presence, D1 connectivity, Gemini configuration presence, and Telegram Bot API connectivity.
- Gemini summarizes only the collected evidence and returns bounded findings and next steps.
- The route is protected by the same dashboard Basic authentication, same-origin check, no-store response headers, and a 60-second manual-scan cooldown.
- It does not modify Worker settings, D1 schema/data, secrets, routes, or deployments.

### GitHub Repair Advisor

- Route: `POST /admin/api/self-healing/github-repair/analyze`
- Requires a configured GitHub token and an issue description plus 1–3 explicitly named source/test/docs/workflow files.
- Reads only from the configured repair base branch (default: `feature/ai-self-healing-termux-agent`).
- Gemini returns a structured proposal containing complete candidate file contents, test suggestions, and risk. Paths must match the supplied allowlist; traversal and secret-like paths are rejected; each file is size-bounded.
- Analysis is proposal-only. A separate admin-only route, `POST /admin/api/self-healing/github-repair/create-pr`, accepts a reviewed proposal only when the authenticated administrator sends `approved: true`.
- The PR executor revalidates every target path, patch size, file SHA (to reject stale proposals), creates a dedicated `ai-repair/*` branch from the configured repair base branch, writes Git blobs/tree/commit, and opens a Pull Request targeting that repair base branch.
- The executor never writes to `main`, never merges, and never deploys. The owner reviews the resulting PR and CI before any merge. A best-effort D1 audit record stores the branch and PR URL.
- GitHub token and file contents are not included in the response except for file paths and blob SHAs.

Cloudflare Doctor remains diagnostic-only. GitHub Repair can create an isolated branch and Pull Request only after a separate authenticated administrator action with explicit `approved: true`. No merge or production deployment is enabled by this phase.
