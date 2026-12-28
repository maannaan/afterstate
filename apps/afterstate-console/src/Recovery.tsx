import { Badge, EvidenceList, Facts } from "./components";
import {
  describeRequest,
  displayStatus,
  explain,
  label,
  latestDecision,
  latestOutcome,
  money,
  needsAttention,
  openProposals,
  operationTitle,
  providerName,
  spec,
  time,
} from "./model";
import type { Evidence, OperationView, Proposal, Summary, WorkflowEvent } from "./types";

export type RecoveryActions = {
  busy: boolean;
  canWrite: (providerId: string) => boolean;
  reconcile: (view: OperationView) => void;
  findOptions: (view: OperationView) => void;
  approve: (proposal: Proposal) => void;
  reject: (proposal: Proposal) => void;
  start: (proposal: Proposal) => void;
  write: (view: OperationView) => void;
  openEvidence: (evidence: Evidence) => void;
  goToProviders: () => void;
};

const PROPOSAL_TITLES: Record<Proposal["type"], string> = {
  RECONCILE: "Check with the provider",
  WAIT: "Wait",
  REPLACE: "Book a replacement",
  CANCEL: "Cancel this booking",
  MANUAL_REVIEW: "Manual review",
};

function happened(view: OperationView, events: WorkflowEvent[]): string {
  const name = providerName(view.operation.providerId);
  const outcome = latestOutcome(view.operation.id, events);
  const decision = latestDecision(view.operation.id, events);
  const status = displayStatus(view);
  const checked = events.some((event) => event.operationId === view.operation.id && event.eventType === "RECONCILIATION_COMPLETED");
  const detail = outcome?.reason && !checked ? ` Reported: ${outcome.reason}` : "";
  if (status === "MANUAL_REVIEW") {
    const reasons = decision?.decision === "MANUAL_REVIEW" ? decision.reasons : view.reviewReasons;
    return `${reasons.map(explain).join(" ")}${detail}`;
  }
  if (status === "UNKNOWN" || status === "RECONCILING") {
    const reasons = decision?.reasons.length ? decision.reasons : ["OUTCOME_TRANSPORT_ERROR"];
    return `${reasons.map(explain).join(" ")}${detail}`;
  }
  if (status === "FAILED") return `${name} signed a rejection, so this request did not go through.${detail}`;
  if (status === "CANCELLED") return "This booking was cancelled through an approved cancellation.";
  if (status === "SUCCEEDED") return `${name} confirmed this with a verified receipt.`;
  if (status === "AUTHORIZED" || status === "PROPOSED") return `Waiting for you to confirm on ${name}'s own site.`;
  return `${name} is handling this request.`;
}

function uncertain(view: OperationView): string {
  const status = displayStatus(view);
  if (status === "UNKNOWN" || status === "RECONCILING") {
    return view.operation.operationType === "cancel_booking"
      ? "Whether the booking was actually cancelled. Until that is known, no second cancellation is sent."
      : "Whether the provider created this booking. Until that is known, AFTERSTATE blocks any new booking with this provider.";
  }
  if (status === "MANUAL_REVIEW") return "Which statement from the provider is true. Automatic recovery is stopped for this operation.";
  if (status === "FAILED") return "Nothing about this request. The signed rejection settles it.";
  return "Nothing is uncertain.";
}

function ProposalCard({ proposal, actions }: { proposal: Proposal; actions: RecoveryActions }) {
  const name = providerName(proposal.action.providerId);
  return (
    <article className="proposal" data-proposal={proposal.type}>
      <div className="row between">
        <h4>{PROPOSAL_TITLES[proposal.type]}</h4>
        <span className="row">
          <Badge status={proposal.riskLevel}>{label(proposal.riskLevel)} risk</Badge>
          {proposal.status !== "PROPOSED" && <Badge status={proposal.status} />}
        </span>
      </div>
      <p>{proposal.reason}</p>
      <Facts
        items={[
          ["Provider", `${name} (${proposal.action.providerOrigin})`],
          ["Action", describeRequest(proposal.action.request)],
          [proposal.type === "CANCEL" ? "Cancellation fee" : "Expected cost", money(proposal.estimatedCostMinor)],
          ...(proposal.estimatedRefundMinor !== null ? ([["Refund", money(proposal.estimatedRefundMinor)]] as Array<[string, string]>) : []),
          ["Proposal hash", <code>{proposal.proposalHash}</code>],
        ]}
      />
      <div className="row">
        {proposal.status === "PROPOSED" && (
          <>
            <button type="button" className={proposal.type === "CANCEL" ? "danger" : "primary"} disabled={actions.busy} onClick={() => actions.approve(proposal)}>
              Approve
            </button>
            <button type="button" disabled={actions.busy} onClick={() => actions.reject(proposal)}>
              Reject
            </button>
          </>
        )}
        {proposal.status === "APPROVED" && (
          <button type="button" className="primary" disabled={actions.busy} onClick={() => actions.start(proposal)}>
            Prepare approved action
          </button>
        )}
      </div>
    </article>
  );
}

function RecoveryCard({
  view,
  summary,
  events,
  actions,
}: {
  view: OperationView;
  summary: Summary;
  events: WorkflowEvent[];
  actions: RecoveryActions;
}) {
  const provider = spec(view.operation.providerId);
  const status = displayStatus(view);
  const open = openProposals(view);
  const approvals = open.filter((item) => item.requiresApproval);
  const decided = view.proposals.filter((item) => item.requiresApproval && !open.includes(item));
  const results = view.proposals
    .filter((item) => item.resultOperationId)
    .map((item) => summary.operations.find((other) => other.operation.id === item.resultOperationId))
    .filter((item): item is OperationView => Boolean(item && (item.operation.status === "AUTHORIZED" || item.operation.status === "PROPOSED")));
  const canReconcile = ["UNKNOWN", "RECONCILING", "SUCCEEDED"].includes(view.operation.status) && !view.cancelled;
  const noReplacement = status === "FAILED" && open.some((item) => item.type === "MANUAL_REVIEW");
  const pendingCancel = summary.operations.some(
    (item) =>
      item.operation.operationType === "cancel_booking" &&
      item.commitment.terms.originalOperationId === view.operation.id &&
      item.operation.status !== "FAILED",
  );

  return (
    <article className="card recovery-card" data-operation={view.operation.id} data-status={status}>
      <div className="row between">
        <h3>{operationTitle(view)}</h3>
        <Badge status={status} />
      </div>
      <p className="muted small">
        {describeRequest(view.commitment.terms)} · {money(view.commitment.amountMinor)} · <code>{view.operation.id}</code>
      </p>
      <div className="grid two">
        <div>
          <h4>What happened</h4>
          <p>{happened(view, events)}</p>
          <h4>What is uncertain</h4>
          <p>{uncertain(view)}</p>
        </div>
        <div>
          <h4>Supporting evidence</h4>
          <EvidenceList evidence={view.evidence} onOpen={actions.openEvidence} />
        </div>
      </div>

      <h4>Safe actions</h4>
      <div className="row">
        {canReconcile && (
          <button type="button" className={status === "UNKNOWN" ? "primary" : ""} disabled={actions.busy} onClick={() => actions.reconcile(view)}>
            Check with {provider.name}
          </button>
        )}
        {status === "FAILED" && approvals.length === 0 && results.length === 0 && (
          <button type="button" disabled={actions.busy} onClick={() => actions.findOptions(view)}>
            Look for replacements
          </button>
        )}
        {status === "SUCCEEDED" && view.operation.operationType === "create_booking" && provider.cancelAction && !pendingCancel && approvals.length === 0 && (
          <button type="button" disabled={actions.busy} onClick={() => actions.findOptions(view)}>
            Review cancellation
          </button>
        )}
        {status === "UNKNOWN" && <span className="muted small">Or wait. Nothing is retried automatically.</span>}
        {status === "FAILED" && (approvals.length > 0 || results.length > 0) && (
          <span className="muted small">You can leave this booking out of the trip. Nothing else is booked without your approval.</span>
        )}
        {(status === "CANCELLED" || status === "EXECUTING" || status === "AUTHORIZED" || status === "PROPOSED") && (
          <span className="muted small">No safe action is needed here.</span>
        )}
        {status === "MANUAL_REVIEW" && (
          <span className="muted small">
            Review the evidence and contact{" "}
            <a href={provider.origin} target="_blank" rel="noreferrer">
              {provider.name}
            </a>
            .
          </span>
        )}
        {status === "SUCCEEDED" && view.operation.operationType === "create_booking" && !provider.cancelAction && (
          <span className="muted small">{provider.name} does not offer cancellations.</span>
        )}
      </div>

      {noReplacement && <p className="notice warn">No replacement from {provider.name} fits this request and the remaining budget.</p>}

      {approvals.length > 0 && (
        <>
          <h4>Needs your approval</h4>
          <div className="grid two">
            {approvals.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} actions={actions} />
            ))}
          </div>
        </>
      )}

      {results.map((result) => (
        <div key={result.operation.id} className="notice info">
          <p>
            Approved action is ready: {describeRequest(result.commitment.terms)} for {money(result.commitment.amountMinor)}.
          </p>
          {actions.canWrite(result.operation.providerId) ? (
            <button type="button" className="primary" disabled={actions.busy} onClick={() => actions.write(result)}>
              Open {provider.name} to confirm
            </button>
          ) : (
            <button type="button" onClick={actions.goToProviders}>
              Allow contact with {provider.name} first
            </button>
          )}
        </div>
      ))}

      {decided.length > 0 && (
        <details>
          <summary>Earlier decisions ({decided.length})</summary>
          <ul className="plain">
            {decided.map((proposal) => (
              <li key={proposal.id}>
                <Badge status={proposal.status === "PROPOSED" || proposal.status === "APPROVED" ? "STALE" : proposal.status} />{" "}
                {PROPOSAL_TITLES[proposal.type]}: {describeRequest(proposal.action.request)} · {time(proposal.updatedAt)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

export function Recovery({ summary, events, actions }: { summary: Summary; events: WorkflowEvent[]; actions: RecoveryActions }) {
  const attention = summary.operations.filter((view) => needsAttention(view, summary));
  const others = summary.operations.filter(
    (view) =>
      !attention.includes(view) &&
      (view.proposals.some((item) => item.requiresApproval) ||
        (view.operation.status === "SUCCEEDED" && view.operation.operationType === "create_booking" && !view.cancelled)),
  );
  return (
    <section aria-labelledby="recovery-heading">
      <h2 id="recovery-heading">Recovery workspace</h2>
      {attention.length === 0 && <p className="notice good">No operation needs recovery right now.</p>}
      {attention.map((view) => (
        <RecoveryCard key={view.operation.id} view={view} summary={summary} events={events} actions={actions} />
      ))}
      {others.length > 0 && (
        <>
          <h3 className="section-gap">Other bookings</h3>
          {others.map((view) => (
            <RecoveryCard key={view.operation.id} view={view} summary={summary} events={events} actions={actions} />
          ))}
        </>
      )}
    </section>
  );
}
