import { ORIGINS } from "./origins";
import type { OutcomeBody } from "./api";
import type {
  BookingRequest,
  Commitment,
  Evidence,
  Operation,
  OperationView,
  Proposal,
  ProviderId,
  Quote,
  Service,
  Summary,
  TripDetails,
  Workflow,
  WorkflowEvent,
} from "./types";

export type ProviderSpec = {
  id: ProviderId;
  name: string;
  kind: string;
  origin: string;
  network: string;
  bookAction: string;
  cancelAction: string | null;
  recommended: string;
  shared: string;
};

export const PROVIDERS: ProviderSpec[] = [
  {
    id: "skyroute",
    name: "SkyRoute Flights",
    kind: "Flight",
    origin: ORIGINS.skyroute,
    network: "skyroute_flights",
    bookAction: "book_flight",
    cancelAction: "cancel_flight",
    recommended: "FL-102",
    shared: "Flight id, travel date and passenger count",
  },
  {
    id: "coaststay",
    name: "CoastStay Hotels",
    kind: "Stay",
    origin: ORIGINS.coaststay,
    network: "coaststay_hotels",
    bookAction: "book_stay",
    cancelAction: "cancel_stay",
    recommended: "HT-205",
    shared: "Stay id, check-in date, nights and guest count",
  },
  {
    id: "movego",
    name: "MoveGo Transport",
    kind: "Transfer",
    origin: ORIGINS.movego,
    network: "movego_transport",
    bookAction: "book_transfer",
    cancelAction: null,
    recommended: "TR-309",
    shared: "Transfer id, pickup date and passenger count",
  },
];

export function spec(id: string): ProviderSpec {
  const found = PROVIDERS.find((item) => item.id === id);
  if (!found) throw new Error(`Unknown provider ${id}.`);
  return found;
}

export function providerName(id: string): string {
  return PROVIDERS.find((item) => item.id === id)?.name ?? id;
}

export function money(minor: number | null | undefined, currency = "INR"): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return "—";
  if (!/^[A-Z]{3}$/.test(currency)) return `${minor} (minor units)`;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

export function time(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function label(value: string): string {
  const text = value.replace(/_/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function nightsBetween(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
}

export function capacity(service: Service): number {
  return service.seats ?? service.guests ?? 0;
}

export function fits(service: Service, travellers: number): boolean {
  return service.available !== false && capacity(service) >= travellers;
}

export function chooseService(provider: ProviderSpec, services: Service[], trip: TripDetails, workflow: Workflow): Service | undefined {
  const options = services.filter((service) => fits(service, trip.travellers));
  if (trip.preference === "cheapest") return [...options].sort((a, b) => a.amountMinor - b.amountMinor)[0];
  const nights = nightsBetween(workflow.startDate, workflow.endDate);
  return (
    options.find((service) => provider.id === "coaststay" && service.nights === nights) ??
    options.find((service) => service.id === provider.recommended) ??
    options[0]
  );
}

export function bookingRequest(provider: ProviderSpec, service: Service, workflow: Workflow, travellers: number): BookingRequest {
  if (provider.id === "skyroute") return { serviceId: service.id, travelDate: workflow.startDate, passengerCount: travellers };
  if (provider.id === "coaststay") {
    return { serviceId: service.id, checkInDate: workflow.startDate, nights: service.nights ?? 1, guestCount: travellers };
  }
  return { serviceId: service.id, pickupDate: workflow.startDate, passengerCount: travellers };
}

const RESERVED = ["providerId", "operationType", "amountMinor", "currency"];

export function requestFromTerms(terms: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(terms).filter(([key]) => !RESERVED.includes(key)));
}

export function writeAction(operation: Operation, commitment: Commitment): { name: string; args: Record<string, unknown> } {
  const provider = spec(operation.providerId);
  const binding = {
    idempotencyKey: operation.idempotencyKey,
    workflowId: operation.workflowId,
    commitmentId: commitment.id,
    operationId: operation.id,
    termsHash: commitment.termsHash,
  };
  if (operation.operationType === "cancel_booking") {
    if (!provider.cancelAction) throw new Error(`${provider.name} does not offer cancellations.`);
    return { name: provider.cancelAction, args: { providerOperationId: commitment.terms.providerOperationId, ...binding } };
  }
  return { name: provider.bookAction, args: { ...requestFromTerms(commitment.terms), ...binding } };
}

type ProviderResult = {
  ok?: boolean;
  outcome?: string;
  reason?: string;
  signedReceipt?: unknown;
  statusAttestation?: unknown;
};

/** Maps whatever the provider window returned onto a recorded outcome. */
export function outcomeFor(operation: Operation, raw: unknown): OutcomeBody {
  const expectedVersion = operation.version;
  const result = (raw && typeof raw === "object" ? raw : {}) as ProviderResult;
  const reason = String(result.reason ?? "").slice(0, 300) || undefined;
  if (result.outcome === "RESPONSE") return { expectedVersion, outcome: "RESPONSE", receipt: result.signedReceipt ?? null };
  if (result.outcome === "REJECTED") {
    return { expectedVersion, outcome: "REJECTED", statusAttestation: result.statusAttestation ?? null, reason };
  }
  if (result.outcome === "REFUSED" || (result.outcome === undefined && result.ok === false)) {
    return { expectedVersion, outcome: "REFUSED", reason: reason ?? "The provider refused before sending." };
  }
  return { expectedVersion, outcome: "TRANSPORT_ERROR", reason: reason ?? "No usable provider result came back." };
}

export function outcomeForError(operation: Operation, error: unknown): OutcomeBody {
  const message = error instanceof Error ? error.message : String(error);
  return {
    expectedVersion: operation.version,
    outcome: /timed out/i.test(message) ? "TIMEOUT" : "TRANSPORT_ERROR",
    reason: message.slice(0, 300),
  };
}

export function evidencePayload(evidence: Evidence): Record<string, unknown> {
  const envelope = evidence.receiptPayload as { payload?: unknown } | null;
  if (envelope && typeof envelope === "object" && envelope.payload && typeof envelope.payload === "object") {
    return envelope.payload as Record<string, unknown>;
  }
  return (envelope && typeof envelope === "object" ? envelope : {}) as Record<string, unknown>;
}

export function evidenceTitle(evidence: Evidence): string {
  const status = evidencePayload(evidence).operation_status;
  const kind =
    evidence.evidenceType === "PROVIDER_RECEIPT"
      ? "Receipt"
      : evidence.evidenceType === "PROVIDER_STATUS_ATTESTATION"
        ? "Status statement"
        : "Observation";
  return typeof status === "string" ? `${kind}: ${label(status)}` : kind;
}

const REASONS: Record<string, string> = {
  OUTCOME_TIMEOUT: "The provider did not answer in time. It may still have completed the request.",
  OUTCOME_TRANSPORT_ERROR: "The provider's answer was lost on the way back. The request may have been completed.",
  OUTCOME_REFUSED: "The provider window stopped without a signed answer, so AFTERSTATE cannot prove what happened.",
  PROVIDER_STATUS_UNAVAILABLE: "The provider's status service could not be reached.",
  STATUS_NOT_FOUND: "The provider has no record of this request yet. A missing record does not prove it failed.",
  STATUS_PROCESSING: "The provider says the request is still being processed.",
  STATUS_UNKNOWN: "The provider itself reports the status as unknown.",
  STATUS_MISSING: "No signed status statement came back.",
  RECEIPT_MISSING: "The provider reports success but has not supplied the signed receipt.",
  STALE_STATUS: "The latest status answer is older than one already recorded.",
  VERIFIED_RECEIPT: "A receipt signed by the provider matches the accepted terms.",
  VERIFIED_REJECTION: "The provider signed a statement that it rejected this request.",
  PREVIOUSLY_CONFIRMED: "The earlier verified receipt still stands.",
  CANCELLED_BY_APPROVED_COMPENSATION: "An approved cancellation covers this booking.",
  INVALID_EVIDENCE: "Evidence from the provider failed verification.",
  PROVIDER_SIGNED_CONFLICT: "The provider signed evidence that disagrees with the accepted terms.",
  CONFLICTING_PROVIDER_REFERENCES: "Signed evidence names more than one provider booking.",
  CONFLICTING_RECEIPTS: "More than one receipt exists for the same request.",
  STATUS_RECEIPT_MISMATCH: "A status statement points to a different receipt.",
  CONTRADICTORY_STATUS: "The provider signed two statements that contradict each other.",
  UNEXPECTED_STATUS: "The provider reports a status this request should not have.",
  OPERATION_DISAPPEARED: "A request the provider had confirmed is now reported missing.",
  OUTCOME_DISAGREES_WITH_EVIDENCE: "The provider's reply disagrees with its signed evidence.",
  STATE_CHANGED_DURING_RECONCILIATION: "The operation changed while it was being checked.",
};

export function explain(code: string): string {
  return REASONS[code] ?? label(code);
}

export function latestDecision(operationId: string, events: WorkflowEvent[]): { decision: string; reasons: string[] } | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.operationId !== operationId) continue;
    if (event.eventType === "OPERATION_OUTCOME_DECIDED" || event.eventType === "RECONCILIATION_COMPLETED") {
      return { decision: String(event.payload?.decision ?? ""), reasons: (event.payload?.reasons as string[]) ?? [] };
    }
  }
  return null;
}

export function latestOutcome(operationId: string, events: WorkflowEvent[]): { outcome: string; reason: string | null } | null {
  const event = [...events].reverse().find((item) => item.operationId === operationId && item.eventType === "OPERATION_OUTCOME_RECORDED");
  if (!event) return null;
  return { outcome: String(event.payload?.outcome ?? ""), reason: (event.payload?.reason as string | null) ?? null };
}

export function describeRequest(request: Record<string, unknown>): string {
  if (request.providerOperationId) return `Booking ${String(request.providerOperationId)}`;
  const parts = [String(request.serviceId ?? "")];
  const date = request.travelDate ?? request.checkInDate ?? request.pickupDate;
  if (date) parts.push(String(date));
  if (request.nights) parts.push(`${String(request.nights)} nights`);
  const people = request.passengerCount ?? request.guestCount;
  if (people) parts.push(`${String(people)} traveller${people === 1 ? "" : "s"}`);
  return parts.filter(Boolean).join(" · ");
}

export function operationTitle(view: OperationView): string {
  const provider = providerName(view.operation.providerId);
  return view.operation.operationType === "cancel_booking" ? `${provider} cancellation` : `${provider} booking`;
}

export function displayStatus(view: OperationView): string {
  if (view.needsReview) return "MANUAL_REVIEW";
  if (view.cancelled) return "CANCELLED";
  return view.operation.status;
}

export function tone(status: string): string {
  if (["SUCCEEDED", "VERIFIED", "COMPLETED", "APPROVED", "EXECUTED", "GRANTED"].includes(status)) return "good";
  if (["FAILED", "INVALID", "MANUAL_REVIEW", "REJECTED", "HIGH", "DECLINED"].includes(status)) return "bad";
  if (["UNKNOWN", "RECONCILING", "RECOVERY_REQUIRED", "MEDIUM", "EXECUTING", "UNVERIFIED", "PARTIALLY_COMPLETED"].includes(status)) return "warn";
  return "neutral";
}

/** The booking that currently represents a provider on this trip. */
export function currentBooking(summary: Summary, providerId: string): OperationView | undefined {
  const bookings = summary.operations.filter(
    (item) => item.operation.providerId === providerId && item.operation.operationType === "create_booking",
  );
  return bookings.find((item) => item.operation.status !== "FAILED" && !item.cancelled) ?? bookings.at(-1);
}

export function committedTotal(summary: Summary): number {
  return summary.operations
    .filter((item) => item.operation.operationType === "create_booking" && item.operation.status !== "FAILED" && !item.cancelled)
    .reduce((sum, item) => sum + (item.commitment.amountMinor ?? 0), 0);
}

export function tripHealth(summary: Summary, trip: TripDetails): string {
  if (summary.health === "COMPLETED" && trip.included.some((id) => !currentBooking(summary, id))) return "PARTIALLY_COMPLETED";
  return summary.health;
}

export function needsAttention(view: OperationView, summary: Summary): boolean {
  const status = view.operation.status;
  if (view.needsReview || status === "UNKNOWN" || status === "RECONCILING") return true;
  if (status === "FAILED" && view.operation.operationType === "create_booking") {
    return currentBooking(summary, view.operation.providerId)?.operation.id === view.operation.id;
  }
  return false;
}

export function openProposals(view: OperationView): Proposal[] {
  return view.proposals.filter(
    (item) => (item.status === "PROPOSED" || item.status === "APPROVED") && item.operationVersion === view.operation.version,
  );
}

export function eventText(event: WorkflowEvent, summary: Summary): string {
  const payload = event.payload ?? {};
  const view = summary.operations.find((item) => item.operation.id === event.operationId);
  const who = view ? operationTitle(view) : "";
  const prefix = who ? `${who}: ` : "";
  switch (event.eventType) {
    case "WORKFLOW_CREATED":
      return "Trip created";
    case "COMMITMENT_CREATED":
      return `${providerName(String(payload.providerId))}: terms proposed for ${money(Number(payload.amountMinor))}`;
    case "COMMITMENT_ACCEPTED":
      return `${providerName(String(payload.providerId))}: terms accepted for ${money(Number(payload.amountMinor))}`;
    case "OPERATION_CREATED":
      return `${prefix}operation recorded`;
    case "OPERATION_DUPLICATE_OBSERVED":
      return `${prefix}duplicate request ignored, original operation reused`;
    case "OPERATION_TRANSITIONED":
      return `${prefix}${label(String(payload.from))} → ${label(String(payload.to))}`;
    case "OPERATION_OUTCOME_RECORDED":
      return `${prefix}outcome ${label(String(payload.outcome)).toLowerCase()}${payload.reason ? ` (${String(payload.reason)})` : ""}`;
    case "OPERATION_OUTCOME_DECIDED":
    case "RECONCILIATION_COMPLETED":
      return `${prefix}${event.eventType === "RECONCILIATION_COMPLETED" ? "check finished" : "decision"}: ${label(String(payload.decision))}`;
    case "RECONCILIATION_STARTED":
      return `${prefix}checking with the provider`;
    case "RECOVERY_PROPOSAL_CREATED":
      return `${prefix}${label(String(payload.type))} option proposed`;
    case "RECOVERY_PROPOSAL_APPROVED":
      return `${prefix}${label(String(payload.type))} approved`;
    case "RECOVERY_PROPOSAL_REJECTED":
      return `${prefix}${label(String(payload.type))} rejected`;
    case "RECOVERY_PROPOSAL_EXECUTED":
      return `${prefix}approved ${label(String(payload.type)).toLowerCase()} started`;
    case "RECOVERY_PROPOSAL_STALE":
      return `${prefix}proposal went out of date`;
    case "PROVIDER_RECEIPT_RECEIVED":
      return `${prefix}receipt received`;
    case "RECEIPT_VERIFIED":
      return `${prefix}receipt verified`;
    case "RECEIPT_REJECTED":
      return `${prefix}receipt failed verification`;
    case "PROVIDER_STATUS_VERIFIED":
      return `${prefix}status statement verified`;
    case "PROVIDER_STATUS_REJECTED":
      return `${prefix}status statement failed verification`;
    case "EVIDENCE_CONFLICT_DETECTED":
      return `${prefix}conflicting evidence detected`;
    default:
      return `${prefix}${label(event.eventType)}`;
  }
}

export function buildReport(summary: Summary, events: WorkflowEvent[], trip: TripDetails) {
  const bookings = summary.operations.filter((item) => item.operation.operationType === "create_booking");
  return {
    format: "afterstate.trip-report.v1",
    generatedAt: new Date().toISOString(),
    simulated: true,
    workflow: summary.workflow,
    trip,
    health: tripHealth(summary, trip),
    confirmedTotalMinor: summary.workflow.confirmedTotalMinor,
    itinerary: bookings
      .filter((item) => item.operation.status === "SUCCEEDED" && !item.cancelled)
      .map((item) => ({
        providerId: item.operation.providerId,
        providerOrigin: spec(item.operation.providerId).origin,
        bookingReference: item.operation.providerOperationId,
        request: requestFromTerms(item.commitment.terms),
        amountMinor: item.commitment.amountMinor,
        currency: item.commitment.currency,
        needsReview: item.needsReview,
      })),
    unresolvedOperationIds: summary.unresolvedOperationIds,
    operations: summary.operations.map(({ operation, commitment, cancelled, needsReview, reviewReasons }) => ({
      operation,
      commitment,
      cancelled,
      needsReview,
      reviewReasons,
    })),
    evidence: summary.operations.flatMap((item) => item.evidence),
    recoveryDecisions: summary.operations.flatMap((item) => item.proposals),
    events,
  };
}

const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;

/** Keeps only well-formed catalog entries from a provider. */
export function readCatalog(state: unknown, provider: ProviderSpec): Service[] {
  const value = state as { providerId?: unknown; services?: unknown } | null;
  if (!value || value.providerId !== provider.id || !Array.isArray(value.services)) {
    throw new Error(`${provider.name} returned an unreadable catalog.`);
  }
  return value.services
    .filter(
      (item: Service) =>
        item &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        isCount(item.amountMinor) &&
        item.currency === "INR" &&
        isCount(capacity(item)) &&
        (provider.id !== "coaststay" || isCount(item.nights)),
    )
    .slice(0, 20);
}

/** Rejects a quote that does not describe exactly what was asked. */
export function checkQuote(raw: unknown, request: BookingRequest, provider: ProviderSpec): Quote {
  const quote = raw as (Quote & Record<string, unknown>) | null;
  if (!quote || typeof quote !== "object") throw new Error(`${provider.name} returned an unreadable quote.`);
  if (quote.ok !== true) throw new Error(typeof quote.reason === "string" ? quote.reason.slice(0, 200) : `${provider.name} could not quote this.`);
  const same = Object.entries(request).every(([key, value]) => quote[key] === value);
  if (!same || !isCount(quote.amountMinor) || quote.currency !== "INR" || typeof quote.serviceName !== "string") {
    throw new Error(`${provider.name} returned a quote that does not match the request.`);
  }
  return quote;
}
