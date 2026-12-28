# Backend architecture

The API records workflow, provider, commitment, operation, evidence and event state, and applies the recovery policy. It does not book travel and it does not replace any provider.

## Processes

- Console: `http://localhost:8080`
- MoveGo Transport: `http://127.0.0.1:8081`
- SkyRoute Flights: `http://127.0.0.1:8082`
- CoastStay Hotels: `http://127.0.0.1:8083`
- AFTERSTATE API: `http://127.0.0.1:8090`

The official Cognizant browser runtime is unchanged. Cross-origin consent and peer invocation still run in the browser. Each provider still owns booking confirmation, idempotency and local booking storage.

## Responsibilities

The API:

- Creates and retrieves workflows
- Registers provider metadata
- Records intended operations and idempotency keys
- Persists append-only workflow events
- Enforces the operation state machine
- Verifies signed receipts and status attestations
- Reconciles unknown outcomes and manages recovery proposals and approvals
- Survives process restart through SQLite

Providers:

- Quote and book simulated flights, stays or transfers on their own origins
- Confirm writes on their own origins
- Remain authoritative for provider booking state

The console:

- Discovers SkyRoute, CoastStay and MoveGo after visitor consent
- Reads backend health, providers and workflows
- Drives the trip workflow and records provider outcomes

## Stack

- Node.js 22+
- TypeScript
- Fastify
- SQLite via `better-sqlite3`
- Drizzle schema definitions
- Zod request validation
- Vitest integration tests against real SQLite files

## Request path

1. Fastify receives the request.
2. Zod validates the body or params.
3. The store opens a `BEGIN IMMEDIATE` transaction.
4. State changes and the matching workflow event commit together.
5. Errors return structured JSON with a stable `error` code.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AFTERSTATE_API_HOST` | `127.0.0.1` | Listen address |
| `AFTERSTATE_API_PORT` | `8090` | Listen port |
| `AFTERSTATE_DB_PATH` | `data/afterstate.sqlite` | SQLite file |
| `AFTERSTATE_LOG_LEVEL` | `info` | Log level |
| `AFTERSTATE_CORS_ORIGINS` | `http://localhost:8080,http://127.0.0.1:8080` | Allowed browser origins |
| `AFTERSTATE_ADMIN_TOKEN` | unset | Enables provider and key administration |
| `AFTERSTATE_PROVIDER_ENDPOINTS` | the three demo servers | JSON map of provider id to server URL |
| `AFTERSTATE_WORKFLOW_AUTH` | on | `0` disables workflow tokens |
| `AFTERSTATE_STALE_AFTER_MS` | `300000` | Age at which an abandoned write becomes `UNKNOWN` |
| `AFTERSTATE_DEMO_FAULTS` | off | `1` enables demo fault routes |
