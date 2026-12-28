import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AfterstateClient,
  AfterstateProvider,
  ApiError,
  FileLedger,
  GENESIS_HASH,
  InvalidTransitionError,
  KeyRing,
  MemoryLedger,
  OutcomeNotRecordedError,
  ProviderServer,
  ProviderUnavailableError,
  RecoveryEngine,
  TransportError,
  ValidationError,
  buildTerms,
  checkReceipt,
  eventHashOf,
  generateSigningKey,
  outcomeFromResponse,
  proposalHashOf,
  protocolJsonSchemas,
  providerMetadataSchema,
  receiptEnvelopeSchema,
  reconstructWorkflow,
  requestHash,
  sendProviderWrite,
  signReceipt,
  signStatus,
  statusEnvelopeSchema,
  termsHash,
  verifyEventChain,
  verifyProposalHash,
  type ExpectedReceipt,
  type Operation,
  type ProviderAdapter,
  type ProviderWrite,
  type ReceiptEnvelope,
  type RecoveryProposal,
  type StatusEnvelope,
  type WorkflowEvent,
} from "../src/index.js";

const NOW = new Date("2027-01-20T10:00:00.000Z");
const clock = () => NOW;
const request = { serviceId: "basic", seats: 2 };

function writeFor(id = "1", overrides: Partial<ProviderWrite> = {}): ProviderWrite {
  const body = overrides.request ?? request;
  return {
    workflowId: `wf_${id}`,
    commitmentId: `cmt_${id}`,
    operationId: `op_${id}`,
    idempotencyKey: `key_${id}_0000`,
    termsHash: termsHash(buildTerms({ providerId: "acme", request: body, amountMinor: 1000, currency: "USD" })),
    request: body,
    ...overrides,
  };
}

function expectedFor(write: ProviderWrite): ExpectedReceipt {
  return {
    providerId: "acme",
    workflowId: write.workflowId,
    commitmentId: write.commitmentId,
    operationId: write.operationId,
    idempotencyKey: write.idempotencyKey,
    requestHash: requestHash(write.request),
    termsHash: write.termsHash,
    amountMinor: 1000,
    currency: "USD",
    allowedStatuses: ["CONFIRMED"],
  };
}

describe("provider contract", () => {
  const key = generateSigningKey("acme", NOW);
  let ledger: MemoryLedger;
  let listener: { url: string; close: () => Promise<void> };
  let commits: number;
  let behaviour: "ok" | "reject" | "throw";
  let provider: AfterstateProvider;
  const headers = { authorization: "Bearer t" };
  const send = (write: ProviderWrite, operationType?: string) => sendProviderWrite(listener.url, write, { headers, operationType });
  const post = async (route: string, body: unknown, extra: Record<string, string> = headers) => {
    const res = await fetch(`${listener.url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };

  beforeEach(async () => {
    ledger = new MemoryLedger();
    commits = 0;
    behaviour = "ok";
    const adapter: ProviderAdapter = {
      quote: (input) => (input.seats === 0 ? { rejected: "No seats." } : { amountMinor: 1000, currency: "USD" }),
      commit: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (behaviour === "throw") throw new Error("database down");
        if (behaviour === "reject") return { rejected: "Sold out." };
        commits += 1;
        return { reference: `ACME-${commits}` };
      },
      alternatives: (input) => [{ serviceName: "Pro", request: { ...input, serviceId: "pro" }, amountMinor: 1000, currency: "USD" }],
      cancellationFee: () => 100,
      cancel: () => undefined,
    };
    const server = new ProviderServer({
      providerId: "acme",
      name: "Acme",
      signingKey: key,
      adapter,
      ledger,
      clock,
      authorizeWrite: (req) => req.headers.authorization === "Bearer t",
    });
    listener = await server.listen();
    provider = new AfterstateProvider({ providerId: "acme", baseUrl: listener.url, clock });
  });
  afterEach(() => listener.close());

  const reconcile = (write: ProviderWrite, history = [] as any[]) =>
    provider.reconcile({ expected: expectedFor(write), operationType: "create_booking" }, history);

  it("publishes versioned metadata with only public keys", async () => {
    const metadata = await provider.discover();
    expect(providerMetadataSchema.parse(metadata).protocol).toBe("afterstate-provider/v1");
    expect(JSON.stringify(metadata)).not.toContain('"d"');
    await expect(new AfterstateProvider({ providerId: "other", baseUrl: listener.url }).discover()).rejects.toBeInstanceOf(ValidationError);
  });

  it("commits once under concurrent duplicates and reconciles to CONFIRM", async () => {
    const write = writeFor();
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => send(write)));
    expect(commits).toBe(1);
    const receipts = outcomes.map((item) => (item as { receipt: ReceiptEnvelope }).receipt);
    expect(new Set(receipts.map((item) => item.payload.receipt_id)).size).toBe(1);
    expect(receiptEnvelopeSchema.safeParse(receipts[0]).success).toBe(true);
    const result = await reconcile(write);
    expect(result.decision.decision).toBe("CONFIRM");
    expect(statusEnvelopeSchema.safeParse(result.evidence[0]!.envelope).success).toBe(true);
  });

  it("refuses reused keys, changed terms and unauthorized writes", async () => {
    await send(writeFor());
    expect((await post("/v1/bookings", writeFor("2", { idempotencyKey: "key_1_0000" }))).body.error).toBe("RECEIPT_CONFLICT");
    expect((await post("/v1/bookings", writeFor("1", { idempotencyKey: "another_key" }))).body.error).toBe("OPERATION_ALREADY_RECORDED");
    expect((await post("/v1/bookings", writeFor("3", { termsHash: "0".repeat(64) }))).body.error).toBe("COMMITMENT_TERMS_MISMATCH");
    expect((await post("/v1/bookings", writeFor("4"), {})).status).toBe(403);
    expect((await post("/v1/bookings", writeFor("4"), { ...headers, origin: "https://evil.example" })).status).toBe(403);
    expect((await post("/v1/bookings", { nope: true })).status).toBe(400);
    expect(commits).toBe(1);
  });

  it("seals rejections and declines", async () => {
    behaviour = "reject";
    const write = writeFor();
    expect((await send(write)).outcome).toBe("REJECTED");
    behaviour = "ok";
    expect((await send(write)).outcome).toBe("REJECTED");
    expect((await reconcile(write)).decision.decision).toBe("FAIL");
    const declined = writeFor("2");
    expect((await post("/v1/declines", declined)).status).toBe(409);
    expect((await send(declined)).outcome).toBe("REJECTED");
    expect(commits).toBe(0);
  });

  it("keeps unknown outcomes unknown", async () => {
    behaviour = "throw";
    const write = writeFor();
    expect((await send(write)).outcome).toBe("TRANSPORT_ERROR");
    expect((await reconcile(write)).decision).toMatchObject({ decision: "KEEP_UNKNOWN", reasons: ["STATUS_NOT_FOUND"] });
    await listener.close();
    const down = await reconcile(write);
    expect(down.providerAvailable).toBe(false);
    expect(down.decision.reasons).toEqual(["PROVIDER_STATUS_UNAVAILABLE"]);
  });

  it("supports alternatives and cancellation", async () => {
    await send(writeFor());
    expect((await provider.alternatives(request))[0]!.request.serviceId).toBe("pro");
    const quote = (await provider.cancellationQuote("ACME-1"))!;
    expect(quote.request.refundMinor).toBe(900);
    const cancel = writeFor("9", { request: quote.request, termsHash: quote.termsHash });
    const outcome = (await send(cancel, "cancel_booking")) as { receipt: ReceiptEnvelope };
    expect(outcome.receipt.payload.operation_status).toBe("CANCELLED");
    expect(await provider.cancellationQuote("ACME-1")).toBeNull();
    expect((await send(cancel, "cancel_booking")).outcome).toBe("RESPONSE");
  });

  it("flags tampered, replayed and contradictory evidence", async () => {
    const write = writeFor();
    const { receipt } = (await send(write)) as { receipt: ReceiptEnvelope };
    const keys = new KeyRing([key.publicKey]);
    const engine = new RecoveryEngine();
    const forged = checkReceipt(keys, { ...receipt, payload: { ...receipt.payload, amount_minor: 1 } }, expectedFor(write), NOW);
    expect(forged.valid).toBe(false);
    expect(forged.providerSigned).toBe(false);
    const signedWrong = checkReceipt(keys, signReceipt({ ...receipt.payload, amount_minor: 1 }, key.privateKey), expectedFor(write), NOW);
    expect(signedWrong.providerSigned).toBe(true);
    expect(engine.needsReview("create_booking", [signedWrong])).toBe(true);
    expect(engine.needsReview("create_booking", [forged])).toBe(false);

    const status = (await reconcile(write)).evidence[0]!.envelope as StatusEnvelope;
    const lying = new AfterstateProvider({
      providerId: "acme",
      baseUrl: listener.url,
      keys,
      clock,
      fetch: async (_url, init) => {
        const { nonce } = JSON.parse(String(init!.body));
        return Response.json({ statusAttestation: signStatus({ ...status.payload, nonce, operation_status: "REJECTED" }, key.privateKey), receipt });
      },
    });
    const result = await lying.reconcile({ expected: expectedFor(write), operationType: "create_booking" });
    expect(result.decision).toMatchObject({ decision: "MANUAL_REVIEW", reasons: ["CONTRADICTORY_STATUS"] });

    const replayed = new AfterstateProvider({
      providerId: "acme",
      baseUrl: listener.url,
      keys,
      clock,
      fetch: async () => Response.json({ statusAttestation: status, receipt }),
    });
    expect((await replayed.reconcile({ expected: expectedFor(write), operationType: "create_booking" })).decision.reasons).toEqual(["INVALID_EVIDENCE"]);
  });

  it("treats oversized provider responses as unavailable", async () => {
    const big = new AfterstateProvider({ providerId: "acme", baseUrl: listener.url, fetch: async () => new Response("x".repeat(70000)) });
    await expect(big.discover()).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});

describe("building blocks", () => {
  it("persists a file ledger", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sdk-")), "ledger.json");
    new FileLedger(file).save([{ idempotencyKey: "k" } as any]);
    expect(new FileLedger(file).get("k")).toEqual({ idempotencyKey: "k" });
  });

  it("validates terms and keys", () => {
    expect(() => buildTerms({ providerId: "acme", request: { currency: "USD" }, amountMinor: 1, currency: "USD" })).toThrow(ValidationError);
    expect(() => buildTerms({ providerId: "acme", request: {}, amountMinor: 1, currency: "USD" })).toThrow(ValidationError);
    const key = generateSigningKey("acme", NOW).publicKey;
    expect(() => new KeyRing([{ ...key, providerId: "other" }])).toThrow(ValidationError);
    expect(() => new KeyRing([{ ...key, publicKeyJwk: { ...key.publicKeyJwk, d: "x" } as any }])).toThrow(ValidationError);
  });

  it("classifies write responses", () => {
    expect(outcomeFromResponse(201, { ok: true, receipt: {} }).outcome).toBe("RESPONSE");
    expect(outcomeFromResponse(409, { ok: false, statusAttestation: {} }).outcome).toBe("REJECTED");
    expect(outcomeFromResponse(409, { ok: false }).outcome).toBe("REFUSED");
    expect(outcomeFromResponse(504, { ok: false }).outcome).toBe("TRANSPORT_ERROR");
    expect(outcomeFromResponse(200, null).outcome).toBe("TRANSPORT_ERROR");
  });

  it("decides outcomes deterministically", () => {
    const engine = new RecoveryEngine();
    const input = { operationType: "create_booking", outcome: "TIMEOUT" as const, history: [], current: [] };
    expect(engine.decideOutcome(input)).toEqual({ decision: "KEEP_UNKNOWN", reasons: ["OUTCOME_TIMEOUT"], evidenceIds: [] });
    expect(engine.nextStatus(engine.decideOutcome(input))).toBe("UNKNOWN");
  });

  it("verifies and replays an event chain", () => {
    const events: WorkflowEvent[] = [];
    const add = (eventType: string, payload: unknown) => {
      const event = {
        id: `e${events.length}`,
        workflowId: "wf",
        operationId: null,
        sequence: events.length + 1,
        eventType,
        actor: "t",
        correlationId: "c",
        causationId: null,
        payload,
        previousHash: events.at(-1)?.eventHash ?? GENESIS_HASH,
        createdAt: NOW.toISOString(),
      };
      events.push({ ...event, eventHash: eventHashOf(event) });
    };
    add("WORKFLOW_CREATED", { id: "wf", budgetMinor: 10, confirmedTotalMinor: 0, version: 1 });
    add("OPERATION_CREATED", { id: "op", status: "PROPOSED", version: 1, retryCount: 0 });
    add("OPERATION_TRANSITIONED", { id: "op", to: "AUTHORIZED", version: 2 });
    expect(verifyEventChain(events).valid).toBe(true);
    expect(reconstructWorkflow(events).operations[0]!.status).toBe("AUTHORIZED");
    const tampered = events.map((event, i) => (i === 2 ? { ...event, payload: { id: "op", to: "SUCCEEDED" } } : event));
    expect(verifyEventChain(tampered)).toMatchObject({ valid: false, reason: "HASH_MISMATCH" });
    expect(verifyEventChain(events.slice(1))).toMatchObject({ valid: false, reason: "SEQUENCE_GAP" });
  });

  it("detects a modified proposal", () => {
    const proposal = {
      operationId: "op",
      operationVersion: 3,
      evidenceIds: [],
      type: "REPLACE",
      reason: "r",
      action: { providerId: "acme", providerOrigin: "https://acme.example", operationType: "create_booking", request },
      estimatedCostMinor: 1000,
      estimatedRefundMinor: null,
      riskLevel: "MEDIUM",
      requiresApproval: true,
    } as unknown as RecoveryProposal;
    proposal.proposalHash = proposalHashOf(proposal);
    expect(verifyProposalHash(proposal)).toBe(true);
    expect(verifyProposalHash({ ...proposal, estimatedCostMinor: 2000 })).toBe(false);
  });

  it("ships JSON Schemas that match the Zod schemas", () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../schemas");
    for (const [name, schema] of Object.entries(protocolJsonSchemas())) {
      expect(JSON.parse(fs.readFileSync(path.join(dir, `${name}.schema.json`), "utf8"))).toEqual(schema);
    }
  });
});

describe("client", () => {
  const operation = { id: "op_1", version: 2, status: "AUTHORIZED" } as Operation;

  it("sends the workflow token and raises typed API errors", async () => {
    const seen: Headers[] = [];
    const client = new AfterstateClient({
      baseUrl: "http://api.test",
      workflowId: "wf_1",
      accessToken: "tok",
      fetch: async (_url, init) => {
        seen.push(new Headers(init!.headers));
        return Response.json({ error: "STALE_VERSION", message: "stale" }, { status: 409, headers: { "x-request-id": "r1" } });
      },
    });
    const error = await client.operations.start(operation).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "STALE_VERSION", requestId: "r1", isStale: true });
    expect(seen[0]!.get("x-afterstate-workflow-token")).toBe("tok");
  });

  it("refuses a blind retry before contacting the API", async () => {
    const client = new AfterstateClient({ baseUrl: "http://api.test", fetch: async () => { throw new Error("unreachable"); } });
    await expect(client.operations.start({ ...operation, status: "UNKNOWN" })).rejects.toBeInstanceOf(InvalidTransitionError);
    await expect(client.operations.get("op_1")).rejects.toBeInstanceOf(TransportError);
  });

  it("records a thrown write as unknown and keeps an unsaved outcome", async () => {
    const bodies: any[] = [];
    let failOutcome = false;
    const client = new AfterstateClient({
      baseUrl: "http://api.test",
      fetch: async (url, init) => {
        bodies.push(JSON.parse(String(init!.body)));
        if (url.endsWith("/transitions")) return Response.json({ ...operation, status: "EXECUTING", version: 3 });
        if (failOutcome) throw new Error("down");
        return Response.json({ operation: { ...operation, status: "UNKNOWN" } });
      },
    });
    await client.operations.execute(operation, async () => { throw new Error("socket closed"); });
    expect(bodies[1]).toEqual({ outcome: "TRANSPORT_ERROR", reason: "socket closed", expectedVersion: 3 });
    failOutcome = true;
    const error = await client.operations.execute(operation, async () => ({ outcome: "TIMEOUT" })).catch((e) => e);
    expect(error).toBeInstanceOf(OutcomeNotRecordedError);
    expect(error.outcome).toEqual({ outcome: "TIMEOUT" });
  });

  it("times out slow requests", async () => {
    const client = new AfterstateClient({
      baseUrl: "http://api.test",
      timeoutMs: 10,
      fetch: (_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason))),
    });
    await expect(client.health()).rejects.toMatchObject({ code: "TIMEOUT" });
  });
});
