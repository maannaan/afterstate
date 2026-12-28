import { decideRecovery, type PolicyEvidence, type RecoveryDecision, type RecoveryDecisionKind } from "./policy.js";
import type { OperationStatus } from "./state-machine.js";
import type { Outcome } from "./types.js";

export * from "./policy.js";

export type RecoveryInput = {
  operationType: string;
  history: PolicyEvidence[];
  current: PolicyEvidence[];
  providerAvailable: boolean;
};

const NEXT_STATUS: Record<RecoveryDecisionKind, OperationStatus> = {
  CONFIRM: "SUCCEEDED",
  FAIL: "FAILED",
  KEEP_UNKNOWN: "UNKNOWN",
  MANUAL_REVIEW: "MANUAL_REVIEW",
};

export function statusForDecision(decision: RecoveryDecisionKind): OperationStatus {
  return NEXT_STATUS[decision];
}

/**
 * Deterministic recovery decisions. The same evidence always gives the same
 * answer, and no decision ever asks for the original write to be sent again.
 */
export class RecoveryEngine {
  decide(input: RecoveryInput): RecoveryDecision {
    const currentIds = new Set(input.current.map((item) => item.id));
    return decideRecovery({ ...input, history: input.history.filter((item) => !currentIds.has(item.id)) });
  }

  /** Decides what a finished provider write means. */
  decideOutcome(input: { operationType: string; outcome: Outcome["outcome"]; history: PolicyEvidence[]; current: PolicyEvidence[] }): RecoveryDecision {
    let decision = this.decide({ ...input, providerAvailable: input.current.length > 0 });
    if (input.current.length === 0 && decision.decision === "KEEP_UNKNOWN") {
      decision = { ...decision, reasons: [`OUTCOME_${input.outcome}`] };
    }
    if (input.outcome === "REJECTED" && decision.decision === "CONFIRM") {
      decision = { decision: "MANUAL_REVIEW", reasons: ["OUTCOME_DISAGREES_WITH_EVIDENCE"], evidenceIds: decision.evidenceIds };
    }
    return decision;
  }

  /** True when recorded evidence conflicts and a person should look at it. */
  needsReview(operationType: string, history: PolicyEvidence[]): boolean {
    return this.decide({ operationType, history, current: [], providerAvailable: false }).decision === "MANUAL_REVIEW";
  }

  nextStatus(decision: RecoveryDecision): OperationStatus {
    return statusForDecision(decision.decision);
  }
}
