import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import {
  bookingTerms,
  canonicalize,
  keyIdFor,
  publicKeyFromJwk,
  publicKeyToJwk,
  requestFromTerms,
  requestHash,
  signReceipt,
  termsHash,
  verifyReceipt,
} from "./index.js";

function makeKey(providerId) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyJwk = publicKeyToJwk(publicKey);
  return { providerId, privateKey, publicKeyJwk, keyId: keyIdFor(providerId, publicKeyJwk) };
}

const request = { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 };
const terms = bookingTerms({
  providerId: "skyroute",
  operationType: "create_booking",
  request,
  amountMinor: 950000,
  currency: "INR",
});

function fixture(overrides = {}) {
  const key = overrides.key ?? makeKey("skyroute");
  const keys = overrides.keys ?? [{ ...key, status: "ACTIVE", retiredAt: null }];
  const payload = {
    receipt_id: "rcpt_skyroute_1",
    provider_id: "skyroute",
    key_id: key.keyId,
    workflow_id: "wf_1",
    commitment_id: "cmt_1",
    operation_id: "op_1",
    provider_operation_id: "SR-102",
    idempotency_key: "as_op_sky_v1",
    request_hash: requestHash(request),
    terms_hash: termsHash(terms),
    booking_reference: "SR-102",
    amount_minor: 950000,
    currency: "INR",
    operation_status: "CONFIRMED",
    issued_at: "2027-01-10T10:00:00.000Z",
    ...overrides.payload,
  };
  const envelope = signReceipt(payload, key.privateKey);
  const expected = {
    providerId: "skyroute",
    workflowId: "wf_1",
    commitmentId: "cmt_1",
    operationId: "op_1",
    providerOperationId: null,
    idempotencyKey: "as_op_sky_v1",
    requestHash: requestHash(request),
    termsHash: termsHash(terms),
    amountMinor: 950000,
    currency: "INR",
    allowedStatuses: ["CONFIRMED"],
    notBefore: "2027-01-10T09:00:00.000Z",
    ...overrides.expected,
  };
  const resolveKey = (providerId, keyId) => {
    const found = keys.find((item) => item.keyId === keyId);
    return found ? { providerId: found.providerId, publicKeyJwk: found.publicKeyJwk, status: found.status, retiredAt: found.retiredAt } : null;
  };
  const check = (candidate = envelope, extra = {}) =>
    verifyReceipt(candidate, { resolveKey, expected, now: "2027-01-10T10:01:00.000Z", ...extra });
  return { key, envelope, expected, check };
}

const codes = (result) => result.reasons.map((item) => item.code);

test("canonical JSON is deterministic and rejects non-integer numbers", () => {
  assert.equal(canonicalize({ b: 1, a: [true, null, "x"], Z: { y: 2, x: 1 } }), '{"Z":{"x":1,"y":2},"a":[true,null,"x"],"b":1}');
  assert.equal(canonicalize({ b: 1, a: 2 }), canonicalize({ a: 2, b: 1 }));
  assert.throws(() => canonicalize({ amount: 1.5 }), /safe integers/);
  assert.throws(() => canonicalize({ amount: Number.NaN }), /safe integers/);
  assert.throws(() => canonicalize({ missing: undefined }), /undefined/);
  assert.throws(() => canonicalize({ when: new Date() }), /plain objects/);
});

test("terms bind provider, operation, request and price", () => {
  assert.deepEqual(requestFromTerms(terms), request);
  const other = bookingTerms({ providerId: "coaststay", operationType: "create_booking", request, amountMinor: 950000, currency: "INR" });
  assert.notEqual(termsHash(terms), termsHash(other));
  assert.throws(() => bookingTerms({ providerId: "skyroute", operationType: "x", request: { amountMinor: 1 }, amountMinor: 1, currency: "INR" }), /reserved/);
});

test("valid Ed25519 receipt verifies", () => {
  const { check } = fixture();
  const result = check();
  assert.equal(result.status, "VERIFIED", JSON.stringify(result.reasons));
  assert.equal(result.signatureValid, true);
  assert.match(result.payloadHash, /^[0-9a-f]{64}$/);
});

test("invalid signature is rejected", () => {
  const { envelope, check } = fixture();
  const bytes = Buffer.from(envelope.signature, "base64url");
  bytes[0] ^= 0xff;
  const result = check({ ...envelope, signature: bytes.toString("base64url") });
  assert.equal(result.status, "INVALID");
  assert.ok(codes(result).includes("INVALID_SIGNATURE"));
});

test("a signature field alone is not trusted", () => {
  const { envelope, check } = fixture();
  const result = check({ ...envelope, signature: "A".repeat(86) });
  assert.equal(result.status, "INVALID");
  assert.ok(codes(result).includes("INVALID_SIGNATURE"));
});

test("modified payload breaks the signature", () => {
  const { envelope, check } = fixture();
  const result = check({ ...envelope, payload: { ...envelope.payload, booking_reference: "SR-999" } });
  assert.equal(result.status, "INVALID");
  assert.ok(codes(result).includes("INVALID_SIGNATURE"));
});

test("extra payload fields are rejected", () => {
  const { envelope, check } = fixture();
  const result = check({ ...envelope, payload: { ...envelope.payload, verified: true } });
  assert.ok(codes(result).includes("MALFORMED_RECEIPT"));
  assert.ok(codes(result).includes("INVALID_SIGNATURE"));
});

test("wrong provider is rejected even with a valid signature from that provider", () => {
  const coastKey = makeKey("coaststay");
  const { check } = fixture({
    key: coastKey,
    keys: [{ ...coastKey, status: "ACTIVE" }],
    payload: { provider_id: "coaststay" },
  });
  const result = check();
  assert.ok(codes(result).includes("PROVIDER_MISMATCH"));
  assert.equal(result.status, "INVALID");
});

test("key registered to another provider cannot verify this provider's receipt", () => {
  const coastKey = makeKey("coaststay");
  const { check } = fixture({ key: coastKey, keys: [{ ...coastKey, status: "ACTIVE" }] });
  const result = check();
  assert.ok(codes(result).includes("PROVIDER_MISMATCH"));
});

test("unknown key id is rejected", () => {
  const key = makeKey("skyroute");
  const { check } = fixture({ key, keys: [] });
  assert.ok(codes(check()).includes("UNKNOWN_KEY"));
});

test("receipt signed by a different key than key_id claims is rejected", () => {
  const real = makeKey("skyroute");
  const attacker = makeKey("skyroute");
  const { check } = fixture({
    key: { ...attacker, keyId: real.keyId },
    keys: [{ ...real, status: "ACTIVE" }],
  });
  assert.ok(codes(check()).includes("INVALID_SIGNATURE"));
});

test("wrong operation, workflow, commitment or provider operation id is rejected", () => {
  const cases = [
    [{ operation_id: "op_2" }, "OPERATION_MISMATCH"],
    [{ workflow_id: "wf_2" }, "WORKFLOW_MISMATCH"],
    [{ commitment_id: "cmt_2" }, "COMMITMENT_MISMATCH"],
    [{ idempotency_key: "as_op_other_v1" }, "IDEMPOTENCY_KEY_MISMATCH"],
  ];
  for (const [payload, code] of cases) {
    const result = fixture({ payload }).check();
    assert.equal(result.signatureValid, true);
    assert.ok(codes(result).includes(code), code);
  }
  const known = fixture({ expected: { providerOperationId: "SR-103" } }).check();
  assert.ok(codes(known).includes("PROVIDER_OPERATION_MISMATCH"));
});

test("wrong amount or currency is rejected", () => {
  assert.ok(codes(fixture({ payload: { amount_minor: 1 } }).check()).includes("AMOUNT_MISMATCH"));
  assert.ok(codes(fixture({ payload: { currency: "USD" } }).check()).includes("CURRENCY_MISMATCH"));
  const { envelope, key, check } = fixture();
  assert.throws(() => signReceipt({ ...envelope.payload, amount_minor: 9500.5 }, key.privateKey), /malformed/);
  const fractional = check({ ...envelope, payload: { ...envelope.payload, amount_minor: 9500.5 } });
  assert.ok(codes(fractional).includes("MALFORMED_RECEIPT"));
});

test("request hash and terms hash mismatches are rejected", () => {
  const otherHash = requestHash({ ...request, passengerCount: 3 });
  assert.ok(codes(fixture({ payload: { request_hash: otherHash } }).check()).includes("REQUEST_HASH_MISMATCH"));
  assert.ok(codes(fixture({ payload: { terms_hash: otherHash } }).check()).includes("TERMS_HASH_MISMATCH"));
});

test("invalid, future and too-early timestamps are rejected", () => {
  const { key } = fixture();
  assert.throws(() => fixture({ key, payload: { issued_at: "2027-01-10 10:00" } }), /issued_at/);
  const future = fixture({ payload: { issued_at: "2027-01-10T11:00:00.000Z" } }).check();
  assert.ok(codes(future).includes("TIMESTAMP_IN_FUTURE"));
  const early = fixture({ payload: { issued_at: "2027-01-01T00:00:00.000Z" } }).check();
  assert.ok(codes(early).includes("TIMESTAMP_TOO_EARLY"));
  const { envelope, check } = fixture();
  const tampered = check({ ...envelope, payload: { ...envelope.payload, issued_at: "2027-02-30T00:00:00.000Z" } });
  assert.ok(codes(tampered).includes("TIMESTAMP_INVALID"));
});

test("unexpected operation status is rejected", () => {
  assert.ok(codes(fixture({ payload: { operation_status: "PENDING" } }).check()).includes("OPERATION_STATUS_INVALID"));
});

test("key rotation: retired keys verify older receipts, not newer ones; revoked keys never verify", () => {
  const oldKey = makeKey("skyroute");
  const newKey = makeKey("skyroute");
  const keys = [
    { ...oldKey, status: "RETIRED", retiredAt: "2027-01-10T10:30:00.000Z" },
    { ...newKey, status: "ACTIVE", retiredAt: null },
  ];
  assert.equal(fixture({ key: oldKey, keys }).check().status, "VERIFIED");
  assert.equal(fixture({ key: newKey, keys }).check().status, "VERIFIED");
  const late = fixture({ key: oldKey, keys, payload: { issued_at: "2027-01-10T11:00:00.000Z" } });
  const lateResult = late.check(undefined, { now: "2027-01-10T11:01:00.000Z" });
  assert.ok(codes(lateResult).includes("KEY_NOT_VALID_AT_ISSUE"));
  const revoked = fixture({ key: oldKey, keys: [{ ...oldKey, status: "REVOKED", retiredAt: null }] }).check();
  assert.ok(codes(revoked).includes("KEY_REVOKED"));
});

test("public key import refuses private key material", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const privateJwk = privateKey.export({ format: "jwk" });
  assert.throws(() => publicKeyFromJwk(privateJwk), /Private key material/);
  assert.throws(() => publicKeyFromJwk({ kty: "OKP", crv: "Ed25519", x: "short" }), /32 bytes/);
});

test("malformed envelopes are rejected without throwing", () => {
  const { check } = fixture();
  for (const candidate of [null, "receipt", [], { payload: "x" }, { format: "afterstate.receipt.v1", alg: "RS256", payload: {}, signature: "x" }]) {
    const result = check(candidate);
    assert.equal(result.status, "INVALID");
    assert.ok(result.reasons.length > 0);
  }
});
