import { ORIGINS } from "./origins";
import type {
  Commitment,
  Operation,
  OperationStatus,
  Proposal,
  ProviderRecord,
  RecoveryResult,
  Summary,
  Workflow,
  WorkflowEvent,
} from "./types";

export const API_BASE = ORIGINS.api;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "afterstate.tokens";
let activeWorkflow: string | null = null;

export function workflowTokens(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveToken(id: string, token: string | null) {
  const tokens = workflowTokens();
  if (token) tokens[id] = token;
  else delete tokens[id];
  try {
    localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
  } catch {
    // Storage is optional.
  }
}

export function selectWorkflow(id: string | null) {
  activeWorkflow = id;
}

async function call<T>(method: "GET" | "POST", route: string, body?: unknown, workflowId = activeWorkflow): Promise<T> {
  let response: Response;
  const headers: Record<string, string> = body === undefined ? {} : { "Content-Type": "application/json" };
  const token = workflowId ? workflowTokens()[workflowId] : undefined;
  if (token) headers["X-Afterstate-Workflow-Token"] = token;
  try {
    response = await fetch(`${API_BASE}/api/v1${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ApiError(0, "API_UNREACHABLE", "The AFTERSTATE backend could not be reached.");
  }
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, json?.error ?? "API_ERROR", json?.message ?? `The backend answered ${response.status}.`);
  }
  return json as T;
}

export type OutcomeBody = {
  expectedVersion: number;
  outcome: "RESPONSE" | "REJECTED" | "TIMEOUT" | "TRANSPORT_ERROR" | "REFUSED";
  receipt?: unknown;
  statusAttestation?: unknown;
  reason?: string;
};

export const api = {
  providers: () => call<ProviderRecord[]>("GET", "/providers"),
  demo: () => call<{ faults: boolean }>("GET", "/demo"),
  fault: (providerId: string, fault: string) =>
    call<{ ok: boolean; faults: string[] }>("POST", `/demo/providers/${providerId}/faults`, { fault }),
  workflows: async () => {
    const found = await Promise.all(
      Object.keys(workflowTokens()).map(async (id) => {
        try {
          return await call<Workflow>("GET", `/workflows/${id}`, undefined, id);
        } catch (error) {
          if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
            saveToken(id, null);
            return null;
          }
          throw error;
        }
      }),
    );
    return found.filter((item): item is Workflow => item !== null).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  createWorkflow: async (body: Omit<Workflow, "id" | "status" | "confirmedTotalMinor" | "version" | "createdAt" | "updatedAt">) => {
    const { accessToken, ...workflow } = await call<Workflow & { accessToken?: string }>("POST", "/workflows", body, null);
    if (accessToken) saveToken(workflow.id, accessToken);
    return workflow;
  },
  summary: (id: string) => call<Summary>("GET", `/workflows/${id}/recovery`, undefined, id),
  events: (id: string) => call<WorkflowEvent[]>("GET", `/workflows/${id}/events`, undefined, id),
  operation: (id: string) => call<Operation>("GET", `/operations/${id}`),
  submitReceipt: (id: string, receipt: unknown) =>
    call<unknown>("POST", `/operations/${id}/evidence`, { evidenceType: "PROVIDER_RECEIPT", receipt, submittedBy: "afterstate-console" }),
  createCommitment: (
    workflowId: string,
    body: { providerId: string; operationType: string; terms: Record<string, unknown>; currency: string; amountMinor: number },
  ) => call<Commitment>("POST", `/workflows/${workflowId}/commitments`, body),
  acceptCommitment: (commitment: Commitment) =>
    call<Commitment>("POST", `/commitments/${commitment.id}/accept`, {
      expectedVersion: commitment.version,
      termsHash: commitment.termsHash,
    }),
  createOperation: (
    workflowId: string,
    body: { providerId: string; operationType: string; idempotencyKey: string; commitmentId: string; request: Record<string, unknown> },
  ) => call<Operation & { duplicate: boolean }>("POST", `/workflows/${workflowId}/operations`, body),
  transition: (operation: Operation, to: OperationStatus) =>
    call<Operation>("POST", `/operations/${operation.id}/transitions`, { to, expectedVersion: operation.version }),
  outcome: (operationId: string, body: OutcomeBody) => call<RecoveryResult>("POST", `/operations/${operationId}/outcome`, body),
  reconcile: (operation: Operation) =>
    call<RecoveryResult>("POST", `/operations/${operation.id}/reconcile`, { expectedVersion: operation.version }),
  proposals: (operationId: string) => call<Proposal[]>("POST", `/operations/${operationId}/recovery-proposals`),
  decide: (proposal: Proposal, decision: "approve" | "reject", userId: string) =>
    call<Proposal>("POST", `/recovery-proposals/${proposal.id}/${decision}`, {
      userId,
      proposalHash: proposal.proposalHash,
      expectedVersion: proposal.version,
    }),
  execute: (proposal: Proposal) =>
    call<{ proposal: Proposal; operation: Operation; commitment: Commitment }>("POST", `/recovery-proposals/${proposal.id}/execute`, {
      proposalHash: proposal.proposalHash,
      expectedVersion: proposal.version,
    }),
};
