import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SITES, originsFromEnv } from "./origins.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildNetwork = path.join(root, "vendor/agentify-website/scripts/build_network.mjs");
const SKIP = new Set(["tests", "node_modules", "package.json", ".DS_Store"]);
const LOCAL = /https?:\/\/(localhost|127\.0\.0\.1):\d+/;

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? files(full) : [full];
  });
}

/** Copies the four sites into `outDir` with their local addresses replaced. */
export function bundleSites(origins, outDir, { faultTtlSeconds } = {}) {
  const replacements = Object.entries(SITES).flatMap(([id, site]) => [
    [site.local, origins[id]],
    ...(site.signer ? [[site.signer, origins[id]]] : []),
  ]);
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const [id, site] of Object.entries(SITES)) {
    const source = path.join(root, site.dir);
    const target = path.join(outDir, id);
    fs.cpSync(source, target, { recursive: true, filter: (file) => !SKIP.has(path.basename(file)) });
    for (const file of files(target)) {
      const relative = path.relative(target, file).split(path.sep).join("/");
      if (relative.startsWith("runtime/") || relative.startsWith("assets/")) continue;
      if (!/\.(js|json|hocon|html)$/.test(file)) continue;
      let text = fs.readFileSync(file, "utf8");
      for (const [from, to] of replacements) text = text.replaceAll(from, to);
      fs.writeFileSync(file, text);
    }
    const built = spawnSync(process.execPath, [buildNetwork, `${site.network}.hocon`, "--manifest", "agent-manifest.json"], {
      cwd: target,
      encoding: "utf8",
    });
    if (built.status !== 0) throw new Error(`Could not build ${site.network}: ${built.stderr || built.stdout}`);
    if (id === "console") {
      const config = JSON.stringify({ ...origins, api: origins.console, ...(faultTtlSeconds ? { faultTtlSeconds } : {}) });
      const index = path.join(target, "index.html");
      const meta = `<meta name="afterstate-origins" content="${config.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">`;
      fs.writeFileSync(index, fs.readFileSync(index, "utf8").replace("</head>", `  ${meta}\n  </head>`));
    }
    const loopback = Object.values(origins).some((origin) => LOCAL.test(origin));
    if (!loopback) {
      for (const file of files(target)) {
        const relative = path.relative(target, file).split(path.sep).join("/");
        if (relative.startsWith("runtime/") || relative.startsWith("assets/")) continue;
        if (LOCAL.test(fs.readFileSync(file, "utf8"))) throw new Error(`${id}/${relative} still has a local address.`);
      }
    }
  }
  fs.writeFileSync(path.join(outDir, "origins.json"), `${JSON.stringify(origins, null, 2)}\n`);
  return outDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = bundleSites(originsFromEnv(), path.resolve(process.argv[2] ?? path.join(root, "deploy/out")));
  console.log(`Bundled sites in ${out}`);
}
