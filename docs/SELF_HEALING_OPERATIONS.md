# AI Self-Healing Core — Operations

## Scope

The Cloudflare-native Self-Healing Core runs inside the existing Multimedia AI Bot Worker. It uses the Gemini integration already present in src/lib/gemini.js; it does not install a second AI provider and does not require Termux for cloud-side monitoring.

The Worker wrapper in src/self-healing-entry.js delegates normal requests to the existing application and runs the Self-Healing cron alongside the existing scheduled tasks. The existing src/index.js application logic is not rewritten.

## Monitored components

- Cloudflare D1: lightweight SELECT 1 check.
- Gemini: verifies that an API key or Workers AI binding is configured. A live Gemini request is made only when an incident needs AI analysis, to avoid spending tokens on every five-minute heartbeat.
- Telegram Bot API: getMe connectivity check.
- WhatsApp Gateway: HTTPS /ping check using the configured gateway secret.

A missing optional Gateway URL is reported as not_configured, not as an outage. CCTV is not independently reachable from Cloudflare when its camera network is private; this version can only report the Gateway dependency.

## Recovery and Hybrid policy

- Low-risk automatic behavior: bounded health-check retries with short backoff, incident deduplication, and recovery verification on the next scheduled scan.
- AI analysis: Gemini returns a constrained JSON assessment. The parser accepts only the action identifiers retry_probe, verify_recovery, request_admin, and none.
- AI text is never executed as shell, JavaScript, SQL, or configuration.
- Restarting local services, modifying code/configuration, database migrations, deleting data, credential/security changes, rollback, and production deployment are not automatically executed. They remain administrator-controlled.
- Persistent incidents are stored in D1 and reported to configured Telegram administrators. Notifications are deduplicated and rate-limited.

This phase establishes the cloud-native monitoring, incident, AI diagnosis, and safe retry foundation. It does not claim to restart an offline Termux/Windows process or repair a private CCTV network. Those actions require a separate authenticated executor and explicit approval workflow.

## Admin API

All routes require HTTP Basic authentication using the existing dashboard credentials (username: Multimediatama Ai Bot).

- GET /admin/api/self-healing — current configuration, latest checks, incidents, and action audit.
- POST /admin/api/self-healing/scan — run a manual scan; limited to one request per 60 seconds.
- POST /admin/api/self-healing/config — JSON body {"enabled":true} or {"enabled":false} to pause/resume scheduled monitoring.

The API returns Cache-Control: no-store and rejects cross-origin POST requests.

## Storage

Tables are created lazily by the Worker in D1; no remote migration is run by this feature:

- self_healing_checks
- self_healing_incidents
- self_healing_actions

Check history is capped at 500 rows. Incident and action records are retained for audit.

## Validation

Run locally:

~~~sh
npm test
npx wrangler dev
~~~

Then authenticate to the local Worker and test the status and manual scan endpoints. Do not run npm run deploy as part of review. The PR must be reviewed and explicitly approved before merge or production deployment.

## Termux agent

local-agent/ remains an optional, read-only diagnostic utility. The Cloudflare Self-Healing Core does not depend on it, and it does not receive remote commands or restart local services.
