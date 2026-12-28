import { runExample } from "./run.js";

const { AFTERSTATE_API_URL, AFTERSTATE_ADMIN_TOKEN, EXAMPLE_PROVIDER_PORT } = process.env;
if (!AFTERSTATE_API_URL || !AFTERSTATE_ADMIN_TOKEN || !EXAMPLE_PROVIDER_PORT) {
  console.error("Run `pnpm example` from the repository root, or set AFTERSTATE_API_URL, AFTERSTATE_ADMIN_TOKEN and EXAMPLE_PROVIDER_PORT.");
  process.exit(1);
}
await runExample({
  apiUrl: AFTERSTATE_API_URL,
  adminToken: AFTERSTATE_ADMIN_TOKEN,
  providerPort: Number(EXAMPLE_PROVIDER_PORT),
  log: console.log,
});
