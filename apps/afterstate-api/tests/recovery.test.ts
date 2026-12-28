import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bookingTerms } from "@afterstate/evidence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startSigner } from "../../provider-signers/src/server.mjs";
import { decideRecovery, type PolicyEvidence } from "../src/domain/recovery-policy.js";
import { reconstructWorkflow } from "../src/domain/reconstruct.js";
import { HttpProviderClient, type ProviderClient } from "../src/services/provider-client.js";
import { sampleWorkflow, startTestApi, type TestApi } from "./helpers.js";

const TRIP = {
  skyroute: { request: { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 }, amountMinor: 950000 },
  coaststay: { request: { serviceId: "HT-205", checkInDate: "2027-01-20", nights: 3, guestCount: 2 }, amountMinor: 1500000 },
  movego: { request: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 }, amountMinor: 120000 },
} as const;
type ProviderId = keyof typeof TRIP;

describe("recovery engine", () => {
  let api: TestApi;
  let signers: Record<ProviderId, any>;
  let client: ProviderClient;
  let workflowId: string;

  beforeEach(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-recovery-"));
    signers = {} as Record<ProviderId, any>;
    for (const id of Object.keys(TRIP) as ProviderId[]) {
      signers[id] = await startSigner({ providerId: id, dataDir, port: 0, demoFaults: true });
    }
    const real = new HttpProviderClient(Object.fromEntries(Object.entries(signers).map(([id, s]) => [id, s.url])), 1500);
    client = {
      status: (id, query) => real.status(id, query),
      alternatives: (id, request) => real.alternatives(id, request),
      cancellationQuote: (id, ref) => real.cancellationQuote(id, ref),
    };
    api = await startTestApi(undefined, client);
    for (const [id, signer] of Object.entries(signers)) {
      for (const key of signer.publicKeys().keys) {
        api.store.providerKeys.register({ providerId: id, keyId: key.keyId, algorithm: "Ed25519", publicKeyJwk: key.publicKeyJwk });
      }
    }
    workflowId = (await call("POST", "/api/v1/workflows", { ...sampleWorkflow, budgetMinor: 3500000 })).body.id;
  });

  afterEach(async () => {
    await api.close();
    await Promise.all(Object.values(signers).map((signer) => signer.close()));
  });

  async function call(method: "GET" | "POST", url: string, payload?: unknown) {
    const res = await api.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
    return { status: res.statusCode, body: res.json() };
  }

  async function prepare(providerId: ProviderId) {
    const { request, amountMinor } = TRIP[providerId];
    const terms = bookingTerms({ providerId, operationType: "create_booking", request, amountMinor, currency: "INR" });
    const commitment = (
      await call("POST", `/api/v1/workflows/${workflowId}/commitments`, {
        providerId,
        operationType: "create_booking",
        terms,
        currency: "INR",
        amountMinor,
      })
    ).body;
    await call("POST", `/api/v1/commitments/${commitment.id}/accept`, { expectedVersion: 1, termsHash: commitment.termsHash });
    const created = await call("POST", `/api/v1/workflows/${workflowId}/operations`, {
      providerId,
      operationType: "create_booking",
      idempotencyKey: `as_${randomUUID()}`,
      commitmentId: commitment.id,
      request,
    });
    return { operation: created.body, commitment, request, created };
  }

  async function start(operation: any) {
    let current = operation;
    for (const to of ["AUTHORIZED", "EXECUTING"]) {
      if (current.status === "AUTHORIZED" && to === "AUTHORIZED") continue;
      current = (await call("POST", `/api/v1/operations/${current.id}/transitions`, { to, expectedVersion: current.version })).body;
    }
    return current;
  }

  async function providerWrite(operation: any, commitment: any, request: unknown) {
    const signer = signers[operation.providerId as ProviderId];
    const route = operation.operationType === "cancel_booking" ? "/v1/cancellations" : "/v1/bookings";
    try {
      const res = await fetch(`${signer.url}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: signer.origin },
        body: JSON.stringify({
          workflowId: operation.workflowId,
          commitmentId: commitment.id,
          operationId: operation.id,
          termsHash: commitment.termsHash,
          idempotencyKey: operation.idempotencyKey,
          request,
        }),
      });
      const body = await res.json();
      if (res.status >= 500) return { outcome: "TRANSPORT_ERROR" };
      if (body.ok) return { outcome: "RESPONSE", receipt: body.receipt };
      if (body.statusAttestation) return { outcome: "REJECTED", statusAttestation: body.statusAttestation };
      return { outcome: "REFUSED", reason: body.message };
    } catch {
      return { outcome: "TRANSPORT_ERROR" };
    }
  }

  async function run(operation: any, commitment: any, request: unknown) {
    const executing = await start(operation);
    const outcome = await providerWrite(executing, commitment, request);
    return (await call("POST", `/api/v1/operations/${executing.id}/outcome`, { expectedVersion: executing.version, ...outcome })).body;
  }

  async function book(providerId: ProviderId) {
    const prepared = await prepare(providerId);
    return { ...prepared, result: await run(prepared.operation, prepared.commitment, prepared.request) };
  }

  const reconcile = (operation: any) =>
    call("POST", `/api/v1/operations/${operation.id}/reconcile`, { expectedVersion: operation.version });

  const proposals = async (operation: any) => (await call("POST", `/api/v1/operations/${operation.id}/recovery-proposals`)).body;

  const decide = (proposal: any, verb: "approve" | "reject", userId = sampleWorkflow.userId) =>
    call("POST", `/api/v1/recovery-proposals/${proposal.id}/${verb}`, {
      userId,
      proposalHash: proposal.proposalHash,
      expectedVersion: proposal.version,
    });

  const execute = (proposal: any) =>
    call("POST", `/api/v1/recovery-proposals/${proposal.id}/execute`, {
      proposalHash: proposal.proposalHash,
      expectedVersion: proposal.version,
    });

  it("scenario A: confirms all three bookings from verified receipts", async () => {
    for (const id of Object.keys(TRIP) as ProviderId[]) {
      expect((await book(id)).result.operation.status).toBe("SUCCEEDED");
    }
    const summary = (await call("GET", `/api/v1/workflows/${workflowId}/recovery`)).body;
    expect(summary.health).toBe("COMPLETED");
    expect(summary.workflow.confirmedTotalMinor).toBe(2570000);
  });

  it("scenario C: a dropped response becomes UNKNOWN and reconciles to one confirmed booking", async () => {
    signers.movego.faults.add("DROP_RESPONSE");
    const { result, operation, commitment, request } = await book("movego");
    expect(result.operation.status).toBe("UNKNOWN");
    expect(result.decision.reasons).toEqual(["OUTCOME_TRANSPORT_ERROR"]);
    expect(signers.movego.ledger.entries()).toHaveLength(1);

    const retry = await call("POST", `/api/v1/operations/${operation.id}/transitions`, { to: "EXECUTING", expectedVersion: result.operation.version });
    expect(retry.status).toBe(409);
    const second = await prepare("movego");
    expect(second.created.status).toBe(409);
    expect((await proposals(result.operation)).map((p: any) => p.type)).toEqual(["RECONCILE", "WAIT"]);

    const reconciled = await reconcile(result.operation);
    expect(reconciled.status).toBe(200);
    expect(reconciled.body.operation.status).toBe("SUCCEEDED");
    expect(reconciled.body.decision.decision).toBe("CONFIRM");
    expect(reconciled.body.evidence.every((item: any) => item.verificationStatus === "VERIFIED")).toBe(true);

    const replay = await providerWrite(operation, commitment, request);
    expect(replay.receipt.payload.provider_operation_id).toBe(reconciled.body.operation.providerOperationId);
    expect(signers.movego.ledger.entries()).toHaveLength(1);

    const events = (await call("GET", `/api/v1/workflows/${workflowId}/events`)).body;
    expect(reconstructWorkflow(events).operations[0]?.status).toBe("SUCCEEDED");
    expect(events.map((e: any) => e.eventType)).toContain("RECONCILIATION_COMPLETED");
  });

  it("scenario E: a duplicate request returns the same operation and records the observation", async () => {
    const { operation, commitment, request } = await prepare("movego");
    const again = await call("POST", `/api/v1/workflows/${workflowId}/operations`, {
      providerId: "movego",
      operationType: "create_booking",
      idempotencyKey: operation.idempotencyKey,
      commitmentId: commitment.id,
      request,
    });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(operation.id);
    const events = (await call("GET", `/api/v1/workflows/${workflowId}/events`)).body;
    expect(events.filter((e: any) => e.eventType === "OPERATION_DUPLICATE_OBSERVED")).toHaveLength(1);
  });

  it("keeps UNKNOWN when the provider is unavailable or has no record", async () => {
    const { operation } = await prepare("movego");
    const executing = await start(operation);
    const unknown = (await call("POST", `/api/v1/operations/${operation.id}/outcome`, { expectedVersion: executing.version, outcome: "TIMEOUT" })).body.operation;

    signers.movego.faults.add("STATUS_UNAVAILABLE");
    const down = (await reconcile(unknown)).body;
    expect(down.operation.status).toBe("UNKNOWN");
    expect(down.decision.reasons).toEqual(["PROVIDER_STATUS_UNAVAILABLE"]);

    signers.movego.faults.clear();
    const missing = (await reconcile(down.operation)).body;
    expect(missing.operation.status).toBe("UNKNOWN");
    expect(missing.decision.reasons).toEqual(["STATUS_NOT_FOUND"]);

    const forced = await call("POST", `/api/v1/operations/${operation.id}/transitions`, { to: "RECONCILING", expectedVersion: missing.operation.version });
    const fail = await call("POST", `/api/v1/operations/${operation.id}/transitions`, { to: "FAILED", expectedVersion: forced.body.version });
    expect(fail.body.error).toBe("VERIFIED_REJECTION_REQUIRED");
  });

  it("scenario B: a verified rejection fails and an approved replacement is booked", async () => {
    signers.movego.faults.add("REJECT_NEXT");
    const { result } = await book("movego");
    expect(result.operation.status).toBe("FAILED");
    const [replacement] = await proposals(result.operation);
    expect(replacement.type).toBe("REPLACE");
    expect(replacement.estimatedCostMinor).toBe(180000);

    expect((await execute(replacement)).body.error).toBe("APPROVAL_REQUIRED");
    expect((await decide(replacement, "approve", "someone-else")).status).toBe(403);
    const wrongHash = await call("POST", `/api/v1/recovery-proposals/${replacement.id}/approve`, {
      userId: sampleWorkflow.userId,
      proposalHash: "0".repeat(64),
      expectedVersion: replacement.version,
    });
    expect(wrongHash.body.error).toBe("PROPOSAL_HASH_MISMATCH");

    const approved = (await decide(replacement, "approve")).body;
    const executed = await execute(approved);
    expect(executed.status).toBe(201);
    expect(executed.body.operation.status).toBe("AUTHORIZED");
    expect((await execute(approved)).status).toBe(409);
    const booked = await run(executed.body.operation, executed.body.commitment, replacement.action.request);
    expect(booked.operation.status).toBe("SUCCEEDED");
    expect((await call("GET", `/api/v1/workflows/${workflowId}/recovery`)).body.health).toBe("COMPLETED");
  });

  it("reconciles a lost rejection to FAILED", async () => {
    const { operation, commitment, request } = await prepare("movego");
    const executing = await start(operation);
    signers.movego.faults.add("REJECT_NEXT");
    await providerWrite(executing, commitment, request);
    const unknown = (await call("POST", `/api/v1/operations/${operation.id}/outcome`, { expectedVersion: executing.version, outcome: "TIMEOUT" })).body.operation;
    expect((await reconcile(unknown)).body.operation.status).toBe("FAILED");
  });

  it("scenario D: contradictory evidence goes to manual review", async () => {
    const { operation, commitment, request } = await prepare("skyroute");
    const executing = await start(operation);
    const written = await providerWrite(executing, commitment, request);
    await call("POST", `/api/v1/operations/${operation.id}/evidence`, { evidenceType: "PROVIDER_RECEIPT", receipt: written.receipt });
    const unknown = (await call("POST", `/api/v1/operations/${operation.id}/outcome`, { expectedVersion: executing.version, outcome: "TIMEOUT" })).body.operation;
    signers.skyroute.faults.add("CONTRADICTORY_STATUS");
    const reviewed = (await reconcile(unknown)).body;
    expect(reviewed.operation.status).toBe("MANUAL_REVIEW");
    expect(reviewed.decision.reasons).toContain("CONTRADICTORY_STATUS");
    expect((await proposals(reviewed.operation)).map((p: any) => p.type)).toEqual(["MANUAL_REVIEW"]);
    const evidence = (await call("GET", `/api/v1/operations/${operation.id}/evidence`)).body;
    expect(evidence).toHaveLength(2);
  });

  it("flags a contradiction found after success without rewriting history", async () => {
    const { result } = await book("skyroute");
    signers.skyroute.faults.add("CONTRADICTORY_STATUS");
    const checked = (await reconcile(result.operation)).body;
    expect(checked.operation.status).toBe("SUCCEEDED");
    expect(checked.decision.decision).toBe("MANUAL_REVIEW");
    expect((await call("GET", `/api/v1/workflows/${workflowId}/recovery`)).body.health).toBe("MANUAL_REVIEW");
  });

  for (const fault of ["INVALID_SIGNATURE", "MISMATCHED_AMOUNT"]) {
    it(`${fault} sends the operation to manual review`, async () => {
      signers.coaststay.faults.add(fault);
      const { result } = await book("coaststay");
      expect(result.operation.status).toBe("MANUAL_REVIEW");
      expect(result.evidence[0].verificationStatus).toBe("INVALID");
    });
  }

  it("cancellation needs approval and runs as a separate operation", async () => {
    const { result } = await book("skyroute");
    const [cancel] = await proposals(result.operation);
    expect(cancel.type).toBe("CANCEL");
    expect(cancel.estimatedRefundMinor).toBe(900000);

    const direct = (
      await call("POST", `/api/v1/workflows/${workflowId}/commitments`, {
        providerId: "skyroute",
        operationType: "cancel_booking",
        terms: cancel.action.terms,
        currency: "INR",
        amountMinor: 50000,
      })
    ).body;
    await call("POST", `/api/v1/commitments/${direct.id}/accept`, { expectedVersion: 1, termsHash: direct.termsHash });
    const bypass = await call("POST", `/api/v1/workflows/${workflowId}/operations`, {
      providerId: "skyroute",
      operationType: "cancel_booking",
      idempotencyKey: "as_bypass_cancel",
      commitmentId: direct.id,
      request: cancel.action.request,
    });
    expect(bypass.body.error).toBe("APPROVAL_REQUIRED");

    const executed = (await execute((await decide(cancel, "approve")).body)).body;
    const done = await run(executed.operation, executed.commitment, cancel.action.request);
    expect(done.operation.status).toBe("SUCCEEDED");
    const summary = (await call("GET", `/api/v1/workflows/${workflowId}/recovery`)).body;
    expect(summary.workflow.confirmedTotalMinor).toBe(50000);
    expect(summary.operations[0].operation.status).toBe("SUCCEEDED");
    expect(summary.operations[0].cancelled).toBe(true);
    expect((await reconcile(result.operation)).body.decision.decision).toBe("CONFIRM");
  });

  it("a rejected cancellation does nothing and MoveGo offers none", async () => {
    const sky = await book("skyroute");
    const [cancel] = await proposals(sky.result.operation);
    const rejected = (await decide(cancel, "reject")).body;
    expect((await execute(rejected)).body.error).toBe("APPROVAL_REQUIRED");
    expect(api.store.listWorkflowOperations(workflowId)).toHaveLength(1);
    const move = await book("movego");
    expect(await proposals(move.result.operation)).toEqual([]);
  });

  it("rejects a stale approval when the cancellation fee changes", async () => {
    const { result } = await book("coaststay");
    const [cancel] = await proposals(result.operation);
    const approved = (await decide(cancel, "approve")).body;
    const original = client.cancellationQuote;
    client.cancellationQuote = async (id, ref) => {
      const quote = await original(id, ref);
      return quote && { ...quote, termsHash: "f".repeat(64) };
    };
    expect((await execute(approved)).body.error).toBe("STALE_APPROVAL");
    expect((await call("GET", `/api/v1/operations/${result.operation.id}/recovery-proposals`)).body[0].status).toBe("STALE");
  });

  it("rejects a replayed status attestation", async () => {
    signers.movego.faults.add("DROP_RESPONSE");
    const { result } = await book("movego");
    const original = client.status;
    client.status = async (id, query) => original(id, { ...query, nonce: "n_old" });
    const replayed = (await reconcile(result.operation)).body;
    expect(replayed.operation.status).toBe("MANUAL_REVIEW");
    expect(replayed.evidence[0].rejectionReason).toContain("NONCE_MISMATCH");
  });

  it("allows only one of two concurrent reconciliations", async () => {
    signers.movego.faults.add("DROP_RESPONSE");
    const { result } = await book("movego");
    const both = await Promise.all([reconcile(result.operation), reconcile(result.operation)]);
    expect(both.map((item) => item.status).sort()).toEqual([200, 409]);
    expect(api.store.requireWorkflow(workflowId).confirmedTotalMinor).toBe(120000);
  });

  it("rate limits reconciliation", async () => {
    const { operation } = await prepare("movego");
    const executing = await start(operation);
    let current = (await call("POST", `/api/v1/operations/${operation.id}/outcome`, { expectedVersion: executing.version, outcome: "TIMEOUT" })).body.operation;
    for (let i = 0; i < 10; i += 1) current = (await reconcile(current)).body.operation;
    expect((await reconcile(current)).status).toBe(429);
  });

  it("turns an abandoned EXECUTING write into UNKNOWN", async () => {
    const { operation, commitment, request } = await prepare("coaststay");
    const executing = await start(operation);
    await providerWrite(executing, commitment, request);
    const expired = (await call("POST", `/api/v1/workflows/${workflowId}/expire-stale`, { olderThanMs: 0 })).body;
    expect(expired[0].status).toBe("UNKNOWN");
    expect((await reconcile(expired[0])).body.operation.status).toBe("SUCCEEDED");
  });

  it("requires the admin token to register provider keys", async () => {
    const res = await call("POST", "/api/v1/providers/movego/keys", {});
    expect(res.status).toBe(401);
  });
});

describe("recovery policy", () => {
  const status = (id: string, value: string, at: string): PolicyEvidence => ({
    id,
    kind: "STATUS",
    valid: true,
    providerSigned: true,
    observedAt: at,
    status: { operation_status: value, provider_operation_id: null, receipt_id: null } as any,
  });

  it("ignores a late, older status", () => {
    const decision = decideRecovery({
      operationType: "create_booking",
      history: [status("new", "PROCESSING", "2027-01-01T00:00:02.000Z")],
      current: [status("old", "REJECTED", "2027-01-01T00:00:01.000Z")],
      providerAvailable: true,
    });
    expect(decision.reasons).toEqual(["STALE_STATUS"]);
  });

  it("does not let forged history force review", () => {
    const forged: PolicyEvidence = { id: "x", kind: "RECEIPT", valid: false, providerSigned: false, observedAt: null };
    const decision = decideRecovery({ operationType: "create_booking", history: [forged], current: [], providerAvailable: false });
    expect(decision.decision).toBe("KEEP_UNKNOWN");
  });
});
