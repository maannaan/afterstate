import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  AfterstateClient,
  AfterstateProvider,
  MemoryLedger,
  ProviderServer,
  expectedEvidence,
  generateSigningKey,
  isSignedEvidence,
  providerWriteFor,
  sendProviderWrite,
  toPolicyEvidence,
  type Commitment,
  type Operation,
} from "@afterstate/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startSigner } from "../../provider-signers/src/server.mjs";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { AfterstateStore } from "../src/services/store.js";

describe("@afterstate/sdk against the API", () => {
  let api: Awaited<ReturnType<typeof buildApp>>;
  let db: ReturnType<typeof openDatabase>["sqlite"];
  let listener: { url: string; close: () => Promise<void> };
  let client: AfterstateClient;
  let provider: AfterstateProvider;
  let apiUrl: string;
  let reject = false;
  let count = 0;

  beforeEach(async () => {
    reject = false;
    count = 0;
    const server = new ProviderServer({
      providerId: "acme",
      name: "Acme",
      signingKey: generateSigningKey("acme"),
      ledger: new MemoryLedger(),
      authorizeWrite: () => true,
      adapter: {
        quote: (request) => ({ amountMinor: request.serviceId === "pro" ? 1500 : 1000, currency: "USD" }),
        commit: () => (reject ? { rejected: "Sold out." } : { reference: `ACME-${++count}` }),
        alternatives: (request) => [{ serviceName: "Pro", request: { ...request, serviceId: "pro" }, amountMinor: 1500, currency: "USD" }],
        cancellationFee: () => 100,
        cancel: () => undefined,
      },
    });
    listener = await server.listen();
    db = openDatabase(":memory:").sqlite;
    migrate(db);
    api = await buildApp({
      config: loadConfig({
        AFTERSTATE_LOG_LEVEL: "silent",
        AFTERSTATE_ADMIN_TOKEN: "admin",
        AFTERSTATE_PROVIDER_ENDPOINTS: JSON.stringify({ acme: listener.url }),
      }),
      sqlite: db,
      store: new AfterstateStore(db),
    });
    await api.listen({ port: 0, host: "127.0.0.1" });
    apiUrl = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
    client = new AfterstateClient({ baseUrl: apiUrl, adminToken: "admin" });
    provider = new AfterstateProvider({ providerId: "acme", baseUrl: listener.url });
    const metadata = await provider.discover();
    await client.providers.register({
      id: "acme",
      name: metadata.name,
      origin: listener.url,
      manifestUrl: provider.metadataUrl,
      networkUrl: listener.url,
      capabilities: metadata.capabilities,
    });
    await client.providers.registerKey(metadata.keys[0]!);
    await client.workflows.create({ userId: "u1", workflowType: "ORDER", currency: "USD", budgetMinor: 5000 });
  });

  afterEach(async () => {
    await api.close();
    db.close();
    await listener.close();
  });

  async function prepare() {
    const proposed = await client.commitments.create({ providerId: "acme", request: { serviceId: "basic" }, amountMinor: 1000, currency: "USD" });
    const commitment = await client.commitments.accept(proposed);
    const created = await client.operations.create(commitment, { idempotencyKey: "order_0001" });
    expect((await client.operations.create(commitment, { idempotencyKey: "order_0001" })).duplicate).toBe(true);
    return { commitment, operation: await client.operations.authorize(created) };
  }

  const send = (operation: Operation, commitment: Commitment) =>
    sendProviderWrite(listener.url, providerWriteFor(operation, commitment), { operationType: operation.operationType });

  it("runs a full lifecycle with reconciliation and an approved cancellation", async () => {
    const { commitment, operation } = await prepare();
    const executing = await client.operations.start(operation);
    const outcome = await send(executing, commitment);
    const unknown = await client.operations.markUnknown(executing, "lost");
    expect(unknown.operation.status).toBe("UNKNOWN");

    const local = await provider.reconcile({ operation: unknown.operation, commitment });
    expect(local.decision.decision).toBe("CONFIRM");

    const receipt = (outcome as { receipt: any }).receipt;
    const bad = await client.evidence.submitReceipt(operation.id, { ...receipt, payload: { ...receipt.payload, amount_minor: 5 } });
    expect(bad.accepted).toBe(false);
    const good = await client.evidence.submitReceipt(operation.id, receipt);
    expect(good.accepted).toBe(true);

    const keys = await client.providers.keyRing("acme");
    expect(keys.verifyReceipt(receipt, expectedEvidence(unknown.operation, commitment)).valid).toBe(true);

    const confirmed = await client.reconciliation.run(unknown.operation);
    expect(confirmed.operation.status).toBe("SUCCEEDED");
    expect((await client.evidence.list(operation.id)).filter(isSignedEvidence).map(toPolicyEvidence)).toHaveLength(3);

    const [cancel] = await client.approvals.propose(operation.id);
    expect(cancel!.type).toBe("CANCEL");
    await expect(client.approvals.execute(cancel!)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    const next = await client.approvals.execute(await client.approvals.approve(cancel!, "u1"));
    const done = await client.operations.execute(next.operation, (op) => send(op, next.commitment));
    expect(done.operation.status).toBe("SUCCEEDED");

    const summary = await client.workflows.summary();
    expect(summary.operations[0]!.cancelled).toBe(true);
    const replay = await client.events.replay();
    expect(replay.chain.valid).toBe(true);
    expect(replay.state.operations.map((item) => item.status)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
  });

  it("replaces a rejected operation only with approval", async () => {
    const { commitment, operation } = await prepare();
    reject = true;
    const failed = await client.operations.execute(operation, (op) => send(op, commitment));
    reject = false;
    expect(failed.operation.status).toBe("FAILED");
    const [replace] = await client.approvals.propose(operation.id);
    expect(replace!.type).toBe("REPLACE");
    const next = await client.approvals.execute(await client.approvals.approve(replace!, "u1"));
    expect((await client.operations.execute(next.operation, (op) => send(op, next.commitment))).operation.status).toBe("SUCCEEDED");
    expect((await client.workflows.summary()).health).toBe("COMPLETED");
  });

  it("requires the workflow token", async () => {
    const stranger = new AfterstateClient({ baseUrl: apiUrl, workflowId: client.workflowId });
    await expect(stranger.workflows.get()).rejects.toMatchObject({ status: 403, code: "WORKFLOW_ACCESS_DENIED" });
    expect((await stranger.health()).status).toBe("ok");
  });

  it("discovers the demo provider servers", async () => {
    const signer = await startSigner({ providerId: "skyroute", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sdk-signer-")), port: 0 });
    try {
      const metadata = await new AfterstateProvider({ providerId: "skyroute", baseUrl: signer.url }).discover();
      expect(metadata.capabilities).toContain("cancel_booking");
    } finally {
      await signer.close();
    }
  });
});
