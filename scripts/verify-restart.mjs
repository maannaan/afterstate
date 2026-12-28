/**
 * Prove that accepted workflow and operation records survive an API restart.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiEntry = path.join(root, "apps/afterstate-api/dist/index.js");
const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-restart-")), "restart.sqlite");
const port = 18090;
const base = `http://127.0.0.1:${port}`;

function startApi() {
  return spawn(process.execPath, [apiEntry], {
    cwd: path.join(root, "apps/afterstate-api"),
    env: {
      ...process.env,
      AFTERSTATE_API_HOST: "127.0.0.1",
      AFTERSTATE_API_PORT: String(port),
      AFTERSTATE_DB_PATH: dbPath,
      AFTERSTATE_LOG_LEVEL: "error",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitForHealth(timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // The process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("API did not become healthy.");
}

async function stopApi(child) {
  child.kill("SIGTERM");
  await new Promise((resolve) => child.on("exit", resolve));
}

const first = startApi();
await waitForHealth();
const workflowResponse = await fetch(`${base}/api/v1/workflows`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    userId: "restart-check",
    workflowType: "GOA_TRIP",
    destination: "Goa",
    startDate: "2027-01-20",
    endDate: "2027-01-22",
    currency: "INR",
    budgetMinor: 500000,
  }),
});
const workflow = await workflowResponse.json();
const access = { "X-Afterstate-Workflow-Token": workflow.accessToken };
const operationResponse = await fetch(`${base}/api/v1/workflows/${workflow.id}/operations`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...access },
  body: JSON.stringify({
    providerId: "movego",
    operationType: "create_booking",
    idempotencyKey: "as_op_restart_v1",
    request: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2, amountMinor: 120000, currency: "INR" },
  }),
});
const operation = await operationResponse.json();
await stopApi(first);

const second = startApi();
await waitForHealth();
const restoredWorkflow = await fetch(`${base}/api/v1/workflows/${workflow.id}`, { headers: access });
const restoredOperation = await fetch(`${base}/api/v1/operations/${operation.id}`, { headers: access });
const restoredEvents = await fetch(`${base}/api/v1/workflows/${workflow.id}/events`, { headers: access });
const workflowBody = await restoredWorkflow.json();
const operationBody = await restoredOperation.json();
const eventsBody = await restoredEvents.json();
await stopApi(second);

const report = {
  dbPath,
  created: { workflowId: workflow.id, operationId: operation.id },
  restored: {
    workflowStatus: restoredWorkflow.status,
    operationStatus: restoredOperation.status,
    workflowId: workflowBody.id,
    operationId: operationBody.id,
    idempotencyKey: operationBody.idempotencyKey,
    eventCount: eventsBody.length,
  },
};
report.passed =
  restoredWorkflow.status === 200 &&
  restoredOperation.status === 200 &&
  workflowBody.id === workflow.id &&
  operationBody.id === operation.id &&
  operationBody.idempotencyKey === "as_op_restart_v1" &&
  eventsBody.length >= 2;

const outDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification/milestone-2");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "restart-persistence.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.passed ? 0 : 1);
