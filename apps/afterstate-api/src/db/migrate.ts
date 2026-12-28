import type Database from "better-sqlite3";
import { nowIso } from "../hash.js";
import { MIGRATIONS } from "./migrations.js";

export function migrate(sqlite: Database.Database): string[] {
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
  const applied = new Set(
    sqlite.prepare("SELECT id FROM schema_migrations").all().map((row) => (row as { id: string }).id),
  );
  const ran: string[] = [];
  const insert = sqlite.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)");
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) {
      continue;
    }
    const apply = sqlite.transaction(() => {
      sqlite.exec(migration.sql);
      insert.run(migration.id, nowIso());
    });
    apply();
    ran.push(migration.id);
  }
  return ran;
}
