import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { protocolJsonSchemas } from "../dist/schemas.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../schemas");
fs.mkdirSync(dir, { recursive: true });
for (const [name, schema] of Object.entries(protocolJsonSchemas())) {
  fs.writeFileSync(path.join(dir, `${name}.schema.json`), `${JSON.stringify(schema, null, 2)}\n`);
}
console.log(`Wrote ${Object.keys(protocolJsonSchemas()).length} JSON Schemas.`);
