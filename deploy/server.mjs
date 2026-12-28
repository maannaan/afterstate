import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../apps/afterstate-api/dist/app.js";
import { loadConfig } from "../apps/afterstate-api/dist/config.js";
import { openDatabase } from "../apps/afterstate-api/dist/db/client.js";
import { migrate } from "../apps/afterstate-api/dist/db/migrate.js";
import { AfterstateStore } from "../apps/afterstate-api/dist/services/store.js";
import { startSigner } from "../apps/provider-signers/src/server.mjs";
import { bundleSites } from "./bundle.mjs";
import { PROVIDER_IDS, SITES, originsFromEnv } from "./origins.mjs";
import { RateLimiter } from "./rate-limit.mjs";
import { staticSite } from "./static.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Serves the four sites, each on its own host name. The API lives on the
 * console's origin and each provider server on its provider's origin.
 * HTTPS is terminated by the platform or a reverse proxy in front.
 */
export async function startDeployment(env = process.env) {
  const origins = originsFromEnv(env);
  const dataDir = path.resolve(env.AFTERSTATE_DATA_DIR || path.join(root, "deploy/data"));
  const demoFaults = (env.AFTERSTATE_DEMO_FAULTS ?? "1") === "1";
  const faultTtlSeconds = Number(env.AFTERSTATE_FAULT_TTL_SECONDS || 120);
  const maxEntries = Number(env.AFTERSTATE_MAX_PROVIDER_ENTRIES || 20000);
  const maxDbBytes = Number(env.AFTERSTATE_MAX_DB_MB || 512) * 1024 * 1024;
  const trustProxy = env.AFTERSTATE_TRUST_PROXY === "1";
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const sitesDir = fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-sites-"));
  bundleSites(origins, sitesDir, { faultTtlSeconds: demoFaults ? faultTtlSeconds : undefined });

  const signers = {};
  for (const id of PROVIDER_IDS) {
    signers[id] = await startSigner({
      providerId: id,
      dataDir: path.join(dataDir, "providers"),
      port: 0,
      providerOrigin: origins[id],
      demoFaults,
      faultTtlMs: faultTtlSeconds * 1000,
      maxEntries,
    });
  }

  const dbPath = path.join(dataDir, "afterstate.sqlite");
  const config = loadConfig({
    ...env,
    AFTERSTATE_DB_PATH: dbPath,
    AFTERSTATE_LOG_LEVEL: env.AFTERSTATE_LOG_LEVEL || "warn",
    AFTERSTATE_CORS_ORIGINS: origins.console,
    AFTERSTATE_PROVIDER_ENDPOINTS: JSON.stringify(Object.fromEntries(PROVIDER_IDS.map((id) => [id, signers[id].url]))),
    AFTERSTATE_DEMO_FAULTS: demoFaults ? "1" : "0",
    AFTERSTATE_WORKFLOW_AUTH: "1",
  });
  const { sqlite } = openDatabase(dbPath);
  migrate(sqlite);
  const store = new AfterstateStore(sqlite);
  store.seedProviders(Object.fromEntries(PROVIDER_IDS.map((id) => [id, origins[id]])));
  for (const id of PROVIDER_IDS) {
    for (const key of signers[id].publicKeys().keys) {
      const { key: stored } = store.providerKeys.register({
        providerId: id,
        keyId: key.keyId,
        algorithm: "Ed25519",
        publicKeyJwk: key.publicKeyJwk,
        status: key.status,
        createdAt: key.createdAt,
        retiredAt: key.retiredAt,
      });
      if (key.status === "RETIRED" && stored.status === "ACTIVE") store.providerKeys.updateStatus(id, key.keyId, { status: "RETIRED", at: key.retiredAt });
    }
  }
  const api = await buildApp({ config, sqlite, store });
  await api.ready();

  const sites = new Map(
    Object.keys(SITES).map((id) => [new URL(origins[id]).host, { id, serve: staticSite(path.join(sitesDir, id)) }]),
  );
  const scale = Number(env.AFTERSTATE_RATE_SCALE || 1);
  const limits = {
    api: new RateLimiter(600 * scale),
    workflow: new RateLimiter(20 * scale),
    provider: new RateLimiter(120 * scale),
    fault: new RateLimiter(30 * scale),
  };

  const clientIp = (request) => {
    const forwarded = trustProxy ? String(request.headers["x-forwarded-for"] || "").split(",").at(-1).trim() : "";
    return forwarded || request.socket.remoteAddress || "unknown";
  };
  const reply = (response, status, error, message) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify({ ok: false, error, message }));
  };

  const handle = (request, response) => {
    try {
      const pathname = new URL(request.url, "http://local").pathname;
      if (pathname === "/healthz") {
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end("ok");
        return;
      }
      const site = sites.get(String(request.headers.host || "").toLowerCase());
      if (!site) return reply(response, 404, "UNKNOWN_HOST", "No site is served on this host.");
      if (origins[site.id].startsWith("https:")) response.setHeader("Strict-Transport-Security", "max-age=31536000");
      const ip = clientIp(request);
      const limited = () => reply(response, 429, "RATE_LIMITED", "Too many requests. Wait a minute and try again.");

      if (site.id === "console" && (pathname === "/health" || pathname.startsWith("/api/"))) {
        if (!limits.api.allow(ip)) return limited();
        if (request.method === "POST") {
          if (pathname === "/api/v1/workflows") {
            if (!limits.workflow.allow(ip)) return limited();
            if (fs.statSync(dbPath).size > maxDbBytes) return reply(response, 503, "STORAGE_FULL", "This demo has reached its storage limit.");
          }
          if (pathname.startsWith("/api/v1/demo/") && !limits.fault.allow(ip)) return limited();
        }
        api.routing(request, response);
        return;
      }
      if (site.id !== "console" && (pathname.startsWith("/v1/") || pathname === "/.well-known/afterstate-provider.json")) {
        if (pathname.startsWith("/v1/demo/")) return reply(response, 404, "NOT_FOUND", "Not found.");
        if (!limits.provider.allow(ip)) return limited();
        void signers[site.id].handle(request, response);
        return;
      }
      void site.serve(request, response, pathname);
    } catch (error) {
      console.error(error);
      if (!response.headersSent) reply(response, 500, "INTERNAL_ERROR", "The server could not complete the request.");
      else response.destroy();
    }
  };

  // A local rehearsal gives each site its own port on this machine.
  const rehearsal = Object.values(origins).every((origin) => origin.startsWith("http:"));
  const ports = rehearsal ? [...new Set(Object.values(origins).map((origin) => Number(new URL(origin).port)))] : [Number(env.PORT ?? 8080)];
  const servers = [];
  for (const port of ports) {
    const server = http.createServer(handle);
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, rehearsal ? "127.0.0.1" : env.HOST || "0.0.0.0", resolve);
    });
    servers.push(server);
  }

  return {
    port: servers[0].address().port,
    origins,
    async close() {
      await Promise.all(
        servers.map(
          (server) =>
            new Promise((resolve) => {
              server.close(resolve);
              server.closeAllConnections();
            }),
        ),
      );
      await api.close();
      sqlite.close();
      await Promise.all(Object.values(signers).map((signer) => signer.close()));
      fs.rmSync(sitesDir, { recursive: true, force: true });
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const deployment = await startDeployment();
  console.log(`AFTERSTATE listening on ${deployment.port}`);
  for (const [id, origin] of Object.entries(deployment.origins)) console.log(`  ${id}: ${origin}/`);
  const stop = () => deployment.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
