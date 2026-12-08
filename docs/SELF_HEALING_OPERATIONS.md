# AI Self-Healing Core — Operations

## Scope

The Cloudflare-native Self-Healing Core runs inside the existing Multimedia AI Bot Worker. It uses the Gemini integration already present in src/lib/gemini.js and does not require Termux for cloud-side monitoring.

The Worker wrapper delegates normal requests to the existing application and runs Self-Healing during the existing five-minute scheduled trigger.

## Monitored components

- Cloudflare D1: lightweight SELECT 1 check.
- Gemini: verifies API key or AI binding configuration; Gemini performs incident analysis only when needed.
- Telegram Bot API: getMe connectivity check.
- WhatsApp Gateway: configured public HTTPS /ping check using its gateway secret.

A missing optional Gateway URL is reported as not_configured. Private CCTV networks and local processes cannot be reached directly by Cloudflare without a secure connector.

## Hybrid recovery policy

- Automatic: bounded probe retries, health rechecks, incident deduplication, cooldown, and recovery verification.
- Gemini may propose a known action ID. The deterministic policy engine assigns the risk; Gemini cannot lower it.
- High/critical proposals create a D1 approval request and send Telegram inline buttons to configured administrators.
- Approval requests expire after 30 minutes. Only configured Telegram administrators can approve or reject them.
- Approval is checked once, recorded with the administrator ID, and audited. The one executor enabled here is restart_whatsapp_gateway: after approval it checks /ping, calls the existing HTTPS /restart API only if the Gateway is still unreachable, and verifies recovery on a later scheduled scan. Other approved actions remain approved_queued and are not executed.
- No arbitrary AI-generated shell, SQL, JavaScript, or configuration is executed.

The following action IDs may be proposed for later executor integration:
- restart_whatsapp_gateway
- restart_local_service
- change_gateway_config
- create_github_pr
- database_migration
- production_deploy

No executor for those high-risk actions is enabled in this phase. Approved work remains queued until a separately authenticated, allowlisted executor with verification and idempotency is implemented. Database migration and production deployment remain subject to a separate explicit release process even after executor support exists.

## Admin Telegram approvals

Each approval card includes:
- component, proposed action, deterministic risk, and AI rationale
- approve (queue only) and reject buttons
- 30-minute expiry

The callback handler checks the sender against the existing administrator allowlist. A request can transition only once from pending. Replayed, expired, or already decided requests are rejected.

## Admin API

Routes require HTTP Basic authentication using the existing dashboard username and administrator password. The API fails closed unless the password exists in D1 or the ADMIN_PASSWORD secret:
- GET /admin/api/self-healing — checks, incidents, actions, and approvals.
- POST /admin/api/self-healing/scan — manual scan, limited to once per 60 seconds.
- POST /admin/api/self-healing/config — JSON body {"enabled":true} or {"enabled":false}.

The API uses Cache-Control: no-store and rejects cross-origin requests.

## Storage

Tables are initialized lazily by the Worker; no remote migration is run:
- self_healing_checks
- self_healing_incidents
- self_healing_actions
- self_healing_approvals

## Validation

Run locally:

~~~sh
npm test
npx wrangler dev
~~~

Do not run npm run deploy during review. Merge and deployment require the owner's explicit approval.

## Termux agent

local-agent/ remains optional and read-only. It is not required by cloud monitoring and does not receive remote commands.

## Admin dashboard refresh and manual scan cooldown

- The Self-Healing panel refreshes its status from the protected GET endpoint every 30 seconds while the admin dashboard is open.
- Refresh is skipped while a manual scan or configuration change is in progress; the dashboard does not start additional health scans during polling.
- A successful manual scan displays a 60-second client-side cooldown. An HTTP 429 response uses the server-provided `retryAfterSeconds` value and disables the scan button until the displayed wait expires.
- The server remains authoritative: client countdowns are only a usability aid and do not replace the atomic D1 cooldown claim.

## Termux agent connectivity boundary

- The current Termux agent remains local and read-only. It prints its health report to stdout and does not send data to the Worker.
- No remote heartbeat, remote command channel, or restart executor is enabled by this change.
- Cloudflare cannot directly inspect Android-local processes or private LAN services. Any future connection must add per-agent authentication, replay protection, bounded payload validation, expiry/idempotency, and D1 audit before exposing agent state in the dashboard.
- No arbitrary shell command may be accepted from Gemini, Telegram, or the Worker. Local restarts remain approval-gated and require a separately reviewed allowlisted executor.
