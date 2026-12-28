# Architecture

AFTERSTATE coordinates independent agentic providers and records what actually happened when one of their operations has an uncertain outcome.

## Diagram

```mermaid
flowchart LR
  user([User]) --> console

  subgraph consoleOrigin [Console origin localhost:8080]
    console[Recovery console]
    runtime[Official Cognizant runtime]
    console --> runtime
  end

  subgraph providers [Independent provider origins]
    sky[SkyRoute site :8082]
    coast[CoastStay site :8083]
    move[MoveGo site :8081]
  end

  subgraph servers [Provider servers]
    skyS[SkyRoute server :9082]
    coastS[CoastStay server :9083]
    moveS[MoveGo server :9081]
  end

  runtime -->|consent, quotes, confirmed writes| providers
  sky --> skyS
  coast --> coastS
  move --> moveS

  console -->|workflows, commitments, outcomes, approvals| api[AFTERSTATE API :8090]
  api --> db[(SQLite)]
  api -->|read-only status and quotes| servers

  sdk[["@afterstate/sdk"]]
  api -.uses.-> sdk
  other[Other applications and providers] -.uses.-> sdk
  sdk -.HTTP.-> api
```

## Recovery flow

```mermaid
sequenceDiagram
  participant C as Caller
  participant A as AFTERSTATE API
  participant P as Provider
  C->>A: Accept commitment and start operation
  C->>P: Write with idempotency key
  P--xC: Response lost
  C->>A: Record TIMEOUT
  A-->>C: UNKNOWN
  C->>A: Reconcile
  A->>P: Status for the same key with a nonce
  P-->>A: Signed status and receipt
  A-->>C: SUCCEEDED, FAILED, UNKNOWN or MANUAL_REVIEW
```

## Origins

| Site | Origin | Role |
| --- | --- | --- |
| AFTERSTATE Console | `http://localhost:8080` | Caller. Discovers providers and asks for consent before contact. |
| MoveGo Transport | `http://127.0.0.1:8081` | Simulated airport transfers. |
| SkyRoute Flights | `http://127.0.0.1:8082` | Simulated flights. |
| CoastStay Hotels | `http://127.0.0.1:8083` | Simulated hotel stays. |
| AFTERSTATE API | `http://127.0.0.1:8090` | Records workflows, verifies evidence and decides recovery. |
| Provider servers | `127.0.0.1:9081` to `9083` | Hold each provider's signing key and ledger. |

These are the local origins. The public deployment gives each site its own HTTPS origin, serves the API on the console's origin and serves each provider server on its provider's origin. See `docs/deployment.md`.

## Components

| Path | Contents |
| --- | --- |
| `apps/afterstate-console` | React recovery console and its agent network |
| `apps/afterstate-api` | Fastify and SQLite coordinator |
| `apps/providers/*` | Three provider websites |
| `apps/provider-signers` | Provider servers for the demo |
| `packages/sdk` | Reusable SDK, state machine, recovery policy and schemas |
| `packages/evidence` | Canonical JSON and Ed25519 evidence primitives |
| `packages/protocol` | Travel action schemas |
| `examples/minimal-provider` | Non-travel SDK integration |
| `vendor/agentify-website` | Official runtime snapshot |

## Official runtime

The browser runtime is copied unchanged from `vendor/agentify-website/runtime`, snapshot commit `6d14439f0e3c311e83b48ed84ba0fb6fae1d0fb4`.

Cross-origin reads use a hidden action bridge on the provider origin. Cross-origin writes open a confirmation window on the provider origin. The visitor must consent before the console contacts a provider.

## Authority

- Each provider owns its quotes, bookings, cancellations and status.
- Commitment-bound bookings are stored on the provider's server. Other bookings stay in the provider site's browser storage.
- The API records intent and evidence and only reads from providers.
- The language model explains. Deterministic code decides operation state.

## Demo trip

- FL-102: 950000 paise
- HT-205: 1500000 paise
- TR-309: 120000 paise
- Total: 2570000 paise (₹25,700)
- Budget: 3500000 paise (₹35,000)
