import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderKeystore } from "./keystore.mjs";
import { SIGNER_PROVIDERS } from "./providers.mjs";
import { startSigner } from "./server.mjs";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_DATA_DIR = path.join(packageRoot, "data");

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const dataDir = process.env.AFTERSTATE_SIGNER_DATA_DIR || DEFAULT_DATA_DIR;
  const providerId = option(args, "provider");

  if (command === "start-all" || command === "start") {
    const ids = command === "start" ? [providerId] : Object.keys(SIGNER_PROVIDERS);
    const signers = [];
    for (const id of ids) {
      const signer = await startSigner({ providerId: id, dataDir, demoFaults: process.env.PROVIDER_DEMO_FAULTS === "1" });
      signers.push(signer);
      process.stdout.write(`[signer:${id}] ${signer.url} key ${signer.keystore.activeKeyId()}\n`);
    }
    const stop = async () => {
      await Promise.all(signers.map((signer) => signer.close()));
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return;
  }
  if (command === "rotate") {
    const keystore = new ProviderKeystore({ providerId, dataDir });
    const result = keystore.rotate();
    process.stdout.write(`${JSON.stringify({ providerId, ...result }, null, 2)}\n`);
    return;
  }
  if (command === "keys") {
    const keystore = new ProviderKeystore({ providerId, dataDir });
    keystore.ensure();
    process.stdout.write(`${JSON.stringify(keystore.publicKeys(), null, 2)}\n`);
    return;
  }
  process.stderr.write("Usage: cli.mjs start-all | start --provider <id> | rotate --provider <id> | keys --provider <id>\n");
  process.exit(2);
}

await main();
