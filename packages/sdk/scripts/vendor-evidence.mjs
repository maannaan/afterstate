import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Copies the shared evidence primitives into the SDK so the packed SDK stands alone.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.resolve(root, "../evidence/src");
const target = path.join(root, "src/vendor");
fs.mkdirSync(target, { recursive: true });
for (const file of ["index.js", "index.d.ts"]) fs.copyFileSync(path.join(source, file), path.join(target, file));
if (process.argv.includes("--dist")) {
  fs.copyFileSync(path.join(source, "index.d.ts"), path.join(root, "dist/vendor/index.d.ts"));
}
