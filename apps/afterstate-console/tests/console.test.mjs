import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("console manifest lists the three independent provider origins", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/agent-manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.allowed_peers, [
    "http://127.0.0.1:8081",
    "http://127.0.0.1:8082",
    "http://127.0.0.1:8083",
  ]);
  assert.equal(manifest.peer_policy.mode, "closed");
  assert.equal(manifest.networks[0].name, "afterstate_console");
});

test("console network calls each provider network URL", async () => {
  const network = JSON.parse(await readFile(new URL("../public/afterstate_console.network.json", import.meta.url), "utf8"));
  const tools = network.tools[0].tools;
  assert.equal(tools.includes("website_get_console_state"), true);
  assert.equal(tools.includes("http://127.0.0.1:8081/movego_transport"), true);
  assert.equal(tools.includes("http://127.0.0.1:8082/skyroute_flights"), true);
  assert.equal(tools.includes("http://127.0.0.1:8083/coaststay_hotels"), true);
});

test("console state lists three providers and the demo trip in minor units", async () => {
  const { App } = await import("../public/script.js");
  const state = App.page.getState();
  assert.equal(state.milestone, 9);
  assert.deepEqual(state.providers.map((provider) => provider.id), ["skyroute", "coaststay", "movego"]);
  assert.equal(state.demoTrip.totalMinor, 2570000);
  assert.equal(state.demoTrip.budgetMinor, 3500000);
});

test("console state reports the visitor's current trip to the assistant", async () => {
  const { App } = await import("../public/script.js");
  assert.equal(App.page.getState().currentTrip, null);
  globalThis.__afterstateConsole = { workflowId: "wf_1", health: "RECONCILING" };
  try {
    assert.equal(App.page.getState().currentTrip.health, "RECONCILING");
  } finally {
    delete globalThis.__afterstateConsole;
  }
});

test("console rejects malformed provider data and maps lost results to unknown", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ root: new URL("..", import.meta.url).pathname, server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const model = await server.ssrLoadModule("/src/model.ts");
    const movego = model.spec("movego");
    const service = { id: "TR-309", name: "Sedan", amountMinor: 120000, currency: "INR", seats: 3 };
    assert.deepEqual(model.readCatalog({ providerId: "movego", services: [service, null, { ...service, amountMinor: -1 }] }, movego), [service]);
    assert.throws(() => model.readCatalog({ providerId: "skyroute", services: [service] }, movego));

    const request = { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 };
    const quote = { ok: true, ...request, serviceName: "Sedan", amountMinor: 120000, currency: "INR" };
    assert.equal(model.checkQuote(quote, request, movego).amountMinor, 120000);
    assert.throws(() => model.checkQuote({ ...quote, serviceId: "TR-410" }, request, movego));
    assert.throws(() => model.checkQuote({ ...quote, amountMinor: 1.5 }, request, movego));
    assert.throws(() => model.checkQuote(null, request, movego));

    const operation = { version: 3 };
    assert.equal(model.outcomeFor(operation, null).outcome, "TRANSPORT_ERROR");
    assert.equal(model.outcomeFor(operation, { ok: true }).outcome, "TRANSPORT_ERROR");
    assert.equal(model.outcomeFor(operation, { ok: false, outcome: "UNKNOWN" }).outcome, "TRANSPORT_ERROR");
    assert.equal(model.outcomeForError(operation, new Error("Action response timed out; outcome unknown.")).outcome, "TIMEOUT");
    assert.equal(model.money(100, "bogus"), "100 (minor units)");
  } finally {
    await server.close();
  }
});
