import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const apiPort = await freePort();
const providerPort = await freePort();
const adminToken = randomUUID();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-example-"));
const apiUrl = `http://127.0.0.1:${apiPort}`;

const api = spawn(process.execPath, [path.join(root, "apps/afterstate-api/dist/index.js")], {
  stdio: ["ignore", "ignore", "inherit"],
  env: {
    ...process.env,
    AFTERSTATE_API_HOST: "127.0.0.1",
    AFTERSTATE_API_PORT: String(apiPort),
    AFTERSTATE_DB_PATH: path.join(dir, "example.sqlite"),
    AFTERSTATE_LOG_LEVEL: "silent",
    AFTERSTATE_ADMIN_TOKEN: adminToken,
    AFTERSTATE_WORKFLOW_AUTH: "1",
    AFTERSTATE_PROVIDER_ENDPOINTS: JSON.stringify({ printshop: `http://127.0.0.1:${providerPort}` }),
  },
});

let code = 1;
try {
  for (let attempt = 0; ; attempt += 1) {
    if (await fetch(`${apiUrl}/health`).then((res) => res.ok, () => false)) break;
    if (attempt > 100 || api.exitCode !== null) throw new Error("The API did not start. Run `pnpm build` first.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const example = spawn(process.execPath, [path.join(root, "examples/minimal-provider/dist/main.js")], {
    stdio: "inherit",
    env: { ...process.env, AFTERSTATE_API_URL: apiUrl, AFTERSTATE_ADMIN_TOKEN: adminToken, EXAMPLE_PROVIDER_PORT: String(providerPort) },
  });
  code = await new Promise((resolve) => example.on("exit", (status) => resolve(status ?? 1)));
} finally {
  api.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
