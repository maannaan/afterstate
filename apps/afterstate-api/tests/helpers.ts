import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import type { ProviderClient } from "../src/services/provider-client.js";
import { AfterstateStore } from "../src/services/store.js";

export const adminHeaders = { authorization: "Bearer test-admin-token" };

export type TestApi = {
  app: FastifyInstance;
  store: AfterstateStore;
  dbPath: string;
  close: () => Promise<void>;
};

export async function startTestApi(dbPath?: string, providerClient?: ProviderClient): Promise<TestApi> {
  const resolvedPath = dbPath ?? path.join(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-api-")), "test.sqlite");
  const { sqlite } = openDatabase(resolvedPath);
  migrate(sqlite);
  const store = new AfterstateStore(sqlite);
  store.seedProviders();
  const app = await buildApp({
    config: loadConfig({
      AFTERSTATE_LOG_LEVEL: "silent",
      AFTERSTATE_DB_PATH: resolvedPath,
      AFTERSTATE_ADMIN_TOKEN: "test-admin-token",
      AFTERSTATE_WORKFLOW_AUTH: "0",
    }),
    sqlite,
    store,
    providerClient,
  });
  await app.ready();
  return {
    app,
    store,
    dbPath: resolvedPath,
    close: async () => {
      await app.close();
      sqlite.close();
    },
  };
}

export const sampleWorkflow = {
  userId: "traveller-1",
  workflowType: "GOA_TRIP",
  destination: "Goa",
  startDate: "2027-01-20",
  endDate: "2027-01-22",
  currency: "INR",
  budgetMinor: 500000,
};

export const sampleOperation = {
  providerId: "movego",
  operationType: "create_booking",
  idempotencyKey: "as_op_api_v1",
  request: {
    serviceId: "TR-309",
    pickupDate: "2027-01-20",
    passengerCount: 2,
    amountMinor: 120000,
    currency: "INR",
  },
};
