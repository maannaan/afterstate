import {
  isStrictTimestamp,
  type ExpectedReceipt,
  type ReceiptEnvelope,
  type StatusEnvelope,
  type VerificationResult,
} from "./vendor/index.js";
import type { KeyRing } from "./crypto.js";
import { isObject, segment, type ApiTransport } from "./http.js";
import type { PolicyEvidence } from "./policy.js";
import { parse, submitEvidenceSchema } from "./schemas.js";
import type { Evidence, EvidenceSubmission } from "./types.js";

const SIGNATURE_FAILURES = new Set([
  "INVALID_SIGNATURE",
  "UNKNOWN_KEY",
  "KEY_REVOKED",
  "KEY_NOT_VALID_AT_ISSUE",
  "PROVIDER_MISMATCH",
  "MALFORMED_RECEIPT",
  "MALFORMED_STATUS",
  "UNSUPPORTED_FORMAT",
  "UNSUPPORTED_ALGORITHM",
]);

/** True when the provider's own key signed evidence about this operation, even if some fields disagree. */
export function isProviderSigned(valid: boolean, codes: readonly string[]): boolean {
  return (
    valid ||
    (!codes.some((code) => SIGNATURE_FAILURES.has(code)) &&
      !codes.includes("OPERATION_NOT_STARTED") &&
      !codes.includes("NONCE_MISMATCH") &&
      // Evidence the provider signed for some other operation says nothing about this one.
      !codes.includes("OPERATION_MISMATCH"))
  );
}

export function isSignedEvidence(record: Pick<Evidence, "evidenceType">): boolean {
  return record.evidenceType === "PROVIDER_RECEIPT" || record.evidenceType === "PROVIDER_STATUS_ATTESTATION";
}

/** Converts stored evidence into recovery-policy input. */
export function toPolicyEvidence(record: Evidence): PolicyEvidence {
  const valid = record.verificationStatus === "VERIFIED";
  const kind = record.evidenceType === "PROVIDER_RECEIPT" ? "RECEIPT" : "STATUS";
  return {
    id: record.id,
    kind,
    valid,
    providerSigned: isProviderSigned(valid, record.verificationReasons.map((item) => item.code)),
    observedAt: record.observedAt,
    ...(valid && kind === "RECEIPT" ? { receipt: (record.receiptPayload as ReceiptEnvelope).payload } : {}),
    ...(valid && kind === "STATUS" ? { status: (record.receiptPayload as StatusEnvelope).payload } : {}),
  };
}

export type CheckedEvidence = PolicyEvidence & { verification: VerificationResult; envelope: unknown };

function checked(kind: "RECEIPT" | "STATUS", envelope: unknown, verification: VerificationResult): CheckedEvidence {
  const payload = isObject(envelope) && isObject(envelope.payload) ? envelope.payload : {};
  const observed = kind === "RECEIPT" ? payload.issued_at : payload.observed_at;
  const valid = verification.valid;
  return {
    id: `${kind.toLowerCase()}_${verification.payloadHash ?? "malformed"}`,
    kind,
    valid,
    providerSigned: isProviderSigned(valid, verification.reasons.map((item) => item.code)),
    observedAt: isStrictTimestamp(observed) ? String(observed) : null,
    verification,
    envelope,
    ...(valid && kind === "RECEIPT" ? { receipt: (envelope as ReceiptEnvelope).payload } : {}),
    ...(valid && kind === "STATUS" ? { status: (envelope as StatusEnvelope).payload } : {}),
  };
}

export function checkReceipt(keys: KeyRing, receipt: unknown, expected: ExpectedReceipt, now?: Date): CheckedEvidence {
  return checked("RECEIPT", receipt, keys.verifyReceipt(receipt, expected, now));
}

export function checkStatus(
  keys: KeyRing,
  status: unknown,
  expected: Omit<ExpectedReceipt, "allowedStatuses"> & { nonce?: string },
  now?: Date,
): CheckedEvidence {
  return checked("STATUS", status, keys.verifyStatus(status, expected, now));
}

export class EvidenceLog {
  constructor(private readonly api: ApiTransport) {}

  /** Submits a receipt. An invalid receipt is stored and returned with `accepted: false`. */
  submitReceipt(operationId: string, receipt: unknown, meta: { submittedBy?: string; correlationId?: string } = {}) {
    return this.submit(operationId, { evidenceType: "PROVIDER_RECEIPT", receipt, ...meta });
  }

  /** Stores an unsigned observation. It can never confirm an operation. */
  submitObservation(
    operationId: string,
    observation: Record<string, unknown>,
    meta: { providerReference?: string; observedAt?: string; submittedBy?: string; correlationId?: string } = {},
  ) {
    return this.submit(operationId, { evidenceType: "PROVIDER_STATUS_OBSERVATION", observation, ...meta });
  }

  list(operationId: string): Promise<Evidence[]> {
    return this.api.call("GET", `/operations/${segment(operationId)}/evidence`);
  }

  listForWorkflow(workflowId: string = this.api.workflowId()): Promise<Evidence[]> {
    return this.api.call("GET", `/workflows/${segment(workflowId)}/evidence`);
  }

  private async submit(operationId: string, input: unknown): Promise<EvidenceSubmission> {
    const body = parse(submitEvidenceSchema, input);
    const result = await this.api.call<Omit<EvidenceSubmission, "accepted">>(
      "POST",
      `/operations/${segment(operationId)}/evidence`,
      body,
      { accept: [422] },
    );
    return {
      accepted: result.evidence.verificationStatus !== "INVALID",
      duplicate: result.duplicate,
      signatureValid: result.signatureValid,
      evidence: result.evidence,
    };
  }
}
