import type { KeyObject } from "node:crypto";

export declare const RECEIPT_FORMAT: "afterstate.receipt.v1";
export declare const RECEIPT_ALGORITHM: "Ed25519";
export declare const RECEIPT_SIGNING_CONTEXT: string;
export declare const DEFAULT_CLOCK_SKEW_MS: number;
export declare const RECEIPT_FIELDS: readonly string[];
export declare const TERMS_RESERVED_KEYS: readonly string[];
export declare const OPERATION_STATUSES_BY_TYPE: Readonly<Record<string, readonly string[]>>;

export type PublicKeyJwk = { kty: "OKP"; crv: "Ed25519"; x: string };

export type ReceiptPayload = {
  receipt_id: string;
  provider_id: string;
  key_id: string;
  workflow_id: string;
  commitment_id: string;
  operation_id: string;
  provider_operation_id: string;
  idempotency_key: string;
  request_hash: string;
  terms_hash: string;
  booking_reference: string;
  amount_minor: number;
  currency: string;
  operation_status: string;
  issued_at: string;
};

export type ReceiptEnvelope = {
  format: "afterstate.receipt.v1";
  alg: "Ed25519";
  payload: ReceiptPayload;
  signature: string;
};

export type KeyStatus = "ACTIVE" | "RETIRED" | "REVOKED";

export type ResolvedKey = {
  providerId: string;
  publicKeyJwk: PublicKeyJwk;
  status: KeyStatus | string;
  retiredAt?: string | null;
};

export type ExpectedReceipt = {
  providerId: string;
  workflowId: string;
  commitmentId: string;
  operationId: string;
  providerOperationId?: string | null;
  idempotencyKey: string;
  requestHash: string;
  termsHash: string;
  amountMinor: number | null;
  currency: string | null;
  allowedStatuses: readonly string[];
  notBefore?: string | null;
};

export type VerificationReason = { code: string; message: string };

export type VerificationResult = {
  status: "VERIFIED" | "INVALID";
  valid: boolean;
  reasons: VerificationReason[];
  payloadHash: string | null;
  signatureValid: boolean;
};

export declare function canonicalize(value: unknown): string;
export declare function sha256Hex(input: string): string;
export declare function hashCanonical(value: unknown): string;
export declare function bookingTerms(input: {
  providerId: string;
  operationType: string;
  request: Record<string, unknown>;
  amountMinor: number;
  currency: string;
}): Record<string, unknown>;
export declare function requestFromTerms(terms: Record<string, unknown>): Record<string, unknown>;
export declare function termsHash(terms: Record<string, unknown>): string;
export declare function requestHash(request: Record<string, unknown>): string;
export declare function publicKeyToJwk(keyObject: KeyObject): PublicKeyJwk;
export declare function publicKeyFromJwk(jwk: unknown): KeyObject;
export declare function publicKeyFingerprint(jwk: PublicKeyJwk): string;
export declare function keyIdFor(providerId: string, jwk: PublicKeyJwk): string;
export declare function receiptSigningBytes(payload: unknown): Buffer;
export declare function payloadHash(payload: unknown): string;
export declare function signReceipt(payload: ReceiptPayload, privateKey: KeyObject): ReceiptEnvelope;
export declare function isStrictTimestamp(value: unknown): boolean;
export declare function verifyReceipt(
  envelope: unknown,
  options: {
    resolveKey: (providerId: string, keyId: string) => ResolvedKey | null;
    expected: ExpectedReceipt;
    now?: string | Date;
    clockSkewMs?: number;
  },
): VerificationResult;

export declare const STATUS_FORMAT: "afterstate.status.v1";
export declare const STATUS_SIGNING_CONTEXT: string;
export declare const PROVIDER_STATUSES: readonly string[];
export declare const STATUS_FIELDS: readonly string[];

export type ProviderStatus = "CONFIRMED" | "REJECTED" | "PROCESSING" | "CANCELLED" | "NOT_FOUND" | "UNKNOWN";

export type StatusPayload = {
  status_id: string;
  provider_id: string;
  key_id: string;
  workflow_id: string;
  commitment_id: string;
  operation_id: string;
  provider_operation_id: string | null;
  idempotency_key: string;
  request_hash: string;
  terms_hash: string;
  amount_minor: number;
  currency: string;
  operation_status: ProviderStatus;
  receipt_id: string | null;
  nonce: string;
  observed_at: string;
};

export type StatusEnvelope = {
  format: "afterstate.status.v1";
  alg: "Ed25519";
  payload: StatusPayload;
  signature: string;
};

export declare function signStatus(payload: StatusPayload, privateKey: KeyObject): StatusEnvelope;
export declare function verifyStatus(
  envelope: unknown,
  options: {
    resolveKey: (providerId: string, keyId: string) => ResolvedKey | null;
    expected: Omit<ExpectedReceipt, "allowedStatuses"> & { nonce?: string };
    now?: string | Date;
    clockSkewMs?: number;
  },
): VerificationResult;
