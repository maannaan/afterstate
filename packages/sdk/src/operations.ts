import { randomUUID } from "node:crypto";
import { requestOf } from "./commitments.js";
import { OutcomeNotRecordedError } from "./errors.js";
import { segment, type ApiTransport } from "./http.js";
import { createOperationSchema, outcomeSchema, parse, transitionOperationSchema, type ProviderWrite } from "./schemas.js";
import { assertTransition, type OperationStatus } from "./state-machine.js";
import type { Commitment, Operation, Outcome, RecoveryResult, Versioned } from "./types.js";

export * from "./state-machine.js";

export function newIdempotencyKey(prefix = "as"): string {
  return `${prefix}_${randomUUID()}`;
}

/** The body a provider write endpoint expects for this operation. */
export function providerWriteFor(operation: Operation, commitment: Commitment): ProviderWrite {
  return {
    workflowId: operation.workflowId,
    commitmentId: commitment.id,
    operationId: operation.id,
    idempotencyKey: operation.idempotencyKey,
    termsHash: commitment.termsHash,
    request: requestOf(commitment),
  };
}

export class Operations {
  constructor(private readonly api: ApiTransport) {}

  /** Records a PROPOSED operation bound to an accepted commitment. */
  async create(commitment: Commitment, options: { idempotencyKey?: string } = {}): Promise<Operation & { duplicate: boolean }> {
    const body = parse(createOperationSchema, {
      providerId: commitment.providerId,
      operationType: commitment.operationType,
      idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
      commitmentId: commitment.id,
      request: requestOf(commitment),
    });
    return this.api.call("POST", `/workflows/${segment(commitment.workflowId)}/operations`, body);
  }

  get(id: string): Promise<Operation> {
    return this.api.call("GET", `/operations/${segment(id)}`);
  }

  list(workflowId: string = this.api.workflowId()): Promise<Operation[]> {
    return this.api.call("GET", `/workflows/${segment(workflowId)}/operations`);
  }

  authorize(operation: Versioned & { status?: OperationStatus }): Promise<Operation> {
    return this.transition(operation, "AUTHORIZED");
  }

  /** Call immediately before sending the provider write. */
  start(operation: Versioned & { status?: OperationStatus }): Promise<Operation> {
    return this.transition(operation, "EXECUTING");
  }

  async transition(operation: Versioned & { status?: OperationStatus }, to: OperationStatus): Promise<Operation> {
    if (operation.status) assertTransition(operation.status, to);
    const body = parse(transitionOperationSchema, { to, expectedVersion: operation.version });
    return this.api.call("POST", `/operations/${segment(operation.id)}/transitions`, body);
  }

  async recordOutcome(operation: Versioned, outcome: Outcome): Promise<RecoveryResult> {
    const body = parse(outcomeSchema, { ...outcome, reason: outcome.reason?.slice(0, 300), expectedVersion: operation.version });
    return this.api.call("POST", `/operations/${segment(operation.id)}/outcome`, body);
  }

  markUnknown(operation: Versioned, reason: string): Promise<RecoveryResult> {
    return this.recordOutcome(operation, { outcome: "TIMEOUT", reason });
  }

  /**
   * Starts an AUTHORIZED operation, runs `write` once and records its outcome.
   * If `write` throws, the operation becomes UNKNOWN. Nothing is retried.
   */
  async execute(operation: Operation, write: (operation: Operation) => Promise<Outcome>): Promise<RecoveryResult> {
    const executing = await this.start(operation);
    let outcome: Outcome;
    try {
      outcome = await write(executing);
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      outcome = {
        outcome: timedOut ? "TIMEOUT" : "TRANSPORT_ERROR",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      return await this.recordOutcome(executing, outcome);
    } catch (error) {
      throw new OutcomeNotRecordedError(executing, outcome, error);
    }
  }
}
