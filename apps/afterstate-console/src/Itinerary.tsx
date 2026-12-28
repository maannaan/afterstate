import { Badge, EvidenceList, Timeline } from "./components";
import { buildReport, describeRequest, displayStatus, label, money, operationTitle, providerName, spec, time, tripHealth } from "./model";
import type { Evidence, Summary, TripDetails, WorkflowEvent } from "./types";

export function Itinerary({
  summary,
  events,
  trip,
  onEvidence,
}: {
  summary: Summary;
  events: WorkflowEvent[];
  trip: TripDetails;
  onEvidence: (evidence: Evidence) => void;
}) {
  const { workflow } = summary;
  const bookings = summary.operations.filter((item) => item.operation.operationType === "create_booking");
  const confirmed = bookings.filter((item) => item.operation.status === "SUCCEEDED" && !item.cancelled);
  const unresolved = summary.operations.filter((item) => summary.unresolvedOperationIds.includes(item.operation.id));
  const missing = trip.included.filter((id) => !bookings.some((item) => item.operation.providerId === id));
  const receipts = summary.operations.flatMap((item) => item.evidence.filter((evidence) => evidence.evidenceType === "PROVIDER_RECEIPT"));
  const decisions = summary.operations.flatMap((item) => item.proposals.filter((proposal) => proposal.requiresApproval && proposal.status !== "PROPOSED"));

  function download() {
    const blob = new Blob([JSON.stringify(buildReport(summary, events, trip), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `afterstate-${workflow.id}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section aria-labelledby="itinerary-heading">
      <div className="row between">
        <h2 id="itinerary-heading">Itinerary and evidence report</h2>
        <button type="button" className="primary" onClick={download}>
          Download JSON report
        </button>
      </div>
      <div className="card">
        <div className="row between">
          <h3>
            {workflow.destination} · {workflow.startDate} to {workflow.endDate}
          </h3>
          <Badge status={tripHealth(summary, trip)} />
        </div>
        <p className="muted">
          {trip.travellers} traveller{trip.travellers === 1 ? "" : "s"}
          {trip.notes ? ` · ${trip.notes}` : ""} · Simulated bookings only
        </p>
        {confirmed.length === 0 ? (
          <p className="muted">No bookings are confirmed yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Details</th>
                <th>Reference</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {confirmed.map((item) => (
                <tr key={item.operation.id}>
                  <td>
                    {spec(item.operation.providerId).kind} · {providerName(item.operation.providerId)}
                    {item.needsReview && (
                      <>
                        {" "}
                        <Badge status="MANUAL_REVIEW" />
                      </>
                    )}
                  </td>
                  <td>{describeRequest(item.commitment.terms)}</td>
                  <td>
                    <code>{item.operation.providerOperationId}</code>
                  </td>
                  <td className="num">{money(item.commitment.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="total" data-testid="confirmed-total">
          Total confirmed cost: <strong>{money(workflow.confirmedTotalMinor)}</strong> of {money(workflow.budgetMinor)} budget
        </p>
        {missing.length > 0 && <p className="muted">Not booked yet: {missing.map(providerName).join(", ")}.</p>}
      </div>

      <div className="grid two">
        <div className="card">
          <h3>Unresolved operations</h3>
          {unresolved.length === 0 ? (
            <p className="muted">None.</p>
          ) : (
            <ul className="plain">
              {unresolved.map((item) => (
                <li key={item.operation.id}>
                  {operationTitle(item)} <Badge status={displayStatus(item)} />
                </li>
              ))}
            </ul>
          )}
          <h3>Recovery decisions</h3>
          {decisions.length === 0 ? (
            <p className="muted">No recovery decisions were made.</p>
          ) : (
            <ul className="plain">
              {decisions.map((proposal) => (
                <li key={proposal.id}>
                  <Badge status={proposal.status} /> {label(proposal.type)} with {providerName(proposal.action.providerId)}:{" "}
                  {describeRequest(proposal.action.request)} · {money(proposal.estimatedCostMinor)}
                  <div className="muted small">{time(proposal.updatedAt)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="card">
          <h3>Provider receipts</h3>
          {receipts.length === 0 ? (
            <p className="muted">No receipts yet.</p>
          ) : (
            summary.operations
              .filter((item) => item.evidence.some((evidence) => evidence.evidenceType === "PROVIDER_RECEIPT"))
              .map((item) => (
                <div key={item.operation.id}>
                  <h4>{operationTitle(item)}</h4>
                  <EvidenceList evidence={item.evidence.filter((evidence) => evidence.evidenceType === "PROVIDER_RECEIPT")} onOpen={onEvidence} />
                </div>
              ))
          )}
        </div>
      </div>
      <div className="card">
        <h3>Event timeline</h3>
        <Timeline events={events} summary={summary} />
      </div>
    </section>
  );
}
