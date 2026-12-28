# ADR 004: The API and the SDK share one recovery core

## Status

Accepted for Milestone 8.

## Context

A separate copy of the state machine, recovery policy and request schemas in the SDK could drift from the API.

## Decision

`@afterstate/sdk` owns the state machine, recovery policy, event replay and API request schemas. The API depends on the SDK. The SDK bundles the evidence primitives from `packages/evidence` at build time, so its only runtime dependency is Zod.

## Consequences

- The SDK must be built before the API. `pnpm build` does this in order.
- The SDK runs on Node.js because evidence verification uses `node:crypto`. The browser console does not import it.
- The wire protocol keeps the names `create_booking` and `cancel_booking` for new side effects and compensation.
