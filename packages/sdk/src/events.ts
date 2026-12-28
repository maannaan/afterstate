import { sha256Hex } from "./vendor/index.js";
import { segment, type ApiTransport } from "./http.js";
import { reconstructWorkflow, type ReconstructedWorkflow } from "./replay.js";
import type { WorkflowEvent } from "./types.js";

export * from "./replay.js";

export const GENESIS_HASH = "genesis";

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return Object.fromEntries(entries.map(([key, nested]) => [key, sortValue(nested)]));
  }
  return value;
}

/** Event-log hashing. It accepts any JSON value, unlike the stricter evidence canonicalization. */
export function hashEventPayload(value: unknown): string {
  return sha256Hex(JSON.stringify(sortValue(value)));
}

export function eventHashOf(event: Omit<WorkflowEvent, "id" | "eventHash">): string {
  return hashEventPayload({
    workflowId: event.workflowId,
    operationId: event.operationId,
    sequence: event.sequence,
    eventType: event.eventType,
    actor: event.actor,
    correlationId: event.correlationId,
    causationId: event.causationId,
    payload: event.payload,
    previousHash: event.previousHash,
    createdAt: event.createdAt,
  });
}

export type EventChainResult = { valid: true; length: number; head: string } | { valid: false; sequence: number; reason: string };

/** Checks that events are contiguous and each hash covers its content and predecessor. */
export function verifyEventChain(events: readonly WorkflowEvent[]): EventChainResult {
  let previous = GENESIS_HASH;
  for (const [index, event] of events.entries()) {
    const sequence = index + 1;
    if (event.sequence !== sequence) return { valid: false, sequence, reason: "SEQUENCE_GAP" };
    if (event.workflowId !== events[0]!.workflowId) return { valid: false, sequence, reason: "WORKFLOW_MISMATCH" };
    if (event.previousHash !== previous) return { valid: false, sequence, reason: "BROKEN_LINK" };
    if (eventHashOf(event) !== event.eventHash) return { valid: false, sequence, reason: "HASH_MISMATCH" };
    previous = event.eventHash;
  }
  return { valid: true, length: events.length, head: previous };
}

export class Events {
  constructor(private readonly api: ApiTransport) {}

  list(workflowId: string = this.api.workflowId()): Promise<WorkflowEvent[]> {
    return this.api.call("GET", `/workflows/${segment(workflowId)}/events`);
  }

  /** Rebuilds workflow state from its event log and reports whether the chain is intact. */
  async replay(workflowId: string = this.api.workflowId()): Promise<{ chain: EventChainResult; state: ReconstructedWorkflow }> {
    const events = await this.list(workflowId);
    return { chain: verifyEventChain(events), state: reconstructWorkflow(events) };
  }
}
