import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "runtime") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, results);
    else results.push(full);
  }
  return results;
}

const BROWSER_ROOTS = [
  "apps/afterstate-console/public",
  "apps/afterstate-console/src",
  "apps/afterstate-console/dist",
  "apps/providers/movego-transport",
  "apps/providers/skyroute-flights",
  "apps/providers/coaststay-hotels",
];

const FORBIDDEN_PATTERNS = [
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /crypto\.subtle\.sign\b/,
  /createPrivateKey\b/,
  /generateKeyPairSync\b/,
  /node:crypto/,
  /@afterstate\/evidence/,
  /@afterstate\/sdk/,
];

test("no private keys or client-side signing exist in browser assets, manifests or networks", () => {
  for (const relative of BROWSER_ROOTS) {
    const base = path.join(root, relative);
    for (const file of walk(base)) {
      if (file.includes(`${path.sep}tests${path.sep}`)) continue;
      if (file.endsWith(".pem") || file.endsWith(".key") || file.endsWith(".private.json")) {
        assert.fail(`Private key file found in browser-served tree: ${file}`);
      }
      if (!/\.(js|mjs|ts|tsx|json|hocon|html)$/.test(file)) continue;
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of FORBIDDEN_PATTERNS) {
        assert.equal(pattern.test(content), false, `Forbidden pattern ${pattern} in ${path.relative(root, file)}`);
      }
    }
  }
});

test("public manifests and network files contain no signing secrets or private JWK fields", () => {
  const publicFiles = [
    "apps/afterstate-console/public/agent-manifest.json",
    "apps/afterstate-console/public/afterstate_console.network.json",
    "apps/providers/movego-transport/agent-manifest.json",
    "apps/providers/movego-transport/movego_transport.network.json",
    "apps/providers/skyroute-flights/agent-manifest.json",
    "apps/providers/skyroute-flights/skyroute_flights.network.json",
    "apps/providers/coaststay-hotels/agent-manifest.json",
    "apps/providers/coaststay-hotels/coaststay_hotels.network.json",
  ];
  for (const relative of publicFiles) {
    const content = fs.readFileSync(path.join(root, relative), "utf8");
    assert.equal(/PRIVATE KEY|signing[_-]?secret|privateKey|"d"\s*:/i.test(content), false, relative);
  }
});
