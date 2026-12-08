# Multimedia AI Self-Healing Architecture

Status: proposal and implementation plan. This document does not enable production recovery.

## Goals

Build a hybrid self-healing system for the complete Multimedia AI environment:
- Cloudflare Worker, D1, Telegram webhook and Gemini API
- Termux Android Local Recovery Agent
- WhatsApp Gateway and Cloudflare Tunnel
- CCTV/network reachability checks
- GitHub Actions and deployment health

The Cloudflare Worker is the control plane. A separate Node.js agent in Termux is the local execution plane. The agent initiates outbound HTTPS requests; the Worker must never attempt to execute shell commands on the Android device.

## Hybrid policy

### Automatic, low-risk actions
- bounded retries with exponential backoff for transient API failures
- repeat HTTP/TCP health checks
- restart only explicitly registered services through fixed, administrator-configured action IDs
- stop after a small retry budget and apply a cooldown
- verify recovery after every action

### Approval required
- source-code edits, dependency installation/upgrades, migrations and database writes beyond normal application operation
- credential, firewall, security and network configuration changes
- production deployment and rollback
- deleting files/data or running arbitrary shell commands

AI output is diagnostic input only. It is never interpreted as shell, JavaScript, SQL, or executable configuration. The deterministic policy engine validates every proposed action against a local allowlist.

## Components

1. Health Monitor: scheduled checks and status snapshots.
2. Incident Manager: deduplicates failures and tracks open/recovered incidents.
3. Error Analyzer: summarizes bounded, redacted diagnostic evidence.
4. Repair Planner: proposes a typed action, risk class, rationale and verification.
5. Policy/Approval Manager: permits safe actions and gates risky changes.
6. Local Recovery Agent: polls the Worker over outbound HTTPS and runs only fixed local action IDs.
7. Recovery Verifier: repeats the original check and records the result.
8. Audit Log: append-only incident/action history with timestamps and outcome.

## Termux agent MVP (this PR)

The initial agent is deliberately read-only. It supports:
- HTTP health checks
- TCP port checks
- PID-file process checks
- one-shot and periodic monitoring
- JSON output and graceful shutdown

It does not yet poll the Worker, receive remote commands, restart services, modify files, or access secrets. These capabilities will be introduced only after the Worker-side authenticated queue, approval flow, replay protection, and audit trail are implemented and tested.

## Proposed Worker API (future phase)

- `POST /api/self-healing/heartbeat`: authenticated agent status
- `GET /api/self-healing/agent/poll`: retrieve one queued, expiring job
- `POST /api/self-healing/agent/ack`: acknowledge job and report result
- `GET /api/self-healing/status`: admin-only health summary
- `POST /api/self-healing/approval`: admin-only approval/rejection

Use a dedicated agent credential, HTTPS, request timestamp + nonce or short-lived signed token, constant-time secret comparison where applicable, strict payload schemas, per-agent authorization, job expiry, idempotency keys, and rate limits. Never reuse Telegram, Gemini, WhatsApp, or Cloudflare API credentials.

## Rollout sequence

1. Read-only local monitoring (this PR).
2. Worker health registry, incident storage and Telegram reporting.
3. Authenticated Termux heartbeat and outbound job polling.
4. Fixed allowlisted recovery actions with bounded retries and verification.
5. Telegram approval UI for medium/high-risk changes.
6. GitHub PR-based code repair, CI tests, and owner-approved deployment.

## Operational safeguards

- Keep the current production branch unchanged until the owner reviews and merges a PR.
- Do not run migrations or deploy as part of the agent.
- No arbitrary command execution and no AI-generated shell commands.
- Use least-privilege Android/Termux permissions.
- Redact tokens, query strings and personal data from logs.
- Enforce per-action timeout, retry ceiling, cooldown and global circuit breaker.
- Preserve incident and action audit records.
- If the agent or Worker is unavailable, report monitoring as unknown; do not infer that services are healthy.

## Validation

Before enabling automatic recovery, test transient timeout, persistent outage, invalid configuration, unreachable Termux device, duplicate job delivery, expired job, unauthorized request, failed restart, and successful restart followed by verification.
