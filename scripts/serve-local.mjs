import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serve = path.join(root, "vendor/agentify-website/scripts/serve_site.mjs");
const apiEntry = path.join(root, "apps/afterstate-api/dist/index.js");
const signerCli = path.join(root, "apps/provider-signers/src/cli.mjs");
const adminToken = randomBytes(32).toString("hex");
const adminHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` };

const children = [
  spawn(
    process.execPath,
    [serve, path.join(root, "apps/afterstate-console/dist"), "--host", "127.0.0.1", "--port", "8080", "--open-as", "localhost"],
    { stdio: "inherit" },
  ),
  spawn(
    process.execPath,
    [serve, path.join(root, "apps/providers/movego-transport"), "--host", "127.0.0.1", "--port", "8081", "--open-as", "127.0.0.1"],
    { stdio: "inherit" },
  ),
  spawn(
    process.execPath,
    [serve, path.join(root, "apps/providers/skyroute-flights"), "--host", "127.0.0.1", "--port", "8082", "--open-as", "127.0.0.1"],
    { stdio: "inherit" },
  ),
  spawn(
    process.execPath,
    [serve, path.join(root, "apps/providers/coaststay-hotels"), "--host", "127.0.0.1", "--port", "8083", "--open-as", "127.0.0.1"],
    { stdio: "inherit" },
  ),
  spawn(process.execPath, [signerCli, "start-all"], {
    stdio: "inherit",
    cwd: path.join(root, "apps/provider-signers"),
    env: { ...process.env, PROVIDER_DEMO_FAULTS: process.env.PROVIDER_DEMO_FAULTS ?? "1" },
  }),
  spawn(process.execPath, [apiEntry], {
    stdio: "inherit",
    cwd: path.join(root, "apps/afterstate-api"),
    env: {
      ...process.env,
      AFTERSTATE_API_HOST: "127.0.0.1",
      AFTERSTATE_API_PORT: "8090",
      AFTERSTATE_ADMIN_TOKEN: adminToken,
      AFTERSTATE_DEMO_FAULTS: process.env.PROVIDER_DEMO_FAULTS ?? "1",
      AFTERSTATE_DB_PATH: path.join(root, "apps/afterstate-api/data/afterstate.sqlite"),
    },
  }),
];

async function syncProviderKeys() {
  const apiBase = "http://127.0.0.1:8090";
  const signers = [
    ["movego", "http://127.0.0.1:9081"],
    ["skyroute", "http://127.0.0.1:9082"],
    ["coaststay", "http://127.0.0.1:9083"],
  ];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const health = await fetch(`${apiBase}/health`);
      if (!health.ok) throw new Error("not ready");
      for (const [providerId, url] of signers) {
        const res = await fetch(`${url}/v1/keys`);
        if (!res.ok) throw new Error(`${providerId} signer not ready`);
        const { keys } = await res.json();
        for (const key of keys) {
          const registered = await fetch(`${apiBase}/api/v1/providers/${providerId}/keys`, {
            method: "POST",
            headers: adminHeaders,
            body: JSON.stringify({
              keyId: key.keyId,
              algorithm: key.alg,
              publicKeyJwk: key.publicKeyJwk,
              status: key.status,
              createdAt: key.createdAt,
              retiredAt: key.retiredAt,
            }),
          });
          if (!registered.ok) throw new Error(`could not register ${key.keyId}`);
          const stored = await registered.json();
          if (key.status === "RETIRED" && stored.status === "ACTIVE") {
            await fetch(`${apiBase}/api/v1/providers/${providerId}/keys/${key.keyId}/status`, {
              method: "POST",
              headers: adminHeaders,
              body: JSON.stringify({ status: "RETIRED", at: key.retiredAt }),
            });
          }
        }
      }
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

syncProviderKeys().catch(() => {});

function shutdown() {
  for (const child of children) {
    child.kill("SIGTERM");
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
