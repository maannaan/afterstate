import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DemoFaults } from "../../apps/provider-signers/src/demo-faults.mjs";
import { bundleSites } from "../../deploy/bundle.mjs";
import { originsFromEnv } from "../../deploy/origins.mjs";
import { RateLimiter } from "../../deploy/rate-limit.mjs";
import { startDeployment } from "../../deploy/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENV = {
  AFTERSTATE_CONSOLE_ORIGIN: "https://console.example",
  AFTERSTATE_MOVEGO_ORIGIN: "https://movego.example",
  AFTERSTATE_SKYROUTE_ORIGIN: "https://skyroute.example",
  AFTERSTATE_COASTSTAY_ORIGIN: "https://coaststay.example",
};
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-deploy-"));

function request(port, host, pathname, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers: { host, ...headers } }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("origins must be distinct https origins", () => {
  assert.equal(originsFromEnv(ENV).console, "https://console.example");
  assert.throws(() => originsFromEnv({ ...ENV, AFTERSTATE_MOVEGO_ORIGIN: "http://movego.example" }), /https/);
  assert.throws(() => originsFromEnv({ ...ENV, AFTERSTATE_MOVEGO_ORIGIN: ENV.AFTERSTATE_CONSOLE_ORIGIN }), /own origin/);
  assert.throws(() => originsFromEnv({ ...ENV, AFTERSTATE_MOVEGO_ORIGIN: "https://movego.example/path" }), /bare origin/);
});

test("bundled sites use deployed origins and keep the runtime unchanged", () => {
  const out = bundleSites(originsFromEnv(ENV), path.join(temp(), "sites"));
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "console/agent-manifest.json"), "utf8"));
  assert.deepEqual(manifest.allowed_peers, ["https://movego.example", "https://skyroute.example", "https://coaststay.example"]);
  const window = fs.readFileSync(path.join(out, "movego/bridge/booking-window.js"), "utf8");
  assert.match(window, /SIGNER_URL = "https:\/\/movego\.example"/);
  assert.match(window, /https:\/\/console\.example/);
  assert.equal(fs.existsSync(path.join(out, "movego/tests")), false);
  for (const id of Object.keys(originsFromEnv(ENV))) {
    execFileSync("diff", ["-rq", path.join(root, "vendor/agentify-website/runtime"), path.join(out, id, "runtime")]);
  }
});

test("the deployment server routes by host and keeps state across restarts", async () => {
  const env = { ...ENV, PORT: "0", HOST: "127.0.0.1", AFTERSTATE_DATA_DIR: temp(), AFTERSTATE_LOG_LEVEL: "silent" };
  let deployment = await startDeployment(env);
  const json = { "content-type": "application/json" };
  try {
    assert.equal((await request(deployment.port, "other.example", "/")).status, 404);
    assert.equal((await request(deployment.port, "other.example", "/healthz")).status, 200);
    const page = await request(deployment.port, "console.example", "/");
    assert.equal(page.status, 200);
    assert.ok(page.headers["strict-transport-security"]);
    assert.equal((await request(deployment.port, "movego.example", "/../../package.json")).status, 404);
    assert.equal((await request(deployment.port, "movego.example", "/v1/demo/faults", { method: "POST", headers: json, body: "{}" })).status, 404);

    const created = JSON.parse(
      (
        await request(deployment.port, "console.example", "/api/v1/workflows", {
          method: "POST",
          headers: json,
          body: JSON.stringify({ userId: "u", workflowType: "T", destination: "Goa", startDate: "2027-01-20", endDate: "2027-01-22", currency: "INR", budgetMinor: 100 }),
        })
      ).text,
    );
    const keys = (await request(deployment.port, "console.example", "/api/v1/providers/movego/keys")).text;
    await deployment.close();
    deployment = await startDeployment(env);
    const again = await request(deployment.port, "console.example", `/api/v1/workflows/${created.id}`, { headers: { "x-afterstate-workflow-token": created.accessToken } });
    assert.equal(again.status, 200);
    assert.equal((await request(deployment.port, "console.example", "/api/v1/providers/movego/keys")).text, keys);
  } finally {
    await deployment.close();
  }
});

test("rate limits and fault expiry", async () => {
  const limiter = new RateLimiter(2);
  assert.deepEqual([limiter.allow("a"), limiter.allow("a"), limiter.allow("a"), limiter.allow("b")], [true, true, false, true]);
  const faults = new DemoFaults(true, 10);
  faults.set("STATUS_UNAVAILABLE");
  assert.equal(faults.has("STATUS_UNAVAILABLE"), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(faults.has("STATUS_UNAVAILABLE"), false);
});
