import type { ProviderStatus, ReceiptPayload, StatusPayload } from "./vendor/index.js";

export type PolicyEvidence = {
  id: string;
  kind: "RECEIPT" | "STATUS";
  valid: boolean;
  /** True when the provider's own key signed it, even if fields disagree. */
  providerSigned: boolean;
  observedAt: string | null;
  receipt?: ReceiptPayload;
  status?: StatusPayload;
};

export type RecoveryDecisionKind = "CONFIRM" | "FAIL" | "KEEP_UNKNOWN" | "MANUAL_REVIEW";

export type RecoveryDecision = {
  decision: RecoveryDecisionKind;
  reasons: string[];
  evidenceIds: string[];
};

const INCONCLUSIVE: readonly ProviderStatus[] = ["NOT_FOUND", "PROCESSING", "UNKNOWN"];

/**
 * Deterministic recovery policy. It only reads evidence; it never writes and
 * never asks for another booking.
 *
 * `current` is what this lookup returned. `history` is everything recorded
 * before it. A forged receipt that the provider did not sign is ignored when
 * it is only in history, so an outsider cannot force review by posting junk.
 */
export function decideRecovery(input: {
  operationType: string;
  history: PolicyEvidence[];
  current: PolicyEvidence[];
  providerAvailable: boolean;
}): RecoveryDecision {
  const success: ProviderStatus = input.operationType === "cancel_booking" ? "CANCELLED" : "CONFIRMED";
  const { history, current } = input;

  const invalidNow = current.filter((item) => !item.valid);
  if (invalidNow.length > 0) {
    return { decision: "MANUAL_REVIEW", reasons: ["INVALID_EVIDENCE"], evidenceIds: invalidNow.map((item) => item.id) };
  }
  const signedDisagreement = history.filter((item) => !item.valid && item.providerSigned);
  if (signedDisagreement.length > 0) {
    return {
      decision: "MANUAL_REVIEW",
      reasons: ["PROVIDER_SIGNED_CONFLICT"],
      evidenceIds: signedDisagreement.map((item) => item.id),
    };
  }

  const valid = [...history, ...current].filter((item) => item.valid);
  const receipts = valid.filter((item) => item.kind === "RECEIPT" && item.receipt);
  const statuses = valid
    .filter((item) => item.kind === "STATUS" && item.status)
    .sort((left, right) => Date.parse(left.observedAt ?? "") - Date.parse(right.observedAt ?? ""));

  const conflicts: string[] = [];
  const references = new Set<string>();
  for (const item of receipts) references.add(item.receipt!.provider_operation_id);
  for (const item of statuses) {
    const status = item.status!;
    if (status.provider_operation_id && status.operation_status !== "REJECTED") references.add(status.provider_operation_id);
  }
  if (references.size > 1) conflicts.push("CONFLICTING_PROVIDER_REFERENCES");

  const receiptIds = new Set(receipts.map((item) => item.receipt!.receipt_id));
  if (receiptIds.size > 1) conflicts.push("CONFLICTING_RECEIPTS");
  for (const item of statuses) {
    const status = item.status!;
    if (receiptIds.size > 0 && status.receipt_id && !receiptIds.has(status.receipt_id)) {
      conflicts.push("STATUS_RECEIPT_MISMATCH");
      break;
    }
  }

  const conclusive = statuses.filter((item) => !INCONCLUSIVE.includes(item.status!.operation_status));
  const seen = new Set<ProviderStatus>(conclusive.map((item) => item.status!.operation_status));
  if (receipts.length > 0) seen.add(success);
  if (seen.size > 1) conflicts.push("CONTRADICTORY_STATUS");
  if (seen.size === 1 && !seen.has(success) && !seen.has("REJECTED")) conflicts.push("UNEXPECTED_STATUS");

  const latest = statuses.at(-1);
  if (latest && INCONCLUSIVE.includes(latest.status!.operation_status) && (receipts.length > 0 || conclusive.length > 0)) {
    const earlier = [...receipts, ...conclusive].some(
      (item) => Date.parse(item.observedAt ?? "") <= Date.parse(latest.observedAt ?? ""),
    );
    if (earlier && latest.status!.operation_status === "NOT_FOUND") conflicts.push("OPERATION_DISAPPEARED");
  }

  if (conflicts.length > 0) {
    return { decision: "MANUAL_REVIEW", reasons: conflicts, evidenceIds: valid.map((item) => item.id) };
  }

  if (!input.providerAvailable) {
    return { decision: "KEEP_UNKNOWN", reasons: ["PROVIDER_STATUS_UNAVAILABLE"], evidenceIds: [] };
  }

  const now = current.find((item) => item.kind === "STATUS");
  if (now && latest && now.id !== latest.id && Date.parse(now.observedAt ?? "") < Date.parse(latest.observedAt ?? "")) {
    return { decision: "KEEP_UNKNOWN", reasons: ["STALE_STATUS"], evidenceIds: [now.id, latest.id] };
  }

  const receipt = receipts[0];
  if (receipt && (!now || now.status!.operation_status === success)) {
    return {
      decision: "CONFIRM",
      reasons: ["VERIFIED_RECEIPT"],
      evidenceIds: [receipt.id, ...(now ? [now.id] : [])],
    };
  }
  if (now?.status!.operation_status === "REJECTED") {
    return { decision: "FAIL", reasons: ["VERIFIED_REJECTION"], evidenceIds: [now.id] };
  }
  if (now?.status!.operation_status === success) {
    return { decision: "KEEP_UNKNOWN", reasons: ["RECEIPT_MISSING"], evidenceIds: [now.id] };
  }
  return {
    decision: "KEEP_UNKNOWN",
    reasons: [`STATUS_${now?.status!.operation_status ?? "MISSING"}`],
    evidenceIds: now ? [now.id] : [],
  };
}
