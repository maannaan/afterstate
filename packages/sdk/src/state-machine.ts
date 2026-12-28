import { InvalidTransitionError } from "./errors.js";

export const OPERATION_STATUSES = [
  "PROPOSED",
  "AUTHORIZED",
  "EXECUTING",
  "SUCCEEDED",
  "FAILED",
  "UNKNOWN",
  "RECONCILING",
  "MANUAL_REVIEW",
] as const;

export type OperationStatus = (typeof OPERATION_STATUSES)[number];

const TRANSITIONS: Record<OperationStatus, readonly OperationStatus[]> = {
  PROPOSED: ["AUTHORIZED"],
  AUTHORIZED: ["EXECUTING"],
  EXECUTING: ["SUCCEEDED", "FAILED", "UNKNOWN"],
  UNKNOWN: ["RECONCILING", "MANUAL_REVIEW"],
  RECONCILING: ["SUCCEEDED", "FAILED", "UNKNOWN", "MANUAL_REVIEW"],
  SUCCEEDED: [],
  FAILED: ["MANUAL_REVIEW"],
  MANUAL_REVIEW: [],
};

export function isOperationStatus(value: string): value is OperationStatus {
  return (OPERATION_STATUSES as readonly string[]).includes(value);
}

export function allowedTransitions(from: OperationStatus): readonly OperationStatus[] {
  return TRANSITIONS[from];
}

export function canTransition(from: OperationStatus, to: OperationStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: OperationStatus, to: OperationStatus): void {
  if (from === "UNKNOWN" && to === "FAILED") {
    throw new InvalidTransitionError("UNKNOWN must never automatically become FAILED.");
  }
  if (from === "UNKNOWN" && to === "EXECUTING") {
    throw new InvalidTransitionError("UNKNOWN cannot be blindly retried as a new write.");
  }
  if (!canTransition(from, to)) {
    throw new InvalidTransitionError(`Invalid operation transition from ${from} to ${to}.`);
  }
}

export function isWriteRetryBlocked(status: OperationStatus): boolean {
  return status === "UNKNOWN" || status === "RECONCILING" || status === "MANUAL_REVIEW";
}
