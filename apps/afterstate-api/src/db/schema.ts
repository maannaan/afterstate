import { integer, primaryKey, sqliteTable, text, uniqueIndex, index } from "drizzle-orm/sqlite-core";

export const workflows = sqliteTable(
  "workflows",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    workflowType: text("workflow_type").notNull(),
    status: text("status").notNull(),
    destination: text("destination").notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    currency: text("currency").notNull(),
    budgetMinor: integer("budget_minor").notNull(),
    confirmedTotalMinor: integer("confirmed_total_minor").notNull(),
    version: integer("version").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("workflows_user_id_idx").on(table.userId), index("workflows_status_idx").on(table.status)],
);

export const providers = sqliteTable(
  "providers",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    origin: text("origin").notNull(),
    manifestUrl: text("manifest_url").notNull(),
    networkUrl: text("network_url").notNull(),
    capabilities: text("capabilities").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [uniqueIndex("providers_origin_uidx").on(table.origin)],
);

export const commitments = sqliteTable(
  "commitments",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id),
    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id),
    operationType: text("operation_type").notNull(),
    terms: text("terms").notNull(),
    termsHash: text("terms_hash").notNull(),
    currency: text("currency"),
    amountMinor: integer("amount_minor"),
    status: text("status").notNull(),
    acceptedAt: text("accepted_at"),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("commitments_workflow_id_idx").on(table.workflowId),
    index("commitments_provider_id_idx").on(table.providerId),
  ],
);

export const operations = sqliteTable(
  "operations",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id),
    commitmentId: text("commitment_id")
      .notNull()
      .references(() => commitments.id),
    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id),
    operationType: text("operation_type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    providerOperationId: text("provider_operation_id"),
    requestHash: text("request_hash").notNull(),
    status: text("status").notNull(),
    retryCount: integer("retry_count").notNull(),
    version: integer("version").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("operations_provider_idempotency_uidx").on(table.providerId, table.idempotencyKey),
    index("operations_workflow_id_idx").on(table.workflowId),
    index("operations_status_idx").on(table.status),
  ],
);

export const workflowEvents = sqliteTable(
  "workflow_events",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id),
    operationId: text("operation_id").references(() => operations.id),
    sequence: integer("sequence").notNull(),
    eventType: text("event_type").notNull(),
    actor: text("actor").notNull(),
    correlationId: text("correlation_id").notNull(),
    causationId: text("causation_id"),
    payload: text("payload").notNull(),
    previousHash: text("previous_hash").notNull(),
    eventHash: text("event_hash").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("workflow_events_workflow_sequence_uidx").on(table.workflowId, table.sequence),
    index("workflow_events_operation_id_idx").on(table.operationId),
  ],
);

export const providerKeys = sqliteTable(
  "provider_keys",
  {
    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id),
    keyId: text("key_id").notNull(),
    algorithm: text("algorithm").notNull(),
    publicKeyJwk: text("public_key_jwk").notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    retiredAt: text("retired_at"),
    revokedAt: text("revoked_at"),
    registeredAt: text("registered_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.providerId, table.keyId] }),
    uniqueIndex("provider_keys_key_id_uidx").on(table.keyId),
    uniqueIndex("provider_keys_fingerprint_uidx").on(table.fingerprint),
  ],
);

export const evidence = sqliteTable(
  "evidence",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id),
    operationId: text("operation_id")
      .notNull()
      .references(() => operations.id),
    commitmentId: text("commitment_id")
      .notNull()
      .references(() => commitments.id),
    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id),
    evidenceType: text("evidence_type").notNull(),
    providerReference: text("provider_reference"),
    receiptPayload: text("receipt_payload").notNull(),
    payloadHash: text("payload_hash").notNull(),
    signature: text("signature"),
    keyId: text("key_id"),
    verificationStatus: text("verification_status").notNull(),
    verificationReasons: text("verification_reasons").notNull(),
    rejectionReason: text("rejection_reason"),
    observedAt: text("observed_at"),
    receivedAt: text("received_at").notNull(),
    submittedBy: text("submitted_by").notNull(),
    correlationId: text("correlation_id").notNull(),
  },
  (table) => [
    index("evidence_workflow_id_idx").on(table.workflowId),
    index("evidence_operation_id_idx").on(table.operationId),
    index("evidence_payload_hash_idx").on(table.operationId, table.payloadHash),
  ],
);

export const recoveryProposals = sqliteTable(
  "recovery_proposals",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id").notNull().references(() => workflows.id),
    operationId: text("operation_id").notNull().references(() => operations.id),
    proposalType: text("proposal_type").notNull(),
    reason: text("reason").notNull(),
    evidenceIds: text("evidence_ids").notNull(),
    action: text("action").notNull(),
    estimatedCostMinor: integer("estimated_cost_minor"),
    estimatedRefundMinor: integer("estimated_refund_minor"),
    riskLevel: text("risk_level").notNull(),
    requiresApproval: integer("requires_approval").notNull(),
    operationVersion: integer("operation_version").notNull(),
    proposalHash: text("proposal_hash").notNull(),
    status: text("status").notNull(),
    version: integer("version").notNull(),
    resultOperationId: text("result_operation_id").references(() => operations.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("recovery_proposals_operation_idx").on(table.operationId),
    uniqueIndex("recovery_proposals_hash_uidx").on(table.operationId, table.proposalHash),
  ],
);

export const approvals = sqliteTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id").notNull().references(() => workflows.id),
    operationId: text("operation_id").notNull().references(() => operations.id),
    proposalId: text("proposal_id").notNull().references(() => recoveryProposals.id),
    userId: text("user_id").notNull(),
    decision: text("decision").notNull(),
    reviewedPayloadHash: text("reviewed_payload_hash").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [uniqueIndex("approvals_proposal_uidx").on(table.proposalId)],
);

export const reconciliationAttempts = sqliteTable(
  "reconciliation_attempts",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().references(() => operations.id),
    nonce: text("nonce").notNull().unique(),
    decision: text("decision"),
    reasons: text("reasons").notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (table) => [index("reconciliation_attempts_operation_idx").on(table.operationId, table.startedAt)],
);

export const workflowAccess = sqliteTable("workflow_access", {
  workflowId: text("workflow_id")
    .primaryKey()
    .references(() => workflows.id),
  tokenHash: text("token_hash").notNull(),
  createdAt: text("created_at").notNull(),
});
