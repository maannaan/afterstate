import type Database from "better-sqlite3";
import { hashPayload, newId, nowIso } from "../hash.js";

export type WorkflowEventRecord = {
  id: string;
  workflowId: string;
  operationId: string | null;
  sequence: number;
  eventType: string;
  actor: string;
  correlationId: string;
  causationId: string | null;
  payload: unknown;
  previousHash: string;
  eventHash: string;
  createdAt: string;
};

export type AppendEventInput = {
  workflowId: string;
  operationId?: string | null;
  eventType: string;
  actor: string;
  correlationId: string;
  causationId?: string | null;
  payload: unknown;
};

type EventRow = {
  id: string;
  workflow_id: string;
  operation_id: string | null;
  sequence: number;
  event_type: string;
  actor: string;
  correlation_id: string;
  causation_id: string | null;
  payload: string;
  previous_hash: string;
  event_hash: string;
  created_at: string;
};

export class EventRepository {
  constructor(private readonly sqlite: Database.Database) {}

  append(input: AppendEventInput): WorkflowEventRecord {
    if (!this.sqlite.inTransaction) {
      return this.sqlite.transaction(() => this.append(input)).immediate();
    }
    const last = this.sqlite
      .prepare(
        `SELECT sequence, event_hash
         FROM workflow_events
         WHERE workflow_id = ?
         ORDER BY sequence DESC
         LIMIT 1`,
      )
      .get(input.workflowId) as { sequence: number; event_hash: string } | undefined;
    const sequence = (last?.sequence ?? 0) + 1;
    const previousHash = last?.event_hash ?? "genesis";
    const createdAt = nowIso();
    const record: WorkflowEventRecord = {
      id: newId("evt"),
      workflowId: input.workflowId,
      operationId: input.operationId ?? null,
      sequence,
      eventType: input.eventType,
      actor: input.actor,
      correlationId: input.correlationId,
      causationId: input.causationId ?? null,
      payload: input.payload,
      previousHash,
      eventHash: "",
      createdAt,
    };
    record.eventHash = hashPayload({
      workflowId: record.workflowId,
      operationId: record.operationId,
      sequence: record.sequence,
      eventType: record.eventType,
      actor: record.actor,
      correlationId: record.correlationId,
      causationId: record.causationId,
      payload: record.payload,
      previousHash: record.previousHash,
      createdAt: record.createdAt,
    });
    this.sqlite
      .prepare(
        `INSERT INTO workflow_events (
          id, workflow_id, operation_id, sequence, event_type, actor,
          correlation_id, causation_id, payload, previous_hash, event_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.workflowId,
        record.operationId,
        record.sequence,
        record.eventType,
        record.actor,
        record.correlationId,
        record.causationId,
        JSON.stringify(record.payload),
        record.previousHash,
        record.eventHash,
        record.createdAt,
      );
    return record;
  }

  listByWorkflow(workflowId: string): WorkflowEventRecord[] {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM workflow_events
         WHERE workflow_id = ?
         ORDER BY sequence ASC`,
      )
      .all(workflowId) as EventRow[];
    return rows.map(mapEvent);
  }
}

function mapEvent(row: EventRow): WorkflowEventRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    operationId: row.operation_id,
    sequence: row.sequence,
    eventType: row.event_type,
    actor: row.actor,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    payload: JSON.parse(row.payload),
    previousHash: row.previous_hash,
    eventHash: row.event_hash,
    createdAt: row.created_at,
  };
}
