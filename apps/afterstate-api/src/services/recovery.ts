import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { bookingTerms, canonicalize, hashCanonical, requestFromTerms, termsHash } from "@afterstate/evidence";
import { RecoveryEngine } from "@afterstate/sdk";
import { decideRecovery, type RecoveryDecision } from "../domain/recovery-policy.js";
import { AppError, conflict, notFound } from "../errors.js";
import { newId, nowIso } from "../hash.js";
import type { CommitmentRecord } from "./commitments.js";
import { isSignedEvidence, toPolicyEvidence, type EvidenceRecord } from "./evidence.js";
import type { ProviderClient } from "./provider-client.js";
import type { AfterstateStore, OperationRecord } from "./store.js";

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

export type OutcomeInput = {
  expectedVersion: number;
  outcome: "RESPONSE" | "REJECTED" | "TIMEOUT" | "TRANSPORT_ERROR" | "REFUSED";
  receipt?: unknown;
  statusAttestation?: unknown;
  reason?: string;
};

export type RecoveryResult = {
  operation: OperationRecord;
  decision: RecoveryDecision;
  evidence: EvidenceRecord[];
};

type ProposalDraft = Pick<
  RecoveryProposal,
  "type" | "reason" | "action" | "estimatedCostMinor" | "estimatedRefundMinor" | "riskLevel" | "requiresApproval"
>;

const engine = new RecoveryEngine();
const RECONCILE_LIMIT = 10;
const RECONCILE_WINDOW_MS = 60_000;

export class RecoveryService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly store: AfterstateStore,
    private readonly providers: ProviderClient,
  ) {}

  /** Records what came back from a provider write that was already EXECUTING. */
  recordOutcome(operationId: string, input: OutcomeInput): RecoveryResult {
    return this.sqlite.transaction(() => {
      const operation = this.store.requireOperation(operationId);
      this.assertVersion(operation, input.expectedVersion);
      this.requireBound(operation);
      if (operation.status !== "EXECUTING") {
        throw conflict("INVALID_TRANSITION", `Only an EXECUTING operation can record an outcome; this one is ${operation.status}.`);
      }
      const correlationId = newId("out");
      this.store.events.append({
        workflowId: operation.workflowId,
        operationId: operation.id,
        eventType: "OPERATION_OUTCOME_RECORDED",
        actor: "afterstate-client",
        correlationId,
        payload: { outcome: input.outcome, reason: input.reason ?? null },
      });
      const history = this.policyEvidence(operation.id);
      const current: EvidenceRecord[] = [];
      if (input.outcome === "RESPONSE") {
        current.push(
          this.store.evidence.submit(operation.id, {
            evidenceType: "PROVIDER_RECEIPT",
            receipt: input.receipt ?? null,
            submittedBy: "afterstate-client",
            correlationId,
          }).evidence,
        );
      } else if (input.outcome === "REJECTED") {
        const record = this.store.evidence.recordStatus(operation.id, input.statusAttestation ?? null, undefined, correlationId);
        current.push(record);
      }
      const decision = engine.decideOutcome({
        operationType: operation.operationType,
        outcome: input.outcome,
        history,
        current: current.map(toPolicyEvidence),
      });
      let next = operation;
      if (decision.decision === "CONFIRM") {
        next = this.move(next, "SUCCEEDED");
      } else if (decision.decision === "FAIL") {
        next = this.move(next, "FAILED");
      } else {
        next = this.move(next, "UNKNOWN");
        if (decision.decision === "MANUAL_REVIEW") next = this.move(next, "MANUAL_REVIEW");
      }
      this.appendDecision(next, "OPERATION_OUTCOME_DECIDED", decision, correlationId);
      return { operation: next, decision, evidence: current };
    }).immediate();
  }

  /** Looks up the original operation at its provider. Never writes to the provider. */
  async reconcile(operationId: string, expectedVersion: number): Promise<RecoveryResult> {
    const attemptId = newId("rec");
    const nonce = `n_${randomUUID()}`;
    const started = this.sqlite.transaction(() => {
      const operation = this.store.requireOperation(operationId);
      this.assertVersion(operation, expectedVersion);
      const commitment = this.requireBound(operation);
      if (!["UNKNOWN", "RECONCILING", "SUCCEEDED"].includes(operation.status)) {
        throw conflict("NOT_RECONCILABLE", `A ${operation.status} operation cannot be reconciled.`);
      }
      const since = new Date(Date.now() - RECONCILE_WINDOW_MS).toISOString();
      const recent = this.sqlite
        .prepare("SELECT COUNT(*) AS count FROM reconciliation_attempts WHERE operation_id = ? AND started_at >= ?")
        .get(operation.id, since) as { count: number };
      if (recent.count >= RECONCILE_LIMIT) {
        throw new AppError(429, "RECONCILE_RATE_LIMITED", "Too many reconciliation attempts for this operation. Wait a minute.");
      }
      const open = this.sqlite
        .prepare("SELECT id, started_at FROM reconciliation_attempts WHERE operation_id = ? AND finished_at IS NULL")
        .get(operation.id) as { id: string; started_at: string } | undefined;
      if (open) {
        if (Date.now() - Date.parse(open.started_at) < RECONCILE_WINDOW_MS) {
          throw conflict("RECONCILIATION_IN_PROGRESS", "A reconciliation attempt is already running.");
        }
        this.finishAttempt(open.id, "ABANDONED", ["ATTEMPT_TIMED_OUT"]);
      }
      this.sqlite
        .prepare("INSERT INTO reconciliation_attempts (id, operation_id, nonce, reasons, started_at) VALUES (?, ?, ?, '[]', ?)")
        .run(attemptId, operation.id, nonce, nowIso());
      const active = operation.status === "UNKNOWN" ? this.move(operation, "RECONCILING") : operation;
      this.store.events.append({
        workflowId: operation.workflowId,
        operationId: operation.id,
        eventType: "RECONCILIATION_STARTED",
        actor: "afterstate-recovery",
        correlationId: attemptId,
        payload: {
          idempotencyKey: operation.idempotencyKey,
          providerOperationId: operation.providerOperationId,
          providerId: operation.providerId,
        },
      });
      return { operation: active, commitment };
    }).immediate();

    let response: { statusAttestation: unknown; receipt: unknown } | null = null;
    try {
      response = await this.providers.status(started.operation.providerId, {
        workflowId: started.operation.workflowId,
        commitmentId: started.operation.commitmentId,
        operationId: started.operation.id,
        idempotencyKey: started.operation.idempotencyKey,
        requestHash: started.operation.requestHash,
        termsHash: started.commitment.termsHash,
        amountMinor: started.commitment.amountMinor ?? 0,
        currency: started.commitment.currency ?? "",
        nonce,
      });
    } catch {
      response = null;
    }

    try {
      return this.settle(operationId, attemptId, nonce, started.operation.version, response);
    } catch (error) {
      this.finishAttempt(attemptId, "ERROR", ["SETTLEMENT_FAILED"]);
      throw error;
    }
  }

  private settle(
    operationId: string,
    attemptId: string,
    nonce: string,
    startedVersion: number,
    response: { statusAttestation: unknown; receipt: unknown } | null,
  ): RecoveryResult {
    return this.sqlite.transaction(() => {
      const operation = this.store.requireOperation(operationId);
      const history = this.policyEvidence(operation.id);
      const current: EvidenceRecord[] = [];
      if (response) {
        current.push(this.store.evidence.recordStatus(operation.id, response.statusAttestation, nonce, attemptId));
        if (response.receipt) {
          current.push(
            this.store.evidence.submit(operation.id, {
              evidenceType: "PROVIDER_RECEIPT",
              receipt: response.receipt,
              submittedBy: "afterstate-recovery",
              correlationId: attemptId,
            }).evidence,
          );
        }
      }
      if (operation.version !== startedVersion) {
        const decision: RecoveryDecision = {
          decision: "KEEP_UNKNOWN",
          reasons: ["STATE_CHANGED_DURING_RECONCILIATION"],
          evidenceIds: current.map((item) => item.id),
        };
        this.finishAttempt(attemptId, "SUPERSEDED", decision.reasons);
        this.appendDecision(operation, "RECONCILIATION_COMPLETED", decision, attemptId);
        return { operation, decision, evidence: current };
      }
      const currentIds = new Set(current.map((item) => item.id));
      const cancelled = operation.status === "SUCCEEDED" && this.hasCancellation(operation);
      let decision: RecoveryDecision = cancelled
        ? { decision: "CONFIRM", reasons: ["CANCELLED_BY_APPROVED_COMPENSATION"], evidenceIds: current.map((item) => item.id) }
        : decideRecovery({
            operationType: operation.operationType,
            history: history.filter((item) => !currentIds.has(item.id)),
            current: current.map(toPolicyEvidence),
            providerAvailable: response !== null,
          });
      if (operation.status === "SUCCEEDED" && decision.decision === "KEEP_UNKNOWN") {
        decision = { ...decision, decision: "CONFIRM", reasons: ["PREVIOUSLY_CONFIRMED", ...decision.reasons] };
      }
      let next = operation;
      if (operation.status === "RECONCILING") {
        const target = ({ CONFIRM: "SUCCEEDED", FAIL: "FAILED", KEEP_UNKNOWN: "UNKNOWN", MANUAL_REVIEW: "MANUAL_REVIEW" } as const)[
          decision.decision
        ];
        next = this.move(operation, target);
      }
      if (decision.decision === "MANUAL_REVIEW") {
        this.store.events.append({
          workflowId: operation.workflowId,
          operationId: operation.id,
          eventType: "EVIDENCE_CONFLICT_DETECTED",
          actor: "afterstate-recovery",
          correlationId: attemptId,
          payload: { reasons: decision.reasons, evidenceIds: decision.evidenceIds },
        });
      }
      this.finishAttempt(attemptId, decision.decision, decision.reasons);
      this.appendDecision(next, "RECONCILIATION_COMPLETED", decision, attemptId);
      return { operation: next, decision, evidence: current };
    }).immediate();
  }

  /** Marks writes left EXECUTING past a deadline, for example after a browser closed. */
  expireStale(workflowId: string, olderThanMs: number): OperationRecord[] {
    return this.sqlite.transaction(() => {
      const cutoff = Date.now() - olderThanMs;
      return this.store
        .listWorkflowOperations(workflowId)
        .filter((item) => item.status === "EXECUTING" && Date.parse(item.updatedAt) <= cutoff)
        .map((item) => {
          this.store.events.append({
            workflowId,
            operationId: item.id,
            eventType: "OPERATION_OUTCOME_RECORDED",
            actor: "afterstate-recovery",
            correlationId: item.id,
            payload: { outcome: "TIMEOUT", reason: "No outcome was recorded before the deadline." },
          });
          return this.move(item, "UNKNOWN");
        });
    }).immediate();
  }

  /** Sweeps every workflow for writes whose client disappeared. */
  expireAllStale(olderThanMs: number): OperationRecord[] {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    const rows = this.sqlite
      .prepare("SELECT DISTINCT workflow_id FROM operations WHERE status = 'EXECUTING' AND updated_at <= ?")
      .all(cutoff) as Array<{ workflow_id: string }>;
    return rows.flatMap((row) => this.expireStale(row.workflow_id, olderThanMs));
  }

  async generateProposals(operationId: string): Promise<RecoveryProposal[]> {
    const operation = this.store.requireOperation(operationId);
    const commitment = this.requireBound(operation);
    const provider = this.store.requireProvider(operation.providerId);
    const workflow = this.store.requireWorkflow(operation.workflowId);
    const evidence = this.store.evidence.listByOperation(operation.id);
    const request = requestFromTerms(commitment.terms);
    const base = { providerId: provider.id, providerOrigin: provider.origin, operationType: operation.operationType, request };
    const drafts: ProposalDraft[] = [];
    const draft = (type: ProposalType, reason: string, extra: Partial<ProposalDraft> = {}) =>
      drafts.push({
        type,
        reason,
        action: base,
        estimatedCostMinor: null,
        estimatedRefundMinor: null,
        riskLevel: "LOW",
        requiresApproval: false,
        ...extra,
      });

    const policy = decideRecovery({
      operationType: operation.operationType,
      history: evidence.filter(isSignedEvidence).map(toPolicyEvidence),
      current: [],
      providerAvailable: false,
    });

    if (operation.status === "SUCCEEDED" && this.hasCancellation(operation)) {
      return [];
    }
    if (operation.status === "MANUAL_REVIEW" || policy.decision === "MANUAL_REVIEW") {
      draft("MANUAL_REVIEW", `Evidence needs a person to review it (${policy.reasons.join(", ")}).`, { riskLevel: "HIGH" });
    } else if (operation.status === "UNKNOWN" || operation.status === "RECONCILING") {
      draft("RECONCILE", "The provider may have committed this write. Look it up by its original idempotency key.");
      draft("WAIT", "Leave the operation unknown until the provider can answer. Nothing is retried.");
    } else if (operation.status === "FAILED" && operation.operationType === "create_booking") {
      const replaced = this.store
        .listWorkflowOperations(operation.workflowId)
        .some(
          (item) =>
            item.id !== operation.id &&
            item.providerId === operation.providerId &&
            item.operationType === "create_booking" &&
            item.status !== "FAILED",
        );
      if (replaced) return [];
      const alternatives = await this.providers.alternatives(provider.id, request).catch(() => []);
      const remaining = workflow.budgetMinor - this.committedTotal(workflow.id);
      for (const option of alternatives) {
        const terms = this.replacementTerms(provider.id, request, option);
        if (!terms || option.currency !== workflow.currency || option.amountMinor > remaining) continue;
        draft("REPLACE", `${provider.name} rejected the original booking. ${option.serviceName} is available instead.`, {
          action: { ...base, request: option.request, terms, termsHash: termsHash(terms) },
          estimatedCostMinor: option.amountMinor,
          riskLevel: "MEDIUM",
          requiresApproval: true,
        });
      }
      if (drafts.length === 0) draft("MANUAL_REVIEW", "The booking failed and no replacement fits the remaining budget.", { riskLevel: "MEDIUM" });
    } else if (
      operation.status === "SUCCEEDED" &&
      operation.operationType === "create_booking" &&
      operation.providerOperationId &&
      !this.store.isCancelled(operation) &&
      !this.pendingCancellation(operation)
    ) {
      const quote = await this.providers.cancellationQuote(provider.id, operation.providerOperationId).catch(() => null);
      if (quote && this.validCancellation(operation, commitment, quote)) {
        const attempts = this.listProposals(operation.id).filter((item) => item.type === "CANCEL" && item.status === "EXECUTED").length;
        draft("CANCEL", `Cancel booking ${operation.providerOperationId} under ${provider.name}'s quoted terms.${attempts ? ` Attempt ${attempts + 1}.` : ""}`, {
          action: { ...base, operationType: "cancel_booking", request: quote.request, terms: quote.terms, termsHash: quote.termsHash },
          estimatedCostMinor: Number(quote.request.feeMinor),
          estimatedRefundMinor: Number(quote.request.refundMinor),
          riskLevel: "HIGH",
          requiresApproval: true,
        });
      }
    }

    return this.sqlite.transaction(() => {
      const latest = this.store.requireOperation(operation.id);
      if (latest.version !== operation.version) {
        throw conflict("STALE_VERSION", "The operation changed while proposals were generated.");
      }
      const evidenceIds = evidence.map((item) => item.id);
      return drafts.map((item) => this.saveProposal(operation, item, evidenceIds));
    }).immediate();
  }

  listProposals(operationId: string): RecoveryProposal[] {
    this.store.requireOperation(operationId);
    return (
      this.sqlite
        .prepare("SELECT * FROM recovery_proposals WHERE operation_id = ? ORDER BY created_at ASC, rowid ASC")
        .all(operationId) as ProposalRow[]
    ).map(mapProposal);
  }

  requireProposal(id: string): RecoveryProposal {
    const row = this.sqlite.prepare("SELECT * FROM recovery_proposals WHERE id = ?").get(id) as ProposalRow | undefined;
    if (!row) throw notFound(`Recovery proposal ${id} was not found.`);
    return mapProposal(row);
  }

  decideProposal(
    id: string,
    decision: "APPROVED" | "REJECTED",
    input: { userId: string; proposalHash: string; expectedVersion: number },
  ): RecoveryProposal {
    return this.sqlite.transaction(() => {
      const proposal = this.requireProposal(id);
      if (proposal.version !== input.expectedVersion) throw conflict("STALE_VERSION", "The proposal version is stale.");
      if (proposal.status !== "PROPOSED") throw conflict("PROPOSAL_NOT_OPEN", `The proposal is ${proposal.status}.`);
      if (!proposal.requiresApproval) throw conflict("APPROVAL_NOT_REQUIRED", "This proposal does not take an approval.");
      if (input.proposalHash !== proposal.proposalHash) {
        throw conflict("PROPOSAL_HASH_MISMATCH", "The reviewed proposal does not match the stored proposal.");
      }
      const workflow = this.store.requireWorkflow(proposal.workflowId);
      if (input.userId !== workflow.userId) throw new AppError(403, "NOT_WORKFLOW_OWNER", "Only the workflow owner can decide this proposal.");
      const operation = this.store.requireOperation(proposal.operationId);
      if (operation.version !== proposal.operationVersion) {
        throw conflict("STALE_PROPOSAL", "The operation changed after this proposal was made.");
      }
      const approvalId = newId("apr");
      this.sqlite
        .prepare(
          "INSERT INTO approvals (id, workflow_id, operation_id, proposal_id, user_id, decision, reviewed_payload_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(approvalId, proposal.workflowId, proposal.operationId, proposal.id, input.userId, decision, input.proposalHash, nowIso());
      const updated = this.updateProposal(proposal, decision, null);
      this.store.events.append({
        workflowId: proposal.workflowId,
        operationId: proposal.operationId,
        eventType: `RECOVERY_PROPOSAL_${decision}`,
        actor: input.userId,
        correlationId: proposal.id,
        payload: { proposalId: proposal.id, approvalId, proposalHash: proposal.proposalHash, type: proposal.type },
      });
      return updated;
    }).immediate();
  }

  /**
   * Turns an approved proposal into a new authorized operation. The provider
   * write itself still happens in the provider's own confirmation window.
   */
  async executeProposal(id: string, input: { proposalHash: string; expectedVersion: number }) {
    const proposal = this.requireProposal(id);
    this.assertExecutable(proposal, input);
    if (proposal.type === "CANCEL") {
      const reference = String(proposal.action.request.providerOperationId);
      const quote = await this.providers.cancellationQuote(proposal.action.providerId, reference).catch(() => {
        throw new AppError(503, "PROVIDER_UNAVAILABLE", "The provider could not confirm the cancellation terms.");
      });
      const original = this.store.requireOperation(proposal.operationId);
      if (
        !quote ||
        quote.termsHash !== proposal.action.termsHash ||
        !this.validCancellation(original, this.store.commitments.require(original.commitmentId), quote)
      ) {
        this.markStale(proposal, "CANCELLATION_TERMS_CHANGED");
        throw conflict("STALE_APPROVAL", "The provider's cancellation terms changed. Review a new proposal.");
      }
    }
    if (proposal.type === "REPLACE") {
      const original = this.store.requireOperation(proposal.operationId);
      const request = requestFromTerms(this.store.commitments.require(original.commitmentId).terms);
      const options = await this.providers.alternatives(proposal.action.providerId, request).catch(() => {
        throw new AppError(503, "PROVIDER_UNAVAILABLE", "The provider could not confirm the replacement.");
      });
      const stillOffered = options.some((option) => {
        const terms = this.replacementTerms(proposal.action.providerId, request, option);
        return terms !== null && termsHash(terms) === proposal.action.termsHash;
      });
      if (!stillOffered) {
        this.markStale(proposal, "REPLACEMENT_TERMS_CHANGED");
        throw conflict("STALE_APPROVAL", "The replacement is no longer offered on these terms. Review a new proposal.");
      }
    }
    return this.sqlite.transaction(() => {
      const current = this.requireProposal(id);
      this.assertExecutable(current, input);
      const terms = current.action.terms as Record<string, string | number>;
      const workflow = this.store.requireWorkflow(current.workflowId);
      if (current.type === "REPLACE" && this.committedTotal(workflow.id) + Number(terms.amountMinor) > workflow.budgetMinor) {
        throw conflict("BUDGET_EXCEEDED", "The replacement no longer fits the remaining budget.");
      }
      const commitment = this.store.commitments.create({
        workflowId: current.workflowId,
        providerId: current.action.providerId,
        operationType: current.action.operationType,
        terms,
        currency: String(terms.currency),
        amountMinor: Number(terms.amountMinor),
      });
      const accepted = this.store.commitments.accept(commitment.id, {
        expectedVersion: commitment.version,
        termsHash: String(current.action.termsHash),
      }).commitment;
      const { operation } = this.store.createOperation({
        workflowId: current.workflowId,
        providerId: current.action.providerId,
        operationType: current.action.operationType,
        idempotencyKey: `as_rec_${current.id.slice(4)}`,
        commitmentId: accepted.id,
        request: current.action.request,
        approvedProposalId: current.id,
      });
      const authorized = this.move(operation, "AUTHORIZED");
      const executed = this.updateProposal(current, "EXECUTED", authorized.id);
      for (const other of this.listProposals(current.operationId)) {
        if (other.id !== current.id && (other.status === "PROPOSED" || other.status === "APPROVED")) {
          this.updateProposal(other, "STALE", null);
        }
      }
      this.store.events.append({
        workflowId: current.workflowId,
        operationId: current.operationId,
        eventType: "RECOVERY_PROPOSAL_EXECUTED",
        actor: "afterstate-recovery",
        correlationId: current.id,
        payload: { proposalId: current.id, type: current.type, resultOperationId: authorized.id, commitmentId: accepted.id },
      });
      return { proposal: executed, operation: authorized, commitment: accepted };
    }).immediate();
  }

  summary(workflowId: string) {
    const workflow = this.store.requireWorkflow(workflowId);
    const operations = this.store.listWorkflowOperations(workflowId).map((operation) => {
      const evidence = this.store.evidence.listByOperation(operation.id);
      const policy = decideRecovery({
        operationType: operation.operationType,
        history: evidence.filter(isSignedEvidence).map(toPolicyEvidence),
        current: [],
        providerAvailable: false,
      });
      const cancelled = this.store.isCancelled(operation);
      const needsReview =
        operation.status === "MANUAL_REVIEW" || (!this.hasCancellation(operation) && policy.decision === "MANUAL_REVIEW");
      return {
        operation,
        commitment: this.store.commitments.require(operation.commitmentId),
        cancelled,
        needsReview,
        reviewReasons: needsReview ? policy.reasons : [],
        evidence,
        proposals: this.listProposals(operation.id),
      };
    });
    const bookings = operations.filter((item) => item.operation.operationType === "create_booking");
    const statuses = operations.map((item) => item.operation.status);
    const unresolved = operations.filter((item) => !["SUCCEEDED", "FAILED"].includes(item.operation.status) || item.needsReview);
    const failedProviders = bookings.filter(
      (item) =>
        item.operation.status === "FAILED" &&
        !bookings.some((other) => other.operation.providerId === item.operation.providerId && other.operation.status === "SUCCEEDED"),
    );
    let health = "IN_PROGRESS";
    if (operations.some((item) => item.needsReview)) health = "MANUAL_REVIEW";
    else if (statuses.some((status) => status === "UNKNOWN" || status === "RECONCILING")) health = "RECONCILING";
    else if (failedProviders.length > 0 && unresolved.length === 0) health = "RECOVERY_REQUIRED";
    else if (bookings.length > 0 && unresolved.length === 0) health = "COMPLETED";
    else if (bookings.some((item) => item.operation.status === "SUCCEEDED")) health = "PARTIALLY_COMPLETED";
    return {
      workflow,
      health,
      unresolvedOperationIds: unresolved.map((item) => item.operation.id),
      operations,
    };
  }

  private assertExecutable(proposal: RecoveryProposal, input: { proposalHash: string; expectedVersion: number }) {
    if (proposal.version !== input.expectedVersion) throw conflict("STALE_VERSION", "The proposal version is stale.");
    if (proposal.status !== "APPROVED") throw conflict("APPROVAL_REQUIRED", `Only an approved proposal can run; this one is ${proposal.status}.`);
    if (input.proposalHash !== proposal.proposalHash) throw conflict("PROPOSAL_HASH_MISMATCH", "The proposal hash does not match.");
    const approval = this.sqlite
      .prepare("SELECT reviewed_payload_hash FROM approvals WHERE proposal_id = ? AND decision = 'APPROVED'")
      .get(proposal.id) as { reviewed_payload_hash: string } | undefined;
    if (approval?.reviewed_payload_hash !== proposal.proposalHash) throw conflict("APPROVAL_REQUIRED", "No matching approval exists.");
    const operation = this.store.requireOperation(proposal.operationId);
    if (operation.version !== proposal.operationVersion) throw conflict("STALE_PROPOSAL", "The operation changed after this proposal was made.");
    const policy = decideRecovery({
      operationType: operation.operationType,
      history: this.policyEvidence(operation.id),
      current: [],
      providerAvailable: false,
    });
    if (policy.decision === "MANUAL_REVIEW") throw conflict("STALE_PROPOSAL", "New evidence conflicts with this proposal.");
  }

  private markStale(proposal: RecoveryProposal, reason: string) {
    this.sqlite.transaction(() => {
      const current = this.requireProposal(proposal.id);
      if (current.version !== proposal.version) return;
      this.updateProposal(current, "STALE", null);
      this.store.events.append({
        workflowId: current.workflowId,
        operationId: current.operationId,
        eventType: "RECOVERY_PROPOSAL_STALE",
        actor: "afterstate-recovery",
        correlationId: current.id,
        payload: { proposalId: current.id, reason },
      });
    }).immediate();
  }

  private replacementTerms(
    providerId: string,
    original: Record<string, unknown>,
    option: { request: Record<string, string | number>; amountMinor: number; currency: string },
  ): Record<string, unknown> | null {
    try {
      if (!Number.isSafeInteger(option.amountMinor) || option.amountMinor <= 0) return null;
      const expected = { ...original, serviceId: option.request.serviceId };
      if (option.request.serviceId === original.serviceId || canonicalize(expected) !== canonicalize(option.request)) return null;
      return bookingTerms({
        providerId,
        operationType: "create_booking",
        request: option.request,
        amountMinor: option.amountMinor,
        currency: option.currency,
      });
    } catch {
      return null;
    }
  }

  private validCancellation(
    operation: OperationRecord,
    commitment: CommitmentRecord,
    quote: { request: Record<string, string | number>; terms: Record<string, string | number>; termsHash: string },
  ): boolean {
    try {
      const fee = Number(quote.request.feeMinor);
      const refund = Number(quote.request.refundMinor);
      const terms = bookingTerms({
        providerId: operation.providerId,
        operationType: "cancel_booking",
        request: quote.request,
        amountMinor: fee,
        currency: String(commitment.currency),
      });
      return (
        Number.isSafeInteger(fee) &&
        fee > 0 &&
        refund === Number(commitment.amountMinor) - fee &&
        quote.request.originalOperationId === operation.id &&
        quote.request.providerOperationId === operation.providerOperationId &&
        termsHash(terms) === quote.termsHash &&
        canonicalize(terms) === canonicalize(quote.terms)
      );
    } catch {
      return false;
    }
  }

  private committedTotal(workflowId: string): number {
    return this.store
      .listWorkflowOperations(workflowId)
      .filter((item) => item.operationType === "create_booking" && item.status !== "FAILED" && !this.store.isCancelled(item))
      .reduce((sum, item) => sum + (this.store.commitments.require(item.commitmentId).amountMinor ?? 0), 0);
  }

  private saveProposal(operation: OperationRecord, draft: ProposalDraft, evidenceIds: string[]): RecoveryProposal {
    const content = { operationId: operation.id, operationVersion: operation.version, evidenceIds, ...draft };
    const proposalHash = hashCanonical(content);
    const existing = this.sqlite
      .prepare("SELECT * FROM recovery_proposals WHERE operation_id = ? AND proposal_hash = ?")
      .get(operation.id, proposalHash) as ProposalRow | undefined;
    if (existing) return mapProposal(existing);
    const timestamp = nowIso();
    const proposal: RecoveryProposal = {
      ...content,
      id: newId("prp"),
      workflowId: operation.workflowId,
      proposalHash,
      status: "PROPOSED",
      version: 1,
      resultOperationId: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.sqlite
      .prepare(
        `INSERT INTO recovery_proposals (id, workflow_id, operation_id, proposal_type, reason, evidence_ids, action,
          estimated_cost_minor, estimated_refund_minor, risk_level, requires_approval, operation_version, proposal_hash,
          status, version, result_operation_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        proposal.id,
        proposal.workflowId,
        proposal.operationId,
        proposal.type,
        proposal.reason,
        JSON.stringify(proposal.evidenceIds),
        canonicalize(proposal.action),
        proposal.estimatedCostMinor,
        proposal.estimatedRefundMinor,
        proposal.riskLevel,
        proposal.requiresApproval ? 1 : 0,
        proposal.operationVersion,
        proposal.proposalHash,
        proposal.status,
        proposal.version,
        null,
        timestamp,
        timestamp,
      );
    this.store.events.append({
      workflowId: proposal.workflowId,
      operationId: proposal.operationId,
      eventType: "RECOVERY_PROPOSAL_CREATED",
      actor: "afterstate-recovery",
      correlationId: proposal.id,
      payload: proposal,
    });
    return proposal;
  }

  private updateProposal(proposal: RecoveryProposal, status: ProposalStatus, resultOperationId: string | null): RecoveryProposal {
    const updatedAt = nowIso();
    const result = this.sqlite
      .prepare("UPDATE recovery_proposals SET status = ?, version = ?, result_operation_id = ?, updated_at = ? WHERE id = ? AND version = ?")
      .run(status, proposal.version + 1, resultOperationId, updatedAt, proposal.id, proposal.version);
    if (result.changes !== 1) throw conflict("STALE_VERSION", "The proposal version is stale.");
    return { ...proposal, status, version: proposal.version + 1, resultOperationId, updatedAt };
  }

  private pendingCancellation(operation: OperationRecord): boolean {
    return this.store
      .listWorkflowOperations(operation.workflowId)
      .some(
        (item) =>
          item.operationType === "cancel_booking" &&
          item.status !== "FAILED" &&
          this.store.commitments.require(item.commitmentId).terms.originalOperationId === operation.id,
      );
  }

  private hasCancellation(operation: OperationRecord): boolean {
    return this.store
      .listWorkflowOperations(operation.workflowId)
      .some(
        (item) =>
          item.operationType === "cancel_booking" &&
          ["EXECUTING", "UNKNOWN", "RECONCILING", "SUCCEEDED"].includes(item.status) &&
          this.store.commitments.require(item.commitmentId).terms.originalOperationId === operation.id,
      );
  }

  private policyEvidence(operationId: string) {
    return this.store.evidence.policyEvidence(operationId);
  }

  private requireBound(operation: OperationRecord): CommitmentRecord {
    const commitment = this.store.commitments.require(operation.commitmentId);
    if (commitment.status !== "ACCEPTED") {
      throw conflict("COMMITMENT_NOT_ACCEPTED", "Recovery needs an operation bound to an accepted commitment.");
    }
    return commitment;
  }

  private assertVersion(operation: OperationRecord, expectedVersion: number) {
    if (operation.version !== expectedVersion) {
      throw conflict("STALE_VERSION", "The operation version is stale.", { expectedVersion, currentVersion: operation.version });
    }
  }

  private move(operation: OperationRecord, to: OperationRecord["status"]): OperationRecord {
    return this.store.transitionOperation({ operationId: operation.id, to, expectedVersion: operation.version });
  }

  private finishAttempt(id: string, decision: string, reasons: string[]) {
    this.sqlite
      .prepare("UPDATE reconciliation_attempts SET decision = ?, reasons = ?, finished_at = ? WHERE id = ?")
      .run(decision, JSON.stringify(reasons), nowIso(), id);
  }

  private appendDecision(operation: OperationRecord, eventType: string, decision: RecoveryDecision, correlationId: string) {
    this.store.events.append({
      workflowId: operation.workflowId,
      operationId: operation.id,
      eventType,
      actor: "afterstate-recovery",
      correlationId,
      payload: { ...decision, status: operation.status, version: operation.version },
    });
  }
}

type ProposalRow = {
  id: string;
  workflow_id: string;
  operation_id: string;
  proposal_type: ProposalType;
  reason: string;
  evidence_ids: string;
  action: string;
  estimated_cost_minor: number | null;
  estimated_refund_minor: number | null;
  risk_level: RecoveryProposal["riskLevel"];
  requires_approval: number;
  operation_version: number;
  proposal_hash: string;
  status: ProposalStatus;
  version: number;
  result_operation_id: string | null;
  created_at: string;
  updated_at: string;
};

function mapProposal(row: ProposalRow): RecoveryProposal {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    operationId: row.operation_id,
    type: row.proposal_type,
    reason: row.reason,
    evidenceIds: JSON.parse(row.evidence_ids) as string[],
    action: JSON.parse(row.action) as ProposalAction,
    estimatedCostMinor: row.estimated_cost_minor,
    estimatedRefundMinor: row.estimated_refund_minor,
    riskLevel: row.risk_level,
    requiresApproval: row.requires_approval === 1,
    operationVersion: row.operation_version,
    proposalHash: row.proposal_hash,
    status: row.status,
    version: row.version,
    resultOperationId: row.result_operation_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
