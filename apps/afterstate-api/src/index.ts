import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { migrate } from "./db/migrate.js";
import { AfterstateStore } from "./services/store.js";

const config = loadConfig();
const { sqlite } = openDatabase(config.dbPath);
migrate(sqlite);
const store = new AfterstateStore(sqlite);
store.seedProviders();

const app = await buildApp({ config, sqlite, store });

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, "shutting down");
  await app.close();
  sqlite.close();
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

await app.listen({ host: config.host, port: config.port });
