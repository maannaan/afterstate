import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ActionRegistry, pickSlyData, validateData } from "../../vendor/agentify-website/runtime/actions.js";
import { manifestAllowsPeer } from "../../vendor/agentify-website/runtime/engine.js";
import {
  AgentNetwork,
  allowedDownstreamSly,
  allowedFromDownstreamSly,
  allowedUpstreamSly,
  filterSlyData,
  validateNetwork,
} from "../../vendor/agentify-website/runtime/kernel.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

const SITES = [
  { dir: "apps/afterstate-console/public", network: "afterstate_console" },
  { dir: "apps/providers/movego-transport", network: "movego_transport" },
  { dir: "apps/providers/skyroute-flights", network: "skyroute_flights" },
  { dir: "apps/providers/coaststay-hotels", network: "coaststay_hotels" },
];
const PROVIDERS = SITES.slice(1);

async function bridge(site) {
  const url = pathToFileURL(path.join(root, site.dir, "bridge/bridge-actions.js"));
  const { registerActions } = await import(url.href);
  const registry = new ActionRegistry();
  registerActions({ register: (definition) => registry.register({ base: "http://127.0.0.1/", network: site.network }, definition) });
  return [...registry.entries.values()];
}

test("the console denies every peer outside its three providers", () => {
  const manifest = read("apps/afterstate-console/public/agent-manifest.json");
  for (const target of [
    "https://evil.example/agent",
    "http://127.0.0.1:8084/movego_transport",
    "http://localhost:8081/movego_transport",
    "https://127.0.0.1:8081/movego_transport",
    "http://127.0.0.1:8090/api",
    "http://127.0.0.1:9081/v1",
  ]) {
    assert.equal(manifestAllowsPeer(target, manifest), false, target);
  }
});

test("providers cannot call each other or the console", () => {
  for (const site of PROVIDERS) {
    const manifest = read(`${site.dir}/agent-manifest.json`);
    for (const target of ["http://localhost:8080/afterstate_console", "http://127.0.0.1:8081/x", "http://127.0.0.1:8082/x", "http://127.0.0.1:8083/x"]) {
      assert.equal(manifestAllowsPeer(target, manifest), false, `${site.network} -> ${target}`);
    }
  }
});

test("bridge actions are exposed only to the console origin", async () => {
  for (const site of PROVIDERS) {
    for (const entry of await bridge(site)) {
      assert.deepEqual(entry.callerOrigins, ["http://localhost:8080"], `${site.network}.${entry.name}`);
      if (entry.effect !== "read") assert.equal(entry.confirmsInWindow, true, `${site.network}.${entry.name}`);
    }
  }
});

test("FI-14: malformed network definitions fail validation", () => {
  const good = read("apps/providers/movego-transport/movego_transport.network.json");
  assert.deepEqual(validateNetwork(new AgentNetwork(structuredClone(good), "movego_transport")).errors, []);
  const broken = structuredClone(good);
  broken.tools[0].tools = [...(broken.tools[0].tools || []), "missing_agent"];
  assert.ok(validateNetwork(new AgentNetwork(broken, "movego_transport")).errors.length > 0);
  assert.ok(validateNetwork(new AgentNetwork({ tools: [] }, "empty")).errors.length > 0);
});

test("FI-15: no network or action passes private context across a boundary", async () => {
  const secret = { visitor_note: "private", api_key: "sk-test" };
  for (const site of SITES) {
    const network = new AgentNetwork(read(`${site.dir}/${site.network}.network.json`), site.network);
    for (const agent of network.config.tools) {
      for (const rule of [allowedDownstreamSly(agent), allowedUpstreamSly(agent), allowedFromDownstreamSly(agent)]) {
        assert.deepEqual(filterSlyData(secret, rule), {}, `${site.network}.${agent.name}`);
      }
    }
  }
  for (const site of PROVIDERS) {
    for (const entry of await bridge(site)) {
      assert.deepEqual(pickSlyData(secret, entry.slyData.reads), {});
      assert.deepEqual(pickSlyData(secret, entry.slyData.writes), {});
    }
  }
});

test("bridge actions reject unexpected or out-of-range arguments", async () => {
  for (const site of PROVIDERS) {
    for (const entry of await bridge(site)) {
      assert.throws(() => validateData(entry.inputSchema, { travellerName: "x", injected: true }), `${site.network}.${entry.name}`);
    }
    const quote = (await bridge(site)).find((entry) => entry.name === "quote_service");
    const args = Object.fromEntries(
      Object.entries(quote.inputSchema.properties).map(([key, schema]) => [key, schema.enum?.[0] ?? (schema.format === "date" ? "2027-01-20" : 2)]),
    );
    validateData(quote.inputSchema, args);
    const count = "guestCount" in args ? "guestCount" : "passengerCount";
    assert.throws(() => validateData(quote.inputSchema, { ...args, [count]: 99 }));
    assert.throws(() => validateData(quote.inputSchema, { ...args, serviceId: "XX-000" }));
  }
});
