export type ProviderId = "skyroute" | "coaststay" | "movego";

export type OperationStatus =
  | "PROPOSED"
  | "AUTHORIZED"
  | "EXECUTING"
  | "SUCCEEDED"
  | "FAILED"
  | "UNKNOWN"
  | "RECONCILING"
  | "MANUAL_REVIEW";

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

export type ProviderRecord = {
  id: string;
  name: string;
  origin: string;
  manifestUrl: string;
  networkUrl: string;
  capabilities: unknown;
  status: string;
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

export type Commitment = {
  id: string;
  workflowId: string;
  providerId: string;
  operationType: string;
  terms: Record<string, unknown>;
  termsHash: string;
  currency: string | null;
  amountMinor: number | null;
  status: string;
  createdAt: string;
  acceptedAt: string | null;
  version: number;
};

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
  verificationReasons: Array<{ code: string; message: string }>;
  rejectionReason: string | null;
  observedAt: string | null;
  receivedAt: string;
  submittedBy: string;
  correlationId: string;
};

export type Proposal = {
  id: string;
  workflowId: string;
  operationId: string;
  type: "RECONCILE" | "REPLACE" | "CANCEL" | "WAIT" | "MANUAL_REVIEW";
  reason: string;
  evidenceIds: string[];
  action: {
    providerId: string;
    providerOrigin: string;
    operationType: string;
    request: Record<string, unknown>;
    terms?: Record<string, unknown>;
    termsHash?: string;
  };
  estimatedCostMinor: number | null;
  estimatedRefundMinor: number | null;
  riskLevel: "LOW" | "MEDIUM" | "HIGH";
  requiresApproval: boolean;
  operationVersion: number;
  proposalHash: string;
  status: "PROPOSED" | "APPROVED" | "REJECTED" | "EXECUTED" | "STALE";
  version: number;
  resultOperationId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type OperationView = {
  operation: Operation;
  commitment: Commitment;
  cancelled: boolean;
  needsReview: boolean;
  reviewReasons: string[];
  evidence: Evidence[];
  proposals: Proposal[];
};

export type Summary = {
  workflow: Workflow;
  health: string;
  unresolvedOperationIds: string[];
  operations: OperationView[];
};

export type WorkflowEvent = {
  id: string;
  workflowId: string;
  operationId: string | null;
  sequence: number;
  eventType: string;
  actor: string;
  correlationId: string;
  payload: Record<string, unknown> | null;
  previousHash: string;
  eventHash: string;
  createdAt: string;
};

export type Decision = { decision: string; reasons: string[]; evidenceIds: string[] };
export type RecoveryResult = { operation: Operation; decision: Decision; evidence: Evidence[] };

export type Service = {
  id: string;
  name: string;
  amountMinor: number;
  currency: string;
  seats?: number;
  guests?: number;
  nights?: number;
  available?: boolean;
};

export type Quote = {
  ok: boolean;
  reason?: string;
  serviceId: string;
  serviceName: string;
  amountMinor: number;
  currency: string;
};

export type TripDetails = {
  travellers: number;
  preference: "recommended" | "cheapest";
  included: ProviderId[];
  notes: string;
};

export type BookingRequest = Record<string, string | number>;
