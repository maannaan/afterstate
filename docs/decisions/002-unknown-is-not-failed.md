# ADR 002: UNKNOWN is not FAILED and is not retried as a new write

## Status

Accepted for Milestone 2.

## Context

A provider write can time out after the provider has already committed. Treating that outcome as failure, or retrying it with a new key, can create a second booking.

## Decision

- `UNKNOWN` may move only to `RECONCILING` or `MANUAL_REVIEW`.
- `UNKNOWN` cannot become `FAILED` automatically.
- `UNKNOWN` cannot move back to `EXECUTING`.
- A new write is rejected while an earlier matching write is `UNKNOWN`, `RECONCILING` or `MANUAL_REVIEW`.

## Consequences

Milestone 2 stores the invariant. It does not implement reconciliation or recovery decisions.
