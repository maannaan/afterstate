# Milestone 6 completion report: Recovery console

Milestone 7 has not started. The official Cognizant runtime is unchanged.

## What was built

- A trip form for destination, dates, travellers, budget and preferences, with saved trips.
- Provider discovery with explicit per-provider consent, showing origin, network, capabilities and shared data.
- Quote review and acceptance of an exact commitment terms hash.
- Execution cards with status, amount, operation id, latest evidence and an event timeline.
- A recovery workspace that explains what happened and what is uncertain, and offers reconciliation and approval or rejection of recovery proposals.
- An evidence detail panel with verification results and hash checks.
- A final itinerary with a downloadable JSON report.
- Demo fault controls for the five demo scenarios.

Details are in `docs/recovery-console.md`.

## Supporting changes

- Provider servers gained `/v1/declines`, so declining in a provider window becomes a signed rejection.
- The API can forward demo faults when `AFTERSTATE_DEMO_FAULTS=1`.
- A failed cancellation can be proposed again.
- The console assistant can read the current trip's status.
- The console build now typechecks.

## Exit criteria

| Criterion | Result |
| --- | --- |
| User can follow a complete workflow | Pass |
| User can understand why an operation is unknown | Pass |
| User can approve or reject recovery | Pass |

## Verification

- `pnpm build`: pass
- `pnpm test`: 119 of 119 pass
- Milestone 6 console verification: 25 of 25, using real mouse clicks with popup blocking on
- Milestone 5 browser regression: 9 of 9
- Milestone 3 browser regression: 54 of 54
- Milestone 1 browser regression: 23 of 23
- Restart persistence, partner checks, network validation and runtime integrity: pass
- Official conformance in `--scripted-only` mode: pass for all four sites

## Files

Created: `apps/afterstate-console/src/{api,bridge,model,types}.ts`, `apps/afterstate-console/src/{components,TripForm,Recovery,Itinerary}.tsx`, `apps/afterstate-api/tests/demo-faults.test.ts`, `scripts/verify-milestone-6.mjs`, `docs/recovery-console.md`, `docs/verification/milestone-6/`.

Modified: the console app, styles, agent files and tests, the API app, config, schemas and recovery service, the provider server and bridge windows, `scripts/serve-local.mjs`, `README.md`, `package.json` and `docs/api-reference.md`.

## Limitations

- Goa is the only destination, and hotel stays have fixed lengths.
- Traveller count and preferences are stored in the browser only.
- Provider origins and the API address are fixed to local URLs until deployment.
- Workflow and approval endpoints have no user authentication.
- `MANUAL_REVIEW` has no resolution workflow.
- Demo faults apply to the whole provider server.
- Browsers that open popups without an opener, such as some embedded previews, cannot complete a booking.
