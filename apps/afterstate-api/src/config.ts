export type ApiConfig = {
  host: string;
  port: number;
  dbPath: string;
  logLevel: string;
  corsOrigins: string[];
  adminToken: string | null;
  providerEndpoints: Record<string, string>;
  demoFaults: boolean;
  workflowAuth: boolean;
  staleAfterMs: number;
};

const DEFAULT_PROVIDER_ENDPOINTS = {
  movego: "http://127.0.0.1:9081",
  skyroute: "http://127.0.0.1:9082",
  coaststay: "http://127.0.0.1:9083",
};

function parseEndpoints(raw: string | undefined): Record<string, string> {
  if (!raw) return { ...DEFAULT_PROVIDER_ENDPOINTS };
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const endpoints: Record<string, string> = {};
  for (const [id, value] of Object.entries(parsed)) {
    const url = new URL(String(value));
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`Invalid provider endpoint for ${id}.`);
    endpoints[id] = url.href.replace(/\/$/, "");
  }
  return endpoints;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const port = Number(env.AFTERSTATE_API_PORT || "8090");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("AFTERSTATE_API_PORT must be an integer between 1 and 65535.");
  }
  return {
    host: env.AFTERSTATE_API_HOST || "127.0.0.1",
    port,
    dbPath: env.AFTERSTATE_DB_PATH || "data/afterstate.sqlite",
    logLevel: env.AFTERSTATE_LOG_LEVEL || "info",
    corsOrigins: (env.AFTERSTATE_CORS_ORIGINS || "http://localhost:8080,http://127.0.0.1:8080")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    adminToken: env.AFTERSTATE_ADMIN_TOKEN || null,
    providerEndpoints: parseEndpoints(env.AFTERSTATE_PROVIDER_ENDPOINTS),
    demoFaults: env.AFTERSTATE_DEMO_FAULTS === "1",
    workflowAuth: env.AFTERSTATE_WORKFLOW_AUTH !== "0",
    staleAfterMs: Number(env.AFTERSTATE_STALE_AFTER_MS ?? 300000),
  };
}
