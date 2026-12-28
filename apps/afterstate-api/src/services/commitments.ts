import type Database from "better-sqlite3";
import { OPERATION_STATUSES_BY_TYPE, TERMS_RESERVED_KEYS, canonicalize, requestFromTerms, termsHash } from "@afterstate/evidence";
import { AppError, conflict, notFound } from "../errors.js";
import { newId, nowIso } from "../hash.js";
import type { EventRepository } from "../repositories/events.js";

export type CommitmentStatus = "PROPOSED" | "ACCEPTED" | "RECORDED";

export type CommitmentRecord = {
  id: string;
  workflowId: string;
  providerId: string;
  operationType: string;
  terms: Record<string, unknown>;
  termsHash: string;
  currency: string | null;
  amountMinor: number | null;
  status: CommitmentStatus;
  createdAt: string;
  acceptedAt: string | null;
  version: number;
};

export type CreateCommitmentInput = {
  workflowId: string;
  providerId: string;
  operationType: string;
  terms: Record<string, string | number | boolean>;
  currency: string;
  amountMinor: number;
};

type CommitmentRow = {
  id: string;
  workflow_id: string;
  provider_id: string;
  operation_type: string;
  terms: string;
  terms_hash: string;
  currency: string | null;
  amount_minor: number | null;
  status: string;
  accepted_at: string | null;
  created_at: string;
  version: number;
};

type Lookups = {
  requireWorkflow(id: string): { id: string; currency: string };
  requireProvider(id: string): { id: string; status: string };
};

/**
 * Commitments bind a workflow to one provider, one operation type and exact
 * booking terms. Terms never change after creation (enforced by SQLite
 * triggers); acceptance is a single PROPOSED -> ACCEPTED step.
 */
export class CommitmentService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly events: EventRepository,
    private readonly lookups: Lookups,
  ) {}

  create(input: CreateCommitmentInput): CommitmentRecord {
    return this.sqlite.transaction(() => {
      const workflow = this.lookups.requireWorkflow(input.workflowId);
      const provider = this.lookups.requireProvider(input.providerId);
      if (provider.status !== "ACTIVE") {
        throw conflict("PROVIDER_INACTIVE", "Commitments can only be made with an active provider.");
      }
      const terms = input.terms;
      const problems: string[] = [];
      if (terms.providerId !== input.providerId) problems.push("terms.providerId must equal providerId.");
      if (terms.operationType !== input.operationType) problems.push("terms.operationType must equal operationType.");
      if (terms.amountMinor !== input.amountMinor) problems.push("terms.amountMinor must equal amountMinor.");
      if (terms.currency !== input.currency) problems.push("terms.currency must equal currency.");
      if (Object.keys(requestFromTerms(terms)).length === 0) problems.push("terms must include the booking request fields.");
      if (problems.length > 0) {
        throw new AppError(400, "COMMITMENT_TERMS_INVALID", "Commitment terms must describe the exact operation.", {
          problems,
          reservedKeys: TERMS_RESERVED_KEYS,
        });
      }
      if (!Object.hasOwn(OPERATION_STATUSES_BY_TYPE, input.operationType)) {
        throw new AppError(400, "COMMITMENT_TERMS_INVALID", `Unsupported operation type ${input.operationType}.`);
      }
      if (input.operationType === "cancel_booking") {
        const original = this.sqlite
          .prepare("SELECT o.workflow_id, o.provider_id, o.status, o.provider_operation_id, c.amount_minor FROM operations o JOIN commitments c ON c.id = o.commitment_id WHERE o.id = ? AND o.operation_type = 'create_booking'")
          .get(String(terms.originalOperationId)) as
          | { workflow_id: string; provider_id: string; status: string; provider_operation_id: string | null; amount_minor: number }
          | undefined;
        if (
          !original ||
          original.workflow_id !== input.workflowId ||
          original.provider_id !== input.providerId ||
          original.status !== "SUCCEEDED" ||
          original.provider_operation_id !== terms.providerOperationId ||
          terms.feeMinor !== input.amountMinor ||
          terms.refundMinor !== original.amount_minor - input.amountMinor
        ) {
          throw conflict("CANCELLATION_TERMS_INVALID", "Cancellation terms must match a confirmed booking in this workflow.");
        }
      }
      if (input.currency !== workflow.currency) {
        throw conflict("CURRENCY_MISMATCH", "Commitment currency must match the workflow currency.", {
          workflowCurrency: workflow.currency,
        });
      }
      const commitment: CommitmentRecord = {
        id: newId("cmt"),
        workflowId: input.workflowId,
        providerId: input.providerId,
        operationType: input.operationType,
        terms: JSON.parse(canonicalize(terms)) as Record<string, unknown>,
        termsHash: termsHash(terms),
        currency: input.currency,
        amountMinor: input.amountMinor,
        status: "PROPOSED",
        createdAt: nowIso(),
        acceptedAt: null,
        version: 1,
      };
      this.sqlite
        .prepare(
          `INSERT INTO commitments (
            id, workflow_id, provider_id, operation_type, terms, terms_hash,
            currency, amount_minor, status, accepted_at, created_at, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          commitment.id,
          commitment.workflowId,
          commitment.providerId,
          commitment.operationType,
          canonicalize(terms),
          commitment.termsHash,
          commitment.currency,
          commitment.amountMinor,
          commitment.status,
          commitment.acceptedAt,
          commitment.createdAt,
          commitment.version,
        );
      this.events.append({
        workflowId: commitment.workflowId,
        eventType: "COMMITMENT_CREATED",
        actor: "afterstate-api",
        correlationId: commitment.id,
        payload: commitment,
      });
      return commitment;
    }).immediate();
  }

  get(id: string): CommitmentRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM commitments WHERE id = ?").get(id) as CommitmentRow | undefined;
    return row ? mapCommitment(row) : null;
  }

  require(id: string): CommitmentRecord {
    const commitment = this.get(id);
    if (!commitment) {
      throw notFound(`Commitment ${id} was not found.`);
    }
    return commitment;
  }

  /**
   * The caller restates the terms hash it is accepting, so acceptance can
   * never apply to terms the caller did not see.
   */
  accept(id: string, input: { expectedVersion: number; termsHash: string }): { commitment: CommitmentRecord; duplicate: boolean } {
    return this.sqlite.transaction(() => {
      const commitment = this.require(id);
      if (input.termsHash !== commitment.termsHash) {
        throw conflict("TERMS_HASH_MISMATCH", "The accepted terms hash does not match this commitment.", {
          termsHash: commitment.termsHash,
        });
      }
      if (commitment.status === "ACCEPTED") {
        return { commitment, duplicate: true };
      }
      if (commitment.status !== "PROPOSED") {
        throw conflict("COMMITMENT_NOT_ACCEPTABLE", `A ${commitment.status} commitment cannot be accepted.`);
      }
      if (commitment.version !== input.expectedVersion) {
        throw conflict("STALE_VERSION", "The commitment version is stale.", {
          expectedVersion: input.expectedVersion,
          currentVersion: commitment.version,
        });
      }
      const acceptedAt = nowIso();
      const updated = this.sqlite
        .prepare(
          `UPDATE commitments SET status = 'ACCEPTED', accepted_at = ?, version = ?
           WHERE id = ? AND version = ? AND status = 'PROPOSED'`,
        )
        .run(acceptedAt, commitment.version + 1, commitment.id, commitment.version);
      if (updated.changes !== 1) {
        throw conflict("STALE_VERSION", "The commitment version is stale.");
      }
      const accepted: CommitmentRecord = {
        ...commitment,
        status: "ACCEPTED",
        acceptedAt,
        version: commitment.version + 1,
      };
      this.events.append({
        workflowId: accepted.workflowId,
        eventType: "COMMITMENT_ACCEPTED",
        actor: "afterstate-api",
        correlationId: accepted.id,
        payload: {
          commitmentId: accepted.id,
          providerId: accepted.providerId,
          operationType: accepted.operationType,
          termsHash: accepted.termsHash,
          amountMinor: accepted.amountMinor,
          currency: accepted.currency,
          acceptedAt,
          version: accepted.version,
        },
      });
      return { commitment: accepted, duplicate: false };
    }).immediate();
  }

  /**
   * Checks that an operation may run under this commitment. Throws a 409
   * describing the first incompatibility.
   */
  assertCompatible(
    commitment: CommitmentRecord,
    operation: { workflowId: string; providerId: string; operationType: string; request: unknown },
  ): void {
    if (commitment.workflowId !== operation.workflowId) {
      throw conflict("COMMITMENT_INCOMPATIBLE", "The commitment belongs to another workflow.");
    }
    if (commitment.providerId !== operation.providerId) {
      throw conflict("COMMITMENT_INCOMPATIBLE", "The commitment is bound to another provider.");
    }
    if (commitment.operationType !== operation.operationType) {
      throw conflict("COMMITMENT_INCOMPATIBLE", "The commitment is bound to another operation type.");
    }
    if (commitment.status !== "ACCEPTED") {
      throw conflict("COMMITMENT_NOT_ACCEPTED", "Operations can only reference an accepted commitment.");
    }
    let requestCanonical: string;
    try {
      requestCanonical = canonicalize(operation.request);
    } catch {
      throw conflict("COMMITMENT_INCOMPATIBLE", "The operation request is not canonical JSON.");
    }
    if (requestCanonical !== canonicalize(requestFromTerms(commitment.terms))) {
      throw conflict("COMMITMENT_INCOMPATIBLE", "The operation request does not match the committed booking terms.", {
        committedRequest: requestFromTerms(commitment.terms),
      });
    }
    const bound = this.sqlite
      .prepare("SELECT id FROM operations WHERE commitment_id = ?")
      .get(commitment.id) as { id: string } | undefined;
    if (bound) {
      throw conflict("COMMITMENT_ALREADY_BOUND", "This commitment is already bound to another operation.", {
        operationId: bound.id,
      });
    }
  }
}

function isCommitmentStatus(value: string): value is CommitmentStatus {
  return value === "PROPOSED" || value === "ACCEPTED" || value === "RECORDED";
}

export function mapCommitment(row: CommitmentRow): CommitmentRecord {
  if (!isCommitmentStatus(row.status)) {
    throw new Error(`Stored commitment ${row.id} has unknown status ${row.status}.`);
  }
  return {
    id: row.id,
    workflowId: row.workflow_id,
    providerId: row.provider_id,
    operationType: row.operation_type,
    terms: JSON.parse(row.terms) as Record<string, unknown>,
    termsHash: row.terms_hash,
    currency: row.currency,
    amountMinor: row.amount_minor,
    status: row.status,
    createdAt: row.created_at,
    acceptedAt: row.accepted_at,
    version: row.version,
  };
}
