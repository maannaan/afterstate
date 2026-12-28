# Database schema

SQLite database. Foreign keys are enabled. Currency uses integer minor units. INR is stored in paise.

## workflows

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | |
| user_id | TEXT | Indexed |
| workflow_type | TEXT | |
| status | TEXT | Indexed |
| destination | TEXT | |
| start_date | TEXT | `YYYY-MM-DD` |
| end_date | TEXT | `YYYY-MM-DD` |
| currency | TEXT | ISO 4217 |
| budget_minor | INTEGER | Paise when currency is INR |
| confirmed_total_minor | INTEGER | Paise when currency is INR |
| version | INTEGER | Optimistic concurrency |
| created_at | TEXT | ISO-8601 |
| updated_at | TEXT | ISO-8601 |

## providers

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | MoveGo is seeded as `movego` |
| name | TEXT | |
| origin | TEXT | Unique |
| manifest_url | TEXT | |
| network_url | TEXT | |
| capabilities | TEXT | JSON array |
| status | TEXT | |
| created_at | TEXT | |
| updated_at | TEXT | |

## commitments

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | |
| workflow_id | TEXT FK | `workflows.id` |
| provider_id | TEXT FK | `providers.id` |
| operation_type | TEXT | |
| terms | TEXT | JSON |
| terms_hash | TEXT | SHA-256 of canonical terms |
| status | TEXT | |
| accepted_at | TEXT | |
| created_at | TEXT | |

## operations

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | Stable identity |
| workflow_id | TEXT FK | |
| commitment_id | TEXT FK | |
| provider_id | TEXT FK | |
| operation_type | TEXT | |
| idempotency_key | TEXT | Unique with `provider_id` |
| provider_operation_id | TEXT | Filled when known |
| request_hash | TEXT | |
| status | TEXT | State machine value |
| retry_count | INTEGER | |
| version | INTEGER | |
| created_at | TEXT | |
| updated_at | TEXT | |

Unique constraint: `provider_id + idempotency_key`.

## workflow_events

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT PK | |
| workflow_id | TEXT FK | |
| operation_id | TEXT FK | Nullable |
| sequence | INTEGER | Unique with `workflow_id` |
| event_type | TEXT | |
| actor | TEXT | |
| correlation_id | TEXT | |
| causation_id | TEXT | |
| payload | TEXT | JSON |
| previous_hash | TEXT | Integrity chain, not a signature |
| event_hash | TEXT | SHA-256 of the event body |
| created_at | TEXT | |

Triggers reject `UPDATE` and `DELETE` on `workflow_events`.

## Migrations

`apps/afterstate-api/src/db/migrations.ts` contains `001_init`. The API applies pending migrations on startup. `pnpm --filter @afterstate/api migrate` applies them from the command line.

## Milestones 4 and 5

Migration `002_commitments_keys_evidence` extends `commitments` and adds `provider_keys` and `evidence`. Migration `003_recovery` adds `recovery_proposals`, `approvals` and `reconciliation_attempts`. See `docs/commitment-model.md`, `docs/evidence-model.md` and `docs/recovery-engine.md`.

## Milestone 7

Migration `004_workflow_access` adds `workflow_access (workflow_id, token_hash, created_at)`. It stores the SHA-256 digest of each workflow's access token.
