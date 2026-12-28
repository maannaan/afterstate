import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const providers = [
  {
    id: "movego",
    dir: "apps/providers/movego-transport",
    network: "movego_transport",
    origin: "http://127.0.0.1:8081",
  },
  {
    id: "skyroute",
    dir: "apps/providers/skyroute-flights",
    network: "skyroute_flights",
    origin: "http://127.0.0.1:8082",
  },
  {
    id: "coaststay",
    dir: "apps/providers/coaststay-hotels",
    network: "coaststay_hotels",
    origin: "http://127.0.0.1:8083",
  },
];

test("each provider publishes its own closed manifest and network", async () => {
  const origins = new Set();
  const networks = new Set();
  for (const provider of providers) {
    const manifest = JSON.parse(await readFile(path.join(root, provider.dir, "agent-manifest.json"), "utf8"));
    const network = JSON.parse(await readFile(path.join(root, provider.dir, `${provider.network}.network.json`), "utf8"));
    assert.equal(manifest.networks[0].name, provider.network);
    assert.deepEqual(manifest.allowed_peers, []);
    assert.equal(manifest.peer_policy.mode, "closed");
    assert.equal(network.tools[0].name.endsWith("_assistant"), true);
    origins.add(provider.origin);
    networks.add(provider.network);
  }
  assert.equal(origins.size, 3);
  assert.equal(networks.size, 3);
});

test("console allowed peers match the three provider origins", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "apps/afterstate-console/public/agent-manifest.json"), "utf8"));
  assert.deepEqual(manifest.allowed_peers, providers.map((provider) => provider.origin));
});
