# Deployment

The live demo runs on an AWS Lightsail VM in Mumbai with Caddy for HTTPS. Its origins are in `deploy/production.env`:

- Console: https://afterstate.13-204-176-231.sslip.io/
- MoveGo: https://movego.13-204-176-231.sslip.io/
- SkyRoute: https://skyroute.13-204-176-231.sslip.io/
- CoastStay: https://coaststay.13-204-176-231.sslip.io/

`deploy/server.mjs` serves the whole demo from one Node.js process. Each site has its own host name, so the four sites stay separate browser origins.

| Host | Serves |
| --- | --- |
| Console | Console site and the AFTERSTATE API under `/api/v1` |
| MoveGo | MoveGo site and its provider server under `/v1` |
| SkyRoute | SkyRoute site and its provider server under `/v1` |
| CoastStay | CoastStay site and its provider server under `/v1` |

At startup the server copies the four sites, replaces their local addresses with the deployed origins and rebuilds their networks. The official runtime is copied unchanged.

## Requirements

- A host that runs Node.js 22 or a Docker container continuously.
- Persistent storage for the SQLite database, provider signing keys and ledgers.
- Four host names with HTTPS, all routed to the same server with the original `Host` header.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AFTERSTATE_CONSOLE_ORIGIN` | required | Public console origin |
| `AFTERSTATE_MOVEGO_ORIGIN` | required | Public MoveGo origin |
| `AFTERSTATE_SKYROUTE_ORIGIN` | required | Public SkyRoute origin |
| `AFTERSTATE_COASTSTAY_ORIGIN` | required | Public CoastStay origin |
| `AFTERSTATE_DATA_DIR` | `deploy/data` | Persistent data directory |
| `PORT` | `8080` | Listen port |
| `AFTERSTATE_TRUST_PROXY` | off | `1` reads the client address from `X-Forwarded-For` |
| `AFTERSTATE_DEMO_FAULTS` | `1` | `0` turns off demo faults |
| `AFTERSTATE_FAULT_TTL_SECONDS` | `120` | How long a demo fault lasts |
| `AFTERSTATE_MAX_PROVIDER_ENTRIES` | `20000` | Ledger limit per provider |
| `AFTERSTATE_MAX_DB_MB` | `512` | Database size after which new workflows are refused |

Workflow tokens are always required. Admin routes stay disabled unless `AFTERSTATE_ADMIN_TOKEN` is set, because the server registers provider keys itself.

## Headers

- `agent-manifest.json`, network files, `links.json`, `agent-mcp.json` and the `.well-known` discovery files send `Access-Control-Allow-Origin: *`.
- `runtime/sandbox-worker.js` sends the required Content-Security-Policy.
- `bridge/` can be framed by other sites.
- The API allows only the console origin. Provider servers accept writes only from their own origin.
- Responses send `Strict-Transport-Security`.

## Limits

Each client address may make 600 API requests, 20 new workflows, 120 provider requests and 30 demo fault changes per minute. Direct access to a provider's fault route is blocked.

## Rehearse locally

```bash
pnpm build
pnpm rehearse:deployment
# in another terminal
node scripts/verify-milestone-9.mjs --rehearsal
```

## Run on a VM

1. Install Node.js 22 and Caddy, and create an `afterstate` user.
2. Copy the repository to `/opt/afterstate` and run `pnpm install --frozen-lockfile && pnpm build`.
3. Write the four origin variables to `/etc/afterstate.env`.
4. Install `deploy/afterstate.service` and start it.
5. Use `deploy/Caddyfile` with the four host names.

`deploy/deploy.sh` does these steps for the VM in `deploy/production.env`. It builds locally, prepares a fresh VM with `deploy/setup-vm.sh`, copies the build and restarts the service.

## GitHub Actions

`.github/workflows/ci.yml` runs on pushes to `main`, on pull requests and on demand.

- **Build and test** checks the committed networks and the official runtime, builds the workspace, runs the tests and checks the packaged SDK.
- **Rehearse deployment and conformance** starts the production server on the runner and runs the deployment checks, the official conformance checker and the browser checks.
- **Deploy to production** runs on `main` after both jobs pass. It deploys to the VM and then checks the live sites and their conformance.

Reports are saved as workflow artifacts. Add these repository secrets:

| Secret | Value |
| --- | --- |
| `AFTERSTATE_SSH_KEY` | Private SSH key allowed to log in as `ubuntu` on the VM |
| `AFTERSTATE_KNOWN_HOSTS` | The VM's `known_hosts` line |
| `CONFORMANCE_OTARI_API_KEY` | Optional key for the conformance checker's real model request |

## Run with Docker

```bash
docker build -t afterstate .
docker run -p 8080:8080 -v afterstate-data:/data --env-file afterstate.env afterstate
```

## Verify

```bash
set -a; . deploy/production.env; set +a
pnpm verify:milestone-9
```

This checks the public files, headers, API and provider servers, runs the official conformance checker on all four sites and drives the console in Chrome. Reports go to `docs/verification/milestone-9/`. Set `CONFORMANCE_OTARI_API_KEY` to include the checker's real model request.
