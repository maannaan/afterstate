import { loadConfig } from "../config.js";
import { openDatabase } from "./client.js";
import { migrate } from "./migrate.js";

const config = loadConfig();
const { sqlite } = openDatabase(config.dbPath);
const ran = migrate(sqlite);
sqlite.close();
console.log(ran.length ? `Applied migrations: ${ran.join(", ")}` : "No pending migrations.");
