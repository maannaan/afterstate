# Provider Key Management

Each simulated provider (MoveGo, SkyRoute, CoastStay) owns a minimal server-side signing process (`apps/provider-signers`) that holds its Ed25519 private keys. Browser pages never see private keys and perform no cryptography.

## Storage layout

Under `apps/provider-signers/data/<providerId>/` (gitignored):

- `private/<keyId>.pem` — PKCS#8 Ed25519 private key, file mode `0600`, directory mode `0700`.
- `keyring.json` — public keys (OKP Ed25519 JWK with `kty`, `crv`, `x` only), statuses and `activeKeyId`.
- `receipts.json` — the provider's ledger of commitment-bound operations and their receipts, keyed by `idempotencyKey`. Repeated requests return the identical receipt and conflicting requests fail with `409`.

Key identifiers are deterministic: `<providerId>-ed25519-<first 16 hex chars of SHA-256(canonical JWK)>`.

## Registration and discovery

- Each signer serves its public keys at `GET /v1/keys` (`9081` MoveGo, `9082` SkyRoute, `9083` CoastStay).
- AFTERSTATE stores public keys in `provider_keys` (refusing any JWK containing private field `d` and enforcing one provider per key/fingerprint) and exposes them at `GET /api/v1/providers/:id/keys`.
- `POST /api/v1/providers/:id/keys` registers a public key and needs `Authorization: Bearer <AFTERSTATE_ADMIN_TOKEN>`; `POST /api/v1/providers/:id/keys/:keyId/status` transitions `ACTIVE -> RETIRED -> REVOKED`. Keys are never deleted.

## Key rotation

Run `node apps/provider-signers/src/cli.mjs rotate --provider <id>` to generate a new `ACTIVE` key and mark the previous key `RETIRED` with `retiredAt`. Register the new key and retire the old one in AFTERSTATE. Receipts issued before `retiredAt` continue to verify against the retired key; receipts claiming issuance after `retiredAt`, or signed by a `REVOKED` key, are rejected.
