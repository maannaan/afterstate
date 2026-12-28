import { segment, type ApiTransport } from "./http.js";
import { createWorkflowSchema, expireStaleSchema, parse } from "./schemas.js";
import type { CreatedWorkflow, Operation, RecoverySummary, Workflow } from "./types.js";

export type CreateWorkflowInput = {
  userId: string;
  workflowType: string;
  currency: string;
  budgetMinor: number;
  /** What the workflow is about. Stored as `destination`. Defaults to `workflowType`. */
  subject?: string;
  destination?: string;
  /** Defaults to today (UTC). */
  startDate?: string;
  /** Defaults to `startDate`. */
  endDate?: string;
};

export class Workflows {
  constructor(
    private readonly api: ApiTransport,
    private readonly onCreate: (workflow: CreatedWorkflow) => void,
  ) {}

  /** Creates a workflow and makes it the client's active workflow. */
  async create(input: CreateWorkflowInput): Promise<CreatedWorkflow> {
    const { subject, ...rest } = input;
    const startDate = rest.startDate ?? new Date().toISOString().slice(0, 10);
    const body = parse(createWorkflowSchema, {
      ...rest,
      destination: rest.destination ?? subject ?? rest.workflowType,
      startDate,
      endDate: rest.endDate ?? startDate,
    });
    const workflow = await this.api.call<CreatedWorkflow>("POST", "/workflows", body);
    this.onCreate(workflow);
    return workflow;
  }

  get(id: string = this.api.workflowId()): Promise<Workflow> {
    return this.api.call("GET", `/workflows/${segment(id)}`);
  }

  summary(id: string = this.api.workflowId()): Promise<RecoverySummary> {
    return this.api.call("GET", `/workflows/${segment(id)}/recovery`);
  }

  /** Moves writes left EXECUTING for longer than `olderThanMs` to UNKNOWN. */
  expireStale(olderThanMs: number, id: string = this.api.workflowId()): Promise<Operation[]> {
    return this.api.call("POST", `/workflows/${segment(id)}/expire-stale`, parse(expireStaleSchema, { olderThanMs }));
  }
}
