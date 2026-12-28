import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startDeployment } from "../deploy/server.mjs";

// Runs the production server locally on four ports with a throwaway data directory.
export const REHEARSAL_ORIGINS = {
  AFTERSTATE_CONSOLE_ORIGIN: "http://localhost:7080",
  AFTERSTATE_MOVEGO_ORIGIN: "http://127.0.0.1:7081",
  AFTERSTATE_SKYROUTE_ORIGIN: "http://127.0.0.1:7082",
  AFTERSTATE_COASTSTAY_ORIGIN: "http://127.0.0.1:7083",
};

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-rehearsal-"));
const deployment = await startDeployment({ ...REHEARSAL_ORIGINS, AFTERSTATE_DATA_DIR: dataDir, AFTERSTATE_RATE_SCALE: "10" });
console.log(`Rehearsal console: ${REHEARSAL_ORIGINS.AFTERSTATE_CONSOLE_ORIGIN}/`);
const stop = async () => {
  await deployment.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
