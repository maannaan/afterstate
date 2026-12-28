import { useEffect, useRef, type ReactNode } from "react";
import { eventText, evidencePayload, evidenceTitle, label, money, providerName, time, tone } from "./model";
import type { Evidence, Summary, WorkflowEvent } from "./types";

export function Badge({ status, children }: { status: string; children?: ReactNode }) {
  return <span className={`badge ${tone(status)}`}>{children ?? label(status)}</span>;
}

export function Facts({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="facts">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function EvidenceList({ evidence, onOpen }: { evidence: Evidence[]; onOpen: (evidence: Evidence) => void }) {
  if (evidence.length === 0) return <p className="muted">No evidence has been recorded yet.</p>;
  return (
    <ul className="evidence-list">
      {evidence.map((item) => (
        <li key={item.id}>
          <button type="button" className="link" onClick={() => onOpen(item)}>
            {evidenceTitle(item)}
          </button>
          <Badge status={item.verificationStatus} />
          <span className="muted small">{time(item.observedAt ?? item.receivedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

export function EvidencePanel({ evidence, summary, onClose }: { evidence: Evidence; summary: Summary; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const payload = evidencePayload(evidence);
  const view = summary.operations.find((item) => item.operation.id === evidence.operationId);
  const text = (key: string) => (payload[key] === null || payload[key] === undefined ? "—" : String(payload[key]));
  const match = (actual: unknown, expected: unknown) => (
    <span className={actual === expected ? "match" : "mismatch"}>{actual === expected ? "Matches" : "Does not match"}</span>
  );
  return (
    <dialog ref={ref} className="evidence-panel" aria-labelledby="evidence-heading" onCancel={onClose}>
      <div className="row between">
        <h2 id="evidence-heading">{evidenceTitle(evidence)}</h2>
        <button type="button" onClick={onClose} autoFocus>
          Close
        </button>
      </div>
      <p>
        <Badge status={evidence.verificationStatus} />{" "}
        {evidence.verificationStatus === "VERIFIED"
          ? `Signed by ${providerName(evidence.providerId)} and bound to this exact operation.`
          : evidence.verificationStatus === "INVALID"
            ? "This evidence failed verification and cannot confirm anything."
            : "This is an unsigned observation and cannot confirm anything."}
      </p>
      {evidence.verificationReasons.length > 0 && (
        <ul className="reasons">
          {evidence.verificationReasons.map((reason, index) => (
            <li key={`${reason.code}-${index}`}>
              <code>{reason.code}</code> {reason.message}
            </li>
          ))}
        </ul>
      )}
      <Facts
        items={[
          ["Provider", providerName(evidence.providerId)],
          ["Booking reference", text("provider_operation_id")],
          ["Status", text("operation_status")],
          [
            "Amount",
            typeof payload.amount_minor === "number" ? (
              <>
                {money(payload.amount_minor, String(payload.currency ?? "INR"))} {view && match(payload.amount_minor, view.commitment.amountMinor)}
              </>
            ) : (
              "—"
            ),
          ],
          ["Terms hash", <><code>{text("terms_hash")}</code> {view && match(payload.terms_hash, view.commitment.termsHash)}</>],
          ["Request hash", <><code>{text("request_hash")}</code> {view && match(payload.request_hash, view.operation.requestHash)}</>],
          ["Idempotency key", <code>{text("idempotency_key")}</code>],
          ["Operation", <code>{evidence.operationId}</code>],
          ["Signing key", <code>{evidence.keyId ?? "—"}</code>],
          ["Signature", <code>{evidence.signature ?? "—"}</code>],
          ["Observed", time(evidence.observedAt)],
          ["Received", time(evidence.receivedAt)],
          ["Submitted by", evidence.submittedBy],
        ]}
      />
      <details>
        <summary>Raw signed envelope</summary>
        <pre>{JSON.stringify(evidence.receiptPayload, null, 2)}</pre>
      </details>
    </dialog>
  );
}

export function Timeline({ events, summary, limit }: { events: WorkflowEvent[]; summary: Summary; limit?: number }) {
  const ordered = [...events].reverse();
  const shown = limit ? ordered.slice(0, limit) : ordered;
  if (shown.length === 0) return <p className="muted">Nothing has happened yet.</p>;
  return (
    <ol className="timeline">
      {shown.map((event) => (
        <li key={event.id}>
          <span className="timeline-text">{eventText(event, summary)}</span>
          <span className="muted small">
            #{event.sequence} · {time(event.createdAt)} · {event.actor}
          </span>
        </li>
      ))}
    </ol>
  );
}
