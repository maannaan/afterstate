import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const source = path.join(root, "vendor/agentify-website/runtime");

test("console and provider runtimes match the vendored official runtime", () => {
  for (const target of [
    path.join(root, "apps/providers/movego-transport/runtime"),
    path.join(root, "apps/providers/skyroute-flights/runtime"),
    path.join(root, "apps/providers/coaststay-hotels/runtime"),
    path.join(root, "apps/afterstate-console/public/runtime"),
  ]) {
    const diff = spawnSync("diff", ["-rq", source, target], { encoding: "utf8" });
    assert.equal(diff.status, 0, diff.stdout + diff.stderr);
  }
});
