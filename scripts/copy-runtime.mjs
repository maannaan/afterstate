import { cpSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "vendor/agentify-website/runtime");
const targets = [
  path.join(root, "apps/providers/movego-transport/runtime"),
  path.join(root, "apps/providers/skyroute-flights/runtime"),
  path.join(root, "apps/providers/coaststay-hotels/runtime"),
  path.join(root, "apps/afterstate-console/public/runtime"),
];

for (const target of targets) {
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  const diff = spawnSync("diff", ["-rq", source, target], { encoding: "utf8" });
  if (diff.status !== 0) {
    throw new Error(`Runtime copy drifted at ${target}:\n${diff.stdout}${diff.stderr}`);
  }
}

console.log("Official runtime copied unchanged to console and the three providers.");
