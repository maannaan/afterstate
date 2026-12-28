# Commitment Model

A commitment binds a workflow to one provider, one operation type, exact booking terms and an exact price in integer minor units before any booking write is attempted.

## Fields

| Field | Type | Notes |
| --- | --- | --- |
| `id` (`commitment_id`) | TEXT PK | `cmt_<uuid>` |
| `workflow_id` | TEXT FK | Workflow owning the commitment |
| `provider_id` | TEXT FK | Active provider the commitment is bound to |
| `operation_type` | TEXT | e.g. `create_booking` |
| `terms` | TEXT (JSON) | Canonical JSON of request fields plus `providerId`, `operationType`, `amountMinor`, `currency` |
| `terms_hash` | TEXT | Lowercase SHA-256 hex digest of canonical `terms` |
| `currency` | TEXT | ISO 4217 code (`INR`), must match workflow currency |
| `amount_minor` | INTEGER | Positive safe integer in minor units (paise for INR) |
| `status` | TEXT | `PROPOSED`, `ACCEPTED` (or legacy `RECORDED`) |
| `created_at` | TEXT | UTC ISO-8601 timestamp |
| `accepted_at` | TEXT | Set once on acceptance |
| `version` | INTEGER | Starts at 1, increments to 2 on acceptance |

## Lifecycle

1. **Create (`POST /api/v1/workflows/:id/commitments`):** Validates the workflow, active provider, currency match and canonical terms. Stores the commitment as `PROPOSED` and appends `COMMITMENT_CREATED`.
2. **Accept (`POST /api/v1/commitments/:id/accept`):** Caller supplies `expectedVersion` and the `termsHash` it is accepting. Transitions `PROPOSED -> ACCEPTED`, sets `accepted_at`, bumps `version` and appends `COMMITMENT_ACCEPTED`. Repeating an acceptance with the same `termsHash` is idempotent.
3. **Bind to operation (`POST /api/v1/workflows/:id/operations` with `commitmentId`):** Rejects with `409` if the commitment is not `ACCEPTED`, belongs to a different workflow/provider/operation type, has different request fields, or is already bound to another operation.

## Immutability

SQLite triggers (`commitments_terms_immutable`, `commitments_acceptance_final`, `commitments_no_delete`) block any update to term columns, any transition other than `PROPOSED -> ACCEPTED`, and any deletion — even from direct SQL.
