import type { PublicKeyJwk, ReceiptEnvelope, StatusEnvelope, VerificationReason } from "./vendor/index.js";
import type { RecoveryDecision } from "./policy.js";
import type { OperationStatus } from "./state-machine.js";

export type TermValue = string | number | boolean;
export type OperationRequest = Record<string, TermValue>;
export type Terms = Record<string, TermValue>;

/** `create_booking` commits a new side effect. `cancel_booking` compensates an earlier one. */
export type OperationType = "create_booking" | "cancel_booking";

export type Workflow = {
  id: string;
  userId: string;
  workflowType: string;
  status: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency: string;
  budgetMinor: number;
  confirmedTotalMinor: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type CreatedWorkflow = Workflow & { accessToken?: string };

export type ProviderRecord = {
  id: string;
  name: string;
  origin: string;
  manifestUrl: string;
  networkUrl: string;
  capabilities: unknown;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type ProviderKeyRecord = {
  providerId: string;
  keyId: string;
  algorithm: "Ed25519";
  publicKeyJwk: PublicKeyJwk;
  fingerprint: string;
  status: "ACTIVE" | "RETIRED" | "REVOKED";
  createdAt: string;
  retiredAt: string | null;
  revokedAt: string | null;
  registeredAt: string;
  updatedAt: string;
};

export type Commitment = {
  id: string;
  workflowId: string;
  providerId: string;
  operationType: string;
  terms: Record<string, unknown>;
  termsHash: string;
  currency: string | null;
  amountMinor: number | null;
  status: "PROPOSED" | "ACCEPTED" | "RECORDED";
  createdAt: string;
  acceptedAt: string | null;
  version: number;
};

export type Operation = {
  id: string;
  workflowId: string;
  commitmentId: string;
  providerId: string;
  operationType: string;
  idempotencyKey: string;
  providerOperationId: string | null;
  requestHash: string;
  status: OperationStatus;
  retryCount: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

/** A record and the version the caller last saw. */
export type Versioned = { id: string; version: number };

export type Evidence = {
  id: string;
  workflowId: string;
  operationId: string;
  commitmentId: string;
  providerId: string;
  evidenceType: "PROVIDER_RECEIPT" | "PROVIDER_STATUS_ATTESTATION" | "PROVIDER_STATUS_OBSERVATION";
  providerReference: string | null;
  receiptPayload: unknown;
  payloadHash: string;
  signature: string | null;
  keyId: string | null;
  verificationStatus: "VERIFIED" | "INVALID" | "UNVERIFIED";
  verificationReasons: VerificationReason[];
  rejectionReason: string | null;
  observedAt: string | null;
  receivedAt: string;
  submittedBy: string;
  correlationId: string;
};

export type EvidenceSubmission = {
  accepted: boolean;
  duplicate: boolean;
  signatureValid: boolean;
  evidence: Evidence;
};

export type Outcome =
  | { outcome: "RESPONSE"; receipt: ReceiptEnvelope | unknown; reason?: string }
  | { outcome: "REJECTED"; statusAttestation: StatusEnvelope | unknown; reason?: string }
  | { outcome: "TIMEOUT" | "TRANSPORT_ERROR" | "REFUSED"; reason?: string };

export type RecoveryResult = {
  operation: Operation;
  decision: RecoveryDecision;
  evidence: Evidence[];
};

export type ProposalType = "RECONCILE" | "REPLACE" | "CANCEL" | "WAIT" | "MANUAL_REVIEW";
export type ProposalStatus = "PROPOSED" | "APPROVED" | "REJECTED" | "EXECUTED" | "STALE";

export type ProposalAction = {
  providerId: string;
  providerOrigin: string;
  operationType: string;
  request: Record<string, unknown>;
  terms?: Record<string, unknown>;
  termsHash?: string;
};

export type RecoveryProposal = {
  id: string;
  workflowId: string;
  operationId: string;
  type: ProposalType;
  reason: string;
  evidenceIds: string[];
  action: ProposalAction;
  estimatedCostMinor: number | null;
  estimatedRefundMinor: number | null;
  riskLevel: "LOW" | "MEDIUM" | "HIGH";
  requiresApproval: boolean;
  operationVersion: number;
  proposalHash: string;
  status: ProposalStatus;
  version: number;
  resultOperationId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ExecutedProposal = {
  proposal: RecoveryProposal;
  operation: Operation;
  commitment: Commitment;
};

export type WorkflowHealth = "IN_PROGRESS" | "PARTIALLY_COMPLETED" | "RECONCILING" | "RECOVERY_REQUIRED" | "MANUAL_REVIEW" | "COMPLETED";

export type RecoverySummary = {
  workflow: Workflow;
  health: WorkflowHealth;
  unresolvedOperationIds: string[];
  operations: Array<{
    operation: Operation;
    commitment: Commitment;
    cancelled: boolean;
    needsReview: boolean;
    reviewReasons: string[];
    evidence: Evidence[];
    proposals: RecoveryProposal[];
  }>;
};

export type WorkflowEvent = {
  id: string;
  workflowId: string;
  operationId: string | null;
  sequence: number;
  eventType: string;
  actor: string;
  correlationId: string;
  causationId: string | null;
  payload: unknown;
  previousHash: string;
  eventHash: string;
  createdAt: string;
};
