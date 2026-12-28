# Cryptographic Verification

Shared implementation: `packages/evidence/src/index.js` (`@afterstate/evidence`). Used by the provider signers to sign and by `apps/afterstate-api` to verify. Never loaded in browser code.

## Receipt envelope (`afterstate.receipt.v1`)

```json
{
  "format": "afterstate.receipt.v1",
  "alg": "Ed25519",
  "payload": {
    "receipt_id": "rcpt_skyroute_...",
    "provider_id": "skyroute",
    "key_id": "skyroute-ed25519-...",
    "workflow_id": "wf_...",
    "commitment_id": "cmt_...",
    "operation_id": "op_...",
    "provider_operation_id": "SR-102",
    "idempotency_key": "as_op_...",
    "request_hash": "<64-char sha256>",
    "terms_hash": "<64-char sha256>",
    "booking_reference": "SR-102",
    "amount_minor": 950000,
    "currency": "INR",
    "operation_status": "CONFIRMED",
    "issued_at": "2027-01-20T10:00:00.000Z"
  },
  "signature": "<86-char base64url 64-byte Ed25519 signature>"
}
```

## Canonicalization (`AS-CJSON-1`)

- Plain objects only, keys sorted by UTF-16 code unit, no whitespace.
- Strings, booleans, `null`, arrays, and safe integers only (floats, `NaN`, `-0`, `undefined`, and class instances are rejected).
- Identical to RFC 8785 (JCS) on this value domain.

## Signing and verification

- Signing input: UTF-8 bytes of `"AFTERSTATE-RECEIPT-V1\n" + canonicalize(payload)`.
- Algorithm: Node.js `crypto.sign(null, bytes, privateKey)` and `crypto.verify(null, bytes, publicKey, signature)` with Ed25519.
- `verifyReceipt` checks envelope format/algorithm, exact 15-field payload shape, provider identity, key lookup and status (`ACTIVE` or `RETIRED` before `retiredAt`), Ed25519 signature, workflow/commitment/operation/provider_operation/idempotency ids, `request_hash`, `terms_hash`, `amount_minor`, `currency`, `operation_status`, and timestamp bounds (strict UTC, within 5 minutes clock skew, not before commitment/operation creation).

## What a valid signature does and does not prove

A valid signature establishes integrity and possession of the corresponding private key. It does not independently establish that the provider's business claim is truthful.

## Status attestations (`afterstate.status.v1`)

Providers sign reconciliation answers with the same Ed25519 key and a separate prefix, `"AFTERSTATE-STATUS-V1\n"`, so a status cannot be passed off as a receipt. The payload binds the same operation fields as a receipt, plus `receipt_id`, `nonce` and `observed_at`. `verifyStatus` checks the signature, the bindings and, during reconciliation, the nonce issued for that lookup.
