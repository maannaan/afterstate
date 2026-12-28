import { generateKeyPairSync, type KeyObject } from "node:crypto";
import {
  OPERATION_STATUSES_BY_TYPE,
  keyIdFor,
  publicKeyFromJwk,
  publicKeyToJwk,
  verifyReceipt,
  verifyStatus,
  type ExpectedReceipt,
  type ResolvedKey,
  type VerificationResult,
} from "./vendor/index.js";
import { ValidationError } from "./errors.js";
import type { ProviderKey } from "./schemas.js";
import type { Commitment, Operation } from "./types.js";

export {
  RECEIPT_FORMAT,
  STATUS_FORMAT,
  canonicalize,
  hashCanonical,
  keyIdFor,
  payloadHash,
  publicKeyFingerprint,
  publicKeyFromJwk,
  publicKeyToJwk,
  requestHash,
  sha256Hex,
  signReceipt,
  signStatus,
  termsHash,
  verifyReceipt,
  verifyStatus,
} from "./vendor/index.js";
export type {
  ExpectedReceipt,
  ProviderStatus,
  PublicKeyJwk,
  ReceiptEnvelope,
  ReceiptPayload,
  ResolvedKey,
  StatusEnvelope,
  StatusPayload,
  VerificationReason,
  VerificationResult,
} from "./vendor/index.js";

export type SigningKey = {
  keyId: string;
  privateKey: KeyObject;
  publicKey: ProviderKey;
};

/** Generates an Ed25519 signing key for a provider. Keep `privateKey` on the provider's server. */
export function generateSigningKey(providerId: string, now: Date = new Date()): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return signingKeyFrom(providerId, privateKey, publicKey, now);
}

export function signingKeyFrom(providerId: string, privateKey: KeyObject, publicKey: KeyObject, now: Date = new Date()): SigningKey {
  const publicKeyJwk = publicKeyToJwk(publicKey);
  publicKeyFromJwk(publicKeyJwk);
  const keyId = keyIdFor(providerId, publicKeyJwk);
  return {
    keyId,
    privateKey,
    publicKey: { keyId, providerId, alg: "Ed25519", publicKeyJwk, status: "ACTIVE", createdAt: now.toISOString(), retiredAt: null },
  };
}

type TrustedKey = Pick<ProviderKey, "keyId" | "providerId" | "publicKeyJwk" | "status"> & { retiredAt?: string | null };

/** Public keys a verifier trusts. Each key id must be derived from its provider and key. */
export class KeyRing {
  private readonly keys = new Map<string, ResolvedKey>();

  constructor(keys: readonly TrustedKey[] = []) {
    for (const key of keys) this.add(key);
  }

  add(key: TrustedKey): this {
    try {
      publicKeyFromJwk(key.publicKeyJwk);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : "Invalid public key.");
    }
    if (key.keyId !== keyIdFor(key.providerId, key.publicKeyJwk)) {
      throw new ValidationError(`Key id ${key.keyId} does not match its provider and key.`);
    }
    this.keys.set(key.keyId, {
      providerId: key.providerId,
      publicKeyJwk: { ...key.publicKeyJwk },
      status: key.status,
      retiredAt: key.retiredAt ?? null,
    });
    return this;
  }

  readonly resolve = (_providerId: string, keyId: string): ResolvedKey | null => this.keys.get(keyId) ?? null;

  verifyReceipt(receipt: unknown, expected: ExpectedReceipt, now?: Date): VerificationResult {
    return verifyReceipt(receipt, { resolveKey: this.resolve, expected, now });
  }

  verifyStatus(status: unknown, expected: Omit<ExpectedReceipt, "allowedStatuses"> & { nonce?: string }, now?: Date): VerificationResult {
    return verifyStatus(status, { resolveKey: this.resolve, expected, now });
  }
}

/** The exact fields a receipt or status must carry for this operation. */
export function expectedEvidence(operation: Operation, commitment: Commitment): ExpectedReceipt {
  if (operation.commitmentId !== commitment.id) throw new ValidationError("The commitment does not belong to this operation.");
  const acceptedAt = commitment.acceptedAt ?? operation.createdAt;
  return {
    providerId: operation.providerId,
    workflowId: operation.workflowId,
    commitmentId: operation.commitmentId,
    operationId: operation.id,
    providerOperationId: operation.providerOperationId,
    idempotencyKey: operation.idempotencyKey,
    requestHash: operation.requestHash,
    termsHash: commitment.termsHash,
    amountMinor: commitment.amountMinor,
    currency: commitment.currency,
    allowedStatuses: OPERATION_STATUSES_BY_TYPE[operation.operationType] ?? [],
    notBefore: Date.parse(acceptedAt) > Date.parse(operation.createdAt) ? acceptedAt : operation.createdAt,
  };
}
