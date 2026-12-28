# Milestone 7 completion report: Adversarial testing and hardening

Milestone 8 has not started. The official Cognizant runtime is unchanged.

## What was built

- A fault-injection suite covering FI-01 to FI-15, concurrency, receipt tampering, stale approvals, hostile provider responses and workflow isolation.
- Peer tests for peer denial, bridge caller origins, malformed networks and private context.
- A browser verification for declined consent, context leakage, malformed peers, reload recovery, late results and double clicks.

The mapping of each fault is in `docs/fault-testing.md`.

## Hardening

- Each workflow has its own access token, and registering a provider requires the admin token.
- API responses carry request ids and `no-store` headers, and malformed or oversized requests return 4xx.
- The API enforces the workflow budget and requires an approved proposal for replacements.
- An approved recovery action is refused if conflicting evidence arrives before it runs.
- An operation cannot fail while its evidence conflicts. Evidence signed for another operation is ignored as a conflict.
- Provider responses are size-limited and validated by both the API and the console.
- A background sweep moves abandoned `EXECUTING` writes to `UNKNOWN` after 5 minutes.
- The console recovers interrupted writes and unsaved results after a reload, and reconciles late results.
- Demo faults moved into their own module, and `DROP_REQUEST` was added.
- The provider ledger flushes writes to disk before replacing its file.

## Exit criteria

| Criterion | Result |
| --- | --- |
| All critical fault tests pass | Pass |
| No duplicate side effect | Pass |
| Manual review works for contradictory evidence | Pass |

## Verification

- `pnpm build`: pass
- `pnpm test`: 158 of 158 pass, including 38 fault and peer tests
- Milestone 7 browser verification: 15 of 15
- Milestone 6 console regression: 25 of 25
- Milestone 5 browser regression: 9 of 9
- Milestone 3 browser regression: 54 of 54
- Milestone 1 browser regression: 23 of 23
- Restart persistence, partner checks, network validation and runtime integrity: pass
- Official conformance in `--scripted-only` mode: pass for all four sites

## Files

Created: `apps/afterstate-api/src/services/workflow-access.ts`, `apps/provider-signers/src/demo-faults.mjs`, `tests/fault-injection/`, `scripts/verify-milestone-7.mjs`, `docs/fault-testing.md`, `docs/verification/milestone-7/`.

Modified: the API app, config, schema, migrations and services, the console app, API client, bridge client and model, the provider server and ledger, the Milestone 5, 6 and restart verification scripts, `README.md`, `package.json` and the API, schema, recovery and security docs.

## Limitations

- There are no user accounts. Losing the browser's stored token loses access to that trip, and trips created before this milestone cannot be reopened.
- Provider servers still accept simulated bookings from any caller that sends the provider's `Origin` header.
- Only reconciliation is rate-limited.
- `MANUAL_REVIEW` has no resolution workflow.
- Demo faults apply to the whole provider server and need to be off or restricted in a public deployment.
- Live model execution has not been verified.
