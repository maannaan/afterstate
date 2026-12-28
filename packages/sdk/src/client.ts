import { Approvals } from "./approvals.js";
import { Commitments } from "./commitments.js";
import { KeyRing } from "./crypto.js";
import { ApiError, ValidationError } from "./errors.js";
import { Events } from "./events.js";
import { EvidenceLog } from "./evidence.js";
import { isObject, normalizeBaseUrl, requestJson, segment, type ApiTransport, type FetchLike } from "./http.js";
import { Operations } from "./operations.js";
import { Reconciliations } from "./reconciliation.js";
import { createProviderSchema, parse, registerProviderKeySchema, updateProviderKeyStatusSchema, type ProviderKey } from "./schemas.js";
import type { ProviderKeyRecord, ProviderRecord } from "./types.js";
import { Workflows } from "./workflow.js";
import type { z } from "zod";

export const WORKFLOW_TOKEN_HEADER = "x-afterstate-workflow-token";

export type AfterstateClientOptions = {
  /** API origin, for example `http://127.0.0.1:8090`. */
  baseUrl: string;
  workflowId?: string;
  accessToken?: string;
  /** Only needed to register providers and keys. */
  adminToken?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
};

export type RegisterProviderInput = z.infer<typeof createProviderSchema>;

/** Client for the AFTERSTATE API. Requests are never retried automatically. */
export class AfterstateClient {
  readonly workflows: Workflows;
  readonly commitments: Commitments;
  readonly operations: Operations;
  readonly evidence: EvidenceLog;
  readonly reconciliation: Reconciliations;
  readonly approvals: Approvals;
  readonly events: Events;
  readonly providers: Providers;

  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly adminToken: string | undefined;
  private activeWorkflow: string | undefined;
  private token: string | undefined;

  constructor(options: AfterstateClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl).replace(/\/api\/v1$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.adminToken = options.adminToken;
    this.activeWorkflow = options.workflowId;
    this.token = options.accessToken;

    const api: ApiTransport = {
      call: (method, path, body, extra) => this.call(method, path, body, extra),
      workflowId: () => {
        if (!this.activeWorkflow) throw new ValidationError("No active workflow. Create one or pass workflowId.");
        return this.activeWorkflow;
      },
    };
    this.workflows = new Workflows(api, (workflow) => this.useWorkflow(workflow.id, workflow.accessToken));
    this.commitments = new Commitments(api);
    this.operations = new Operations(api);
    this.evidence = new EvidenceLog(api);
    this.reconciliation = new Reconciliations(api);
    this.approvals = new Approvals(api);
    this.events = new Events(api);
    this.providers = new Providers(api);
  }

  get workflowId(): string | undefined {
    return this.activeWorkflow;
  }

  useWorkflow(workflowId: string, accessToken?: string): this {
    this.activeWorkflow = workflowId;
    this.token = accessToken;
    return this;
  }

  async health(): Promise<{ status: string; service: string; db: string }> {
    const response = await requestJson(this.fetchImpl, `${this.baseUrl}/health`, { timeoutMs: this.timeoutMs, maxBytes: 4096 });
    if (response.status !== 200) throw new ApiError(response.status, "UNHEALTHY", "The API is unhealthy.", response.body, response.requestId);
    return response.body as { status: string; service: string; db: string };
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, extra: { admin?: boolean; accept?: number[] } = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers[WORKFLOW_TOKEN_HEADER] = this.token;
    if (extra.admin && this.adminToken) headers.authorization = `Bearer ${this.adminToken}`;
    const response = await requestJson(this.fetchImpl, `${this.baseUrl}/api/v1${path}`, {
      method,
      body,
      headers,
      timeoutMs: this.timeoutMs,
      maxBytes: 8 * 1024 * 1024,
    });
    const ok = response.status >= 200 && response.status < 300;
    if (ok || (extra.accept?.includes(response.status) && isObject(response.body) && isObject(response.body.evidence))) {
      return response.body as T;
    }
    const error = isObject(response.body) ? response.body : {};
    throw new ApiError(
      response.status,
      typeof error.error === "string" ? error.error : "HTTP_ERROR",
      typeof error.message === "string" ? error.message : `The API answered ${response.status}.`,
      error.details,
      response.requestId,
    );
  }
}

export class Providers {
  constructor(private readonly api: ApiTransport) {}

  list(): Promise<ProviderRecord[]> {
    return this.api.call("GET", "/providers");
  }

  get(id: string): Promise<ProviderRecord> {
    return this.api.call("GET", `/providers/${segment(id)}`);
  }

  async register(input: RegisterProviderInput): Promise<ProviderRecord> {
    return this.api.call("POST", "/providers", parse(createProviderSchema, input), { admin: true });
  }

  async keys(id: string): Promise<ProviderKeyRecord[]> {
    return (await this.api.call<{ keys: ProviderKeyRecord[] }>("GET", `/providers/${segment(id)}/keys`)).keys;
  }

  /** The keys the API trusts for this provider. */
  async keyRing(id: string): Promise<KeyRing> {
    return new KeyRing(await this.keys(id));
  }

  async registerKey(key: ProviderKey): Promise<ProviderKeyRecord & { duplicate: boolean }> {
    const body = parse(registerProviderKeySchema, {
      keyId: key.keyId,
      algorithm: key.alg,
      publicKeyJwk: key.publicKeyJwk,
      status: key.status,
      createdAt: key.createdAt,
      retiredAt: key.retiredAt,
    });
    return this.api.call("POST", `/providers/${segment(key.providerId)}/keys`, body, { admin: true });
  }

  async setKeyStatus(providerId: string, keyId: string, status: "RETIRED" | "REVOKED", at?: string): Promise<ProviderKeyRecord> {
    const body = parse(updateProviderKeyStatusSchema, { status, at });
    return this.api.call("POST", `/providers/${segment(providerId)}/keys/${segment(keyId)}/status`, body, { admin: true });
  }
}
