import type { WorkflowEvent as WorkflowEventRecord } from "./types.js";
import type { OperationStatus } from "./state-machine.js";

export type ReconstructedOperation = {
  id: string;
  workflowId: string;
  commitmentId: string;
  providerId: string;
  operationType: string;
  idempotencyKey: string;
  providerOperationId: string | null;
  requestHash: string;
  status: OperationStatus;
  retryCount: number;
  version: number;
};

export type ReconstructedWorkflow = {
  id: string;
  userId: string;
  workflowType: string;
  status: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency: string;
  budgetMinor: number;
  confirmedTotalMinor: number;
  version: number;
  operations: ReconstructedOperation[];
};

export function reconstructWorkflow(events: WorkflowEventRecord[]): ReconstructedWorkflow {
  if (events.length === 0) {
    throw new Error("Cannot reconstruct a workflow from an empty event history.");
  }
  let workflow: ReconstructedWorkflow | null = null;
  const operations = new Map<string, ReconstructedOperation>();

  for (const event of events) {
    const payload = event.payload as Record<string, unknown>;
    if (event.eventType === "WORKFLOW_CREATED") {
      workflow = {
        id: String(payload.id),
        userId: String(payload.userId),
        workflowType: String(payload.workflowType),
        status: String(payload.status),
        destination: String(payload.destination),
        startDate: String(payload.startDate),
        endDate: String(payload.endDate),
        currency: String(payload.currency),
        budgetMinor: Number(payload.budgetMinor),
        confirmedTotalMinor: Number(payload.confirmedTotalMinor),
        version: Number(payload.version),
        operations: [],
      };
      continue;
    }
    if (!workflow) {
      throw new Error("Workflow history must start with WORKFLOW_CREATED.");
    }
    if (event.eventType === "OPERATION_CREATED") {
      const operation: ReconstructedOperation = {
        id: String(payload.id),
        workflowId: String(payload.workflowId),
        commitmentId: String(payload.commitmentId),
        providerId: String(payload.providerId),
        operationType: String(payload.operationType),
        idempotencyKey: String(payload.idempotencyKey),
        providerOperationId: payload.providerOperationId ? String(payload.providerOperationId) : null,
        requestHash: String(payload.requestHash),
        status: payload.status as OperationStatus,
        retryCount: Number(payload.retryCount),
        version: Number(payload.version),
      };
      operations.set(operation.id, operation);
      workflow.version = Number(payload.workflowVersion ?? workflow.version);
      continue;
    }
    if (event.eventType === "OPERATION_TRANSITIONED") {
      const current = operations.get(String(payload.id));
      if (!current) {
        throw new Error(`Cannot reconstruct missing operation ${String(payload.id)}.`);
      }
      current.status = payload.to as OperationStatus;
      current.version = Number(payload.version);
      current.providerOperationId = payload.providerOperationId
        ? String(payload.providerOperationId)
        : current.providerOperationId;
      current.retryCount = Number(payload.retryCount ?? current.retryCount);
      if (payload.confirmedTotalMinor !== undefined) {
        workflow.confirmedTotalMinor = Number(payload.confirmedTotalMinor);
      }
      workflow.version = Number(payload.workflowVersion ?? workflow.version);
    }
  }

  if (!workflow) {
    throw new Error("Workflow history must start with WORKFLOW_CREATED.");
  }
  workflow.operations = [...operations.values()];
  return workflow;
}
