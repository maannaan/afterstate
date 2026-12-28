import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDER_IDS, SITES, originsFromEnv } from "../deploy/origins.mjs";

// Usage: node scripts/verify-milestone-9.mjs [--rehearsal] [--skip-browser]
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rehearsal = process.argv.includes("--rehearsal");
const env = rehearsal
  ? {
      ...process.env,
      AFTERSTATE_CONSOLE_ORIGIN: "http://localhost:7080",
      AFTERSTATE_MOVEGO_ORIGIN: "http://127.0.0.1:7081",
      AFTERSTATE_SKYROUTE_ORIGIN: "http://127.0.0.1:7082",
      AFTERSTATE_COASTSTAY_ORIGIN: "http://127.0.0.1:7083",
    }
  : process.env;
const origins = originsFromEnv(env);
const reportDir = env.AFTERSTATE_REPORT_DIR || path.join(root, rehearsal ? "docs/verification/milestone-9/rehearsal" : "docs/verification/milestone-9");
fs.mkdirSync(reportDir, { recursive: true });

const results = [];
const record = (name, passed, detail = "") => {
  results.push({ name, passed: Boolean(passed), detail });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `\n        ${detail}` : ""}`);
};
const get = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20000) });

for (const [id, site] of Object.entries(SITES)) {
  const origin = origins[id];
  const files = ["agent-manifest.json", `${site.network}.network.json`, "links.json", "agent-mcp.json", ".well-known/nsdeploy.json", ".well-known/nsdeploy-agent.json"];
  const problems = [];
  for (const file of files) {
    const res = await get(`${origin}/${file}`, { headers: { Origin: "https://caller.example" } });
    const text = await res.text();
    if (res.status !== 200) problems.push(`${file} ${res.status}`);
    else if (res.headers.get("access-control-allow-origin") !== "*") problems.push(`${file} lacks CORS`);
    else if (!rehearsal && /localhost|127\.0\.0\.1/.test(text)) problems.push(`${file} has a local address`);
    else JSON.parse(text);
  }
  record(`${id}-public-files-load`, problems.length === 0, problems.join(", ") || `${files.length} files`);

  const page = await get(`${origin}/`);
  record(`${id}-page-loads`, page.status === 200 && (rehearsal || page.headers.has("strict-transport-security")), `${origin}/`);
  const bridge = await get(`${origin}/bridge/action-bridge.html`);
  record(`${id}-bridge-can-be-framed`, bridge.status === 200 && !bridge.headers.has("x-frame-options"));
  const worker = await get(`${origin}/runtime/sandbox-worker.js`);
  record(`${id}-worker-csp`, worker.headers.get("content-security-policy")?.includes("default-src 'none'"));
  const hidden = await get(`${origin}/tests/`);
  record(`${id}-hides-private-files`, hidden.status === 404);
}

const manifest = await (await get(`${origins.console}/agent-manifest.json`)).json();
record("console-allows-only-the-three-providers", JSON.stringify([...manifest.allowed_peers].sort()) === JSON.stringify(PROVIDER_IDS.map((id) => origins[id]).sort()));

const health = await get(`${origins.console}/health`);
record("api-is-healthy", health.status === 200 && (await health.json()).status === "ok");
const providers = await (await get(`${origins.console}/api/v1/providers`)).json();
record("api-knows-deployed-provider-origins", PROVIDER_IDS.every((id) => providers.find((item) => item.id === id)?.origin === origins[id]));
const denied = await get(`${origins.console}/api/v1/workflows/wf_missing`);
record("api-requires-workflow-token", denied.status === 403);
const preflight = await get(`${origins.console}/api/v1/workflows`, {
  method: "OPTIONS",
  headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
});
record("api-refuses-foreign-cors", !preflight.headers.get("access-control-allow-origin"));

for (const id of PROVIDER_IDS) {
  const origin = origins[id];
  const metadata = await (await get(`${origin}/.well-known/afterstate-provider.json`)).json();
  const registered = await (await get(`${origins.console}/api/v1/providers/${id}/keys`)).json();
  const active = metadata.keys.find((key) => key.status === "ACTIVE");
  record(`${id}-signing-key-is-registered`, registered.keys.some((key) => key.keyId === active?.keyId), active?.keyId);
  const foreign = await get(`${origin}/v1/bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origins.console },
    body: "{}",
  });
  record(`${id}-refuses-writes-from-other-origins`, foreign.status === 403);
  const fault = await get(`${origin}/v1/demo/faults`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"fault":"CLEAR"}' });
  record(`${id}-hides-direct-fault-route`, fault.status === 404);
}

for (const id of PROVIDER_IDS) {
  const result = spawnSync(
    process.execPath,
    [path.join(root, "vendor/agentify-website/scripts/check_partner.mjs"), `${origins[id]}/${SITES[id].network}`, "--origin", origins.console],
    { encoding: "utf8" },
  );
  fs.writeFileSync(path.join(reportDir, `partner-${id}.txt`), result.stdout + result.stderr);
  record(`${id}-partner-check`, result.status === 0);
}

for (const id of Object.keys(SITES)) {
  const args = [path.join(root, "vendor/conformance/check_site.mjs"), `${origins[id]}/`, ...(rehearsal ? ["--local-site", "--scripted-only"] : [])];
  const result = spawnSync(process.execPath, args, { encoding: "utf8", cwd: root, timeout: 600000 });
  const output = `${result.stdout}${result.stderr}`;
  fs.writeFileSync(path.join(reportDir, `conformance-${id}.txt`), output);
  record(`${id}-conformance`, result.status === 0, output.split("\n").find((line) => line.startsWith("Result:")) ?? "");
}

if (!process.argv.includes("--skip-browser")) {
  for (const milestone of [6, 7]) {
    const dir = path.join(reportDir, `browser-m${milestone}`);
    const result = spawnSync(process.execPath, [path.join(root, `scripts/verify-milestone-${milestone}.mjs`)], {
      encoding: "utf8",
      cwd: root,
      env: { ...env, AFTERSTATE_REPORT_DIR: dir },
      timeout: 600000,
    });
    const output = `${result.stdout}${result.stderr}`;
    const summary = output.split("\n").filter((line) => /^(FAIL|Result)/.test(line)).join(" ");
    record(`browser-milestone-${milestone}`, result.status === 0, summary || output.slice(-500));
  }
}

const passed = results.filter((item) => item.passed).length;
const line = `Result: ${passed === results.length ? "PASS" : "FAIL"} (${passed}/${results.length})`;
fs.writeFileSync(path.join(reportDir, "deployment-checks.json"), `${JSON.stringify({ origins, checkedAt: new Date().toISOString(), results }, null, 2)}\n`);
fs.writeFileSync(path.join(reportDir, "deployment-checks.txt"), `${results.map((item) => `${item.passed ? "PASS" : "FAIL"}  ${item.name}  ${item.detail}`).join("\n")}\n\n${line}\n`);
console.log(`\n${line}`);
process.exit(passed === results.length ? 0 : 1);
