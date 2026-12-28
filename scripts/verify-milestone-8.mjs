import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification/milestone-8");
const results = [];

function check(name, fn) {
  try {
    results.push({ name, passed: true, detail: fn() ?? "" });
  } catch (error) {
    results.push({ name, passed: false, detail: String(error.stderr || error.stdout || error.message) });
  }
}
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-sdk-")));
try {
  run("pnpm", ["pack", "--pack-destination", tmp], path.join(root, "packages/sdk"));
  const consumer = path.join(tmp, "consumer");
  const modules = path.join(consumer, "node_modules");
  const installed = path.join(modules, "@afterstate/sdk");
  fs.mkdirSync(installed, { recursive: true });
  run("tar", ["-xzf", path.join(tmp, "afterstate-sdk-0.1.0.tgz"), "--strip-components=1", "-C", installed], tmp);
  const pkg = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
  for (const dep of Object.keys(pkg.dependencies)) {
    fs.cpSync(fs.realpathSync(path.join(root, "packages/sdk/node_modules", dep)), path.join(modules, dep), { recursive: true });
  }
  fs.writeFileSync(path.join(consumer, "package.json"), JSON.stringify({ name: "consumer", type: "module" }));

  check("sdk-has-no-workspace-or-react-dependency", () => {
    assert(JSON.stringify(Object.keys(pkg.dependencies)) === '["zod"]', JSON.stringify(pkg.dependencies));
    return Object.keys(pkg.dependencies).join(", ");
  });

  check("sdk-imports-independently", () => {
    fs.writeFileSync(
      path.join(consumer, "use.mjs"),
      `import * as sdk from "@afterstate/sdk";
import schema from "@afterstate/sdk/schemas/receipt.schema.json" with { type: "json" };
const resolved = import.meta.resolve("@afterstate/sdk");
if (!resolved.includes(${JSON.stringify(consumer)})) throw new Error(resolved);
const key = sdk.generateSigningKey("solo");
const server = new sdk.ProviderServer({
  providerId: "solo", name: "Solo", signingKey: key, ledger: new sdk.MemoryLedger(), authorizeWrite: () => true,
  adapter: { quote: () => ({ amountMinor: 500, currency: "USD" }), commit: () => ({ reference: "S-1" }) },
});
const listener = await server.listen();
const request = { serviceId: "one" };
const terms = sdk.buildTerms({ providerId: "solo", request, amountMinor: 500, currency: "USD" });
const binding = { workflowId: "wf", commitmentId: "cmt", operationId: "op", idempotencyKey: "solo_key_1", termsHash: sdk.termsHash(terms) };
const outcome = await sdk.sendProviderWrite(listener.url, { ...binding, request });
const provider = new sdk.AfterstateProvider({ providerId: "solo", baseUrl: listener.url });
const result = await provider.reconcile({ operationType: "create_booking", expected: { ...binding, providerId: "solo", requestHash: sdk.requestHash(request), amountMinor: 500, currency: "USD", allowedStatuses: ["CONFIRMED"] } });
await listener.close();
if (outcome.outcome !== "RESPONSE" || result.decision.decision !== "CONFIRM" || !schema.properties) throw new Error("unexpected result");
console.log(Object.keys(sdk).length + " exports, decision " + result.decision.decision);`,
    );
    return run(process.execPath, ["use.mjs"], consumer);
  });

  check("sdk-types-resolve-for-a-consumer", () => {
    fs.cpSync(fs.realpathSync(path.join(root, "packages/sdk/node_modules/@types/node")), path.join(modules, "@types/node"), { recursive: true });
    const undici = path.join(fs.realpathSync(path.join(root, "packages/sdk/node_modules/@types/node")), "../../undici-types");
    fs.cpSync(fs.realpathSync(undici), path.join(modules, "undici-types"), { recursive: true });
    fs.writeFileSync(
      path.join(consumer, "use.ts"),
      `import { AfterstateClient, RecoveryEngine, type Operation, type RecoveryDecision } from "@afterstate/sdk";
const client = new AfterstateClient({ baseUrl: "https://api.example" });
export async function load(id: string): Promise<Operation> { return client.operations.get(id); }
export const decision: RecoveryDecision = new RecoveryEngine().decide({ operationType: "create_booking", history: [], current: [], providerAvailable: false });
// @ts-expect-error budgetMinor is required
void client.workflows.create({ userId: "u", workflowType: "t", currency: "USD" });`,
    );
    const tsc = path.join(root, "packages/sdk/node_modules/typescript/bin/tsc");
    run(process.execPath, [tsc, "--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", "use.ts"], consumer);
    return "typechecked";
  });

  check("sdk-source-is-free-of-demo-providers", () => {
    const dir = path.join(installed, "dist");
    for (const file of fs.readdirSync(dir, { recursive: true })) {
      const full = path.join(dir, String(file));
      if (!fs.statSync(full).isFile()) continue;
      assert(!/movego|skyroute|coaststay|from "react"/i.test(fs.readFileSync(full, "utf8")), String(file));
    }
    return "clean";
  });

  check("provider-example-runs", () => {
    const output = run(process.execPath, [path.join(root, "scripts/run-example.mjs")], root);
    for (const line of ["UNKNOWN", "SUCCEEDED (VERIFIED_RECEIPT)", "Event log intact: true", "Order 2: FAILED", "Approved replacement: SUCCEEDED"]) {
      assert(output.includes(line), `missing ${line}`);
    }
    return output.split("\n").join(" | ");
  });

  check("documentation-is-present", () => {
    const docs = ["README.md", "packages/sdk/README.md", "examples/minimal-provider/README.md", "docs/protocol.md", "docs/security-model.md", "docs/architecture.md", "docs/testing.md"];
    for (const doc of docs) assert(fs.statSync(path.join(root, doc)).size > 500, doc);
    assert(fs.readFileSync(path.join(root, "docs/architecture.md"), "utf8").includes("```mermaid"), "architecture diagram");
    assert(fs.readFileSync(path.join(root, "README.md"), "utf8").includes("## Quickstart"), "quickstart");
    return `${docs.length} documents`;
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const passed = results.filter((item) => item.passed).length;
const text = [
  "AFTERSTATE Milestone 8 SDK verification",
  ...results.map((item) => `${item.passed ? "PASS" : "FAIL"}  ${item.name}\n        ${item.detail}`),
  "",
  `Result: ${passed === results.length ? "PASS" : "FAIL"} (${passed}/${results.length})`,
].join("\n");
fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(path.join(reportDir, "sdk-verification.txt"), `${text}\n`);
console.log(text);
process.exit(passed === results.length ? 0 : 1);
