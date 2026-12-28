import { parentPort, workerData } from "node:worker_threads";
import Database from "better-sqlite3";

const sqlite = new Database(workerData.dbPath);
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 5000");
sqlite.pragma("journal_mode = WAL");

const last = sqlite
  .prepare(
    `SELECT sequence, event_hash
     FROM workflow_events
     WHERE workflow_id = ?
     ORDER BY sequence DESC
     LIMIT 1`,
  );

const insert = sqlite.prepare(
  `INSERT INTO workflow_events (
    id, workflow_id, operation_id, sequence, event_type, actor,
    correlation_id, causation_id, payload, previous_hash, event_hash, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);

const write = sqlite.transaction(() => {
  const previous = last.get(workerData.workflowId);
  const sequence = (previous?.sequence ?? 0) + 1;
  const createdAt = new Date().toISOString();
  insert.run(
    `evt_worker_${workerData.index}_${sequence}`,
    workerData.workflowId,
    null,
    sequence,
    "CONCURRENT_NOTE",
    `worker-${workerData.index}`,
    workerData.workflowId,
    null,
    JSON.stringify({ index: workerData.index }),
    previous?.event_hash ?? "genesis",
    `hash_${workerData.index}_${sequence}`,
    createdAt,
  );
  return sequence;
}).immediate;

try {
  const sequence = write();
  sqlite.close();
  parentPort.postMessage({ ok: true, sequence });
} catch (error) {
  sqlite.close();
  parentPort.postMessage({ ok: false, error: String(error) });
}
