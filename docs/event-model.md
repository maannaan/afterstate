# Event model

Workflow events are the append-only history of accepted state changes.

## Rules

- Every accepted workflow or operation state change writes one event in the same SQLite transaction.
- Sequence numbers start at 1 and increase by 1 within a workflow.
- `(workflow_id, sequence)` is unique.
- Events are never updated or deleted.
- `previous_hash` and `event_hash` form an integrity chain. They are not Ed25519 signatures.

## Event types

- `WORKFLOW_CREATED`: payload is the new workflow record.
- `OPERATION_CREATED`: payload is the new operation plus the workflow version after the write.
- `OPERATION_TRANSITIONED`: payload records `from`, `to`, operation version, optional provider operation id, and confirmed total.

Commitment, evidence and recovery events are listed in `docs/commitment-model.md`, `docs/evidence-model.md` and `docs/recovery-engine.md`.

## Sequencing

The repository reads the latest sequence for the workflow and inserts `sequence + 1` inside `BEGIN IMMEDIATE`. Concurrent writers serialize on that lock. A unique index is the last line of defence.

## Reconstruction

`GET /api/v1/workflows/:id/events` returns the complete ordered history. `reconstructWorkflow()` replays that history into workflow fields and operation statuses. Tests compare the reconstructed operation status with the stored row.

## What events do not do

Events do not decide recovery, retry a provider write, or mark `UNKNOWN` as `FAILED`. Those decisions belong to the recovery engine.
