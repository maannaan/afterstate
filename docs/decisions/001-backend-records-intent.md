# ADR 001: The backend records intent; MoveGo owns bookings

## Status

Accepted for Milestone 2.

## Context

Milestone 1 proved that MoveGo owns booking confirmation and idempotency on its own origin. A durable AFTERSTATE store is now required, but moving booking writes into the API would break that ownership.

## Decision

The API records workflows, commitments, operations and events. Provider booking actions stay on MoveGo. The console may record a workflow without creating a booking.

## Consequences

- Restarting the API does not change MoveGo booking storage.
- A recorded operation is not proof that MoveGo booked a transfer.
- Recovery later reconciles AFTERSTATE records against provider evidence.
