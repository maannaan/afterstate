/**
 * AFTERSTATE evidence primitives.
 *
 * Shared by the provider-owned signers (which hold private keys) and the
 * AFTERSTATE API (which only ever holds public keys). Nothing in this module
 * is loaded by browser code.
 *
 * A valid signature establishes integrity and possession of the corresponding
 * private key. It does not independently establish that the provider's
 * business claim is truthful.
 */
import { createHash, createPublicKey, sign, verify } from "node:crypto";

export const RECEIPT_FORMAT = "afterstate.receipt.v1";
export const RECEIPT_ALGORITHM = "Ed25519";
export const RECEIPT_SIGNING_CONTEXT = "AFTERSTATE-RECEIPT-V1\n";
export const DEFAULT_CLOCK_SKEW_MS = 5 * 60 * 1000;

export const RECEIPT_FIELDS = Object.freeze([
  "receipt_id",
  "provider_id",
  "key_id",
  "workflow_id",
  "commitment_id",
  "operation_id",
  "provider_operation_id",
  "idempotency_key",
  "request_hash",
  "terms_hash",
  "booking_reference",
  "amount_minor",
  "currency",
  "operation_status",
  "issued_at",
]);

export const TERMS_RESERVED_KEYS = Object.freeze(["providerId", "operationType", "amountMinor", "currency"]);

export const OPERATION_STATUSES_BY_TYPE = Object.freeze({
  create_booking: Object.freeze(["CONFIRMED"]),
  cancel_booking: Object.freeze(["CANCELLED"]),
});

export const STATUS_FORMAT = "afterstate.status.v1";
export const STATUS_SIGNING_CONTEXT = "AFTERSTATE-STATUS-V1\n";
export const PROVIDER_STATUSES = Object.freeze(["CONFIRMED", "REJECTED", "PROCESSING", "CANCELLED", "NOT_FOUND", "UNKNOWN"]);
export const STATUS_FIELDS = Object.freeze([
  "status_id",
  "provider_id",
  "key_id",
  "workflow_id",
  "commitment_id",
  "operation_id",
  "provider_operation_id",
  "idempotency_key",
  "request_hash",
  "terms_hash",
  "amount_minor",
  "currency",
  "operation_status",
  "receipt_id",
  "nonce",
  "observed_at",
]);

const ENVELOPE_FIELDS = ["format", "alg", "payload", "signature"];
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;

/**
 * AFTERSTATE canonical JSON (AS-CJSON-1).
 *
 * Object keys are sorted by UTF-16 code unit, no insignificant whitespace,
 * strings use JSON escaping. Only strings, safe integers, booleans, null,
 * arrays and plain objects are allowed. For this value domain the output is
 * identical to RFC 8785 (JCS).
 */
export function canonicalize(value) {
  return serialize(value, "$");
}

function serialize(value, path) {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    if (!value.isWellFormed()) {
      throw new TypeError(`Canonical JSON does not allow lone surrogates (${path}).`);
    }
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      throw new TypeError(`Canonical JSON only allows safe integers (${path}).`);
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => serialize(item, `${path}[${index}]`)).join(",")}]`;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`Canonical JSON only allows plain objects (${path}).`);
    }
    const keys = Object.keys(value).sort(compareCodeUnits);
    const parts = [];
    for (const key of keys) {
      const nested = value[key];
      if (nested === undefined) {
        throw new TypeError(`Canonical JSON does not allow undefined (${path}.${key}).`);
      }
      parts.push(`${serialize(key, path)}:${serialize(nested, `${path}.${key}`)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new TypeError(`Canonical JSON does not allow ${typeof value} (${path}).`);
}

function compareCodeUnits(left, right) {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

export function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hashCanonical(value) {
  return sha256Hex(canonicalize(value));
}

/**
 * Commitment terms bind provider, operation, the exact booking request fields
 * and the price. The provider recomputes them from its own catalog.
 */
export function bookingTerms({ providerId, operationType, request, amountMinor, currency }) {
  for (const key of TERMS_RESERVED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(request, key)) {
      throw new TypeError(`Booking request must not contain reserved term key ${key}.`);
    }
  }
  return { ...request, providerId, operationType, amountMinor, currency };
}

export function requestFromTerms(terms) {
  const request = {};
  for (const [key, value] of Object.entries(terms)) {
    if (!TERMS_RESERVED_KEYS.includes(key)) {
      request[key] = value;
    }
  }
  return request;
}

export function termsHash(terms) {
  return hashCanonical(terms);
}

export function requestHash(request) {
  return hashCanonical(request);
}

export function publicKeyToJwk(keyObject) {
  const jwk = keyObject.export({ format: "jwk" });
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
}

/**
 * Builds a public KeyObject from a JWK. Anything carrying private material
 * ("d") is refused so a private key can never be registered by mistake.
 */
export function publicKeyFromJwk(jwk) {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) {
    throw new TypeError("Public key must be a JWK object.");
  }
  if (Object.prototype.hasOwnProperty.call(jwk, "d")) {
    throw new TypeError("Private key material is not accepted.");
  }
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    throw new TypeError("Public key must be an Ed25519 OKP JWK.");
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(jwk.x) || Buffer.from(jwk.x, "base64url").length !== 32) {
    throw new TypeError("Ed25519 public key must be 32 bytes.");
  }
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" });
}

export function publicKeyFingerprint(jwk) {
  return sha256Hex(canonicalize({ crv: jwk.crv, kty: jwk.kty, x: jwk.x }));
}

export function keyIdFor(providerId, jwk) {
  return `${providerId}-ed25519-${publicKeyFingerprint(jwk).slice(0, 16)}`;
}

export function receiptSigningBytes(payload) {
  return Buffer.from(RECEIPT_SIGNING_CONTEXT + canonicalize(payload), "utf8");
}

export function payloadHash(payload) {
  return hashCanonical(payload);
}

export function signReceipt(payload, privateKey) {
  const problems = validatePayloadShape(payload);
  if (problems.length > 0) {
    throw new TypeError(`Refusing to sign a malformed receipt: ${problems.map((item) => item.message).join(" ")}`);
  }
  const signature = sign(null, receiptSigningBytes(payload), privateKey).toString("base64url");
  return {
    format: RECEIPT_FORMAT,
    alg: RECEIPT_ALGORITHM,
    payload: { ...payload },
    signature,
  };
}

export function isStrictTimestamp(value) {
  if (typeof value !== "string" || !TIMESTAMP_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

function reason(code, message) {
  return { code, message };
}

function validatePayloadShape(payload) {
  const problems = [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [reason("MALFORMED_RECEIPT", "Receipt payload must be an object.")];
  }
  for (const key of Object.keys(payload)) {
    if (!RECEIPT_FIELDS.includes(key)) {
      problems.push(reason("MALFORMED_RECEIPT", `Unexpected receipt field ${key}.`));
    }
  }
  for (const field of RECEIPT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(payload, field)) {
      problems.push(reason("MALFORMED_RECEIPT", `Missing receipt field ${field}.`));
    }
  }
  const stringFields = RECEIPT_FIELDS.filter((field) => field !== "amount_minor");
  for (const field of stringFields) {
    if (field in payload && typeof payload[field] !== "string") {
      problems.push(reason("MALFORMED_RECEIPT", `Receipt field ${field} must be a string.`));
    }
  }
  for (const field of [
    "receipt_id",
    "provider_id",
    "key_id",
    "workflow_id",
    "commitment_id",
    "operation_id",
    "provider_operation_id",
    "idempotency_key",
    "booking_reference",
    "operation_status",
  ]) {
    if (typeof payload[field] === "string" && !ID_PATTERN.test(payload[field])) {
      problems.push(reason("MALFORMED_RECEIPT", `Receipt field ${field} has an invalid format.`));
    }
  }
  for (const field of ["request_hash", "terms_hash"]) {
    if (typeof payload[field] === "string" && !HASH_PATTERN.test(payload[field])) {
      problems.push(reason("MALFORMED_RECEIPT", `Receipt field ${field} must be a lowercase SHA-256 hex digest.`));
    }
  }
  if ("amount_minor" in payload && (!Number.isSafeInteger(payload.amount_minor) || payload.amount_minor < 0)) {
    problems.push(reason("MALFORMED_RECEIPT", "Receipt amount_minor must be a non-negative integer in minor units."));
  }
  if (typeof payload.currency === "string" && !CURRENCY_PATTERN.test(payload.currency)) {
    problems.push(reason("MALFORMED_RECEIPT", "Receipt currency must be an ISO 4217 code."));
  }
  if ("issued_at" in payload && !isStrictTimestamp(payload.issued_at)) {
    problems.push(reason("TIMESTAMP_INVALID", "Receipt issued_at must be a UTC timestamp like 2027-01-20T10:00:00.000Z."));
  }
  return problems;
}

/**
 * Verifies a signed receipt envelope against the exact operation and
 * commitment AFTERSTATE recorded. Every check runs and every failure is
 * reported, so rejected evidence keeps a complete reason list.
 *
 * resolveKey(providerId, keyId) returns { providerId, publicKeyJwk, status,
 * retiredAt } or null. Only ACTIVE and RETIRED keys can verify; RETIRED keys
 * only for receipts issued before retirement.
 */
export function verifyReceipt(envelope, options) {
  const { resolveKey, expected } = options;
  const now = options.now ? new Date(options.now) : new Date();
  const skewMs = options.clockSkewMs ?? DEFAULT_CLOCK_SKEW_MS;
  const reasons = [];
  const result = (extra = {}) => ({
    status: reasons.length === 0 ? "VERIFIED" : "INVALID",
    valid: reasons.length === 0,
    reasons,
    ...extra,
  });

  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    reasons.push(reason("MALFORMED_RECEIPT", "Receipt must be an object."));
    return result({ payloadHash: null, signatureValid: false });
  }
  for (const key of Object.keys(envelope)) {
    if (!ENVELOPE_FIELDS.includes(key)) {
      reasons.push(reason("MALFORMED_RECEIPT", `Unexpected envelope field ${key}.`));
    }
  }
  if (envelope.format !== RECEIPT_FORMAT) {
    reasons.push(reason("UNSUPPORTED_FORMAT", `Receipt format must be ${RECEIPT_FORMAT}.`));
  }
  if (envelope.alg !== RECEIPT_ALGORITHM) {
    reasons.push(reason("UNSUPPORTED_ALGORITHM", `Receipt algorithm must be ${RECEIPT_ALGORITHM}.`));
  }
  if (!isCanonicalSignature(envelope.signature)) {
    reasons.push(reason("INVALID_SIGNATURE", "Signature must be a 64-byte Ed25519 signature in base64url."));
  }

  const payload = envelope.payload;
  const shapeProblems = validatePayloadShape(payload);
  reasons.push(...shapeProblems);
  let canonicalPayloadHash = null;
  try {
    canonicalPayloadHash = payloadHash(payload);
  } catch (error) {
    reasons.push(reason("MALFORMED_RECEIPT", `Payload is not canonicalizable: ${error.message}`));
  }
  if (shapeProblems.some((problem) => problem.message.startsWith("Receipt payload must be"))) {
    return result({ payloadHash: canonicalPayloadHash, signatureValid: false });
  }

  let signatureValid = false;
  if (payload.provider_id !== expected.providerId) {
    reasons.push(reason("PROVIDER_MISMATCH", "Receipt provider_id does not match the operation's provider."));
  }
  const keyRecord =
    typeof payload.key_id === "string" ? resolveKey(expected.providerId, payload.key_id) : null;
  if (!keyRecord) {
    reasons.push(reason("UNKNOWN_KEY", "No registered public key matches this provider and key_id."));
  } else if (keyRecord.providerId !== expected.providerId) {
    reasons.push(reason("PROVIDER_MISMATCH", "The key_id belongs to a different provider."));
  } else if (keyRecord.status === "REVOKED") {
    reasons.push(reason("KEY_REVOKED", "The signing key has been revoked."));
  } else if (keyRecord.status !== "ACTIVE" && keyRecord.status !== "RETIRED") {
    reasons.push(reason("UNKNOWN_KEY", "The signing key is not in a verifiable state."));
  } else {
    if (
      keyRecord.status === "RETIRED" &&
      keyRecord.retiredAt &&
      isStrictTimestamp(payload.issued_at) &&
      Date.parse(payload.issued_at) > Date.parse(keyRecord.retiredAt) + skewMs
    ) {
      reasons.push(reason("KEY_NOT_VALID_AT_ISSUE", "The receipt claims to be issued after its key was retired."));
    }
    if (isCanonicalSignature(envelope.signature) && canonicalPayloadHash) {
      try {
        const publicKey = publicKeyFromJwk(keyRecord.publicKeyJwk);
        signatureValid = verify(
          null,
          receiptSigningBytes(payload),
          publicKey,
          Buffer.from(envelope.signature, "base64url"),
        );
      } catch {
        signatureValid = false;
      }
      if (!signatureValid) {
        reasons.push(reason("INVALID_SIGNATURE", "The Ed25519 signature does not match the payload and key."));
      }
    }
  }

  const compare = (field, value, code, label) => {
    if (payload[field] !== value) {
      reasons.push(reason(code, `Receipt ${field} does not match the ${label}.`));
    }
  };
  compare("workflow_id", expected.workflowId, "WORKFLOW_MISMATCH", "operation's workflow");
  compare("commitment_id", expected.commitmentId, "COMMITMENT_MISMATCH", "operation's commitment");
  compare("operation_id", expected.operationId, "OPERATION_MISMATCH", "operation");
  compare("idempotency_key", expected.idempotencyKey, "IDEMPOTENCY_KEY_MISMATCH", "operation's idempotency key");
  compare("request_hash", expected.requestHash, "REQUEST_HASH_MISMATCH", "operation's request hash");
  compare("terms_hash", expected.termsHash, "TERMS_HASH_MISMATCH", "accepted commitment terms");
  compare("amount_minor", expected.amountMinor, "AMOUNT_MISMATCH", "committed amount");
  compare("currency", expected.currency, "CURRENCY_MISMATCH", "committed currency");
  if (expected.providerOperationId) {
    compare("provider_operation_id", expected.providerOperationId, "PROVIDER_OPERATION_MISMATCH", "recorded provider operation id");
  }
  const allowedStatuses = expected.allowedStatuses ?? [];
  if (!allowedStatuses.includes(payload.operation_status)) {
    reasons.push(reason("OPERATION_STATUS_INVALID", "Receipt operation_status is not valid for this operation type."));
  }
  if (isStrictTimestamp(payload.issued_at)) {
    const issued = Date.parse(payload.issued_at);
    if (issued > now.getTime() + skewMs) {
      reasons.push(reason("TIMESTAMP_IN_FUTURE", "Receipt issued_at is in the future."));
    }
    if (expected.notBefore && issued < Date.parse(expected.notBefore) - skewMs) {
      reasons.push(reason("TIMESTAMP_TOO_EARLY", "Receipt issued_at is before the operation and commitment existed."));
    }
  }

  return result({ payloadHash: canonicalPayloadHash, signatureValid });
}

function isCanonicalSignature(signature) {
  return (
    typeof signature === "string" &&
    SIGNATURE_PATTERN.test(signature) &&
    Buffer.from(signature, "base64url").toString("base64url") === signature
  );
}

function statusSigningBytes(payload) {
  return Buffer.from(STATUS_SIGNING_CONTEXT + canonicalize(payload), "utf8");
}

function validateStatusShape(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [reason("MALFORMED_STATUS", "Status payload must be an object.")];
  }
  const problems = [];
  const keys = Object.keys(payload);
  if (keys.length !== STATUS_FIELDS.length || STATUS_FIELDS.some((field) => !Object.hasOwn(payload, field))) {
    problems.push(reason("MALFORMED_STATUS", "Status payload has missing or unexpected fields."));
  }
  for (const field of ["status_id", "provider_id", "key_id", "workflow_id", "commitment_id", "operation_id", "idempotency_key", "nonce"]) {
    if (typeof payload[field] !== "string" || !ID_PATTERN.test(payload[field])) {
      problems.push(reason("MALFORMED_STATUS", `Status field ${field} has an invalid format.`));
    }
  }
  for (const field of ["provider_operation_id", "receipt_id"]) {
    const value = payload[field];
    if (value !== null && (typeof value !== "string" || !ID_PATTERN.test(value))) {
      problems.push(reason("MALFORMED_STATUS", `Status field ${field} has an invalid format.`));
    }
  }
  for (const field of ["request_hash", "terms_hash"]) {
    if (typeof payload[field] !== "string" || !HASH_PATTERN.test(payload[field])) {
      problems.push(reason("MALFORMED_STATUS", `Status field ${field} must be a SHA-256 digest.`));
    }
  }
  if (!Number.isSafeInteger(payload.amount_minor) || payload.amount_minor < 0) {
    problems.push(reason("MALFORMED_STATUS", "Status amount_minor must be a non-negative integer."));
  }
  if (typeof payload.currency !== "string" || !CURRENCY_PATTERN.test(payload.currency)) {
    problems.push(reason("MALFORMED_STATUS", "Status currency must be an ISO 4217 code."));
  }
  if (!PROVIDER_STATUSES.includes(payload.operation_status)) {
    problems.push(reason("OPERATION_STATUS_INVALID", "Unknown provider status."));
  }
  if (!isStrictTimestamp(payload.observed_at)) {
    problems.push(reason("TIMESTAMP_INVALID", "Status observed_at must be a UTC timestamp."));
  }
  return problems;
}

/** Signs a provider status attestation with its own domain separation. */
export function signStatus(payload, privateKey) {
  const problems = validateStatusShape(payload);
  if (problems.length > 0) {
    throw new TypeError(`Refusing to sign a malformed status: ${problems.map((item) => item.message).join(" ")}`);
  }
  return {
    format: STATUS_FORMAT,
    alg: RECEIPT_ALGORITHM,
    payload: { ...payload },
    signature: sign(null, statusSigningBytes(payload), privateKey).toString("base64url"),
  };
}

/**
 * Verifies a signed status attestation. When expected.nonce is given, the
 * attestation must answer that exact challenge, so an old one cannot be replayed.
 */
export function verifyStatus(envelope, options) {
  const { resolveKey, expected } = options;
  const now = options.now ? new Date(options.now) : new Date();
  const skewMs = options.clockSkewMs ?? DEFAULT_CLOCK_SKEW_MS;
  const reasons = [];
  let signatureValid = false;
  let digest = null;
  const done = () => ({
    status: reasons.length === 0 ? "VERIFIED" : "INVALID",
    valid: reasons.length === 0,
    reasons,
    payloadHash: digest,
    signatureValid,
  });
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    reasons.push(reason("MALFORMED_STATUS", "Status must be an object."));
    return done();
  }
  if (Object.keys(envelope).some((key) => !ENVELOPE_FIELDS.includes(key))) {
    reasons.push(reason("MALFORMED_STATUS", "Unexpected envelope field."));
  }
  if (envelope.format !== STATUS_FORMAT) reasons.push(reason("UNSUPPORTED_FORMAT", `Status format must be ${STATUS_FORMAT}.`));
  if (envelope.alg !== RECEIPT_ALGORITHM) reasons.push(reason("UNSUPPORTED_ALGORITHM", "Status algorithm must be Ed25519."));
  const payload = envelope.payload;
  const shape = validateStatusShape(payload);
  reasons.push(...shape);
  try {
    digest = payloadHash(payload);
  } catch {
    reasons.push(reason("MALFORMED_STATUS", "Status payload is not canonicalizable."));
  }
  if (shape.some((item) => item.code === "MALFORMED_STATUS") || !digest) {
    return done();
  }
  if (payload.provider_id !== expected.providerId) {
    reasons.push(reason("PROVIDER_MISMATCH", "Status provider_id does not match the operation's provider."));
  }
  const keyRecord = resolveKey(expected.providerId, payload.key_id);
  if (!keyRecord) {
    reasons.push(reason("UNKNOWN_KEY", "No registered public key matches this key_id."));
  } else if (keyRecord.providerId !== expected.providerId) {
    reasons.push(reason("PROVIDER_MISMATCH", "The key_id belongs to a different provider."));
  } else if (keyRecord.status === "REVOKED") {
    reasons.push(reason("KEY_REVOKED", "The signing key has been revoked."));
  } else if (keyRecord.status !== "ACTIVE" && keyRecord.status !== "RETIRED") {
    reasons.push(reason("UNKNOWN_KEY", "The signing key is not in a verifiable state."));
  } else {
    if (
      keyRecord.status === "RETIRED" &&
      (!keyRecord.retiredAt || Date.parse(payload.observed_at) > Date.parse(keyRecord.retiredAt) + skewMs)
    ) {
      reasons.push(reason("KEY_NOT_VALID_AT_ISSUE", "The status claims to be observed after its key was retired."));
    }
    if (isCanonicalSignature(envelope.signature)) {
      try {
        signatureValid = verify(null, statusSigningBytes(payload), publicKeyFromJwk(keyRecord.publicKeyJwk), Buffer.from(envelope.signature, "base64url"));
      } catch {
        signatureValid = false;
      }
    }
    if (!signatureValid) reasons.push(reason("INVALID_SIGNATURE", "The Ed25519 signature does not match the status and key."));
  }
  const compare = (field, value, code) => {
    if (payload[field] !== value) reasons.push(reason(code, `Status ${field} does not match the operation.`));
  };
  compare("workflow_id", expected.workflowId, "WORKFLOW_MISMATCH");
  compare("commitment_id", expected.commitmentId, "COMMITMENT_MISMATCH");
  compare("operation_id", expected.operationId, "OPERATION_MISMATCH");
  compare("idempotency_key", expected.idempotencyKey, "IDEMPOTENCY_KEY_MISMATCH");
  compare("request_hash", expected.requestHash, "REQUEST_HASH_MISMATCH");
  compare("terms_hash", expected.termsHash, "TERMS_HASH_MISMATCH");
  compare("amount_minor", expected.amountMinor, "AMOUNT_MISMATCH");
  compare("currency", expected.currency, "CURRENCY_MISMATCH");
  if (expected.nonce !== undefined) compare("nonce", expected.nonce, "NONCE_MISMATCH");
  if (expected.providerOperationId && payload.provider_operation_id !== null) {
    compare("provider_operation_id", expected.providerOperationId, "PROVIDER_OPERATION_MISMATCH");
  }
  if (isStrictTimestamp(payload.observed_at)) {
    const observed = Date.parse(payload.observed_at);
    if (observed > now.getTime() + skewMs) reasons.push(reason("TIMESTAMP_IN_FUTURE", "Status observed_at is in the future."));
    if (expected.notBefore && observed < Date.parse(expected.notBefore) - skewMs) {
      reasons.push(reason("TIMESTAMP_TOO_EARLY", "Status observed_at is before the operation existed."));
    }
  }
  return done();
}
