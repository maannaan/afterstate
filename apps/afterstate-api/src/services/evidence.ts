import { isProviderSigned } from "@afterstate/sdk";
import type Database from "better-sqlite3";
import {
  OPERATION_STATUSES_BY_TYPE,
  hashCanonical,
  isStrictTimestamp,
  sha256Hex,
  verifyReceipt,
  verifyStatus,
  type ReceiptPayload,
  type StatusPayload,
  type VerificationReason,
} from "@afterstate/evidence";
import { decideRecovery, type PolicyEvidence } from "../domain/recovery-policy.js";
import { newId, nowIso } from "../hash.js";
import type { EventRepository } from "../repositories/events.js";
import type { CommitmentService } from "./commitments.js";
import type { ProviderKeyService } from "./provider-keys.js";

export type EvidenceType = "PROVIDER_RECEIPT" | "PROVIDER_STATUS_OBSERVATION" | "PROVIDER_STATUS_ATTESTATION";
export type VerificationStatus = "VERIFIED" | "INVALID" | "UNVERIFIED";

export type EvidenceRecord = {
  id: string;
  workflowId: string;
  operationId: string;
  commitmentId: string;
  providerId: string;
  evidenceType: EvidenceType;
  providerReference: string | null;
  receiptPayload: unknown;
  payloadHash: string;
  signature: string | null;
  keyId: string | null;
  verificationStatus: VerificationStatus;
  verificationReasons: VerificationReason[];
  rejectionReason: string | null;
  observedAt: string | null;
  receivedAt: string;
  submittedBy: string;
  correlationId: string;
};

export type SubmitEvidenceInput =
  | { evidenceType: "PROVIDER_RECEIPT"; receipt?: unknown; submittedBy?: string; correlationId?: string }
  | {
      evidenceType: "PROVIDER_STATUS_OBSERVATION";
      observation: Record<string, unknown>;
      providerReference?: string;
      observedAt?: string;
      submittedBy?: string;
      correlationId?: string;
    };

export type SubmitEvidenceResult = {
  evidence: EvidenceRecord;
  duplicate: boolean;
  signatureValid: boolean;
};

type OperationLike = {
  id: string;
  workflowId: string;
  commitmentId: string;
  providerId: string;
  operationType: string;
  idempotencyKey: string;
  providerOperationId: string | null;
  requestHash: string;
  status: string;
  createdAt: string;
};

type EvidenceRow = {
  id: string;
  workflow_id: string;
  operation_id: string;
  commitment_id: string;
  provider_id: string;
  evidence_type: EvidenceType;
  provider_reference: string | null;
  receipt_payload: string;
  payload_hash: string;
  signature: string | null;
  key_id: string | null;
  verification_status: VerificationStatus;
  verification_reasons: string;
  rejection_reason: string | null;
  observed_at: string | null;
  received_at: string;
  submitted_by: string;
  correlation_id: string;
};

/**
 * Append-only evidence store. Every submission is preserved with its
 * verification result, including rejected ones. Only a VERIFIED provider
 * receipt can later establish that an operation succeeded.
 */
export class EvidenceService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly events: EventRepository,
    private readonly commitments: CommitmentService,
    private readonly keys: ProviderKeyService,
    private readonly lookups: { requireOperation(id: string): OperationLike },
  ) {}

  submit(operationId: string, input: SubmitEvidenceInput): SubmitEvidenceResult {
    return this.sqlite.transaction(() => {
      const operation = this.lookups.requireOperation(operationId);
      if (input.evidenceType === "PROVIDER_STATUS_OBSERVATION") {
        return this.recordObservation(operation, input);
      }
      return this.recordReceipt(operation, input);
    }).immediate();
  }

  private recordReceipt(
    operation: OperationLike,
    input: Extract<SubmitEvidenceInput, { evidenceType: "PROVIDER_RECEIPT" }>,
  ): SubmitEvidenceResult {
    const raw = input.receipt;
    const envelope = isRecord(raw) ? raw : {};
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const payloadHash = safeHash(envelope.payload, raw);
    const signature = typeof envelope.signature === "string" ? envelope.signature.slice(0, 256) : null;
    const correlationId = input.correlationId ?? operation.id;
    const submittedBy = input.submittedBy ?? "anonymous";

    const duplicate = this.sqlite
      .prepare(
        `SELECT * FROM evidence
         WHERE operation_id = ? AND evidence_type = 'PROVIDER_RECEIPT' AND payload_hash = ? AND signature IS ?
         ORDER BY received_at DESC, rowid DESC LIMIT 1`,
      )
      .get(operation.id, payloadHash, signature) as EvidenceRow | undefined;
    const reevaluate =
      duplicate?.rejection_reason === "OPERATION_NOT_STARTED" &&
      operation.status !== "PROPOSED" &&
      operation.status !== "AUTHORIZED";
    if (duplicate && !reevaluate && JSON.stringify(JSON.parse(duplicate.receipt_payload)) === JSON.stringify(raw ?? null)) {
      const existing = mapEvidence(duplicate);
      this.events.append({
        workflowId: operation.workflowId,
        operationId: operation.id,
        eventType: "PROVIDER_RECEIPT_RECEIVED",
        actor: submittedBy,
        correlationId,
        payload: { duplicateOf: existing.id, payloadHash, verificationStatus: existing.verificationStatus },
      });
      return { evidence: existing, duplicate: true, signatureValid: existing.verificationStatus === "VERIFIED" };
    }

    const commitment = this.commitments.require(operation.commitmentId);
    const acceptedAt = commitment.acceptedAt ?? operation.createdAt;
    const notBefore = Date.parse(acceptedAt) > Date.parse(operation.createdAt) ? acceptedAt : operation.createdAt;
    const verification = verifyReceipt(raw, {
      resolveKey: (_providerId, keyId) => this.keys.resolve(keyId),
      expected: {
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
        notBefore,
      },
    });
    const reasons = [...verification.reasons];
    if (commitment.status !== "ACCEPTED") {
      reasons.push({ code: "COMMITMENT_NOT_ACCEPTED", message: "The operation's commitment was never accepted." });
    }
    if (operation.status === "PROPOSED" || operation.status === "AUTHORIZED") {
      reasons.push({ code: "OPERATION_NOT_STARTED", message: "A receipt cannot confirm an operation that has not started." });
    }
    if (operation.status === "FAILED") {
      reasons.push({ code: "OPERATION_ALREADY_FAILED", message: "The operation was already recorded as failed." });
    }
    if (reasons.length === 0) {
      const verified = this.verifiedReceipt(operation.id);
      if (verified) {
        reasons.push({
          code: "CONFLICTING_RECEIPT",
          message: `A different verified receipt (${verified.id}) already exists for this operation.`,
        });
      }
    }
    const status: VerificationStatus = reasons.length === 0 ? "VERIFIED" : "INVALID";

    const received = this.events.append({
      workflowId: operation.workflowId,
      operationId: operation.id,
      eventType: "PROVIDER_RECEIPT_RECEIVED",
      actor: submittedBy,
      correlationId,
      payload: {
        payloadHash,
        keyId: stringOrNull(payload.key_id),
        receiptId: stringOrNull(payload.receipt_id),
        providerReference: stringOrNull(payload.booking_reference),
      },
    });
    const record = this.insert({
      operation,
      evidenceType: "PROVIDER_RECEIPT",
      providerReference: stringOrNull(payload.booking_reference),
      receiptPayload: raw,
      payloadHash,
      signature,
      keyId: stringOrNull(payload.key_id),
      verificationStatus: status,
      verificationReasons: reasons,
      observedAt: isStrictTimestamp(payload.issued_at) ? String(payload.issued_at) : null,
      submittedBy,
      correlationId,
    });
    this.events.append({
      workflowId: operation.workflowId,
      operationId: operation.id,
      eventType: status === "VERIFIED" ? "RECEIPT_VERIFIED" : "RECEIPT_REJECTED",
      actor: "afterstate-api",
      correlationId,
      causationId: received.id,
      payload: {
        evidenceId: record.id,
        commitmentId: operation.commitmentId,
        payloadHash,
        keyId: record.keyId,
        providerReference: record.providerReference,
        signatureValid: verification.signatureValid,
        reasons: reasons.map((item) => item.code),
      },
    });
    return { evidence: record, duplicate: false, signatureValid: verification.signatureValid };
  }

  /**
   * Records a provider-signed status attestation. Only the recovery engine
   * calls this, with the nonce it issued for that lookup.
   */
  recordStatus(operationId: string, raw: unknown, nonce: string | undefined, correlationId: string): EvidenceRecord {
    return this.sqlite.transaction(() => {
      const operation = this.lookups.requireOperation(operationId);
      const commitment = this.commitments.require(operation.commitmentId);
      const envelope = isRecord(raw) ? raw : {};
      const payload = isRecord(envelope.payload) ? envelope.payload : {};
      const acceptedAt = commitment.acceptedAt ?? operation.createdAt;
      const verification = verifyStatus(raw, {
        resolveKey: (_providerId, keyId) => this.keys.resolve(keyId),
        expected: {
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
          nonce,
          notBefore: Date.parse(acceptedAt) > Date.parse(operation.createdAt) ? acceptedAt : operation.createdAt,
        },
      });
      const reasons = [...verification.reasons];
      if (commitment.status !== "ACCEPTED") {
        reasons.push({ code: "COMMITMENT_NOT_ACCEPTED", message: "The operation's commitment was never accepted." });
      }
      const record = this.insert({
        operation,
        evidenceType: "PROVIDER_STATUS_ATTESTATION",
        providerReference: stringOrNull(payload.provider_operation_id),
        receiptPayload: raw,
        payloadHash: safeHash(envelope.payload, raw),
        signature: typeof envelope.signature === "string" ? envelope.signature.slice(0, 256) : null,
        keyId: stringOrNull(payload.key_id),
        verificationStatus: reasons.length === 0 ? "VERIFIED" : "INVALID",
        verificationReasons: reasons,
        observedAt: isStrictTimestamp(payload.observed_at) ? String(payload.observed_at) : null,
        submittedBy: "afterstate-recovery",
        correlationId,
      });
      this.events.append({
        workflowId: operation.workflowId,
        operationId: operation.id,
        eventType: record.verificationStatus === "VERIFIED" ? "PROVIDER_STATUS_VERIFIED" : "PROVIDER_STATUS_REJECTED",
        actor: "afterstate-api",
        correlationId,
        payload: {
          evidenceId: record.id,
          commitmentId: operation.commitmentId,
          operationStatus: stringOrNull(payload.operation_status),
          reasons: reasons.map((item) => item.code),
        },
      });
      return record;
    }).immediate();
  }

  policyEvidence(operationId: string): PolicyEvidence[] {
    return this.listByOperation(operationId).filter(isSignedEvidence).map(toPolicyEvidence);
  }

  hasConflict(operation: { id: string; operationType: string }): boolean {
    return (
      decideRecovery({
        operationType: operation.operationType,
        history: this.policyEvidence(operation.id),
        current: [],
        providerAvailable: false,
      }).decision === "MANUAL_REVIEW"
    );
  }

  verifiedRejection(operationId: string): EvidenceRecord | null {
    return (
      this.listByOperation(operationId).find(
        (item) =>
          item.evidenceType === "PROVIDER_STATUS_ATTESTATION" &&
          item.verificationStatus === "VERIFIED" &&
          statusPayloadOf(item).operation_status === "REJECTED",
      ) ?? null
    );
  }

  private recordObservation(
    operation: OperationLike,
    input: Extract<SubmitEvidenceInput, { evidenceType: "PROVIDER_STATUS_OBSERVATION" }>,
  ): SubmitEvidenceResult {
    const correlationId = input.correlationId ?? operation.id;
    const submittedBy = input.submittedBy ?? "anonymous";
    const record = this.insert({
      operation,
      evidenceType: "PROVIDER_STATUS_OBSERVATION",
      providerReference: input.providerReference ?? null,
      receiptPayload: input.observation,
      payloadHash: safeHash(input.observation, input.observation),
      signature: null,
      keyId: null,
      verificationStatus: "UNVERIFIED",
      verificationReasons: [
        { code: "UNSIGNED_EVIDENCE", message: "Unsigned observations are kept for review and never confirm an operation." },
      ],
      observedAt: input.observedAt ?? null,
      submittedBy,
      correlationId,
    });
    this.events.append({
      workflowId: operation.workflowId,
      operationId: operation.id,
      eventType: "PROVIDER_OBSERVATION_RECORDED",
      actor: submittedBy,
      correlationId,
      payload: { evidenceId: record.id, payloadHash: record.payloadHash, verificationStatus: "UNVERIFIED" },
    });
    return { evidence: record, duplicate: false, signatureValid: false };
  }

  private insert(input: {
    operation: OperationLike;
    evidenceType: EvidenceType;
    providerReference: string | null;
    receiptPayload: unknown;
    payloadHash: string;
    signature: string | null;
    keyId: string | null;
    verificationStatus: VerificationStatus;
    verificationReasons: VerificationReason[];
    observedAt: string | null;
    submittedBy: string;
    correlationId: string;
  }): EvidenceRecord {
    const record: EvidenceRecord = {
      id: newId("evd"),
      workflowId: input.operation.workflowId,
      operationId: input.operation.id,
      commitmentId: input.operation.commitmentId,
      providerId: input.operation.providerId,
      evidenceType: input.evidenceType,
      providerReference: input.providerReference?.slice(0, 160) ?? null,
      receiptPayload: input.receiptPayload,
      payloadHash: input.payloadHash,
      signature: input.signature,
      keyId: input.keyId?.slice(0, 160) ?? null,
      verificationStatus: input.verificationStatus,
      verificationReasons: input.verificationReasons,
      rejectionReason:
        input.verificationStatus === "INVALID" ? input.verificationReasons.map((item) => item.code).join(",") : null,
      observedAt: input.observedAt,
      receivedAt: nowIso(),
      submittedBy: input.submittedBy,
      correlationId: input.correlationId,
    };
    this.sqlite
      .prepare(
        `INSERT INTO evidence (
          id, workflow_id, operation_id, commitment_id, provider_id, evidence_type, provider_reference,
          receipt_payload, payload_hash, signature, key_id, verification_status, verification_reasons,
          rejection_reason, observed_at, received_at, submitted_by, correlation_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.workflowId,
        record.operationId,
        record.commitmentId,
        record.providerId,
        record.evidenceType,
        record.providerReference,
        JSON.stringify(record.receiptPayload ?? null),
        record.payloadHash,
        record.signature,
        record.keyId,
        record.verificationStatus,
        JSON.stringify(record.verificationReasons),
        record.rejectionReason,
        record.observedAt,
        record.receivedAt,
        record.submittedBy,
        record.correlationId,
      );
    return record;
  }

  verifiedReceipt(operationId: string): EvidenceRecord | null {
    const row = this.sqlite
      .prepare(
        `SELECT * FROM evidence
         WHERE operation_id = ? AND evidence_type = 'PROVIDER_RECEIPT' AND verification_status = 'VERIFIED'
         LIMIT 1`,
      )
      .get(operationId) as EvidenceRow | undefined;
    return row ? mapEvidence(row) : null;
  }

  listByOperation(operationId: string): EvidenceRecord[] {
    this.lookups.requireOperation(operationId);
    return (
      this.sqlite
        .prepare("SELECT * FROM evidence WHERE operation_id = ? ORDER BY received_at ASC, rowid ASC")
        .all(operationId) as EvidenceRow[]
    ).map(mapEvidence);
  }

  listByWorkflow(workflowId: string): EvidenceRecord[] {
    return (
      this.sqlite
        .prepare("SELECT * FROM evidence WHERE workflow_id = ? ORDER BY received_at ASC, rowid ASC")
        .all(workflowId) as EvidenceRow[]
    ).map(mapEvidence);
  }
}

export function receiptPayloadOf(record: EvidenceRecord): ReceiptPayload {
  return (record.receiptPayload as { payload: ReceiptPayload }).payload;
}

export function statusPayloadOf(record: EvidenceRecord): StatusPayload {
  return (record.receiptPayload as { payload: StatusPayload }).payload;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, 160) : null;
}

function safeHash(value: unknown, fallback: unknown): string {
  try {
    return hashCanonical(value);
  } catch {
    return sha256Hex(JSON.stringify(fallback ?? null) ?? "null");
  }
}

function mapEvidence(row: EvidenceRow): EvidenceRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    operationId: row.operation_id,
    commitmentId: row.commitment_id,
    providerId: row.provider_id,
    evidenceType: row.evidence_type,
    providerReference: row.provider_reference,
    receiptPayload: JSON.parse(row.receipt_payload),
    payloadHash: row.payload_hash,
    signature: row.signature,
    keyId: row.key_id,
    verificationStatus: row.verification_status,
    verificationReasons: JSON.parse(row.verification_reasons) as VerificationReason[],
    rejectionReason: row.rejection_reason,
    observedAt: row.observed_at,
    receivedAt: row.received_at,
    submittedBy: row.submitted_by,
    correlationId: row.correlation_id,
  };
}

export function isSignedEvidence(record: EvidenceRecord): boolean {
  return record.evidenceType === "PROVIDER_RECEIPT" || record.evidenceType === "PROVIDER_STATUS_ATTESTATION";
}

export function toPolicyEvidence(record: EvidenceRecord): PolicyEvidence {
  const valid = record.verificationStatus === "VERIFIED";
  const codes = record.verificationReasons.map((item) => item.code);
  const kind = record.evidenceType === "PROVIDER_RECEIPT" ? "RECEIPT" : "STATUS";
  const providerSigned = isProviderSigned(valid, codes);
  return {
    id: record.id,
    kind,
    valid,
    providerSigned,
    observedAt: record.observedAt,
    ...(valid && kind === "RECEIPT" ? { receipt: receiptPayloadOf(record) } : {}),
    ...(valid && kind === "STATUS" ? { status: statusPayloadOf(record) } : {}),
  };
}

