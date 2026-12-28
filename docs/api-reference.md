# API reference

Base URL: `http://127.0.0.1:8090`

## Access

`POST /api/v1/workflows` returns an `accessToken` once. Every route under `/api/v1/workflows/:id`, `/api/v1/operations/:id`, `/api/v1/commitments/:id` and `/api/v1/recovery-proposals/:id` requires that token in the `X-Afterstate-Workflow-Token` header. A missing or wrong token, or an unknown id, returns `403 WORKFLOW_ACCESS_DENIED`.

`GET /api/v1/workflows` returns only the workflow that matches the supplied token. `POST /api/v1/providers` requires `Authorization: Bearer <AFTERSTATE_ADMIN_TOKEN>`.

`AFTERSTATE_WORKFLOW_AUTH=0` turns this off for local testing. Responses carry `X-Request-Id`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Request bodies are limited to 128 KB.

## Health

`GET /health`

Returns `{ "status": "ok", "service": "afterstate-api", "db": "sqlite" }`.

## Workflows

`POST /api/v1/workflows`

```json
{
  "userId": "traveller-1",
  "workflowType": "GOA_TRIP",
  "destination": "Goa",
  "startDate": "2027-01-20",
  "endDate": "2027-01-22",
  "currency": "INR",
  "budgetMinor": 500000
}
```

`201` with the workflow. `budgetMinor` is paise.

`GET /api/v1/workflows`  
`GET /api/v1/workflows/:id`  
`GET /api/v1/workflows/:id/events`  
`GET /api/v1/workflows/:id/operations`

## Providers

`GET /api/v1/providers`  
`GET /api/v1/providers/:id`  
`POST /api/v1/providers`

MoveGo, SkyRoute and CoastStay are seeded at startup. Registering a provider stores metadata only. The API does not book on a provider origin.

## Operations

`POST /api/v1/workflows/:id/operations`

```json
{
  "providerId": "movego",
  "operationType": "create_booking",
  "idempotencyKey": "as_op_api_v1",
  "request": {
    "serviceId": "TR-309",
    "pickupDate": "2027-01-20",
    "passengerCount": 2,
    "amountMinor": 120000,
    "currency": "INR"
  }
}
```

- `201` when a new operation is recorded
- `200` when the same key and request hash return the original operation
- `409 IDEMPOTENCY_CONFLICT` when the key exists with a different request hash
- `409 UNKNOWN_WRITE_BLOCKED` when an earlier write is `UNKNOWN`, `RECONCILING` or `MANUAL_REVIEW`

This endpoint records intent. It does not call MoveGo.

`GET /api/v1/operations/:id`

`POST /api/v1/operations/:id/transitions`

```json
{
  "to": "AUTHORIZED",
  "expectedVersion": 1
}
```

`409 STALE_VERSION` if `expectedVersion` is not current.  
`409 INVALID_TRANSITION` if the state machine rejects the move.

## Errors

```json
{
  "error": "VALIDATION_ERROR",
  "message": "The request did not match the API schema."
}
```

Common statuses: `400`, `401`, `403`, `404`, `409`, `413`, `429`, `500`.

## Commitments, evidence and recovery

- Commitments: `docs/commitment-model.md`
- Evidence: `docs/evidence-model.md`
- Provider keys: `docs/provider-key-management.md`
- Outcomes, reconciliation, proposals and approvals: `docs/recovery-engine.md`
- Demo fault controls (`GET /api/v1/demo`, `POST /api/v1/demo/providers/:id/faults`): `docs/recovery-console.md`
