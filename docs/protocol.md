# AFTERSTATE protocol

Version: `afterstate-provider/v1`.

The protocol lets a coordinator record an agreed operation with an independent provider and later find out, from signed evidence, whether that operation happened. The coordinator never performs the provider's write.

Machine-readable definitions are in `packages/sdk/schemas/`. The TypeScript definitions are in `packages/sdk/src/schemas.ts`.

## Roles

| Role | Responsibility |
| --- | --- |
| Coordinator | Stores workflows, commitments, operations, evidence and approvals, and applies the recovery policy |
| Provider | Prices, performs and records its own operations, and signs evidence about them |
| Caller | The application that asks the user for approval and sends writes to the provider |

## Data rules

- Money is a non-negative integer in minor units with an ISO 4217 currency. Commitments need a positive amount.
- Identifiers match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$`. Idempotency keys are 8 to 80 characters.
- Timestamps are UTC with milliseconds, such as `2027-01-20T10:00:00.000Z`.
- Hashes are lowercase hex SHA-256 digests of AS-CJSON-1 canonical JSON.
- A request is a flat object of strings up to 200 characters, safe integers and booleans. Field names cannot be integers or the reserved names `providerId`, `operationType`, `amountMinor` and `currency`.

## Operations and terms

| Operation type | Meaning | Successful receipt status |
| --- | --- | --- |
| `create_booking` | A new side effect | `CONFIRMED` |
| `cancel_booking` | Compensation for an earlier `create_booking` | `CANCELLED` |

Terms are the request fields plus `providerId`, `operationType`, `amountMinor` and `currency`. `termsHash` is the hash of the terms and `requestHash` is the hash of the request alone. The provider recomputes the terms from its own prices and refuses any mismatch.

## Operation lifecycle

```mermaid
stateDiagram-v2
  [*] --> PROPOSED
  PROPOSED --> AUTHORIZED
  AUTHORIZED --> EXECUTING
  EXECUTING --> SUCCEEDED
  EXECUTING --> FAILED
  EXECUTING --> UNKNOWN
  UNKNOWN --> RECONCILING
  UNKNOWN --> MANUAL_REVIEW
  RECONCILING --> SUCCEEDED
  RECONCILING --> FAILED
  RECONCILING --> UNKNOWN
  RECONCILING --> MANUAL_REVIEW
  FAILED --> MANUAL_REVIEW
```

1. The caller proposes a commitment and the user accepts its exact `termsHash`.
2. The caller creates an operation bound to that commitment and authorizes it.
3. The caller moves it to `EXECUTING`, then sends the write to the provider once.
4. The caller records the outcome. A verified receipt gives `SUCCEEDED`, a verified rejection gives `FAILED`, invalid evidence gives `MANUAL_REVIEW`, and anything else gives `UNKNOWN`.
5. An `UNKNOWN` operation is reconciled by asking the provider about the original idempotency key.

Every state change carries the `expectedVersion` the caller last saw.

## Provider endpoints

All bodies are JSON. Errors are `{ "ok": false, "error": "CODE", "message": "..." }`.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /.well-known/afterstate-provider.json` | Public | Protocol version, provider id, capabilities and public keys |
| `GET /v1/keys` | Public | Public keys |
| `GET /health` | Public | Liveness |
| `POST /v1/commitments/check` | Write | Confirms the provider would accept these terms |
| `POST /v1/bookings` | Write | Performs a `create_booking` |
| `POST /v1/cancellations` | Write | Performs a `cancel_booking` |
| `POST /v1/declines` | Write | Seals an idempotency key as rejected |
| `POST /v1/operations/status` | Read | Signed status for an idempotency key |
| `POST /v1/alternatives` | Read | Replacements for a request |
| `POST /v1/cancellation-quote` | Read | Terms for cancelling an operation |

Write access is decided by the provider. Read endpoints serve the coordinator and the provider's own site.

### Write

```json
{
  "workflowId": "wf_1",
  "commitmentId": "cmt_1",
  "operationId": "op_1",
  "idempotencyKey": "order_0001",
  "termsHash": "<sha256>",
  "request": { "serviceId": "poster", "quantity": 2 }
}
```

| Response | Meaning |
| --- | --- |
| `201 { ok: true, duplicate: false, receipt }` | Committed |
| `200 { ok: true, duplicate: true, receipt }` | Already committed under this key |
| `409` or `200 { ok: false, error: "PROVIDER_REJECTED", statusAttestation }` | Definitively rejected |
| Other `4xx` | Refused before processing |
| `5xx`, timeout or unreadable body | Unknown |

A provider must:

- Return the original result for a repeated key with the same binding.
- Refuse a repeated key with a different binding (`RECEIPT_CONFLICT`).
- Bind each operation id to one idempotency key (`OPERATION_ALREADY_RECORDED`).
- Keep a rejection final for that key.
- Store the result before answering.

### Status

The coordinator sends the binding, `requestHash`, `termsHash`, `amountMinor`, `currency` and a fresh `nonce`. The provider answers `{ ok: true, statusAttestation, receipt }`. The attestation must echo the nonce. `NOT_FOUND` means the provider has no record now, which is not proof of failure.

### Alternatives and cancellation

`POST /v1/alternatives` takes `{ request }` and returns `{ alternatives: [{ serviceName, request, amountMinor, currency }] }`. A replacement request may differ only in `serviceId`.

`POST /v1/cancellation-quote` takes `{ providerOperationId }` and returns `{ request, terms, termsHash }`, where `request` is `{ originalOperationId, providerOperationId, feeMinor, refundMinor }`. `feeMinor` is positive and `refundMinor` is the original amount minus the fee.

## Evidence

Receipts use `afterstate.receipt.v1` and status attestations use `afterstate.status.v1`. Both are Ed25519 signatures over a domain-separation prefix and the canonical payload. See `docs/cryptographic-verification.md`.

Key ids are `<providerId>-ed25519-<first 16 hex of the key fingerprint>`. The coordinator trusts only keys an administrator registered.

## Recovery decisions

| Decision | Resulting status |
| --- | --- |
| `CONFIRM` | `SUCCEEDED` |
| `FAIL` | `FAILED` |
| `KEEP_UNKNOWN` | `UNKNOWN` |
| `MANUAL_REVIEW` | `MANUAL_REVIEW` |

The policy is in `packages/sdk/src/policy.ts` and described in `docs/recovery-engine.md`.

## Approvals

Replacements and cancellations are recovery proposals. `proposalHash` covers the operation id and version, evidence ids, type, reason, action, costs, risk and approval requirement. An approval names that hash and the proposal version. Execution re-checks the provider's current terms and creates a new `AUTHORIZED` operation.

## Versioning

The protocol id and the evidence formats carry their version. A change that breaks existing readers gets a new version. Clients refuse metadata with an unknown protocol id.
