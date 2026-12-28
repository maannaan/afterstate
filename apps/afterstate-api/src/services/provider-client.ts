export type StatusQuery = {
  workflowId: string;
  commitmentId: string;
  operationId: string;
  idempotencyKey: string;
  requestHash: string;
  termsHash: string;
  amountMinor: number;
  currency: string;
  nonce: string;
};

export type Alternative = {
  serviceName: string;
  request: Record<string, string | number>;
  amountMinor: number;
  currency: string;
};

export type CancellationQuote = {
  request: Record<string, string | number>;
  terms: Record<string, string | number>;
  termsHash: string;
};

/** Read-only access to provider servers. There is deliberately no write method. */
export interface ProviderClient {
  status(providerId: string, query: StatusQuery): Promise<{ statusAttestation: unknown; receipt: unknown }>;
  alternatives(providerId: string, request: Record<string, unknown>): Promise<Alternative[]>;
  cancellationQuote(providerId: string, providerOperationId: string): Promise<CancellationQuote | null>;
}

export class ProviderUnavailableError extends Error {}

export class HttpProviderClient implements ProviderClient {
  constructor(
    private readonly endpoints: Record<string, string>,
    private readonly timeoutMs = 4000,
  ) {}

  async status(providerId: string, query: StatusQuery) {
    const { status, body } = await this.post(providerId, "/v1/operations/status", query);
    if (status !== 200 || !body || typeof body !== "object") {
      throw new ProviderUnavailableError(`Provider ${providerId} status returned ${status}.`);
    }
    const value = body as { statusAttestation?: unknown; receipt?: unknown };
    return { statusAttestation: value.statusAttestation ?? null, receipt: value.receipt ?? null };
  }

  async alternatives(providerId: string, request: Record<string, unknown>): Promise<Alternative[]> {
    const { status, body } = await this.post(providerId, "/v1/alternatives", { request });
    if (status !== 200) throw new ProviderUnavailableError(`Provider ${providerId} alternatives returned ${status}.`);
    const list = isObject(body) ? body.alternatives : null;
    if (!Array.isArray(list)) return [];
    return list
      .filter(
        (item): item is Alternative =>
          isObject(item) &&
          typeof item.serviceName === "string" &&
          isObject(item.request) &&
          Number.isSafeInteger(item.amountMinor) &&
          typeof item.currency === "string",
      )
      .slice(0, 10)
      .map((item) => ({ ...item, serviceName: item.serviceName.slice(0, 120) }));
  }

  async cancellationQuote(providerId: string, providerOperationId: string): Promise<CancellationQuote | null> {
    const { status, body } = await this.post(providerId, "/v1/cancellation-quote", { providerOperationId });
    if (status === 404 || status === 409) return null;
    if (status !== 200) throw new ProviderUnavailableError(`Provider ${providerId} cancellation quote returned ${status}.`);
    if (!isObject(body) || !isObject(body.request) || !isObject(body.terms) || typeof body.termsHash !== "string") {
      throw new ProviderUnavailableError(`Provider ${providerId} returned a malformed cancellation quote.`);
    }
    return body as CancellationQuote;
  }

  private async post(providerId: string, path: string, payload: unknown): Promise<{ status: number; body: unknown }> {
    const base = Object.hasOwn(this.endpoints, providerId) ? this.endpoints[providerId] : undefined;
    if (!base) throw new ProviderUnavailableError(`No status endpoint is configured for ${providerId}.`);
    try {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const text = await readLimited(response, 64 * 1024);
      return { status: response.status, body: JSON.parse(text) };
    } catch (error) {
      throw new ProviderUnavailableError(`Provider ${providerId} is unavailable: ${error instanceof Error ? error.message : error}`);
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readLimited(response: Response, limit: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Provider response is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
