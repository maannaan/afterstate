# Recovery Engine

The recovery engine is deterministic code. The model can explain its output. It cannot change an operation's state.

- Policy: `packages/sdk/src/policy.ts` and `packages/sdk/src/recovery.ts`
- Service: `apps/afterstate-api/src/services/recovery.ts`
- Provider access: `apps/afterstate-api/src/services/provider-client.ts`, which only has read methods

## Provider ledger

Each provider's server component (`apps/provider-signers`) now stores commitment-bound bookings itself. The visitor still confirms in the provider's own window. That window then calls `POST /v1/bookings`, and the server commits the booking and its signed receipt together under the idempotency key. Bookings made without a commitment still use the provider page's local storage.

## Recording an outcome

`POST /api/v1/operations/:id/outcome` takes `expectedVersion` and one of:

| Outcome | Result |
| --- | --- |
| `RESPONSE` with a valid receipt | `SUCCEEDED` |
| `RESPONSE` with an invalid receipt | `MANUAL_REVIEW` |
| `REJECTED` with a verified provider rejection | `FAILED` |
| `TIMEOUT`, `TRANSPORT_ERROR`, `REFUSED` | `UNKNOWN` |

`POST /api/v1/workflows/:id/expire-stale` with `olderThanMs` moves abandoned `EXECUTING` writes to `UNKNOWN`. The API also does this in the background for writes older than `AFTERSTATE_STALE_AFTER_MS` (default 5 minutes; `0` disables it).

## Reconciliation

`POST /api/v1/operations/:id/reconcile` with `expectedVersion`:

1. Moves `UNKNOWN` to `RECONCILING` and stores an attempt with a fresh nonce.
2. Asks the provider's `POST /v1/operations/status` about the original idempotency key.
3. Verifies the signed status attestation, including the nonce, and the returned receipt.
4. Compares them with earlier evidence and applies the policy.

| Evidence | Decision |
| --- | --- |
| Verified receipt and matching status | `SUCCEEDED` |
| Verified `REJECTED` status and no receipt | `FAILED` |
| Provider unavailable, `NOT_FOUND`, `PROCESSING`, `UNKNOWN`, missing receipt, stale status | stay `UNKNOWN` |
| Invalid evidence from this lookup, or contradictory signed evidence | `MANUAL_REVIEW` |

`NOT_FOUND` never fails an operation, because a late write could still arrive. A `REJECTED` status is final because the provider refuses any later booking with that key.

Reconciling a `SUCCEEDED` operation re-checks it. A contradiction is flagged for review and the original state is kept.

Reconciliation is limited to 10 attempts per operation per minute, and only one attempt runs at a time.

## No blind retry

- `UNKNOWN` cannot return to `EXECUTING`.
- A workflow has at most one live commitment-bound operation per provider and operation type.
- `FAILED` needs a verified provider rejection. `SUCCEEDED` needs a verified receipt. Neither is allowed while evidence conflicts.
- Evidence a provider signed for a different operation is ignored as a conflict for this one.
- The provider binds each operation id to one idempotency key.

## Proposals and approvals

- `POST /api/v1/operations/:id/recovery-proposals` generates proposals.
- `GET /api/v1/operations/:id/recovery-proposals` lists them.
- `POST /api/v1/recovery-proposals/:id/approve` and `/reject` take `userId`, `proposalHash` and `expectedVersion`.
- `POST /api/v1/recovery-proposals/:id/execute` takes `proposalHash` and `expectedVersion`.
- `GET /api/v1/workflows/:id/recovery` returns the workflow's recovery summary.

| Type | When | Approval |
| --- | --- | --- |
| `RECONCILE`, `WAIT` | `UNKNOWN` or `RECONCILING` | No |
| `REPLACE` | `FAILED` booking with an alternative inside the budget | Yes |
| `CANCEL` | `SUCCEEDED` booking with a known cancellation fee | Yes |
| `MANUAL_REVIEW` | Conflicting evidence or no replacement | No |

The proposal hash covers the operation version, provider origin, exact request, terms, cost and evidence. Execution re-checks the provider's current terms. If they changed, the proposal becomes `STALE`.

A replacement is offered only while the provider has no other live booking in the workflow, and a cancellation only while none is pending. After a failed booking, a new booking with that provider needs an approved proposal (`APPROVAL_REQUIRED`). If the source operation reaches `MANUAL_REVIEW` or gains conflicting evidence before the new action runs, starting it fails with `STALE_PROPOSAL`.

Execution creates a new commitment and a new `AUTHORIZED` operation. The provider write still needs the visitor's confirmation in the provider window. A cancellation is a separate `cancel_booking` operation, and the original booking stays `SUCCEEDED`. MoveGo has no cancellation.

## Demo faults

`pnpm serve` enables `POST /v1/demo/faults` on each provider server. Faults are `DROP_RESPONSE`, `REJECT_NEXT`, `STATUS_UNAVAILABLE`, `CONTRADICTORY_STATUS`, `INVALID_SIGNATURE`, `MISMATCHED_AMOUNT`, `DROP_REQUEST` and `CLEAR`. They live in `apps/provider-signers/src/demo-faults.mjs` and do nothing when disabled. Set `PROVIDER_DEMO_FAULTS=0` to turn them off.

## Events

`OPERATION_OUTCOME_RECORDED`, `OPERATION_OUTCOME_DECIDED`, `OPERATION_DUPLICATE_OBSERVED`, `RECONCILIATION_STARTED`, `RECONCILIATION_COMPLETED`, `PROVIDER_STATUS_VERIFIED`, `PROVIDER_STATUS_REJECTED`, `EVIDENCE_CONFLICT_DETECTED`, and `RECOVERY_PROPOSAL_CREATED`, `_APPROVED`, `_REJECTED`, `_EXECUTED`, `_STALE`.
