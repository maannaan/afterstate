# Milestone 9 completion report: Deployment and conformance

Milestone 10 has not started. The official Cognizant runtime is unchanged.

## Live demo

- Console: https://afterstate.13-204-176-231.sslip.io/
- MoveGo: https://movego.13-204-176-231.sslip.io/
- SkyRoute: https://skyroute.13-204-176-231.sslip.io/
- CoastStay: https://coaststay.13-204-176-231.sslip.io/

## What was built

- `deploy/server.mjs`, one Node.js process that serves the four sites on separate origins. The API is on the console's origin and each provider server is on its provider's origin.
- Site bundling that replaces local addresses with the deployed origins and rebuilds the networks.
- CORS for the public network files, the required worker Content-Security-Policy, framable bridges and HSTS.
- Per-address rate limits, storage limits and expiring demo faults.
- Hosting on an AWS Lightsail VM with Caddy for HTTPS and persistent storage in `/var/lib/afterstate`.
- A GitHub Actions workflow that tests, rehearses the deployment and deploys `main`.

## Exit criteria

| Criterion | Result |
| --- | --- |
| Public demo works | Pass |
| All public network files load | Pass |
| Conformance reports are saved | Pass |

## Verification

- `pnpm build`: pass
- `pnpm test`: 186 of 186 pass, including 4 deployment tests
- Local deployment rehearsal: 43 of 43
- Public deployment checks: 43 of 43, including the Milestone 6 (25) and Milestone 7 (15) browser checks over HTTPS
- Official conformance on the public origins: pass for all four sites
- Partner checks for the three providers: pass
- Provider signing keys survive a service restart
- GitHub Actions: all three jobs pass

## Files

Created: `deploy/`, `Dockerfile`, `.dockerignore`, `.github/`, `apps/afterstate-console/src/origins.ts`, `scripts/rehearse-deployment.mjs`, `scripts/verify-milestone-9.mjs`, `scripts/chrome-path.mjs`, `tests/deploy/`, `docs/deployment.md`, `docs/verification/milestone-9/`.

Modified: the console's model, API client and app, the API store, the provider server and demo faults, the browser verification scripts, `README.md`, `package.json`, `.gitignore` and the architecture, security and testing docs.

## Limitations

- The conformance checker skipped its real model request because no `CONFORMANCE_OTARI_API_KEY` was set.
- Demo faults are shared by all visitors of a provider and expire after two minutes.
- The demo runs on a single VM with no off-site backup.
- The addresses use `sslip.io`, which depends on that DNS service and the VM's static IP.
