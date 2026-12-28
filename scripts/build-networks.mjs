import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "vendor/agentify-website/scripts/build_network.mjs");
const check = process.argv.includes("--check");

const sites = [
  {
    cwd: path.join(root, "apps/providers/movego-transport"),
    hocon: "movego_transport.hocon",
  },
  {
    cwd: path.join(root, "apps/providers/skyroute-flights"),
    hocon: "skyroute_flights.hocon",
  },
  {
    cwd: path.join(root, "apps/providers/coaststay-hotels"),
    hocon: "coaststay_hotels.hocon",
  },
  {
    cwd: path.join(root, "apps/afterstate-console"),
    hocon: "public/afterstate_console.hocon",
    manifest: "public/agent-manifest.json",
  },
];

for (const site of sites) {
  const args = [build, site.hocon, "--manifest", site.manifest || "agent-manifest.json"];
  if (check) {
    args.push("--check");
  }
  const result = spawnSync(process.execPath, args, { cwd: site.cwd, stdio: "inherit" });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
