import http from "node:http";
import type { AddressInfo } from "node:net";
import { buildApp } from "../../apps/afterstate-api/src/app.js";
import { loadConfig } from "../../apps/afterstate-api/src/config.js";
import { openDatabase } from "../../apps/afterstate-api/src/db/client.js";
import { migrate } from "../../apps/afterstate-api/src/db/migrate.js";
import { AfterstateStore } from "../../apps/afterstate-api/src/services/store.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bookingTerms, signReceipt, signStatus } from "../../packages/evidence/src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startSigner } from "../../apps/provider-signers/src/server.mjs";
import { decideRecovery, type PolicyEvidence } from "../../apps/afterstate-api/src/domain/recovery-policy.js";
import { reconstructWorkflow } from "../../apps/afterstate-api/src/domain/reconstruct.js";
import { HttpProviderClient, type ProviderClient } from "../../apps/afterstate-api/src/services/provider-client.js";
import { sampleOperation, sampleWorkflow, startTestApi, type TestApi } from "../../apps/afterstate-api/tests/helpers.js";

const TRIP = {
  skyroute: { request: { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 }, amountMinor: 950000 },
  coaststay: { request: { serviceId: "HT-205", checkInDate: "2027-01-20", nights: 3, guestCount: 2 }, amountMinor: 1500000 },
  movego: { request: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 }, amountMinor: 120000 },
} as const;
type ProviderId = keyof typeof TRIP;

describe("fault injection", () => {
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

  const outcome = (operation: any, body: object) =>
    call("POST", `/api/v1/operations/${operation.id}/outcome`, { expectedVersion: operation.version, ...body });
  const transition = (operation: any, to: string) =>
    call("POST", `/api/v1/operations/${operation.id}/transitions`, { to, expectedVersion: operation.version });
  const summary = async () => (await call("GET", `/api/v1/workflows/${workflowId}/recovery`)).body;
  const keyOf = (id: ProviderId) => signers[id].keystore.privateKey(signers[id].keystore.activeKeyId());

  async function lost(providerId: ProviderId, fault = "DROP_RESPONSE") {
    signers[providerId].faults.add(fault);
    return book(providerId);
  }

  it("FI-01: a request the provider never received stays unknown and is not retried", async () => {
    const { result } = await lost("movego", "DROP_REQUEST");
    expect(result.operation.status).toBe("UNKNOWN");
    expect(signers.movego.ledger.entries()).toHaveLength(0);
    const checked = (await reconcile(result.operation)).body;
    expect(checked.operation.status).toBe("UNKNOWN");
    expect(checked.decision.reasons).toEqual(["STATUS_NOT_FOUND"]);
    expect((await prepare("movego")).created.status).toBe(409);
  });

  it("FI-02: a dropped response reconciles to exactly one booking", async () => {
    const { result } = await lost("skyroute");
    expect(result.operation.status).toBe("UNKNOWN");
    const checked = (await reconcile(result.operation)).body;
    expect(checked.operation.status).toBe("SUCCEEDED");
    expect(signers.skyroute.ledger.entries()).toHaveLength(1);
    expect(api.store.requireWorkflow(workflowId).confirmedTotalMinor).toBe(950000);
  });

  it("FI-03: a definitive rejection fails the operation", async () => {
    signers.movego.faults.add("REJECT_NEXT");
    const { result } = await book("movego");
    expect(result.operation.status).toBe("FAILED");
    expect(result.decision.reasons).toEqual(["VERIFIED_REJECTION"]);
  });

  it("FI-04: an unavailable or unreachable status service keeps the operation unknown", async () => {
    const { result } = await lost("movego");
    let current = result.operation;
    signers.movego.faults.add("STATUS_UNAVAILABLE");
    current = (await reconcile(current)).body.operation;
    expect(current.status).toBe("UNKNOWN");
    const real = client.status;
    const dead = new HttpProviderClient({ movego: "http://127.0.0.1:9" }, 300);
    client.status = (id, query) => dead.status(id, query);
    const down = (await reconcile(current)).body;
    expect(down.operation.status).toBe("UNKNOWN");
    expect(down.decision.reasons).toEqual(["PROVIDER_STATUS_UNAVAILABLE"]);
    client.status = real;
    signers.movego.faults.clear();
    expect((await reconcile(down.operation)).body.operation.status).toBe("SUCCEEDED");
  });

  it("FI-05: concurrent duplicates create one operation and one booking", async () => {
    const { operation, commitment, request } = await prepare("movego");
    const body = {
      providerId: "movego",
      operationType: "create_booking",
      idempotencyKey: operation.idempotencyKey,
      commitmentId: commitment.id,
      request,
    };
    const repeats = await Promise.all(Array.from({ length: 10 }, () => call("POST", `/api/v1/workflows/${workflowId}/operations`, body)));
    expect(new Set(repeats.map((item) => item.body.id))).toEqual(new Set([operation.id]));

    const authorized = (await transition(operation, "AUTHORIZED")).body;
    const starts = await Promise.all(Array.from({ length: 5 }, () => transition(authorized, "EXECUTING")));
    expect(starts.filter((item) => item.status === 200)).toHaveLength(1);
    const executing = starts.find((item) => item.status === 200)!.body;

    const writes = await Promise.all(Array.from({ length: 5 }, () => providerWrite(executing, commitment, request)));
    expect(signers.movego.ledger.entries()).toHaveLength(1);
    const outcomes = await Promise.all(writes.map((item) => outcome(executing, item)));
    expect(outcomes.filter((item) => item.status === 200)).toHaveLength(1);
    expect(api.store.requireWorkflow(workflowId).confirmedTotalMinor).toBe(120000);
  });

  it("concurrent different bookings for one provider admit only one", async () => {
    const attempts = await Promise.all(Array.from({ length: 6 }, () => prepare("skyroute")));
    expect(attempts.filter((item) => item.created.status === 201)).toHaveLength(1);
    expect(api.store.listWorkflowOperations(workflowId)).toHaveLength(1);
  });

  it("FI-06: an invalid signature is rejected as evidence", async () => {
    signers.skyroute.faults.add("INVALID_SIGNATURE");
    const { result } = await book("skyroute");
    expect(result.evidence[0].verificationStatus).toBe("INVALID");
    expect(result.evidence[0].rejectionReason).toContain("INVALID_SIGNATURE");
    expect(result.operation.status).toBe("MANUAL_REVIEW");
    expect(api.store.requireWorkflow(workflowId).confirmedTotalMinor).toBe(0);
  });

  it("FI-07: a mismatched amount goes to manual review", async () => {
    signers.coaststay.faults.add("MISMATCHED_AMOUNT");
    const { result } = await book("coaststay");
    expect(result.evidence[0].rejectionReason).toContain("AMOUNT_MISMATCH");
    expect(result.operation.status).toBe("MANUAL_REVIEW");
    expect((await summary()).health).toBe("MANUAL_REVIEW");
  });

  it("FI-08: a write abandoned by the browser persists across an API restart", async () => {
    const { operation, commitment, request } = await prepare("coaststay");
    const executing = await start(operation);
    await providerWrite(executing, commitment, request);
    const dbPath = api.dbPath;
    await api.close();
    api = await startTestApi(dbPath, client);
    expect(api.store.requireOperation(operation.id).status).toBe("EXECUTING");
    const [expired] = (await call("POST", `/api/v1/workflows/${workflowId}/expire-stale`, { olderThanMs: 0 })).body;
    expect(expired.status).toBe("UNKNOWN");
    expect((await reconcile(expired)).body.operation.status).toBe("SUCCEEDED");
    expect(signers.coaststay.ledger.entries()).toHaveLength(1);
  });

  it("FI-08b: the background sweep marks abandoned writes unknown", async () => {
    const { operation } = await prepare("movego");
    await start(operation);
    const { sqlite } = openDatabase(api.dbPath);
    const store = new AfterstateStore(sqlite);
    const sweeper = await buildApp({
      config: loadConfig({ AFTERSTATE_LOG_LEVEL: "silent", AFTERSTATE_STALE_AFTER_MS: "20" }),
      sqlite,
      store,
    });
    try {
      await sweeper.ready();
      await expect.poll(() => store.requireOperation(operation.id).status, { timeout: 2000 }).toBe("UNKNOWN");
    } finally {
      await sweeper.close();
      sqlite.close();
    }
  });

  it("FI-10: rejected compensation never executes", async () => {
    const { result } = await book("skyroute");
    const [cancel] = await proposals(result.operation);
    const rejected = (await decide(cancel, "reject")).body;
    expect((await execute(rejected)).body.error).toBe("APPROVAL_REQUIRED");
    expect((await decide(rejected, "approve")).body.error).toBe("PROPOSAL_NOT_OPEN");
    expect(api.store.listWorkflowOperations(workflowId)).toHaveLength(1);
    expect(signers.skyroute.ledger.entries()).toHaveLength(1);
  });

  it("FI-11: a changed cancellation fee invalidates the approval", async () => {
    const { result } = await book("coaststay");
    const [cancel] = await proposals(result.operation);
    const approved = (await decide(cancel, "approve")).body;
    const real = client.cancellationQuote;
    // The provider claims the same hash but reports a different fee.
    client.cancellationQuote = async (id, ref) => {
      const quote = (await real(id, ref))!;
      return { ...quote, request: { ...quote.request, feeMinor: 200000, refundMinor: 1300000 } };
    };
    expect((await execute(approved)).body.error).toBe("STALE_APPROVAL");
    expect(api.store.listWorkflowOperations(workflowId)).toHaveLength(1);
  });

  it("FI-12: a late, older status does not overwrite newer state", async () => {
    const { operation, commitment, request } = await prepare("movego");
    const executing = await start(operation);
    let current = (await outcome(executing, { outcome: "TIMEOUT" })).body.operation;
    const real = client.status;
    client.status = async (id, query) => {
      const response = await real(id, query);
      const payload = (response.statusAttestation as any).payload;
      return { ...response, statusAttestation: signStatus({ ...payload, operation_status: "PROCESSING" }, keyOf("movego")) };
    };
    current = (await reconcile(current)).body.operation;
    const [first] = api.store.evidence.listByOperation(operation.id);
    const earlier = (first!.receiptPayload as any).payload;
    signers.movego.faults.add("REJECT_NEXT");
    await providerWrite(executing, commitment, request);
    client.status = async (id, query) => {
      const response = await real(id, query);
      const payload = (response.statusAttestation as any).payload;
      const observed_at = new Date(Date.parse(earlier.observed_at) - 1).toISOString();
      return { ...response, statusAttestation: signStatus({ ...payload, observed_at }, keyOf("movego")) };
    };
    const late = (await reconcile(current)).body;
    expect(late.decision.reasons).toEqual(["STALE_STATUS"]);
    expect(late.operation.status).toBe("UNKNOWN");
  });

  it("FI-12b: a late outcome cannot overwrite a settled operation", async () => {
    const { operation, commitment, request } = await prepare("skyroute");
    const executing = await start(operation);
    const written = await providerWrite(executing, commitment, request);
    const settled = (await outcome(executing, written)).body.operation;
    expect((await outcome(executing, { outcome: "TIMEOUT" })).body.error).toBe("STALE_VERSION");
    expect((await outcome(settled, { outcome: "TIMEOUT" })).body.error).toBe("INVALID_TRANSITION");
    expect(api.store.requireOperation(operation.id).status).toBe("SUCCEEDED");
  });

  it("FI-13: contradictory status goes to manual review and blocks recovery writes", async () => {
    const { result } = await lost("skyroute");
    signers.skyroute.faults.add("CONTRADICTORY_STATUS");
    const reviewed = (await reconcile(result.operation)).body;
    expect(reviewed.operation.status).toBe("MANUAL_REVIEW");
    expect(reviewed.decision.reasons).toContain("CONTRADICTORY_STATUS");
    expect((await proposals(reviewed.operation)).map((item: any) => item.type)).toEqual(["MANUAL_REVIEW"]);
    expect((await reconcile(reviewed.operation)).body.error).toBe("NOT_RECONCILABLE");
    expect((await prepare("skyroute")).created.status).toBe(409);
    const events = api.store.listWorkflowEvents(workflowId);
    expect(reconstructWorkflow(events).operations[0]?.status).toBe("MANUAL_REVIEW");
  });

  describe("receipt tampering", () => {
    it("rejects every tampered field and malformed envelope", async () => {
      const { operation, commitment, request } = await prepare("skyroute");
      const executing = await start(operation);
      const receipt = (await providerWrite(executing, commitment, request)).receipt;
      const tampered: unknown[] = [null, "receipt", [], {}, { ...receipt, extra: 1 }, { ...receipt, alg: "none" }, { ...receipt, signature: "" }];
      for (const [field, value] of Object.entries(receipt.payload)) {
        tampered.push({ ...receipt, payload: { ...receipt.payload, [field]: typeof value === "number" ? value + 1 : `${value}x` } });
        const { [field]: _removed, ...rest } = receipt.payload;
        tampered.push({ ...receipt, payload: rest });
      }
      tampered.push({ ...receipt, payload: { ...receipt.payload, amount_minor: 1.5 } });
      for (const candidate of tampered) {
        const res = await call("POST", `/api/v1/operations/${operation.id}/evidence`, { evidenceType: "PROVIDER_RECEIPT", receipt: candidate });
        expect(res.status).toBe(422);
        expect(res.body.evidence.verificationStatus).toBe("INVALID");
      }
      expect((await transition(executing, "SUCCEEDED")).body.error).toBe("VERIFIED_EVIDENCE_REQUIRED");
      // Forged junk does not prevent the genuine receipt from confirming.
      expect((await outcome(executing, { outcome: "RESPONSE", receipt })).body.operation.status).toBe("SUCCEEDED");
    });

    it("ignores a genuine receipt replayed from another operation", async () => {
      const first = await book("skyroute");
      const stolen = (await providerWrite(first.operation, first.commitment, first.request)).receipt;
      workflowId = (await call("POST", "/api/v1/workflows", { ...sampleWorkflow, budgetMinor: 3500000 })).body.id;
      const { operation, commitment, request } = await prepare("skyroute");
      const executing = await start(operation);
      const replay = await call("POST", `/api/v1/operations/${operation.id}/evidence`, { evidenceType: "PROVIDER_RECEIPT", receipt: stolen });
      expect(replay.status).toBe(422);
      const genuine = await providerWrite(executing, commitment, request);
      expect((await outcome(executing, genuine)).body.operation.status).toBe("SUCCEEDED");
    });

    it("sends a replayed receipt used as the outcome to manual review", async () => {
      const first = await book("movego");
      const stolen = (await providerWrite(first.operation, first.commitment, first.request)).receipt;
      workflowId = (await call("POST", "/api/v1/workflows", { ...sampleWorkflow, budgetMinor: 3500000 })).body.id;
      const { operation } = await prepare("movego");
      const executing = await start(operation);
      expect((await outcome(executing, { outcome: "RESPONSE", receipt: stolen })).body.operation.status).toBe("MANUAL_REVIEW");
    });

    it("does not accept a status attestation in place of a receipt", async () => {
      const { operation, commitment, request } = await prepare("movego");
      const executing = await start(operation);
      signers.movego.faults.add("REJECT_NEXT");
      const rejected = await providerWrite(executing, commitment, request);
      const result = (await outcome(executing, { outcome: "RESPONSE", receipt: rejected.statusAttestation })).body;
      expect(result.operation.status).toBe("MANUAL_REVIEW");
    });
  });

  describe("stale approvals", () => {
    async function failedMove() {
      signers.movego.faults.add("REJECT_NEXT");
      const { result } = await book("movego");
      const [replacement] = await proposals(result.operation);
      return { failed: result.operation, replacement };
    }

    it("refuses to approve a proposal after the operation changed", async () => {
      const { failed, replacement } = await failedMove();
      await transition(failed, "MANUAL_REVIEW");
      expect((await decide(replacement, "approve")).body.error).toBe("STALE_PROPOSAL");
    });

    it("refuses to execute an approval after the operation changed", async () => {
      const { failed, replacement } = await failedMove();
      const approved = (await decide(replacement, "approve")).body;
      await transition(failed, "MANUAL_REVIEW");
      expect((await execute(approved)).body.error).toBe("STALE_PROPOSAL");
    });

    it("refuses a replacement whose price changed", async () => {
      const { replacement } = await failedMove();
      const approved = (await decide(replacement, "approve")).body;
      const real = client.alternatives;
      client.alternatives = async (id, request) => (await real(id, request)).map((item) => ({ ...item, amountMinor: item.amountMinor + 100 }));
      expect((await execute(approved)).body.error).toBe("STALE_APPROVAL");
    });

    it("stops an approved cancellation when conflicting evidence arrives before it runs", async () => {
      const booked = await book("skyroute");
      const [cancel] = await proposals(booked.result.operation);
      const executed = (await execute((await decide(cancel, "approve")).body)).body;
      const receipt = (await providerWrite(booked.operation, booked.commitment, booked.request)).receipt;
      const conflicting = signReceipt({ ...receipt.payload, amount_minor: 1 }, keyOf("skyroute"));
      await call("POST", `/api/v1/operations/${booked.operation.id}/evidence`, { evidenceType: "PROVIDER_RECEIPT", receipt: conflicting });
      expect((await transition(executed.operation, "EXECUTING")).body.error).toBe("STALE_PROPOSAL");
    });

    it("executes one approved proposal once under concurrency", async () => {
      const { replacement } = await failedMove();
      const decisions = await Promise.all([decide(replacement, "approve"), decide(replacement, "reject")]);
      expect(decisions.filter((item) => item.status === 200)).toHaveLength(1);
      const approved = decisions.find((item) => item.status === 200)!.body;
      expect(approved.status).toBe("APPROVED");
      const runs = await Promise.all(Array.from({ length: 4 }, () => execute(approved)));
      expect(runs.filter((item) => item.status === 201)).toHaveLength(1);
      expect(api.store.listWorkflowOperations(workflowId)).toHaveLength(2);
    });

    it("requires an approved proposal for any replacement", async () => {
      await failedMove();
      expect((await prepare("movego")).created.body.error).toBe("APPROVAL_REQUIRED");
    });
  });

  describe("hardening", () => {
    it("enforces the workflow budget", async () => {
      workflowId = (await call("POST", "/api/v1/workflows", { ...sampleWorkflow, budgetMinor: 1000000 })).body.id;
      expect((await prepare("skyroute")).created.status).toBe(201);
      expect((await prepare("movego")).created.body.error).toBe("BUDGET_EXCEEDED");
    });

    it("refuses to fail an operation whose evidence conflicts", async () => {
      const { operation, commitment, request } = await prepare("movego");
      const executing = await start(operation);
      signers.movego.faults.add("REJECT_NEXT");
      const rejected = await providerWrite(executing, commitment, request);
      const payload = rejected.statusAttestation.payload;
      api.store.evidence.recordStatus(operation.id, rejected.statusAttestation, undefined, "t");
      api.store.evidence.recordStatus(
        operation.id,
        signStatus({ ...payload, status_id: "sts_other", operation_status: "CONFIRMED" }, keyOf("movego")),
        undefined,
        "t",
      );
      expect((await transition(executing, "FAILED")).body.error).toBe("EVIDENCE_CONFLICT");
    });

    it("answers malformed and oversized requests with 4xx", async () => {
      const bad = await api.app.inject({ method: "POST", url: "/api/v1/workflows", headers: { "content-type": "application/json" }, payload: "{" });
      expect(bad.statusCode).toBe(400);
      const big = await api.app.inject({ method: "POST", url: "/api/v1/workflows", payload: { blob: "x".repeat(200 * 1024) } });
      expect(big.statusCode).toBe(413);
      expect(bad.headers["x-request-id"]).toBeTruthy();
    });

    it("does not let the policy confirm from an unsigned observation", async () => {
      const { operation } = await prepare("movego");
      const executing = await start(operation);
      await call("POST", `/api/v1/operations/${operation.id}/evidence`, {
        evidenceType: "PROVIDER_STATUS_OBSERVATION",
        observation: { status: "CONFIRMED" },
      });
      expect((await transition(executing, "SUCCEEDED")).body.error).toBe("VERIFIED_EVIDENCE_REQUIRED");
      expect(decideRecovery({ operationType: "create_booking", history: [], current: [] as PolicyEvidence[], providerAvailable: true }).decision).toBe("KEEP_UNKNOWN");
    });
  });
});

describe("hostile provider responses", () => {
  async function withServer(handler: (res: http.ServerResponse) => void, run: (client: HttpProviderClient) => Promise<void>) {
    const server = http.createServer((_req, res) => handler(res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await run(new HttpProviderClient({ movego: `http://127.0.0.1:${port}` }, 300));
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  const query = {} as any;

  it("treats timeouts, redirects, garbage and oversized bodies as unavailable", async () => {
    const cases: Array<(res: http.ServerResponse) => void> = [
      () => undefined,
      (res) => res.writeHead(302, { location: "http://127.0.0.1:1/" }).end(),
      (res) => res.end("not json"),
      (res) => res.end("null"),
      (res) => res.end(JSON.stringify({ blob: "x".repeat(100 * 1024) })),
    ];
    for (const handler of cases) {
      await withServer(handler, async (client) => {
        await expect(client.status("movego", query)).rejects.toThrow();
      });
    }
  });

  it("drops malformed alternatives and cancellation quotes", async () => {
    await withServer(
      (res) => res.end(JSON.stringify({ alternatives: [null, 3, { serviceName: "x" }] })),
      async (client) => {
        expect(await client.alternatives("movego", {})).toEqual([]);
        await expect(client.cancellationQuote("movego", "MG-1")).rejects.toThrow();
      },
    );
    await withServer(
      (res) => res.end("null"),
      async (client) => expect(await client.alternatives("movego", {})).toEqual([]),
    );
  });
});

describe("workflow access", () => {
  it("isolates each workflow behind its own token", async () => {
    const { sqlite } = openDatabase(":memory:");
    migrate(sqlite);
    const store = new AfterstateStore(sqlite);
    store.seedProviders();
    const app = await buildApp({ config: loadConfig({ AFTERSTATE_LOG_LEVEL: "silent" }), sqlite, store });
    try {
      const create = async () => (await app.inject({ method: "POST", url: "/api/v1/workflows", payload: sampleWorkflow })).json();
      const mine = await create();
      const theirs = await create();
      const headers = { "x-afterstate-workflow-token": mine.accessToken };
      const get = (url: string, h: Record<string, string> = headers) => app.inject({ method: "GET", url, headers: h });

      expect((await get(`/api/v1/workflows/${mine.id}`)).statusCode).toBe(200);
      expect((await get(`/api/v1/workflows/${mine.id}`, {})).statusCode).toBe(403);
      expect((await get(`/api/v1/workflows/${theirs.id}`)).statusCode).toBe(403);
      expect((await get("/api/v1/workflows/wf_missing")).statusCode).toBe(403);
      expect((await get("/api/v1/workflows")).json().map((item: any) => item.id)).toEqual([mine.id]);
      expect((await get("/api/v1/workflows", {})).json()).toEqual([]);

      const op = (
        await app.inject({ method: "POST", url: `/api/v1/workflows/${mine.id}/operations`, headers, payload: sampleOperation })
      ).json();
      const other = { "x-afterstate-workflow-token": theirs.accessToken };
      for (const url of [
        `/api/v1/operations/${op.id}`,
        `/api/v1/operations/${op.id}/evidence`,
        `/api/v1/operations/${op.id}/recovery-proposals`,
        `/api/v1/commitments/${op.commitmentId}`,
        `/api/v1/workflows/${mine.id}/events`,
        `/api/v1/workflows/${mine.id}/recovery`,
        "/api/v1/recovery-proposals/prp_missing/approve",
      ]) {
        const method = url.endsWith("approve") ? "POST" : "GET";
        expect((await app.inject({ method, url, headers: other })).statusCode, url).toBe(403);
      }
      expect((await app.inject({ method: "POST", url: "/api/v1/providers", payload: {} })).statusCode).toBe(403);
      const events = JSON.stringify(store.listWorkflowEvents(mine.id));
      expect(events).not.toContain(mine.accessToken);
      expect(JSON.stringify(sqlite.prepare("SELECT * FROM workflow_access").all())).not.toContain(mine.accessToken);
    } finally {
      await app.close();
      sqlite.close();
    }
  });
});
