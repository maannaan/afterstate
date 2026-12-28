# AFTERSTATE

Recovery and reconciliation infrastructure for the Open Agentic Web.

When an agent sends a write to another website and the response is lost, nobody knows whether it happened. AFTERSTATE records what was agreed, treats that outcome as unknown, and settles it from signed provider evidence. It never blindly retries, and replacements or cancellations need the user's approval.

The demo console discovers three independent simulated providers, SkyRoute Flights, CoastStay Hotels and MoveGo Transport, through the official Cognizant browser runtime. Each provider remains authoritative for its own bookings. The Fastify and SQLite API records commitments, verifies provider-signed receipts and reconciles unknown outcomes. It does not book.

## Live demo

- Console: https://afterstate.13-204-176-231.sslip.io/
- MoveGo: https://movego.13-204-176-231.sslip.io/
- SkyRoute: https://skyroute.13-204-176-231.sslip.io/
- CoastStay: https://coaststay.13-204-176-231.sslip.io/

Follow steps 2 to 6 of the quickstart. `docs/deployment.md` explains how the demo is hosted.

## Quickstart

You need Node.js 22 or later and pnpm 12.

```bash
pnpm install
pnpm build
pnpm test
pnpm serve
```

1. Open http://localhost:8080/ in a regular browser. Embedded previews that open popups without an opener cannot complete bookings.
2. Create a trip to Goa.
3. On **Providers**, select **Allow contact** for each provider, get a quote and accept the terms.
4. On **Execution**, open each provider's window and confirm the booking.
5. To see recovery, choose the demo fault **Lose the next response** for a provider before booking. The operation becomes unknown, and **Recovery** lets you reconcile it.
6. Review the result on **Itinerary** and download the JSON report.

All bookings and payments are simulated.

## SDK quickstart

```bash
pnpm example
```

This runs a non-travel print shop built on `@afterstate/sdk`. See `packages/sdk/README.md` to build your own provider and client.

## Local services

- Console: http://localhost:8080/
- MoveGo: http://127.0.0.1:8081/
- SkyRoute: http://127.0.0.1:8082/
- CoastStay: http://127.0.0.1:8083/
- API: http://127.0.0.1:8090/health
- Provider servers: ports 9081 (MoveGo), 9082 (SkyRoute), 9083 (CoastStay)

The console uses `localhost`. Each provider uses `127.0.0.1` on its own port so consent, cookies and origins stay separate.

Demo Goa trip:

- FL-102: ₹9,500
- HT-205: ₹15,000
- TR-309: ₹1,200
- Total: ₹25,700
- Budget: ₹35,000

Internal amounts use INR minor units.

## Testing

`pnpm test` runs the full suite and `pnpm test:faults` runs the fault-injection and peer tests. `docs/testing.md` covers browser verification and conformance. GitHub Actions runs these checks on every push to `main` and every pull request.

## Official runtime

The browser runtime is copied unchanged from `vendor/agentify-website/runtime`, which is a snapshot of Cognizant AI Labs `agentic-web` commit `6d14439f0e3c311e83b48ed84ba0fb6fae1d0fb4`.

## Documentation

- `docs/architecture.md`
- `docs/protocol.md`
- `docs/security-model.md`
- `docs/testing.md`
- `docs/deployment.md`
- `docs/provider-integration.md`
- `docs/backend-architecture.md`
- `docs/api-reference.md`
- `docs/recovery-engine.md`
- `docs/recovery-console.md`
- `docs/fault-testing.md`
- `docs/commitment-model.md`
- `docs/evidence-model.md`
- `docs/cryptographic-verification.md`
- `docs/provider-key-management.md`
- `docs/database-schema.md`
- `docs/event-model.md`
- `docs/official-integration-notes.md`
- `docs/decisions/`
- `packages/sdk/README.md`

## Scope

This repository contains Milestones 1 to 9.

Remaining limitations:

- Demo faults on the live demo are shared by all visitors and expire after two minutes.
- Live model execution has not been verified.
- Commitment-bound bookings live on each provider's server. Other bookings stay in provider browser storage.
- The SDK is not published to npm.
