import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reconstructWorkflow } from "../src/domain/reconstruct.js";
import { openDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { AfterstateStore } from "../src/services/store.js";
import { sampleOperation, sampleWorkflow, startTestApi, type TestApi } from "./helpers.js";

describe("durable persistence", () => {
  let api: TestApi | undefined;

  afterEach(async () => {
    await api?.close();
    api = undefined;
  });

  it("keeps accepted workflow and operation records after API restart", async () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-restart-")), "restart.sqlite");
    api = await startTestApi(dbPath);
    const workflow = (
      await api.app.inject({ method: "POST", url: "/api/v1/workflows", payload: sampleWorkflow })
    ).json();
    const operation = (
      await api.app.inject({
        method: "POST",
        url: `/api/v1/workflows/${workflow.id}/operations`,
        payload: sampleOperation,
      })
    ).json();
    await api.close();
    api = undefined;

    const restarted = await startTestApi(dbPath);
    api = restarted;
    const fetchedWorkflow = await restarted.app.inject({
      method: "GET",
      url: `/api/v1/workflows/${workflow.id}`,
    });
    const fetchedOperation = await restarted.app.inject({
      method: "GET",
      url: `/api/v1/operations/${operation.id}`,
    });
    expect(fetchedWorkflow.statusCode).toBe(200);
    expect(fetchedWorkflow.json().id).toBe(workflow.id);
    expect(fetchedOperation.statusCode).toBe(200);
    expect(fetchedOperation.json().idempotencyKey).toBe(sampleOperation.idempotencyKey);
  });

  it("reconstructs workflow state from the ordered event history", async () => {
    api = await startTestApi();
    const workflow = (
      await api.app.inject({ method: "POST", url: "/api/v1/workflows", payload: sampleWorkflow })
    ).json();
    const operation = (
      await api.app.inject({
        method: "POST",
        url: `/api/v1/workflows/${workflow.id}/operations`,
        payload: sampleOperation,
      })
    ).json();
    await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "AUTHORIZED", expectedVersion: 1 },
    });
    const events = (
      await api.app.inject({ method: "GET", url: `/api/v1/workflows/${workflow.id}/events` })
    ).json();
    expect(events.map((event: { sequence: number }) => event.sequence)).toEqual([1, 2, 3]);
    const reconstructed = reconstructWorkflow(events);
    expect(reconstructed.id).toBe(workflow.id);
    expect(reconstructed.operations).toHaveLength(1);
    expect(reconstructed.operations[0]?.status).toBe("AUTHORIZED");
    expect(reconstructed.operations[0]?.idempotencyKey).toBe(sampleOperation.idempotencyKey);
  });

  it("applies migrations to a fresh SQLite file", () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-migrate-")), "migrate.sqlite");
    const { sqlite } = openDatabase(dbPath);
    const first = migrate(sqlite);
    const second = migrate(sqlite);
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    sqlite.close();
    expect(first).toEqual(["001_init", "002_commitments_keys_evidence", "003_recovery", "004_workflow_access"]);
    expect(second).toEqual([]);
    expect(tables).toEqual(
      expect.arrayContaining([
        "workflows",
        "providers",
        "commitments",
        "operations",
        "workflow_events",
        "provider_keys",
        "evidence",
      ]),
    );
  });

  it("upgrades a Milestone 2 database in place without losing rows", () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-upgrade-")), "upgrade.sqlite");
    const { sqlite } = openDatabase(dbPath);
    sqlite.exec(MIGRATIONS[0].sql);
    sqlite.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run("001_init", "2026-12-23T00:00:00.000Z");
    const legacy = new AfterstateStore(sqlite);
    legacy.seedMoveGo();
    const ran = migrate(sqlite);
    const store = new AfterstateStore(sqlite);
    const workflow = store.createWorkflow(sampleWorkflow);
    const { operation } = store.createOperation({ workflowId: workflow.id, ...sampleOperation });
    const commitment = store.commitments.require(operation.commitmentId);
    sqlite.close();
    expect(ran).toEqual(["002_commitments_keys_evidence", "003_recovery", "004_workflow_access"]);
    expect(commitment.status).toBe("RECORDED");
    expect(commitment.version).toBe(1);
  });

  it("rolls back a failed transaction and writes no partial event", () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-rollback-")), "rollback.sqlite");
    const { sqlite } = openDatabase(dbPath);
    migrate(sqlite);
    const store = new AfterstateStore(sqlite);
    store.seedMoveGo();
    const workflow = store.createWorkflow(sampleWorkflow);
    expect(() =>
      sqlite.transaction(() => {
        store.events.append({
          workflowId: workflow.id,
          eventType: "SHOULD_ROLL_BACK",
          actor: "test",
          correlationId: workflow.id,
          payload: { ok: false },
        });
        throw new Error("forced rollback");
      })(),
    ).toThrow("forced rollback");
    const events = store.listWorkflowEvents(workflow.id);
    sqlite.close();
    expect(events.map((event) => event.eventType)).toEqual(["WORKFLOW_CREATED"]);
  });
});
