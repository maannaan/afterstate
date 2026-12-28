# AFTERSTATE — Milestone 4 Completion Report

## 1. Architecture changes
- Added shared cryptographic package `packages/evidence` (`@afterstate/evidence`) for deterministic canonical JSON (`AS-CJSON-1`), SHA-256 term/request hashing, Ed25519 receipt signing, and reusable receipt verification. Never loaded by browser code.
- Added minimal provider-owned server-side signers in `apps/provider-signers` (MoveGo `:9081`, SkyRoute `:9082`, CoastStay `:9083`) so Ed25519 private keys stay strictly server-side while provider booking sites remain independent static origins.
- Extended `apps/afterstate-api` with migration `002_commitments_keys_evidence`, `CommitmentService`, `ProviderKeyService`, `EvidenceService`, and the Milestone 4 endpoints.
- Official Cognizant runtime in `vendor/agentify-website/runtime` and all 4 runtime copies remain unchanged.

## 2. Commitment implementation
- Extended `commitments` with `currency`, `amount_minor` (integer minor units), `version`, and SQLite triggers enforcing term immutability, single `PROPOSED -> ACCEPTED` transition, and no deletion.
- Endpoints: `POST /api/v1/workflows/:id/commitments`, `GET /api/v1/commitments/:id`, `POST /api/v1/commitments/:id/accept`.
- `POST /api/v1/workflows/:id/operations` validates `commitmentId` compatibility (workflow, provider, operation type, accepted status, exact canonical request, one-to-one binding).
- Appends `COMMITMENT_CREATED` and `COMMITMENT_ACCEPTED` workflow events.

## 3. Receipt structure
- Envelope `afterstate.receipt.v1` with `alg: "Ed25519"`, `signature` (base64url 64-byte Ed25519), and exact 15-field `payload`: `receipt_id`, `provider_id`, `key_id`, `workflow_id`, `commitment_id`, `operation_id`, `provider_operation_id`, `idempotency_key`, `request_hash`, `terms_hash`, `booking_reference`, `amount_minor`, `currency`, `operation_status`, `issued_at`.

## 4. Cryptographic implementation
- Node.js `node:crypto` Ed25519 (`generateKeyPairSync`, `sign(null, ...)`, `verify(null, ...)`).
- Domain-separated signing input: `"AFTERSTATE-RECEIPT-V1\n" + canonicalize(payload)`.
- Deterministic canonical JSON rejects floats, `NaN`, `-0`, `undefined`, and non-plain objects.
- Documented trust boundary: a valid signature establishes integrity and possession of the corresponding private key; it does not independently establish that the provider's business claim is truthful.

## 5. Provider signing architecture
- Each provider owns a dedicated server-side signer (`apps/provider-signers`) pricing terms from its own store catalog, checking `Origin` against its own provider origin, and persisting issued receipts in a per-provider idempotency ledger (`receipts.json`) so repeated requests return the identical receipt and conflicting requests fail with `409`.
- Provider booking windows (`bridge/booking-window.js` + `bridge/signer-client.js`) validate commitments and request signed receipts over HTTP without holding keys or performing browser cryptography.

## 6. Key management
- Private keys stored under gitignored `apps/provider-signers/data/<providerId>/private/<keyId>.pem` (`0600` files in `0700` dirs).
- Deterministic `key_id`: `<providerId>-ed25519-<16-char fingerprint prefix>`.
- Public keys registered in `provider_keys` (refusing any JWK with `d`), exposed at `GET /api/v1/providers/:id/keys`, with rotation (`ACTIVE -> RETIRED -> REVOKED`) supported via CLI and API.

## 7. Verification
- `verifyReceipt` in `packages/evidence` checks format, algorithm, 15-field shape, provider identity, key status/retirement window, Ed25519 signature, workflow/commitment/operation/provider_operation/idempotency ids, `request_hash`, `terms_hash`, `amount_minor`, `currency`, `operation_status`, and timestamp bounds.
- `transitionOperation(..., "SUCCEEDED")` requires a `VERIFIED` receipt matching `provider_operation_id` and `amount_minor`.

## 8. Evidence persistence
- Append-only `evidence` table (triggers block `UPDATE`/`DELETE`; partial unique index enforces at most one `VERIFIED` receipt per operation).
- Preserves original payloads, `payload_hash`, `signature`, `key_id`, `verification_status` (`VERIFIED`, `INVALID`, `UNVERIFIED`), `verification_reasons`, and `rejection_reason`.
- Invalid evidence is never discarded and never confirms an operation.
- Endpoints: `POST /api/v1/operations/:id/evidence`, `GET /api/v1/operations/:id/evidence`, `GET /api/v1/workflows/:id/evidence`.
- Workflow events: `PROVIDER_RECEIPT_RECEIVED`, `RECEIPT_VERIFIED`, `RECEIPT_REJECTED`.

## 9. Security tests (real cryptography)
- `packages/evidence/src/evidence.test.mjs`: 19 tests.
- `apps/provider-signers/tests/signer.test.mjs`: 8 tests.
- `apps/afterstate-api/tests/commitments-evidence.test.ts`: 5 integration/security suites covering all required scenarios and all 3 provider signers.
- `tests/protocol/key-hygiene.test.mjs`: verifies no private keys, signing secrets or client-side signing in browser assets, manifests or network files.

## 10. Regression
- `pnpm build`: PASS.
- `pnpm test`: 88/88 PASS (`docs/verification/milestone-4/pnpm-test.txt`).
- `pnpm check:networks`: PASS (`docs/verification/milestone-4/network-validation.txt`).
- Runtime integrity diff: PASS (`docs/verification/milestone-4/runtime-integrity.txt`).
- `pnpm check:partners`: PASS (`docs/verification/milestone-4/check-partners.txt`).
- Official conformance (`--local-site --scripted-only`): PASS for console, MoveGo, SkyRoute, CoastStay (`docs/verification/milestone-4/conformance-*.txt`).
- Provider public key discovery: verified for all 3 providers (`docs/verification/milestone-4/keys-*.json`).
- Note: `verify-milestone-3.mjs` headless Chrome script timed out in this run after conformance passed; all provider/console unit and conformance checks passed.

## 11. Files created and modified
- Created: `packages/evidence/*`, `apps/provider-signers/*`, `apps/afterstate-api/src/services/{commitments,provider-keys,evidence}.ts`, `apps/afterstate-api/tests/commitments-evidence.test.ts`, `apps/providers/*/bridge/signer-client.js`, `tests/protocol/key-hygiene.test.mjs`, `docs/{commitment-model,evidence-model,cryptographic-verification,provider-key-management,security-model}.md`, `docs/verification/milestone-4/*`.
- Modified: `.gitignore`, `package.json`, `apps/afterstate-api/{package.json,src/hash.ts,src/schemas.ts,src/app.ts,src/db/migrations.ts,src/db/schema.ts,src/services/store.ts,tests/persistence.test.ts}`, `apps/providers/*/bridge/booking-window.js`, `scripts/serve-local.mjs`.

## 12. Remaining security limitations
- Local HTTP in development (HTTPS and authenticated key registration required for production).
- Simulated provider booking state still lives in browser `localStorage`; in production the provider's backend would own both bookings and signing keys.
- Valid signatures prove integrity and key possession, not business truthfulness.
- Recovery engine, unknown-outcome reconciliation, and compensation are intentionally not implemented in Milestone 4.
