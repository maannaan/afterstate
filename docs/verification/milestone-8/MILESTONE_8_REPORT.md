# Milestone 8 completion report: SDK and documentation

Milestone 9 has not started. The official Cognizant runtime is unchanged.

## What was built

- `@afterstate/sdk`, a TypeScript SDK for Node.js with workflow, commitment, operation, evidence, reconciliation, recovery, approval, event, crypto and schema modules.
- `AfterstateClient` for the API, `AfterstateProvider` for read-only provider checks, `RecoveryEngine` for deterministic decisions and `ProviderServer` for implementing a provider.
- A versioned provider contract, `afterstate-provider/v1`, with Zod schemas and JSON Schemas.
- `examples/minimal-provider`, a non-travel print shop integration run with `pnpm example`.
- Protocol, testing and updated architecture and security documentation, and a README quickstart.

## Supporting changes

- The API now uses the SDK's state machine, recovery policy, event replay and request schemas.
- The demo provider servers publish `/.well-known/afterstate-provider.json`.

## Exit criteria

| Criterion | Result |
| --- | --- |
| SDK can be imported independently | Pass |
| A minimal provider can use its public APIs | Pass |
| README includes a complete quickstart | Pass |

## Verification

- `pnpm build`: pass
- `pnpm test`: 182 of 182 pass, including 24 new SDK and example tests
- Milestone 8 SDK verification: 6 of 6
- Milestone 7, 6, 5, 3 and 1 browser regressions: 15, 25, 9, 54 and 23 checks pass
- Restart persistence, partner checks, network validation and runtime integrity: pass
- Official conformance in `--scripted-only` mode: pass for all four sites

## Files

Created: `packages/sdk/`, `examples/minimal-provider/`, `apps/afterstate-api/tests/sdk.test.ts`, `scripts/run-example.mjs`, `scripts/verify-milestone-8.mjs`, `docs/protocol.md`, `docs/testing.md`, `docs/decisions/004-shared-sdk-core.md`, `docs/verification/milestone-8/`.

Modified: the API domain modules, schemas and recovery and evidence services, the provider server, the console milestone marker, `README.md`, `package.json`, `pnpm-workspace.yaml` and the architecture, security, backend, recovery, event and provider docs.

## Limitations

- The SDK is not published to npm and runs only on Node.js.
- The protocol keeps the `create_booking` and `cancel_booking` names, and replacements may change only `serviceId`.
- `ProviderServer` and `FileLedger` are designed for a single process.
- A new provider's URL must be added to `AFTERSTATE_PROVIDER_ENDPOINTS` before the API starts.
