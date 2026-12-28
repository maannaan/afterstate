import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ActionRegistry } from "../../vendor/agentify-website/runtime/actions.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

for (const dir of ["movego-transport", "skyroute-flights", "coaststay-hotels"]) {
  test(`${dir} bridge actions register with the official runtime`, async () => {
    const url = pathToFileURL(path.join(root, "apps/providers", dir, "bridge/bridge-actions.js"));
    const { registerActions } = await import(url.href);
    const registry = new ActionRegistry();
    const scope = { base: "http://127.0.0.1:8081/", network: dir };
    registerActions({ register: (definition) => registry.register(scope, definition) });
    assert.ok(registry.entries.size >= 4);
  });
}
