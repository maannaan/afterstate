# Milestone 5 completion report: Recovery engine

Milestone 6 has not started. The official Cognizant runtime is unchanged.

## What was built

- Outcome recording that turns lost provider responses into `UNKNOWN`.
- A read-only reconciliation API that looks up the original idempotency key and verifies a provider-signed, nonce-bound status attestation and receipt.
- A deterministic recovery policy that compares evidence and chooses `SUCCEEDED`, `FAILED`, `UNKNOWN` or `MANUAL_REVIEW`.
- Recovery proposals for reconciliation, waiting, replacement, cancellation and manual review.
- Approvals bound to the exact proposal hash and operation version.
- Demo fault injection on the provider servers.

Details are in `docs/recovery-engine.md`.

## Architecture changes

- Commitment-bound bookings now live on each provider's own server, so the backend can look them up after a lost response. The visitor still confirms in the provider window.
- Migration `003_recovery` adds `recovery_proposals`, `approvals` and `reconciliation_attempts`.
- Provider key registration now requires an admin token.

## Milestone 4 defect fixed

The Milestone 4 booking windows used the `pattern` schema keyword, which the official runtime rejects. That broke provider bridge actions and caused the browser regression to hang. The schema is fixed and `tests/protocol/bridge-schemas.test.mjs` now registers every bridge action with the official runtime.

## Exit criteria

| Criterion | Result |
| --- | --- |
| Ambiguous timeout test passes | Pass |
| Duplicate request creates one booking | Pass |
| Provider status can resolve an unknown operation | Pass |
| No blind retry path exists | Pass |

## Verification

- `pnpm build`: pass
- `pnpm test`: 114 of 114 pass, including 20 recovery tests
- Milestone 5 browser verification: 9 of 9
- Milestone 3 browser regression: 54 of 54
- Milestone 1 browser regression: 23 of 23
- Restart persistence, partner checks, network validation and runtime integrity: pass
- Official conformance in `--scripted-only` mode: pass for all four sites

## Files

Created: `apps/afterstate-api/src/domain/recovery-policy.ts`, `apps/afterstate-api/src/services/recovery.ts`, `apps/afterstate-api/src/services/provider-client.ts`, `apps/afterstate-api/tests/recovery.test.ts`, `scripts/verify-milestone-5.mjs`, `tests/protocol/bridge-schemas.test.mjs`, `docs/recovery-engine.md`, `docs/verification/milestone-5/`.

Modified: `packages/evidence`, `apps/provider-signers`, the API app, config, schemas, migrations, schema and services, the provider bridge windows, the SkyRoute and CoastStay stores, `scripts/serve-local.mjs`, the two older browser scripts, `README.md`, `package.json` and related docs.

## Limitations

- There is no recovery UI yet. That is Milestone 6.
- Workflow and approval endpoints have no user authentication.
- Provider servers accept writes from any client that sends the provider's `Origin` header.
- `MANUAL_REVIEW` is terminal. There is no resolution workflow.
- `NOT_FOUND` stays `UNKNOWN` indefinitely.
- Abandoned writes become `UNKNOWN` only when a client calls `expire-stale`.
- Browser and conformance checks used a scripted model.
