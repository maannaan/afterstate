# Evidence Model

AFTERSTATE never treats a provider's informal claim or an unverified receipt as proof that a booking succeeded. Evidence is stored as an append-only audit trail linked to the workflow, operation and commitment.

## Table (`evidence`)

| Column | Purpose |
| --- | --- |
| `id` | `evd_<uuid>` |
| `workflow_id`, `operation_id`, `commitment_id`, `provider_id` | Foreign keys binding the evidence to its operation and commitment |
| `evidence_type` | `PROVIDER_RECEIPT`, `PROVIDER_STATUS_ATTESTATION` or `PROVIDER_STATUS_OBSERVATION` |
| `provider_reference` | Booking reference from the receipt (e.g. `SR-102`) |
| `receipt_payload` | Original submitted JSON, preserved verbatim |
| `payload_hash` | SHA-256 of canonical payload |
| `signature`, `key_id` | Signature and key identifier from the receipt envelope |
| `verification_status` | `VERIFIED`, `INVALID` or `UNVERIFIED` |
| `verification_reasons` | JSON array of `{ code, message }` |
| `rejection_reason` | Comma-separated reason codes when `INVALID` |
| `observed_at` | Receipt `issued_at` or observation timestamp |
| `received_at` | UTC timestamp when AFTERSTATE stored the record |
| `submitted_by`, `correlation_id` | Audit metadata |

## Verification statuses

- **`VERIFIED`**: A `PROVIDER_RECEIPT` that passed Ed25519 signature verification and every field binding check. At most one `VERIFIED` receipt may exist per operation (enforced by a partial unique index `evidence_one_verified_receipt_uidx`).
- **`INVALID`**: A `PROVIDER_RECEIPT` that failed any check (tampered payload, bad signature, unknown/revoked key, wrong provider/operation/commitment/amount/currency/hash, invalid timestamp, or conflicting second receipt). It is still persisted with its rejection reason and emits `RECEIPT_REJECTED`.
- **`UNVERIFIED`**: An unsigned observation (`PROVIDER_STATUS_OBSERVATION`) kept for audit/review; it can never confirm an operation.

## Append-only and confirmation gate

Triggers `evidence_no_update` and `evidence_no_delete` prevent overwriting or deleting evidence. `POST /api/v1/operations/:id/transitions` with `to: "SUCCEEDED"` requires a `VERIFIED` receipt for that operation whose `provider_operation_id` and `amount_minor` match. Invalid or unverified evidence never establishes a confirmed operation.

## Retrieval

- `POST /api/v1/operations/:id/evidence` — submit and verify
- `GET /api/v1/operations/:id/evidence` — full history for an operation
- `GET /api/v1/workflows/:id/evidence` — full history for a workflow
