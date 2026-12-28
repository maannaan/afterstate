import { randomBytes, timingSafeEqual } from "node:crypto";
import type Database from "better-sqlite3";
import { AppError } from "../errors.js";
import { nowIso, sha256 } from "../hash.js";

export const WORKFLOW_TOKEN_HEADER = "x-afterstate-workflow-token";

/** Per-workflow bearer tokens. Only their SHA-256 digests are stored. */
export class WorkflowAccess {
  constructor(private readonly sqlite: Database.Database) {}

  issue(workflowId: string): string {
    const token = randomBytes(32).toString("base64url");
    this.sqlite
      .prepare("INSERT INTO workflow_access (workflow_id, token_hash, created_at) VALUES (?, ?, ?)")
      .run(workflowId, sha256(token), nowIso());
    return token;
  }

  allows(workflowId: string, token: unknown): boolean {
    if (typeof token !== "string" || token.length === 0 || token.length > 200) return false;
    const row = this.sqlite.prepare("SELECT token_hash FROM workflow_access WHERE workflow_id = ?").get(workflowId) as
      | { token_hash: string }
      | undefined;
    if (!row) return false;
    return timingSafeEqual(Buffer.from(row.token_hash, "hex"), Buffer.from(sha256(token), "hex"));
  }

  require(workflowId: string | null, token: unknown): void {
    // Unknown ids answer the same way, so ids cannot be probed.
    if (!workflowId || !this.allows(workflowId, token)) {
      throw new AppError(403, "WORKFLOW_ACCESS_DENIED", "This workflow needs its access token.");
    }
  }

  workflowFor(kind: string, id: string): string | null {
    const table = { workflows: null, operations: "operations", commitments: "commitments", "recovery-proposals": "recovery_proposals" }[kind];
    if (table === undefined) return null;
    if (table === null) return id;
    const row = this.sqlite.prepare(`SELECT workflow_id FROM ${table} WHERE id = ?`).get(id) as { workflow_id: string } | undefined;
    return row?.workflow_id ?? null;
  }
}
