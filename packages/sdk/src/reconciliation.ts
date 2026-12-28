import { randomUUID } from "node:crypto";
import type { ExpectedReceipt } from "./vendor/index.js";
import { KeyRing, expectedEvidence } from "./crypto.js";
import { ProviderUnavailableError, TransportError, ValidationError } from "./errors.js";
import { checkReceipt, checkStatus, type CheckedEvidence } from "./evidence.js";
import { isObject, normalizeBaseUrl, requestJson, segment, type ApiTransport, type FetchLike } from "./http.js";
import type { PolicyEvidence, RecoveryDecision } from "./policy.js";
import { RecoveryEngine } from "./recovery.js";
import {
  PROVIDER_ENDPOINTS,
  PROVIDER_METADATA_PATH,
  alternativeSchema,
  cancellationQuoteSchema,
  parse,
  providerMetadataSchema,
  reconcileSchema,
  statusQuerySchema,
  type Alternative,
  type CancellationQuote,
  type ProviderKey,
  type ProviderMetadata,
  type ProviderWrite,
  type StatusQuery,
} from "./schemas.js";
import type { Commitment, Operation, Outcome, RecoveryResult, Versioned } from "./types.js";

export type StatusResponse = { statusAttestation: unknown; receipt: unknown };

export type ProviderClientOptions = {
  providerId: string;
  /** Defaults to `<baseUrl>/.well-known/afterstate-provider.json`. */
  metadataUrl?: string;
  baseUrl?: string;
  /** Pin the keys you trust. Without this, the keys published in the metadata are used. */
  keys?: KeyRing;
  timeoutMs?: number;
  fetch?: FetchLike;
  clock?: () => Date;
};

export type Reconciliation = {
  nonce: string;
  providerAvailable: boolean;
  evidence: CheckedEvidence[];
  decision: RecoveryDecision;
};

export function statusQueryFor(expected: ExpectedReceipt, nonce: string): StatusQuery {
  return parse(statusQuerySchema, {
    workflowId: expected.workflowId,
    commitmentId: expected.commitmentId,
    operationId: expected.operationId,
    idempotencyKey: expected.idempotencyKey,
    requestHash: expected.requestHash,
    termsHash: expected.termsHash,
    amountMinor: expected.amountMinor,
    currency: expected.currency,
    nonce,
  });
}

/** Read-only client for a provider that implements the AFTERSTATE provider contract. */
export class AfterstateProvider {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly metadataUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly clock: () => Date;
  private keys: KeyRing | undefined;
  private metadata: ProviderMetadata | undefined;
  private readonly engine = new RecoveryEngine();

  constructor(options: ProviderClientOptions) {
    this.providerId = options.providerId;
    if (!options.baseUrl && !options.metadataUrl) throw new ValidationError("Give baseUrl or metadataUrl.");
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? new URL(options.metadataUrl!).origin);
    this.metadataUrl = options.metadataUrl ?? `${this.baseUrl}${PROVIDER_METADATA_PATH}`;
    if (new URL(this.metadataUrl).origin !== new URL(this.baseUrl).origin) {
      throw new ValidationError("metadataUrl must be on the provider's own origin.");
    }
    this.keys = options.keys;
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 4000;
    this.clock = options.clock ?? (() => new Date());
  }

  async discover(): Promise<ProviderMetadata> {
    const { status, body } = await this.request(this.metadataUrl);
    if (status !== 200) throw new ProviderUnavailableError(`Provider metadata returned ${status}.`);
    const metadata = parse(providerMetadataSchema, body);
    if (metadata.providerId !== this.providerId || metadata.keys.some((key) => key.providerId !== this.providerId)) {
      throw new ValidationError(`The metadata does not belong to ${this.providerId}.`);
    }
    const published = new KeyRing(metadata.keys);
    this.keys ??= published;
    this.metadata = metadata;
    return metadata;
  }

  async publishedKeys(): Promise<ProviderKey[]> {
    return (this.metadata ?? (await this.discover())).keys;
  }

  async status(query: StatusQuery): Promise<StatusResponse> {
    const { status, body } = await this.post(PROVIDER_ENDPOINTS.status, parse(statusQuerySchema, query));
    if (status !== 200 || !isObject(body)) throw new ProviderUnavailableError(`Provider status returned ${status}.`);
    return { statusAttestation: body.statusAttestation ?? null, receipt: body.receipt ?? null };
  }

  async alternatives(request: Record<string, unknown>): Promise<Alternative[]> {
    const { status, body } = await this.post(PROVIDER_ENDPOINTS.alternatives, { request });
    if (status !== 200 || !isObject(body)) throw new ProviderUnavailableError(`Provider alternatives returned ${status}.`);
    if (!Array.isArray(body.alternatives)) return [];
    return body.alternatives.flatMap((item) => {
      const result = alternativeSchema.safeParse(item);
      return result.success ? [result.data] : [];
    }).slice(0, 10);
  }

  async cancellationQuote(providerOperationId: string): Promise<CancellationQuote | null> {
    const { status, body } = await this.post(PROVIDER_ENDPOINTS.cancellationQuote, { providerOperationId });
    if (status === 404 || status === 409) return null;
    if (status !== 200) throw new ProviderUnavailableError(`Provider cancellation quote returned ${status}.`);
    const result = cancellationQuoteSchema.safeParse(body);
    if (!result.success) throw new ProviderUnavailableError("The provider returned a malformed cancellation quote.");
    return result.data;
  }

  /**
   * Asks the provider about an operation and decides from the signed answer.
   * This only reads. Use `client.reconciliation.run` to persist a decision.
   */
  async reconcile(
    target: { operation: Operation; commitment: Commitment } | { expected: ExpectedReceipt; operationType: string },
    history: PolicyEvidence[] = [],
  ): Promise<Reconciliation> {
    const expected = "expected" in target ? target.expected : expectedEvidence(target.operation, target.commitment);
    const operationType = "expected" in target ? target.operationType : target.operation.operationType;
    if (expected.providerId !== this.providerId) throw new ValidationError(`This operation belongs to ${expected.providerId}.`);
    if (!this.keys) await this.discover();
    const keys = this.keys!;
    const nonce = `n_${randomUUID()}`;
    let response: StatusResponse | null = null;
    try {
      response = await this.status(statusQueryFor(expected, nonce));
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) throw error;
    }
    const evidence: CheckedEvidence[] = [];
    if (response) {
      const now = this.clock();
      evidence.push(checkStatus(keys, response.statusAttestation, { ...expected, nonce }, now));
      if (response.receipt) evidence.push(checkReceipt(keys, response.receipt, expected, now));
    }
    const decision = this.engine.decide({ operationType, history, current: evidence, providerAvailable: response !== null });
    return { nonce, providerAvailable: response !== null, evidence, decision };
  }

  private post(path: string, body: unknown) {
    return this.request(`${this.baseUrl}${path}`, body);
  }

  private async request(url: string, body?: unknown) {
    try {
      return await requestJson(this.fetchImpl, url, {
        method: body === undefined ? "GET" : "POST",
        body,
        timeoutMs: this.timeoutMs,
        maxBytes: 64 * 1024,
      });
    } catch (error) {
      throw new ProviderUnavailableError(error instanceof Error ? error.message : String(error), error);
    }
  }
}

/** Classifies a provider write response into the outcome to record. */
export function outcomeFromResponse(status: number, body: unknown): Outcome {
  const value = isObject(body) ? body : {};
  const reason = typeof value.message === "string" ? value.message.slice(0, 300) : undefined;
  if (status >= 200 && status < 300 && value.ok === true) return { outcome: "RESPONSE", receipt: value.receipt ?? null };
  if (value.ok === false && value.statusAttestation) return { outcome: "REJECTED", statusAttestation: value.statusAttestation, reason };
  if (status >= 400 && status < 500 && value.ok === false) return { outcome: "REFUSED", reason: reason ?? `Provider answered ${status}.` };
  return { outcome: "TRANSPORT_ERROR", reason: reason ?? `Provider answered ${status}.` };
}

/**
 * Sends one provider write and classifies the answer. It never retries.
 * Use it from code the provider authorizes to write.
 */
export async function sendProviderWrite(
  baseUrl: string,
  write: ProviderWrite,
  options: { operationType?: string; headers?: Record<string, string>; timeoutMs?: number; fetch?: FetchLike } = {},
): Promise<Outcome> {
  const path = options.operationType === "cancel_booking" ? PROVIDER_ENDPOINTS.cancel : PROVIDER_ENDPOINTS.commit;
  try {
    const response = await requestJson(options.fetch ?? fetch, `${normalizeBaseUrl(baseUrl)}${path}`, {
      method: "POST",
      body: write,
      headers: options.headers,
      timeoutMs: options.timeoutMs ?? 10000,
      maxBytes: 64 * 1024,
    });
    return outcomeFromResponse(response.status, response.body);
  } catch (error) {
    if (!(error instanceof TransportError)) throw error;
    return { outcome: error.code === "TIMEOUT" ? "TIMEOUT" : "TRANSPORT_ERROR", reason: error.message.slice(0, 300) };
  }
}

export class Reconciliations {
  constructor(private readonly api: ApiTransport) {}

  /** Has the API look up the original operation and persist the decision. */
  async run(operation: Versioned): Promise<RecoveryResult> {
    const body = parse(reconcileSchema, { expectedVersion: operation.version });
    return this.api.call("POST", `/operations/${segment(operation.id)}/reconcile`, body);
  }
}
