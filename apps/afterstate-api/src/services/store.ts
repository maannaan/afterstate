import type Database from "better-sqlite3";
import { reconstructWorkflow, type ReconstructedWorkflow } from "../domain/reconstruct.js";
import {
  assertTransition,
  isOperationStatus,
  isWriteRetryBlocked,
  type OperationStatus,
} from "../domain/state-machine.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { hashPayload, newId, nowIso } from "../hash.js";
import { EventRepository, type WorkflowEventRecord } from "../repositories/events.js";
import { CommitmentService } from "./commitments.js";
import { EvidenceService, type EvidenceRecord } from "./evidence.js";
import { ProviderKeyService } from "./provider-keys.js";

export type WorkflowRecord = {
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
  createdAt: string;
  updatedAt: string;
};

export type OperationRecord = {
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

export type CreateWorkflowInput = {
  userId: string;
  workflowType: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency: string;
  budgetMinor: number;
};

export type CreateProviderInput = {
  id?: string;
  name: string;
  origin: string;
  manifestUrl: string;
  networkUrl: string;
  capabilities: unknown;
  status?: string;
};

export type CreateOperationInput = {
  workflowId: string;
  providerId: string;
  operationType: string;
  idempotencyKey: string;
  commitmentId?: string;
  request: unknown;
  /** Set only by the recovery engine after an approved proposal. */
  approvedProposalId?: string;
};

export type TransitionOperationInput = {
  operationId: string;
  to: OperationStatus;
  expectedVersion: number;
  providerOperationId?: string;
  amountMinor?: number;
};

const SEEDED_PROVIDERS: CreateProviderInput[] = [
  {
    id: "movego",
    name: "MoveGo Transport",
    origin: "http://127.0.0.1:8081",
    manifestUrl: "http://127.0.0.1:8081/agent-manifest.json",
    networkUrl: "http://127.0.0.1:8081/movego_transport",
    capabilities: ["get_provider_state", "quote_service", "create_booking", "get_operation_status", "book_transfer"],
    status: "ACTIVE",
  },
  {
    id: "skyroute",
    name: "SkyRoute Flights",
    origin: "http://127.0.0.1:8082",
    manifestUrl: "http://127.0.0.1:8082/agent-manifest.json",
    networkUrl: "http://127.0.0.1:8082/skyroute_flights",
    capabilities: [
      "get_provider_state",
      "quote_service",
      "create_booking",
      "get_operation_status",
      "get_cancellation_quote",
      "cancel_booking",
      "book_flight",
      "cancel_flight",
    ],
    status: "ACTIVE",
  },
  {
    id: "coaststay",
    name: "CoastStay Hotels",
    origin: "http://127.0.0.1:8083",
    manifestUrl: "http://127.0.0.1:8083/agent-manifest.json",
    networkUrl: "http://127.0.0.1:8083/coaststay_hotels",
    capabilities: [
      "get_provider_state",
      "quote_service",
      "create_booking",
      "get_operation_status",
      "get_cancellation_quote",
      "cancel_booking",
      "book_stay",
      "cancel_stay",
    ],
    status: "ACTIVE",
  },
];

export class AfterstateStore {
  readonly events: EventRepository;
  readonly commitments: CommitmentService;
  readonly providerKeys: ProviderKeyService;
  readonly evidence: EvidenceService;

  constructor(private readonly sqlite: Database.Database) {
    this.events = new EventRepository(sqlite);
    this.commitments = new CommitmentService(sqlite, this.events, this);
    this.providerKeys = new ProviderKeyService(sqlite, this);
    this.evidence = new EvidenceService(sqlite, this.events, this.commitments, this.providerKeys, this);
  }

  listWorkflowEvidence(workflowId: string): EvidenceRecord[] {
    this.requireWorkflow(workflowId);
    return this.evidence.listByWorkflow(workflowId);
  }

  seedMoveGo(): ProviderRecord {
    this.seedProviders();
    return this.requireProvider("movego");
  }

  /** Seeds the demo providers. `origins` replaces their local addresses in a deployment. */
  seedProviders(origins: Record<string, string> = {}): ProviderRecord[] {
    for (const seeded of SEEDED_PROVIDERS) {
      const id = seeded.id as string;
      const origin = Object.hasOwn(origins, id) ? origins[id] : undefined;
      const provider = origin
        ? {
            ...seeded,
            origin,
            manifestUrl: seeded.manifestUrl.replace(seeded.origin, origin),
            networkUrl: seeded.networkUrl.replace(seeded.origin, origin),
          }
        : seeded;
      const existing = this.getProvider(id);
      if (!existing) {
        this.createProvider(provider);
      } else if (origin && existing.origin !== origin) {
        this.sqlite
          .prepare("UPDATE providers SET origin = ?, manifest_url = ?, network_url = ?, updated_at = ? WHERE id = ?")
          .run(provider.origin, provider.manifestUrl, provider.networkUrl, nowIso(), id);
      }
    }
    return this.listProviders();
  }

  createWorkflow(input: CreateWorkflowInput): WorkflowRecord {
    return this.sqlite.transaction(() => {
      const timestamp = nowIso();
      const workflow: WorkflowRecord = {
        id: newId("wf"),
        userId: input.userId,
        workflowType: input.workflowType,
        status: "OPEN",
        destination: input.destination,
        startDate: input.startDate,
        endDate: input.endDate,
        currency: input.currency,
        budgetMinor: input.budgetMinor,
        confirmedTotalMinor: 0,
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      this.sqlite
        .prepare(
          `INSERT INTO workflows (
            id, user_id, workflow_type, status, destination, start_date, end_date,
            currency, budget_minor, confirmed_total_minor, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          workflow.id,
          workflow.userId,
          workflow.workflowType,
          workflow.status,
          workflow.destination,
          workflow.startDate,
          workflow.endDate,
          workflow.currency,
          workflow.budgetMinor,
          workflow.confirmedTotalMinor,
          workflow.version,
          workflow.createdAt,
          workflow.updatedAt,
        );
      this.events.append({
        workflowId: workflow.id,
        eventType: "WORKFLOW_CREATED",
        actor: input.userId,
        correlationId: workflow.id,
        payload: workflow,
      });
      return workflow;
    }).immediate();
  }

  listWorkflows(): WorkflowRecord[] {
    return (this.sqlite.prepare("SELECT * FROM workflows ORDER BY created_at ASC").all() as WorkflowRow[]).map(
      mapWorkflow,
    );
  }

  getWorkflow(id: string): WorkflowRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM workflows WHERE id = ?").get(id) as WorkflowRow | undefined;
    return row ? mapWorkflow(row) : null;
  }

  requireWorkflow(id: string): WorkflowRecord {
    const workflow = this.getWorkflow(id);
    if (!workflow) {
      throw notFound(`Workflow ${id} was not found.`);
    }
    return workflow;
  }

  listWorkflowEvents(workflowId: string): WorkflowEventRecord[] {
    this.requireWorkflow(workflowId);
    return this.events.listByWorkflow(workflowId);
  }

  reconstruct(workflowId: string): ReconstructedWorkflow {
    return reconstructWorkflow(this.listWorkflowEvents(workflowId));
  }

  createProvider(input: CreateProviderInput): ProviderRecord {
    const timestamp = nowIso();
    const provider: ProviderRecord = {
      id: input.id || newId("prv"),
      name: input.name,
      origin: input.origin,
      manifestUrl: input.manifestUrl,
      networkUrl: input.networkUrl,
      capabilities: input.capabilities,
      status: input.status || "ACTIVE",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    try {
      this.sqlite
        .prepare(
          `INSERT INTO providers (
            id, name, origin, manifest_url, network_url, capabilities, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          provider.id,
          provider.name,
          provider.origin,
          provider.manifestUrl,
          provider.networkUrl,
          JSON.stringify(provider.capabilities),
          provider.status,
          provider.createdAt,
          provider.updatedAt,
        );
    } catch (error) {
      throw conflict("PROVIDER_EXISTS", "A provider with that id or origin already exists.", {
        cause: String(error),
      });
    }
    return provider;
  }

  listProviders(): ProviderRecord[] {
    return (this.sqlite.prepare("SELECT * FROM providers ORDER BY created_at ASC").all() as ProviderRow[]).map(
      mapProvider,
    );
  }

  getProvider(id: string): ProviderRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM providers WHERE id = ?").get(id) as ProviderRow | undefined;
    return row ? mapProvider(row) : null;
  }

  requireProvider(id: string): ProviderRecord {
    const provider = this.getProvider(id);
    if (!provider) {
      throw notFound(`Provider ${id} was not found.`);
    }
    return provider;
  }

  createOperation(input: CreateOperationInput): { operation: OperationRecord; duplicate: boolean } {
    return this.sqlite.transaction(() => {
      const workflow = this.requireWorkflow(input.workflowId);
      this.requireProvider(input.providerId);
      const requestHash = hashPayload(input.request);
      const existing = this.findOperationByKey(input.providerId, input.idempotencyKey);
      if (existing) {
        if (existing.workflowId !== input.workflowId) {
          throw conflict("IDEMPOTENCY_KEY_REUSED", "This idempotency key is already bound to another workflow.");
        }
        if (existing.requestHash !== requestHash) {
          throw conflict(
            "IDEMPOTENCY_CONFLICT",
            "This idempotency key was already used with a different request.",
            { operationId: existing.id, requestHash: existing.requestHash },
          );
        }
        if (input.commitmentId && existing.commitmentId !== input.commitmentId) {
          throw conflict(
            "IDEMPOTENCY_CONFLICT",
            "This idempotency key is already bound to a different commitment.",
            { operationId: existing.id, commitmentId: existing.commitmentId },
          );
        }
        if (input.commitmentId) {
          this.events.append({
            workflowId: existing.workflowId,
            operationId: existing.id,
            eventType: "OPERATION_DUPLICATE_OBSERVED",
            actor: "afterstate-api",
            correlationId: existing.id,
            payload: { operationId: existing.id, idempotencyKey: existing.idempotencyKey, status: existing.status },
          });
        }
        return { operation: existing, duplicate: true };
      }

      if (input.commitmentId) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,79}$/.test(input.idempotencyKey)) {
          throw badRequest("A commitment-bound idempotency key may only use letters, digits and . _ : -");
        }
        const commitment = this.commitments.require(input.commitmentId);
        this.commitments.assertCompatible(commitment, {
          workflowId: input.workflowId,
          providerId: input.providerId,
          operationType: input.operationType,
          request: input.request,
        });
        if (input.operationType === "cancel_booking" && !input.approvedProposalId) {
          throw conflict("APPROVAL_REQUIRED", "A cancellation can only start from an approved recovery proposal.");
        }
        this.assertNoLiveSibling(input.workflowId, input.providerId, input.operationType, null);
        if (input.operationType === "create_booking") {
          const siblings = this.listWorkflowOperations(input.workflowId).filter(
            (item) =>
              item.operationType === "create_booking" && this.commitments.require(item.commitmentId).status === "ACCEPTED",
          );
          const failed = siblings.some((item) => item.providerId === input.providerId && item.status === "FAILED");
          if (failed && !input.approvedProposalId) {
            throw conflict("APPROVAL_REQUIRED", "A replacement booking can only start from an approved recovery proposal.");
          }
          const committed = siblings
            .filter((item) => item.status !== "FAILED" && !this.isCancelled(item))
            .reduce((sum, item) => sum + (this.commitments.require(item.commitmentId).amountMinor ?? 0), 0);
          if (committed + (commitment.amountMinor ?? 0) > workflow.budgetMinor) {
            throw conflict("BUDGET_EXCEEDED", "This booking would exceed the workflow budget.", {
              budgetMinor: workflow.budgetMinor,
              committedMinor: committed,
            });
          }
        }
      }

      const blocked = this.findBlockingWrite(input.workflowId, input.providerId, input.operationType);
      if (blocked) {
        throw conflict(
          "UNKNOWN_WRITE_BLOCKED",
          "An earlier write is UNKNOWN or under review. Do not retry it as a new write.",
          { operationId: blocked.id, status: blocked.status },
        );
      }

      const timestamp = nowIso();
      let commitmentId = input.commitmentId;
      if (!commitmentId) {
        // Legacy path: the request is recorded as an unaccepted commitment. It can
        // never be backed by a verified receipt, so it can never reach SUCCEEDED.
        commitmentId = newId("cmt");
        this.sqlite
          .prepare(
            `INSERT INTO commitments (
              id, workflow_id, provider_id, operation_type, terms, terms_hash, status, accepted_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            commitmentId,
            input.workflowId,
            input.providerId,
            input.operationType,
            JSON.stringify(input.request),
            requestHash,
            "RECORDED",
            null,
            timestamp,
          );
      }

      const operation: OperationRecord = {
        id: newId("op"),
        workflowId: input.workflowId,
        commitmentId,
        providerId: input.providerId,
        operationType: input.operationType,
        idempotencyKey: input.idempotencyKey,
        providerOperationId: null,
        requestHash,
        status: "PROPOSED",
        retryCount: 0,
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      this.sqlite
        .prepare(
          `INSERT INTO operations (
            id, workflow_id, commitment_id, provider_id, operation_type, idempotency_key,
            provider_operation_id, request_hash, status, retry_count, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          operation.id,
          operation.workflowId,
          operation.commitmentId,
          operation.providerId,
          operation.operationType,
          operation.idempotencyKey,
          operation.providerOperationId,
          operation.requestHash,
          operation.status,
          operation.retryCount,
          operation.version,
          operation.createdAt,
          operation.updatedAt,
        );

      const nextWorkflowVersion = workflow.version + 1;
      this.sqlite
        .prepare("UPDATE workflows SET version = ?, updated_at = ? WHERE id = ? AND version = ?")
        .run(nextWorkflowVersion, timestamp, workflow.id, workflow.version);

      this.events.append({
        workflowId: workflow.id,
        operationId: operation.id,
        eventType: "OPERATION_CREATED",
        actor: "afterstate-api",
        correlationId: workflow.id,
        payload: { ...operation, workflowVersion: nextWorkflowVersion },
      });
      return { operation, duplicate: false };
    }).immediate();
  }

  getOperation(id: string): OperationRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM operations WHERE id = ?").get(id) as OperationRow | undefined;
    return row ? mapOperation(row) : null;
  }

  requireOperation(id: string): OperationRecord {
    const operation = this.getOperation(id);
    if (!operation) {
      throw notFound(`Operation ${id} was not found.`);
    }
    return operation;
  }

  listWorkflowOperations(workflowId: string): OperationRecord[] {
    this.requireWorkflow(workflowId);
    return (
      this.sqlite
        .prepare("SELECT * FROM operations WHERE workflow_id = ? ORDER BY created_at ASC")
        .all(workflowId) as OperationRow[]
    ).map(mapOperation);
  }

  transitionOperation(input: TransitionOperationInput): OperationRecord {
    return this.sqlite.transaction(() => {
      const operation = this.requireOperation(input.operationId);
      if (operation.version !== input.expectedVersion) {
        throw conflict("STALE_VERSION", "The operation version is stale.", {
          expectedVersion: input.expectedVersion,
          currentVersion: operation.version,
        });
      }
      try {
        assertTransition(operation.status, input.to);
      } catch (error) {
        throw conflict("INVALID_TRANSITION", error instanceof Error ? error.message : "Invalid transition.");
      }

      const commitment = this.commitments.require(operation.commitmentId);
      const bound = commitment.status === "ACCEPTED";
      if (bound && input.to === "EXECUTING") {
        this.assertNoLiveSibling(operation.workflowId, operation.providerId, operation.operationType, operation.id);
        const source = this.sqlite
          .prepare("SELECT operation_id FROM recovery_proposals WHERE result_operation_id = ?")
          .get(operation.id) as { operation_id: string } | undefined;
        if (source) {
          const original = this.requireOperation(source.operation_id);
          if (original.status === "MANUAL_REVIEW" || this.evidence.hasConflict(original)) {
            throw conflict("STALE_PROPOSAL", "New evidence conflicts with the approved recovery action.");
          }
        }
      }
      if (bound && input.to === "FAILED") {
        if (!this.evidence.verifiedRejection(operation.id) || this.evidence.verifiedReceipt(operation.id)) {
          throw conflict("VERIFIED_REJECTION_REQUIRED", "An operation can only fail with a verified provider rejection.");
        }
        if (this.evidence.hasConflict(operation)) {
          throw conflict("EVIDENCE_CONFLICT", "Recorded evidence conflicts with the verified rejection.");
        }
      }
      if (bound && input.providerOperationId && input.to !== "SUCCEEDED" && input.providerOperationId !== operation.providerOperationId) {
        throw conflict("EVIDENCE_MISMATCH", "providerOperationId is only set from a verified receipt.");
      }

      let providerOperationId = input.providerOperationId ?? operation.providerOperationId;
      let confirmedAmountMinor = input.amountMinor;
      let evidenceId: string | null = null;
      if (input.to === "SUCCEEDED") {
        const receipt = this.evidence.verifiedReceipt(operation.id);
        evidenceId = receipt?.id ?? null;
        if (receipt && this.evidence.hasConflict(operation)) {
          throw conflict("EVIDENCE_CONFLICT", "Recorded evidence conflicts with the verified receipt.");
        }
        if (!receipt) {
          throw conflict(
            "VERIFIED_EVIDENCE_REQUIRED",
            "An operation can only succeed with a verified provider receipt.",
          );
        }
        const payload = receipt.receiptPayload as { payload: { provider_operation_id: string; amount_minor: number } };
        const evidenced = payload.payload;
        if (input.providerOperationId && input.providerOperationId !== evidenced.provider_operation_id) {
          throw conflict("EVIDENCE_MISMATCH", "providerOperationId does not match the verified receipt.", {
            evidenceId: receipt.id,
          });
        }
        if (typeof input.amountMinor === "number" && input.amountMinor !== evidenced.amount_minor) {
          throw conflict("EVIDENCE_MISMATCH", "amountMinor does not match the verified receipt.", {
            evidenceId: receipt.id,
          });
        }
        providerOperationId = evidenced.provider_operation_id;
        confirmedAmountMinor =
          operation.operationType === "cancel_booking" ? -Number(commitment.terms.refundMinor) : evidenced.amount_minor;
      }

      const timestamp = nowIso();
      const nextVersion = operation.version + 1;
      const updated = this.sqlite
        .prepare(
          `UPDATE operations
           SET status = ?, provider_operation_id = ?, version = ?, updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(input.to, providerOperationId, nextVersion, timestamp, operation.id, operation.version);
      if (updated.changes !== 1) {
        throw conflict("STALE_VERSION", "The operation version is stale.");
      }

      const workflow = this.requireWorkflow(operation.workflowId);
      let confirmedTotalMinor = workflow.confirmedTotalMinor;
      if (input.to === "SUCCEEDED" && typeof confirmedAmountMinor === "number") {
        confirmedTotalMinor += confirmedAmountMinor;
      }
      const nextWorkflowVersion = workflow.version + 1;
      this.sqlite
        .prepare(
          `UPDATE workflows
           SET confirmed_total_minor = ?, version = ?, updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(confirmedTotalMinor, nextWorkflowVersion, timestamp, workflow.id, workflow.version);

      const next: OperationRecord = {
        ...operation,
        status: input.to,
        providerOperationId,
        version: nextVersion,
        updatedAt: timestamp,
      };
      this.events.append({
        workflowId: workflow.id,
        operationId: operation.id,
        eventType: "OPERATION_TRANSITIONED",
        actor: "afterstate-api",
        correlationId: workflow.id,
        payload: {
          id: next.id,
          from: operation.status,
          to: next.status,
          version: next.version,
          providerOperationId: next.providerOperationId,
          retryCount: next.retryCount,
          confirmedTotalMinor,
          workflowVersion: nextWorkflowVersion,
          ...(evidenceId ? { evidenceId } : {}),
        },
      });
      return next;
    }).immediate();
  }

  /**
   * One live commitment-bound write per workflow, provider and operation type.
   * A failed write, or a booking that was later cancelled, frees the slot.
   */
  private assertNoLiveSibling(workflowId: string, providerId: string, operationType: string, selfId: string | null): void {
    const siblings = this.listWorkflowOperations(workflowId).filter((item) => item.providerId === providerId);
    for (const sibling of siblings) {
      if (sibling.id === selfId || sibling.operationType !== operationType || sibling.status === "FAILED") continue;
      if (this.commitments.require(sibling.commitmentId).status !== "ACCEPTED") continue;
      if (sibling.status === "SUCCEEDED" && operationType === "cancel_booking") continue;
      if (sibling.status === "SUCCEEDED" && this.isCancelled(sibling)) continue;
      throw conflict("LIVE_OPERATION_EXISTS", "Another operation for this provider is already live in this workflow.", {
        operationId: sibling.id,
        status: sibling.status,
      });
    }
  }

  isCancelled(operation: OperationRecord): boolean {
    return this.listWorkflowOperations(operation.workflowId).some(
      (item) =>
        item.operationType === "cancel_booking" &&
        item.status === "SUCCEEDED" &&
        this.commitments.require(item.commitmentId).terms.originalOperationId === operation.id,
    );
  }

  private findOperationByKey(providerId: string, idempotencyKey: string): OperationRecord | null {
    const row = this.sqlite
      .prepare("SELECT * FROM operations WHERE provider_id = ? AND idempotency_key = ?")
      .get(providerId, idempotencyKey) as OperationRow | undefined;
    return row ? mapOperation(row) : null;
  }

  private findBlockingWrite(workflowId: string, providerId: string, operationType: string): OperationRecord | null {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM operations
         WHERE workflow_id = ? AND provider_id = ? AND operation_type = ?`,
      )
      .all(workflowId, providerId, operationType) as OperationRow[];
    return rows.map(mapOperation).find((operation) => isWriteRetryBlocked(operation.status)) ?? null;
  }
}

type WorkflowRow = {
  id: string;
  user_id: string;
  workflow_type: string;
  status: string;
  destination: string;
  start_date: string;
  end_date: string;
  currency: string;
  budget_minor: number;
  confirmed_total_minor: number;
  version: number;
  created_at: string;
  updated_at: string;
};

type ProviderRow = {
  id: string;
  name: string;
  origin: string;
  manifest_url: string;
  network_url: string;
  capabilities: string;
  status: string;
  created_at: string;
  updated_at: string;
};

type OperationRow = {
  id: string;
  workflow_id: string;
  commitment_id: string;
  provider_id: string;
  operation_type: string;
  idempotency_key: string;
  provider_operation_id: string | null;
  request_hash: string;
  status: string;
  retry_count: number;
  version: number;
  created_at: string;
  updated_at: string;
};

function mapWorkflow(row: WorkflowRow): WorkflowRecord {
  return {
    id: row.id,
    userId: row.user_id,
    workflowType: row.workflow_type,
    status: row.status,
    destination: row.destination,
    startDate: row.start_date,
    endDate: row.end_date,
    currency: row.currency,
    budgetMinor: row.budget_minor,
    confirmedTotalMinor: row.confirmed_total_minor,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProvider(row: ProviderRow): ProviderRecord {
  return {
    id: row.id,
    name: row.name,
    origin: row.origin,
    manifestUrl: row.manifest_url,
    networkUrl: row.network_url,
    capabilities: JSON.parse(row.capabilities),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapOperation(row: OperationRow): OperationRecord {
  if (!isOperationStatus(row.status)) {
    throw new Error(`Stored operation ${row.id} has unknown status ${row.status}.`);
  }
  return {
    id: row.id,
    workflowId: row.workflow_id,
    commitmentId: row.commitment_id,
    providerId: row.provider_id,
    operationType: row.operation_type,
    idempotencyKey: row.idempotency_key,
    providerOperationId: row.provider_operation_id,
    requestHash: row.request_hash,
    status: row.status,
    retryCount: row.retry_count,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
