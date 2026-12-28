import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { AfterstateStore } from "../src/services/store.js";
import { sampleOperation, sampleWorkflow, startTestApi, type TestApi } from "./helpers.js";

describe("reliability and state machine", () => {
  let api: TestApi | undefined;

  afterEach(async () => {
    await api?.close();
    api = undefined;
  });

  async function createOperation(current: TestApi) {
    const workflow = (
      await current.app.inject({ method: "POST", url: "/api/v1/workflows", payload: sampleWorkflow })
    ).json();
    const operation = (
      await current.app.inject({
        method: "POST",
        url: `/api/v1/workflows/${workflow.id}/operations`,
        payload: sampleOperation,
      })
    ).json();
    return { workflow, operation };
  }

  it("returns the original operation for a duplicate idempotency key", async () => {
    api = await startTestApi();
    const { workflow, operation } = await createOperation(api);
    const duplicate = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: sampleOperation,
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().id).toBe(operation.id);
    expect(duplicate.json().duplicate).toBe(true);
    const listed = await api.app.inject({
      method: "GET",
      url: `/api/v1/workflows/${workflow.id}/operations`,
    });
    expect(listed.json()).toHaveLength(1);
  });

  it("rejects a conflicting request hash for the same idempotency key", async () => {
    api = await startTestApi();
    const { workflow, operation } = await createOperation(api);
    const conflict = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: {
        ...sampleOperation,
        request: { ...sampleOperation.request, serviceId: "TR-410", amountMinor: 180000 },
      },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe("IDEMPOTENCY_CONFLICT");
    const fetched = await api.app.inject({ method: "GET", url: `/api/v1/operations/${operation.id}` });
    expect(fetched.json().requestHash).toBe(operation.requestHash);
    expect(fetched.json().status).toBe("PROPOSED");
  });

  it("rejects invalid transitions and never turns UNKNOWN into FAILED", async () => {
    api = await startTestApi();
    const { operation } = await createOperation(api);
    const invalid = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "SUCCEEDED", expectedVersion: 1 },
    });
    expect(invalid.statusCode).toBe(409);
    expect(invalid.json().error).toBe("INVALID_TRANSITION");

    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "AUTHORIZED", expectedVersion: 1 },
    });
    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "EXECUTING", expectedVersion: 2 },
    });
    const unknown = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "UNKNOWN", expectedVersion: 3 },
    });
    expect(unknown.json().status).toBe("UNKNOWN");

    const failed = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "FAILED", expectedVersion: 4 },
    });
    expect(failed.statusCode).toBe(409);
    expect(failed.json().message).toMatch(/UNKNOWN must never automatically become FAILED/);

    const retry = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "EXECUTING", expectedVersion: 4 },
    });
    expect(retry.statusCode).toBe(409);
    expect(retry.json().message).toMatch(/UNKNOWN cannot be blindly retried/);
  });

  it("blocks a new write while an operation is UNKNOWN", async () => {
    api = await startTestApi();
    const { workflow, operation } = await createOperation(api);
    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "AUTHORIZED", expectedVersion: 1 },
    });
    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "EXECUTING", expectedVersion: 2 },
    });
    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "UNKNOWN", expectedVersion: 3 },
    });
    const blocked = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: { ...sampleOperation, idempotencyKey: "as_op_api_v2" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe("UNKNOWN_WRITE_BLOCKED");
  });

  it("rejects a stale version", async () => {
    api = await startTestApi();
    const { operation } = await createOperation(api);
    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "AUTHORIZED", expectedVersion: 1 },
    });
    const stale = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "EXECUTING", expectedVersion: 1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe("STALE_VERSION");
    const fetched = await api.app.inject({ method: "GET", url: `/api/v1/operations/${operation.id}` });
    expect(fetched.json().status).toBe("AUTHORIZED");
    expect(fetched.json().version).toBe(2);
  });

  it("enforces foreign keys", () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-fk-")), "fk.sqlite");
    const { sqlite } = openDatabase(dbPath);
    migrate(sqlite);
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO operations (
            id, workflow_id, commitment_id, provider_id, operation_type, idempotency_key,
            request_hash, status, retry_count, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "op_missing",
          "wf_missing",
          "cmt_missing",
          "movego",
          "create_booking",
          "as_op_fk_v1",
          "hash",
          "PROPOSED",
          0,
          1,
          "2026-12-23T00:00:00.000Z",
          "2026-12-23T00:00:00.000Z",
        ),
    ).toThrow(/FOREIGN KEY/);
    sqlite.close();
  });

  it("keeps workflow event sequences unique under concurrent writers", async () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-seq-")), "seq.sqlite");
    const first = openDatabase(dbPath);
    migrate(first.sqlite);
    const store = new AfterstateStore(first.sqlite);
    store.seedMoveGo();
    const workflow = store.createWorkflow(sampleWorkflow);
    first.sqlite.close();

    const workerFile = fileURLToPath(new URL("./concurrent-writer.mjs", import.meta.url));
    const writers = Array.from({ length: 8 }, (_, index) => {
      return new Promise<{ ok: boolean; sequence?: number; error?: string }>((resolve, reject) => {
        const worker = new Worker(workerFile, { workerData: { dbPath, workflowId: workflow.id, index } });
        worker.on("message", resolve);
        worker.on("error", reject);
      });
    });
    const results = await Promise.all(writers);
    expect(results.every((result) => result.ok)).toBe(true);

    const reader = openDatabase(dbPath);
    const events = new AfterstateStore(reader.sqlite).events.listByWorkflow(workflow.id);
    reader.sqlite.close();
    const sequences = events.map((event) => event.sequence);
    expect(sequences).toEqual([...sequences].sort((left, right) => left - right));
    expect(new Set(sequences).size).toBe(sequences.length);
    expect(sequences[0]).toBe(1);
    expect(sequences.at(-1)).toBe(sequences.length);
  });

  it("refuses to overwrite a persisted event", () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-append-")), "append.sqlite");
    const { sqlite } = openDatabase(dbPath);
    migrate(sqlite);
    const store = new AfterstateStore(sqlite);
    const workflow = store.createWorkflow(sampleWorkflow);
    const event = store.listWorkflowEvents(workflow.id)[0];
    expect(() =>
      sqlite.prepare("UPDATE workflow_events SET event_type = ? WHERE id = ?").run("TAMPERED", event?.id),
    ).toThrow(/append-only/);
    sqlite.close();
  });
});
