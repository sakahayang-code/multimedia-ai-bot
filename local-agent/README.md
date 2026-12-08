# Multimedia AI Local Recovery Agent (Termux)

This is the first, read-only monitoring stage of the hybrid Self-Healing system.

## Requirements

- Termux
- Node.js 20 or newer (`pkg install nodejs`)
- Access only to the local services you want to monitor

## Install

From the repository root:

```sh
cd local-agent
cp config/services.example.json config/services.json
npm run check
npm run once
npm start
```

Keep `config/services.json` local; do not commit private hostnames, credentials, or internal topology. The example file is safe to commit.

## Configure checks

Supported types:

- `http`: GET an HTTP(S) health endpoint; default expected status is 200.
- `tcp`: connect to a host and port.
- `process`: check a PID from a PID file.

Set `SELF_HEALING_CONFIG` to use a config file outside this directory.

The sample WhatsApp Gateway URL assumes a `/health` endpoint exists. If your current Gateway does not expose it, that check will correctly report unhealthy until a dedicated health route is added. Do not interpret that as proof the Gateway process is down; use a TCP check against its listening port in the meantime.

## Output

Each cycle writes one JSON report to stdout. Redirect stdout/stderr to a protected local log file if needed. Review logs before sharing them; they may reveal internal network addresses.

## Safety boundary

This optional utility is read-only. It does not:
- execute shell commands
- restart services
- modify application files or databases
- receive remote commands
- transmit health data to the Worker

Remote polling and automated restart actions are intentionally deferred until the Worker API, dedicated agent authentication, job expiry/idempotency, allowlisted action registry, approval workflow, and audit logging are implemented.

## Termux background operation

For initial testing, run it in a foreground Termux session. Do not yet add it to boot automation or rely on it as an independent supervisor. Production background supervision will be documented after lifecycle behavior and Android battery/background restrictions are tested on the target device.
