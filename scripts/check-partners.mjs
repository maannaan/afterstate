import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = path.join(root, "vendor/agentify-website/scripts/check_partner.mjs");
const partners = [
  "http://127.0.0.1:8081/movego_transport",
  "http://127.0.0.1:8082/skyroute_flights",
  "http://127.0.0.1:8083/coaststay_hotels",
];

for (const partner of partners) {
  const result = spawnSync(
    process.execPath,
    [check, partner, "--origin", "http://localhost:8080"],
    { stdio: "inherit" },
  );
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
