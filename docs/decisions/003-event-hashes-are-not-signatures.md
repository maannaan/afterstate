# ADR 003: Event hashes are integrity checks, not receipt signatures

## Status

Accepted for Milestone 2.

## Context

The event table includes `previous_hash` and `event_hash`. Milestone 4 will add Ed25519 receipt signing. Those are different controls.

## Decision

Milestone 2 stores a SHA-256 chain over each event body. It does not sign receipts or verify provider keys.

## Consequences

Tampering with a stored event is blocked by append-only triggers. Cryptographic receipt verification remains a later milestone.
