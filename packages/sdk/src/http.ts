import { TransportError, ValidationError } from "./errors.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type HttpResponse = { status: number; body: unknown; requestId?: string };

export function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError(`Invalid URL: ${value}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ValidationError(`Unsupported URL protocol: ${url.protocol}`);
  if (url.username || url.password || url.search || url.hash) throw new ValidationError("Base URLs cannot carry credentials, a query or a fragment.");
  return url.href.replace(/\/$/, "");
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** One JSON request. It never follows redirects and never retries. */
export async function requestJson(
  fetchImpl: FetchLike,
  url: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs: number; maxBytes: number },
): Promise<HttpResponse> {
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  try {
    const response = await fetchImpl(url, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const text = await readLimited(response, options.maxBytes);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new TransportError("INVALID_RESPONSE", `${url} did not return JSON.`, { status: response.status });
    }
    return { status: response.status, body, requestId: response.headers.get("x-request-id") ?? undefined };
  } catch (error) {
    if (error instanceof TransportError) throw error;
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : String(error);
    if (name === "TimeoutError" || name === "AbortError") throw new TransportError("TIMEOUT", `${url} timed out after ${options.timeoutMs} ms.`);
    throw new TransportError("NETWORK_ERROR", `${url} could not be reached: ${message}`);
  }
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
      throw new TransportError("INVALID_RESPONSE", "The response is too large.", { status: response.status });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface ApiTransport {
  call<T>(method: "GET" | "POST", path: string, body?: unknown, options?: { admin?: boolean; accept?: number[] }): Promise<T>;
  workflowId(): string;
}

export const segment = (id: string) => encodeURIComponent(id);
