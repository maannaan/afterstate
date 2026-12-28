import { useCallback, useEffect, useRef, useState } from "react";
import { ORIGINS } from "./origins";
import { API_BASE, ApiError, api, selectWorkflow, type OutcomeBody } from "./api";
import { discoverProvider, openWriteSession, preloadBridge, readAction, type ProviderConnection } from "./bridge";
import { Badge, EvidencePanel, Facts, Timeline } from "./components";
import { Itinerary } from "./Itinerary";
import {
  PROVIDERS,
  bookingRequest,
  checkQuote,
  capacity,
  chooseService,
  committedTotal,
  currentBooking,
  describeRequest,
  displayStatus,
  evidenceTitle,
  explain,
  fits,
  label,
  money,
  needsAttention,
  nightsBetween,
  operationTitle,
  outcomeFor,
  outcomeForError,
  providerName,
  readCatalog,
  requestFromTerms,
  spec,
  tripHealth,
  writeAction,
  type ProviderSpec,
} from "./model";
import { Recovery } from "./Recovery";
import { TripForm, type TripInput } from "./TripForm";
import type {
  BookingRequest,
  Commitment,
  Evidence,
  Operation,
  OperationView,
  Proposal,
  ProviderId,
  ProviderRecord,
  Quote,
  RecoveryResult,
  Service,
  Summary,
  TripDetails,
  Workflow,
  WorkflowEvent,
} from "./types";

type Tab = "trip" | "providers" | "execution" | "recovery" | "itinerary";
const TABS: Array<[Tab, string]> = [
  ["trip", "Trip"],
  ["providers", "Providers"],
  ["execution", "Execution"],
  ["recovery", "Recovery"],
  ["itinerary", "Itinerary"],
];

type Consent = {
  status: "PENDING" | "CONNECTING" | "GRANTED" | "DECLINED";
  connection?: ProviderConnection;
  services: Service[];
  selected?: string;
  error?: string;
  offer?: { commitment: Commitment; request: BookingRequest; quote: Quote };
};

const NO_CONSENT: Consent = { status: "PENDING", services: [] };

const FAULTS: Array<[string, string]> = [
  ["DROP_REQUEST", "Lose the next request"],
  ["DROP_RESPONSE", "Lose the next response"],
  ["REJECT_NEXT", "Reject the next booking"],
  ["STATUS_UNAVAILABLE", "Status service down"],
  ["CONTRADICTORY_STATUS", "Contradictory status"],
  ["INVALID_SIGNATURE", "Invalid signature"],
  ["MISMATCHED_AMOUNT", "Mismatched amount"],
  ["CLEAR", "Clear faults"],
];

function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStore(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is optional.
  }
}

function consoleUser(): string {
  const existing = readStore<string | null>("afterstate.user", null);
  if (existing) return existing;
  const id = `console-${crypto.randomUUID()}`;
  writeStore("afterstate.user", id);
  return id;
}

function tripFor(summary: Summary): TripDetails {
  const stored = readStore<TripDetails | null>(`afterstate.trip.${summary.workflow.id}`, null);
  if (stored) return stored;
  const terms = summary.operations.find((item) => item.operation.operationType === "create_booking")?.commitment.terms ?? {};
  return {
    travellers: Number(terms.passengerCount ?? terms.guestCount ?? 2),
    preference: "recommended",
    included: PROVIDERS.map((item) => item.id),
    notes: "",
  };
}

const INFLIGHT_KEY = "afterstate.inflight";

function inflight(): string | null {
  try {
    return sessionStorage.getItem(INFLIGHT_KEY);
  } catch {
    return null;
  }
}

function setInflight(id: string | null) {
  try {
    if (id) sessionStorage.setItem(INFLIGHT_KEY, id);
    else sessionStorage.removeItem(INFLIGHT_KEY);
  } catch {
    // Storage is optional.
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const [userId] = useState(consoleUser);
  const [backend, setBackend] = useState<"checking" | "online" | "offline">("checking");
  const [registry, setRegistry] = useState<ProviderRecord[]>([]);
  const [demo, setDemo] = useState(false);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [events, setEvents] = useState<WorkflowEvent[]>([]);
  const [trip, setTrip] = useState<TripDetails | null>(null);
  const [tab, setTab] = useState<Tab>("trip");
  const [consent, setConsent] = useState<Partial<Record<ProviderId, Consent>>>({});
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "good" | "warn" | "bad" | "info"; text: string } | null>(null);
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [pending, setPending] = useState<Record<string, OutcomeBody>>(() => readStore("afterstate.pending", {}));
  const [faults, setFaults] = useState<Record<string, string[]>>({});
  const lock = useRef(false);

  const load = useCallback(async (id: string) => {
    selectWorkflow(id);
    const [nextSummary, nextEvents] = await Promise.all([api.summary(id), api.events(id)]);
    setSummary(nextSummary);
    setEvents(nextEvents);
    setTrip(tripFor(nextSummary));
    setWorkflows((current) => current.map((item) => (item.id === id ? nextSummary.workflow : item)));
    return nextSummary;
  }, []);

  const connectBackend = useCallback(async () => {
    setBackend("checking");
    try {
      const [providers, list, demoState] = await Promise.all([api.providers(), api.workflows(), api.demo()]);
      const mine = list.filter((item) => item.userId === userId);
      setRegistry(providers);
      setWorkflows(mine);
      setDemo(demoState.faults);
      setBackend("online");
      const saved = readStore<string | null>("afterstate.current", null);
      if (saved && mine.some((item) => item.id === saved)) {
        const loaded = await load(saved);
        setTab(loaded.operations.length > 0 ? "execution" : "providers");
        await recoverInterrupted(loaded);
      }
    } catch {
      setBackend("offline");
    }
  }, [load, userId]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    preloadBridge();
    void connectBackend();
  }, [connectBackend]);

  useEffect(() => {
    const host = window as unknown as { __afterstateConsole?: unknown };
    host.__afterstateConsole =
      summary && trip
        ? {
            workflowId: summary.workflow.id,
            destination: summary.workflow.destination,
            startDate: summary.workflow.startDate,
            endDate: summary.workflow.endDate,
            travellers: trip.travellers,
            budgetMinor: summary.workflow.budgetMinor,
            confirmedTotalMinor: summary.workflow.confirmedTotalMinor,
            health: tripHealth(summary, trip),
            operations: summary.operations.map((item) => ({
              providerId: item.operation.providerId,
              operationType: item.operation.operationType,
              status: displayStatus(item),
              amountMinor: item.commitment.amountMinor,
            })),
          }
        : null;
  }, [summary, trip]);

  function savePending(operationId: string, body: OutcomeBody | null) {
    setPending((current) => {
      const next = { ...current };
      if (body) next[operationId] = body;
      else delete next[operationId];
      writeStore("afterstate.pending", next);
      return next;
    });
  }

  async function run(task: () => Promise<void>, workflowId = summary?.workflow.id) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await task();
    } catch (error) {
      setNotice({ kind: "bad", text: message(error) });
    } finally {
      if (workflowId) await load(workflowId).catch(() => undefined);
      lock.current = false;
      setBusy(false);
      setRunning(null);
    }
  }

  function go(next: Tab) {
    setTab(next);
    setNotice(null);
  }

  function createTrip(input: TripInput) {
    void run(async () => {
      const workflow = await api.createWorkflow({
        userId,
        workflowType: "GOA_TRIP",
        destination: input.destination,
        startDate: input.startDate,
        endDate: input.endDate,
        currency: "INR",
        budgetMinor: input.budgetMinor,
      });
      writeStore(`afterstate.trip.${workflow.id}`, input.details);
      writeStore("afterstate.current", workflow.id);
      setWorkflows((current) => [...current, workflow]);
      setConsent({});
      await load(workflow.id);
      setTab("providers");
    }, "");
  }

  function openTrip(id: string) {
    void run(async () => {
      const loaded = await load(id);
      writeStore("afterstate.current", id);
      setConsent({});
      setTab(loaded.operations.length > 0 ? "execution" : "providers");
    }, "");
  }

  function patchConsent(id: ProviderId, patch: Partial<Consent>) {
    setConsent((current) => ({ ...current, [id]: { ...(current[id] ?? NO_CONSENT), ...patch } }));
  }

  async function allow(provider: ProviderSpec) {
    if (!summary || !trip) return;
    patchConsent(provider.id, { status: "CONNECTING", error: undefined });
    try {
      const connection = await discoverProvider(provider.origin, provider.network, ["get_provider_state", "quote_service", provider.bookAction]);
      const services = readCatalog(await readAction<unknown>(connection, "get_provider_state", {}), provider);
      patchConsent(provider.id, {
        status: "GRANTED",
        connection,
        services,
        selected: chooseService(provider, services, trip, summary.workflow)?.id,
      });
    } catch (error) {
      patchConsent(provider.id, { status: "PENDING", error: message(error) });
    }
  }

  function quote(provider: ProviderSpec) {
    const current = consent[provider.id];
    const service = current?.services.find((item) => item.id === current.selected);
    if (!summary || !trip || !current?.connection || !service) return;
    const connection = current.connection;
    void run(async () => {
      const request = bookingRequest(provider, service, summary.workflow, trip.travellers);
      const result = checkQuote(await readAction<unknown>(connection, "quote_service", request), request, provider);
      const remaining = summary.workflow.budgetMinor - committedTotal(summary);
      if (result.amountMinor > remaining) {
        throw new Error(`${result.serviceName} costs ${money(result.amountMinor)}, more than the ${money(remaining)} left in the budget.`);
      }
      const commitment = await api.createCommitment(summary.workflow.id, {
        providerId: provider.id,
        operationType: "create_booking",
        terms: { ...request, providerId: provider.id, operationType: "create_booking", amountMinor: result.amountMinor, currency: result.currency },
        currency: result.currency,
        amountMinor: result.amountMinor,
      });
      patchConsent(provider.id, { offer: { commitment, request, quote: result } });
    });
  }

  function accept(provider: ProviderSpec) {
    const offer = consent[provider.id]?.offer;
    if (!summary || !offer) return;
    void run(async () => {
      const remaining = summary.workflow.budgetMinor - committedTotal(summary);
      if (offer.quote.amountMinor > remaining) throw new Error("These terms no longer fit the remaining budget.");
      const accepted = await api.acceptCommitment(offer.commitment);
      const operation = await api.createOperation(summary.workflow.id, {
        providerId: provider.id,
        operationType: "create_booking",
        idempotencyKey: `as_${crypto.randomUUID()}`,
        commitmentId: accepted.id,
        request: offer.request,
      });
      patchConsent(provider.id, { offer: undefined });
      if (operation.status === "PROPOSED") await api.transition(operation, "AUTHORIZED");
      setNotice({ kind: "info", text: `Terms with ${provider.name} accepted. Confirm the booking from the Execution tab.` });
    });
  }

  async function afterResult(result: RecoveryResult) {
    const name = providerName(result.operation.providerId);
    const status = result.operation.status;
    const why = result.decision.reasons.map(explain).join(" ");
    if (status === "FAILED" || status === "UNKNOWN" || status === "MANUAL_REVIEW") {
      await api.proposals(result.operation.id).catch(() => undefined);
    }
    if (result.decision.decision === "MANUAL_REVIEW" || status === "MANUAL_REVIEW") {
      setNotice({ kind: "bad", text: `${name}: manual review needed. ${why}` });
    } else if (status === "SUCCEEDED") {
      const verb = result.operation.operationType === "cancel_booking" ? "cancellation confirmed" : "booking confirmed";
      setNotice({ kind: "good", text: `${name}: ${verb} (${result.operation.providerOperationId}). ${why}` });
    } else if (status === "FAILED") {
      setNotice({ kind: "bad", text: `${name}: request failed. ${why}` });
    } else {
      setNotice({ kind: "warn", text: `${name}: outcome unknown. ${why}` });
    }
  }

  async function record(operationId: string, body: OutcomeBody) {
    savePending(operationId, body);
    try {
      const result = await api.outcome(operationId, body);
      savePending(operationId, null);
      await afterResult(result);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        savePending(operationId, null);
        const current = await api.operation(operationId);
        if (current.status !== "UNKNOWN") throw error;
        // The result arrived after the operation was already marked unknown.
        if (body.outcome === "RESPONSE" && body.receipt) await api.submitReceipt(operationId, body.receipt).catch(() => undefined);
        await afterResult(await api.reconcile(current));
        return;
      }
      throw new Error(`The provider's result could not be saved yet. ${message(error)} Use "Save result" to try again.`);
    }
  }

  /** Finishes work this tab left behind when it was reloaded mid-write. */
  async function recoverInterrupted(loaded: Summary) {
    const saved = readStore<Record<string, OutcomeBody>>("afterstate.pending", {});
    const interrupted = inflight();
    const targets = loaded.operations.filter(
      (item) => saved[item.operation.id] || (item.operation.id === interrupted && item.operation.status === "EXECUTING"),
    );
    if (targets.length === 0) {
      if (interrupted) setInflight(null);
      return;
    }
    await run(async () => {
      for (const { operation } of targets) {
        const body = saved[operation.id];
        if (body) {
          if (operation.status === "EXECUTING" || operation.status === "UNKNOWN") await record(operation.id, body);
          else savePending(operation.id, null);
        } else {
          await record(operation.id, {
            expectedVersion: operation.version,
            outcome: "TIMEOUT",
            reason: "The console was reloaded before the provider answered.",
          });
        }
      }
      setInflight(null);
    }, loaded.workflow.id);
  }

  function write(view: OperationView) {
    const provider = spec(view.operation.providerId);
    const connection = consent[provider.id]?.connection;
    if (!connection || lock.current) return;
    const action = writeAction(view.operation, view.commitment);
    const opening = openWriteSession(connection);
    opening.catch(() => undefined);
    void run(async () => {
      setRunning(view.operation.id);
      const session = await opening;
      try {
        let operation: Operation = view.operation;
        if (operation.status === "PROPOSED") operation = await api.transition(operation, "AUTHORIZED");
        operation = await api.transition(operation, "EXECUTING");
        setInflight(operation.id);
        await load(operation.workflowId).catch(() => undefined);
        let body: OutcomeBody;
        try {
          body = outcomeFor(operation, await session.execute(action.name, action.args));
        } catch (error) {
          body = outcomeForError(operation, error);
        }
        session.close();
        savePending(operation.id, body);
        setInflight(null);
        await record(operation.id, body);
      } finally {
        session.close();
      }
    });
  }

  function markInterrupted(view: OperationView) {
    void run(() =>
      record(view.operation.id, {
        expectedVersion: view.operation.version,
        outcome: "TIMEOUT",
        reason: "The console was closed or reloaded before the provider answered.",
      }),
    );
  }

  function reconcile(view: OperationView) {
    void run(async () => {
      const result = await api.reconcile(view.operation);
      await afterResult(result);
    });
  }

  function findOptions(view: OperationView) {
    void run(async () => {
      const proposals = await api.proposals(view.operation.id);
      const usable = proposals.filter((item) => item.requiresApproval && (item.status === "PROPOSED" || item.status === "APPROVED"));
      if (usable.length > 0) return;
      if (proposals.some((item) => item.requiresApproval)) {
        setNotice({ kind: "info", text: "You already decided on these options, and the provider offers nothing new." });
      } else if (view.operation.status === "SUCCEEDED") {
        setNotice({ kind: "warn", text: `${providerName(view.operation.providerId)} offered no cancellation terms.` });
      }
    });
  }

  async function prepare(proposal: Proposal) {
    await api.execute(proposal);
    setNotice({ kind: "info", text: `Approved. Open ${providerName(proposal.action.providerId)} to confirm the action on its own site.` });
  }

  function approve(proposal: Proposal) {
    if (!summary) return;
    void run(async () => {
      const approved = await api.decide(proposal, "approve", summary.workflow.userId);
      await prepare(approved);
    });
  }

  function reject(proposal: Proposal) {
    if (!summary) return;
    void run(async () => {
      await api.decide(proposal, "reject", summary.workflow.userId);
      setNotice({ kind: "info", text: "Proposal rejected. Nothing was sent to the provider." });
    });
  }

  function duplicate(view: OperationView) {
    void run(async () => {
      const again = await api.createOperation(view.operation.workflowId, {
        providerId: view.operation.providerId,
        operationType: view.operation.operationType,
        idempotencyKey: view.operation.idempotencyKey,
        commitmentId: view.commitment.id,
        request: requestFromTerms(view.commitment.terms),
      });
      setNotice({
        kind: "info",
        text: again.duplicate
          ? `Duplicate request recognised. AFTERSTATE reused operation ${again.id} and created nothing new.`
          : `A new operation ${again.id} was created.`,
      });
    });
  }

  function setFault(providerId: string, fault: string) {
    void run(async () => {
      const result = await api.fault(providerId, fault);
      setFaults((current) => ({ ...current, [providerId]: result.faults }));
      setNotice({
        kind: "info",
        text: result.faults.length
          ? `${providerName(providerId)} demo faults: ${result.faults.map(label).join(", ")}.`
          : `${providerName(providerId)} demo faults cleared.`,
      });
    });
  }

  const attentionCount = summary ? summary.operations.filter((item) => needsAttention(item, summary)).length : 0;
  const canWrite = (id: string) => consent[id as ProviderId]?.status === "GRANTED";

  function writeButton(view: OperationView) {
    const provider = spec(view.operation.providerId);
    if (running === view.operation.id) return <p className="muted" role="status">Waiting for {provider.name}'s window…</p>;
    const saved = pending[view.operation.id];
    if (view.operation.status === "EXECUTING") {
      return saved ? (
        <button type="button" className="primary" disabled={busy} onClick={() => void run(() => record(view.operation.id, saved))}>
          Save result
        </button>
      ) : (
        <div>
          <p className="small">This request was sent, but no result was recorded.</p>
          <button type="button" disabled={busy} onClick={() => markInterrupted(view)}>
            Mark as unknown
          </button>
        </div>
      );
    }
    if (view.operation.status !== "AUTHORIZED" && view.operation.status !== "PROPOSED") return null;
    return canWrite(provider.id) ? (
      <button type="button" className="primary" disabled={busy} onClick={() => write(view)}>
        Open {provider.name} to confirm
      </button>
    ) : (
      <button type="button" onClick={() => go("providers")}>
        Allow contact with {provider.name} first
      </button>
    );
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Open Agentic Web · recovery console</p>
          <h1>AFTERSTATE</h1>
          <p className="muted">
            Book with independent providers, keep signed evidence, and recover safely when an answer goes missing.
          </p>
        </div>
        <div className="backend" id="backend-status" role="status">
          <span className={`dot ${backend}`} />
          {backend === "online" ? "Backend online" : backend === "checking" ? "Connecting…" : `Backend offline (${API_BASE})`}
          {backend === "offline" && (
            <button type="button" onClick={() => void connectBackend()}>
              Retry
            </button>
          )}
        </div>
      </header>
      <p className="sim">Simulated providers. No real bookings or payments.</p>

      {location.origin !== ORIGINS.console && (
        <p className="notice warn">
          Providers only accept this console from <a href={`${ORIGINS.console}/`}>{ORIGINS.console}</a>.
        </p>
      )}

      <nav className="tabs" aria-label="Workflow steps">
        {TABS.map(([id, title], index) => (
          <button
            key={id}
            type="button"
            data-tab={id}
            aria-current={tab === id ? "page" : undefined}
            disabled={id !== "trip" && !summary}
            onClick={() => go(id)}
          >
            <span className="step">{index + 1}</span> {title}
            {id === "recovery" && attentionCount > 0 && <span className="count">{attentionCount}</span>}
          </button>
        ))}
      </nav>

      {summary && trip && tab !== "trip" && (
        <div className="tripbar">
          <strong>
            {summary.workflow.destination} · {summary.workflow.startDate} to {summary.workflow.endDate} · {trip.travellers} traveller
            {trip.travellers === 1 ? "" : "s"}
          </strong>
          <span>
            {money(summary.workflow.confirmedTotalMinor)} confirmed / {money(summary.workflow.budgetMinor)}
          </span>
          <Badge status={tripHealth(summary, trip)} />
        </div>
      )}

      {notice && (
        <p className={`notice ${notice.kind}`} role={notice.kind === "bad" ? "alert" : "status"} data-testid="notice">
          {notice.text}
        </p>
      )}

      {tab === "trip" && <TripForm disabled={busy || backend !== "online"} workflows={workflows} onCreate={createTrip} onOpen={openTrip} />}

      {tab === "providers" && summary && trip && (
        <section aria-labelledby="providers-heading">
          <div className="row between">
            <h2 id="providers-heading">Providers and consent</h2>
            <button type="button" className={summary.operations.length > 0 ? "primary" : ""} onClick={() => go("execution")}>
              Go to execution
            </button>
          </div>
          <p className="muted">Each provider is a separate website. AFTERSTATE contacts one only after you allow it.</p>
          <div className="grid three">
            {PROVIDERS.filter((provider) => trip.included.includes(provider.id)).map((provider) => {
              const state = consent[provider.id] ?? NO_CONSENT;
              const record = registry.find((item) => item.id === provider.id);
              const capabilities = state.connection
                ? state.connection.actions.map((action) => action.name)
                : Array.isArray(record?.capabilities)
                  ? (record.capabilities as string[])
                  : [];
              const booking = currentBooking(summary, provider.id);
              const service = state.services.find((item) => item.id === state.selected);
              const tripNights = nightsBetween(summary.workflow.startDate, summary.workflow.endDate);
              return (
                <article key={provider.id} className="card provider" data-provider={provider.id}>
                  <div className="row between">
                    <h3>{provider.name}</h3>
                    <Badge status={state.status}>{state.status === "GRANTED" ? "Consent given" : state.status === "PENDING" ? "No consent" : label(state.status)}</Badge>
                  </div>
                  <Facts
                    items={[
                      ["Origin", <a href={provider.origin} target="_blank" rel="noreferrer">{provider.origin}</a>],
                      ["Network", <code>{state.connection?.network ?? provider.network}</code>],
                      ["Capabilities", capabilities.map(label).join(", ") || "—"],
                      ["Shared", `${provider.shared}, plus operation identifiers when booking`],
                      ["Requested", `Read the catalog and quote one ${provider.kind.toLowerCase()}`],
                    ]}
                  />
                  {state.error && <p className="error" role="alert">{state.error}</p>}
                  {(state.status === "PENDING" || state.status === "DECLINED") && (
                    <div className="row">
                      <button type="button" className="primary" onClick={() => void allow(provider)}>
                        Allow contact
                      </button>
                      {state.status === "PENDING" && (
                        <button type="button" onClick={() => patchConsent(provider.id, { status: "DECLINED" })}>
                          Don't contact
                        </button>
                      )}
                    </div>
                  )}
                  {state.status === "CONNECTING" && <p className="muted">Contacting {provider.origin}…</p>}
                  {state.status === "GRANTED" && (
                    <>
                      {booking ? (
                        <p className="notice info">
                          {describeRequest(booking.commitment.terms)} <Badge status={displayStatus(booking)} />
                        </p>
                      ) : state.offer ? (
                        <div className="offer">
                          <h4>Review terms</h4>
                          <Facts
                            items={[
                              ["Service", state.offer.quote.serviceName],
                              ["Request", describeRequest(state.offer.request)],
                              ["Amount", money(state.offer.quote.amountMinor)],
                              ["Terms hash", <code>{state.offer.commitment.termsHash}</code>],
                            ]}
                          />
                          <div className="row">
                            <button type="button" className="primary" disabled={busy} onClick={() => accept(provider)}>
                              Accept terms
                            </button>
                            <button type="button" disabled={busy} onClick={() => patchConsent(provider.id, { offer: undefined })}>
                              Back
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="offer">
                          <label>
                            {provider.kind}
                            <select value={state.selected ?? ""} onChange={(event) => patchConsent(provider.id, { selected: event.target.value })}>
                              {!state.selected && <option value="">No option fits</option>}
                              {state.services.map((item) => (
                                <option key={item.id} value={item.id} disabled={!fits(item, trip.travellers)}>
                                  {item.id} · {item.name} · {money(item.amountMinor)}
                                  {fits(item, trip.travellers) ? "" : ` (max ${capacity(item)})`}
                                </option>
                              ))}
                            </select>
                          </label>
                          {service?.nights && service.nights !== tripNights && (
                            <p className="small muted">
                              This stay is sold as {service.nights} nights. Your trip is {tripNights} nights.
                            </p>
                          )}
                          <button type="button" className="primary" disabled={busy || !service} onClick={() => quote(provider)}>
                            Get quote
                          </button>
                        </div>
                      )}
                      <button type="button" className="link small" disabled={busy} onClick={() => setConsent((current) => ({ ...current, [provider.id]: NO_CONSENT }))}>
                        Withdraw consent
                      </button>
                    </>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {tab === "execution" && summary && trip && (
        <section aria-labelledby="execution-heading">
          <div className="row between">
            <h2 id="execution-heading">Execution</h2>
            <div className="row">
              <button type="button" disabled={busy} onClick={() => void run(async () => undefined)}>
                Refresh
              </button>
              {attentionCount > 0 ? (
                <button type="button" className="primary" onClick={() => go("recovery")}>
                  Open recovery
                </button>
              ) : (
                <button type="button" onClick={() => go("itinerary")}>
                  View itinerary
                </button>
              )}
            </div>
          </div>
          <div className="grid three">
            {PROVIDERS.filter((provider) => trip.included.includes(provider.id)).map((provider) => {
              const view = currentBooking(summary, provider.id);
              const latest = view?.evidence.at(-1);
              const cancellation = view
                ? summary.operations
                    .filter((item) => item.operation.operationType === "cancel_booking" && item.commitment.terms.originalOperationId === view.operation.id)
                    .at(-1)
                : undefined;
              return (
                <article key={provider.id} className="card provider" data-provider={provider.id} data-status={view ? displayStatus(view) : "NONE"}>
                  <div className="row between">
                    <h3>{provider.name}</h3>
                    {view ? <Badge status={displayStatus(view)} /> : <Badge status="NONE">Not started</Badge>}
                  </div>
                  <p className="muted small">{provider.origin}</p>
                  {view ? (
                    <>
                      <p className="amount">{money(view.commitment.amountMinor)}</p>
                      <Facts
                        items={[
                          ["Booking", describeRequest(view.commitment.terms)],
                          ["Operation", <code>{view.operation.id}</code>],
                          ["Reference", view.operation.providerOperationId ?? "—"],
                          [
                            "Evidence",
                            latest ? (
                              <>
                                <button type="button" className="link" onClick={() => setEvidence(latest)}>
                                  {evidenceTitle(latest)}
                                </button>{" "}
                                <Badge status={latest.verificationStatus} />
                              </>
                            ) : (
                              "None yet"
                            ),
                          ],
                        ]}
                      />
                      {writeButton(view)}
                      {needsAttention(view, summary) && (
                        <button type="button" onClick={() => go("recovery")}>
                          See what happened
                        </button>
                      )}
                      {cancellation && (
                        <div className="offer">
                          <h4>
                            Cancellation <Badge status={displayStatus(cancellation)} />
                          </h4>
                          {writeButton(cancellation)}
                        </div>
                      )}
                    </>
                  ) : (
                    <button type="button" onClick={() => go("providers")}>
                      Choose a {provider.kind.toLowerCase()}
                    </button>
                  )}
                </article>
              );
            })}
          </div>
          <div className="card">
            <h3>Timeline</h3>
            <Timeline events={events} summary={summary} limit={14} />
          </div>
        </section>
      )}

      {tab === "recovery" && summary && (
        <Recovery
          summary={summary}
          events={events}
          actions={{
            busy,
            canWrite,
            reconcile,
            findOptions,
            approve,
            reject,
            start: (proposal) => void run(() => prepare(proposal)),
            write,
            openEvidence: setEvidence,
            goToProviders: () => go("providers"),
          }}
        />
      )}

      {tab === "itinerary" && summary && trip && <Itinerary summary={summary} events={events} trip={trip} onEvidence={setEvidence} />}

      {demo && summary && trip && tab !== "trip" && (
        <details className="card demo">
          <summary>Demo fault controls</summary>
          <p className="muted small">
            {ORIGINS.faultTtlSeconds
              ? `Simulate provider problems. Faults apply to the shared demo provider and clear after ${Math.round(ORIGINS.faultTtlSeconds / 60)} minutes.`
              : "Simulate provider problems. Faults apply to the provider itself and stay until used or cleared. Status faults stay until cleared."}
          </p>
          <div className="grid three">
            {PROVIDERS.filter((provider) => trip.included.includes(provider.id)).map((provider) => {
              const view = currentBooking(summary, provider.id);
              return (
                <div key={provider.id} data-faults={provider.id}>
                  <h4>{provider.name}</h4>
                  <label className="small">
                    Inject fault
                    <select
                      value=""
                      disabled={busy}
                      onChange={(event) => {
                        if (event.target.value) setFault(provider.id, event.target.value);
                      }}
                    >
                      <option value="">Choose a fault…</option>
                      {FAULTS.map(([id, title]) => (
                        <option key={id} value={id}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="small muted">Last set: {faults[provider.id]?.map(label).join(", ") || "none"}</p>
                  {view && (
                    <button type="button" disabled={busy} onClick={() => duplicate(view)} title={operationTitle(view)}>
                      Resend same request
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}

      {evidence && summary && <EvidencePanel evidence={evidence} summary={summary} onClose={() => setEvidence(null)} />}
    </main>
  );
}
