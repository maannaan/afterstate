import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { canonicalize, requestHash, signReceipt, signStatus, termsHash, type ProviderStatus, type ReceiptEnvelope } from "./vendor/index.js";
import { buildTerms } from "./commitments.js";
import type { SigningKey } from "./crypto.js";
import { AfterstateError, ValidationError } from "./errors.js";
import { isObject } from "./http.js";
import {
  PROTOCOL_ID,
  PROVIDER_ENDPOINTS,
  PROVIDER_METADATA_PATH,
  alternativeSchema,
  amountSchema,
  commitmentCheckSchema,
  currencySchema,
  identifierSchema,
  operationRequestSchema,
  parse,
  providerDeclineSchema,
  providerWriteSchema,
  statusQuerySchema,
  type Alternative,
  type CancellationQuote,
  type ProviderKey,
  type ProviderMetadata,
  type ProviderWrite,
} from "./schemas.js";
import type { OperationRequest, OperationType } from "./types.js";

type MaybePromise<T> = T | Promise<T>;

export type Quote = { amountMinor: number; currency: string } | { rejected: string };
export type CommitResult = { reference: string } | { rejected: string };
export type WriteContext = { workflowId: string; commitmentId: string; operationId: string; idempotencyKey: string };

export type LedgerEntry = {
  idempotencyKey: string;
  operationType: OperationType;
  status: "CONFIRMED" | "REJECTED" | "CANCELLED";
  workflowId: string;
  commitmentId: string;
  operationId: string;
  reference: string | null;
  request: OperationRequest;
  requestHash: string;
  termsHash: string;
  amountMinor: number;
  currency: string;
  receipt: ReceiptEnvelope | null;
  reason: string | null;
};

/** Durable record of every idempotency key the provider has settled. */
export interface ProviderLedger {
  get(idempotencyKey: string): MaybePromise<LedgerEntry | undefined>;
  list(): MaybePromise<LedgerEntry[]>;
  /** Saves all entries together. */
  save(entries: LedgerEntry[]): MaybePromise<void>;
}

export class MemoryLedger implements ProviderLedger {
  protected entries = new Map<string, LedgerEntry>();

  get(idempotencyKey: string) {
    const entry = this.entries.get(idempotencyKey);
    return entry && structuredClone(entry);
  }

  list() {
    return [...this.entries.values()].map((entry) => structuredClone(entry));
  }

  save(entries: LedgerEntry[]) {
    for (const entry of entries) this.entries.set(entry.idempotencyKey, structuredClone(entry));
  }
}

/** A single-process JSON file ledger, written atomically. */
export class FileLedger extends MemoryLedger {
  constructor(private readonly file: string) {
    super();
    if (fs.existsSync(file)) {
      for (const entry of JSON.parse(fs.readFileSync(file, "utf8")) as LedgerEntry[]) this.entries.set(entry.idempotencyKey, entry);
    }
  }

  override save(entries: LedgerEntry[]) {
    const next = new Map(this.entries);
    for (const entry of entries) next.set(entry.idempotencyKey, structuredClone(entry));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    const fd = fs.openSync(temp, "w", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify([...next.values()]));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, this.file);
    this.entries = next;
  }
}

/** Your business logic. The SDK handles idempotency, signing and the HTTP contract. */
export interface ProviderAdapter {
  /** Prices a request from your own catalog. */
  quote(request: OperationRequest): MaybePromise<Quote>;
  /**
   * Performs the side effect. Return `rejected` only when nothing happened.
   * Throwing leaves the outcome unknown.
   */
  commit(request: OperationRequest, context: WriteContext): MaybePromise<CommitResult>;
  /** Replacements that differ from `request` only in `serviceId`. */
  alternatives?(request: OperationRequest): MaybePromise<Alternative[]>;
  /** Fee for cancelling a confirmed operation, or null when it cannot be cancelled. */
  cancellationFee?(entry: LedgerEntry): MaybePromise<number | null>;
  cancel?(entry: LedgerEntry, context: WriteContext): MaybePromise<{ rejected: string } | void>;
}

export type ProviderServerOptions = {
  providerId: string;
  name: string;
  signingKey: SigningKey;
  /** Older public keys to keep publishing. */
  previousKeys?: ProviderKey[];
  adapter: ProviderAdapter;
  ledger: ProviderLedger;
  /** Decides who may write. Required, so writes are never open by accident. */
  authorizeWrite: (request: IncomingMessage) => MaybePromise<boolean>;
  /** Browser origin allowed to call this server, if any. */
  allowedOrigin?: string;
  clock?: () => Date;
  onError?: (error: unknown) => void;
};

class ContractError extends AfterstateError {
  constructor(
    readonly status: number,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(code, message, details);
  }
}

type Reply = { status: number; body: unknown };
const MAX_BODY = 16 * 1024;

/** Serves the AFTERSTATE provider contract for one provider. */
export class ProviderServer {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly clock: () => Date;
  private readonly writes: Record<string, (body: unknown) => Promise<Reply>>;
  private readonly reads: Record<string, (body: unknown) => Promise<Reply>>;

  constructor(private readonly options: ProviderServerOptions) {
    parse(identifierSchema, options.providerId);
    if (options.signingKey.publicKey.providerId !== options.providerId) throw new ValidationError("The signing key belongs to another provider.");
    if (typeof options.authorizeWrite !== "function") throw new ValidationError("authorizeWrite is required.");
    this.clock = options.clock ?? (() => new Date());
    this.writes = {
      [PROVIDER_ENDPOINTS.checkCommitment]: (body) => this.check(body),
      [PROVIDER_ENDPOINTS.commit]: (body) => this.commit(body),
      [PROVIDER_ENDPOINTS.cancel]: (body) => this.cancel(body),
      [PROVIDER_ENDPOINTS.decline]: (body) => this.decline(body),
    };
    this.reads = {
      [PROVIDER_ENDPOINTS.status]: (body) => this.status(body),
      [PROVIDER_ENDPOINTS.alternatives]: (body) => this.alternatives(body),
      [PROVIDER_ENDPOINTS.cancellationQuote]: (body) => this.quoteCancellation(body),
    };
  }

  get capabilities(): string[] {
    const { adapter } = this.options;
    return [
      "quote_service",
      "create_booking",
      "get_operation_status",
      ...(adapter.cancellationFee && adapter.cancel ? ["get_cancellation_quote", "cancel_booking"] : []),
    ];
  }

  publicKeys(): ProviderKey[] {
    return [this.options.signingKey.publicKey, ...(this.options.previousKeys ?? [])];
  }

  metadata(): ProviderMetadata {
    return {
      protocol: PROTOCOL_ID,
      providerId: this.options.providerId,
      name: this.options.name,
      capabilities: this.capabilities,
      keys: this.publicKeys(),
    };
  }

  /** Node request handler, so the contract can be mounted in an existing server. */
  readonly handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const pathname = new URL(request.url ?? "/", "http://provider.local").pathname;
    const origin = request.headers.origin;
    const own = origin !== undefined && origin === this.options.allowedOrigin;
    const cors: Record<string, string> = own ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : { Vary: "Origin" };
    const send = (status: number, body: unknown, headers = cors) => {
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...headers,
      });
      response.end(JSON.stringify(body));
    };
    const write = Object.hasOwn(this.writes, pathname) ? this.writes[pathname] : undefined;
    const read = Object.hasOwn(this.reads, pathname) ? this.reads[pathname] : undefined;
    try {
      if (request.method === "GET") {
        const open = { "Access-Control-Allow-Origin": "*" };
        if (pathname === "/health") return send(200, { status: "ok", providerId: this.options.providerId, activeKeyId: this.options.signingKey.keyId }, open);
        if (pathname === PROVIDER_METADATA_PATH) return send(200, this.metadata(), open);
        if (pathname === PROVIDER_ENDPOINTS.keys) {
          return send(200, { providerId: this.options.providerId, algorithm: "Ed25519", keys: this.publicKeys() }, open);
        }
      }
      if (!write && !read) return send(404, { ok: false, error: "NOT_FOUND" });
      if (request.method === "OPTIONS") {
        if (!own) throw new ContractError(403, "ORIGIN_REJECTED", "This origin may not call the provider.");
        response.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type, Authorization" });
        response.end();
        return;
      }
      if (request.method !== "POST") return send(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
      if (origin !== undefined && !own) throw new ContractError(403, "ORIGIN_REJECTED", "This origin may not call the provider.");
      if (write && !(await this.options.authorizeWrite(request))) throw new ContractError(403, "WRITE_FORBIDDEN", "This caller may not write.");
      if (!String(request.headers["content-type"] ?? "").startsWith("application/json")) {
        throw new ContractError(415, "UNSUPPORTED_MEDIA_TYPE", "Send application/json.");
      }
      const body = await readBody(request);
      const reply = write ? await this.serialize(() => write(body)) : await read!(body);
      send(reply.status, reply.body);
    } catch (error) {
      if (error instanceof ContractError) return send(error.status, { ok: false, error: error.code, message: error.message, details: error.details });
      if (error instanceof ValidationError) return send(400, { ok: false, error: "INVALID_REQUEST", message: error.message });
      this.options.onError?.(error);
      send(500, { ok: false, error: "PROVIDER_ERROR", message: "The provider could not complete the request." });
    }
  };

  async listen(port = 0, host = "127.0.0.1"): Promise<{ url: string; close: () => Promise<void> }> {
    const server = http.createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, resolve);
    });
    const address = server.address() as AddressInfo;
    return {
      url: `http://${host.includes(":") ? `[${host}]` : host}:${address.port}`,
      close: () =>
        new Promise((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async price(request: OperationRequest, expectedHash: string) {
    const quote = await this.options.adapter.quote(request);
    if ("rejected" in quote) throw new ContractError(409, "QUOTE_REJECTED", quote.rejected);
    const amountMinor = parse(amountSchema, quote.amountMinor);
    const currency = parse(currencySchema, quote.currency);
    const hash = termsHash(buildTerms({ providerId: this.options.providerId, request, amountMinor, currency }));
    if (hash !== expectedHash) {
      throw new ContractError(409, "COMMITMENT_TERMS_MISMATCH", `${this.options.name} would not accept these terms.`, { expectedTermsHash: hash });
    }
    return { amountMinor, currency };
  }

  private async check(raw: unknown): Promise<Reply> {
    const body = parse(commitmentCheckSchema, raw);
    const price = await this.price(body.request, body.termsHash);
    return { status: 200, body: { ok: true, providerId: this.options.providerId, termsHash: body.termsHash, ...price } };
  }

  /** Returns the settled result for a repeated key, or checks that the operation id is new. */
  private async replay(write: ProviderWrite, operationType: OperationType): Promise<Reply | null> {
    const existing = await this.options.ledger.get(write.idempotencyKey);
    if (!existing) {
      if ((await this.options.ledger.list()).some((entry) => entry.operationId === write.operationId)) {
        throw new ContractError(409, "OPERATION_ALREADY_RECORDED", "This operation id is already bound to another idempotency key.");
      }
      return null;
    }
    const same =
      existing.operationType === operationType &&
      existing.workflowId === write.workflowId &&
      existing.commitmentId === write.commitmentId &&
      existing.operationId === write.operationId &&
      existing.termsHash === write.termsHash &&
      existing.requestHash === requestHash(write.request);
    if (!same) throw new ContractError(409, "RECEIPT_CONFLICT", "A different operation was already recorded for this idempotency key.");
    if (existing.status === "REJECTED") return this.rejection(existing, 200);
    return { status: 200, body: { ok: true, duplicate: true, receipt: existing.receipt } };
  }

  private entry(write: ProviderWrite, operationType: OperationType, price: { amountMinor: number; currency: string }): LedgerEntry {
    return {
      idempotencyKey: write.idempotencyKey,
      operationType,
      status: "REJECTED",
      workflowId: write.workflowId,
      commitmentId: write.commitmentId,
      operationId: write.operationId,
      reference: null,
      request: write.request,
      requestHash: requestHash(write.request),
      termsHash: write.termsHash,
      amountMinor: price.amountMinor,
      currency: price.currency,
      receipt: null,
      reason: null,
    };
  }

  private async commit(raw: unknown): Promise<Reply> {
    const write = parse(providerWriteSchema, raw);
    const repeated = await this.replay(write, "create_booking");
    if (repeated) return repeated;
    const entry = this.entry(write, "create_booking", await this.price(write.request, write.termsHash));
    const result = await this.options.adapter.commit(write.request, contextOf(write));
    if ("rejected" in result) return this.reject(entry, result.rejected);
    return this.settle(entry, "CONFIRMED", result.reference);
  }

  private async decline(raw: unknown): Promise<Reply> {
    const { operationType = "create_booking", ...write } = parse(providerDeclineSchema, raw);
    const repeated = await this.replay(write, operationType);
    if (repeated) return repeated;
    if (operationType === "cancel_booking") {
      const { quote, original } = await this.matchingCancellation(write);
      const entry = this.entry(write, operationType, { amountMinor: Number(quote.terms.amountMinor), currency: original.currency });
      return this.reject({ ...entry, reference: original.reference }, "The request was declined.");
    }
    return this.reject(this.entry(write, operationType, await this.price(write.request, write.termsHash)), "The request was declined.");
  }

  private async cancel(raw: unknown): Promise<Reply> {
    const write = parse(providerWriteSchema, raw);
    const repeated = await this.replay(write, "cancel_booking");
    if (repeated) return repeated;
    const { quote, original } = await this.matchingCancellation(write);
    const entry = {
      ...this.entry(write, "cancel_booking", { amountMinor: Number(quote.terms.amountMinor), currency: original.currency }),
      reference: original.reference,
    };
    const result = await this.options.adapter.cancel!(original, contextOf(write));
    if (result && "rejected" in result) return this.reject(entry, result.rejected);
    return this.settle(entry, "CANCELLED", original.reference!, [{ ...original, status: "CANCELLED" }]);
  }

  private async settle(entry: LedgerEntry, status: "CONFIRMED" | "CANCELLED", reference: string, others: LedgerEntry[] = []): Promise<Reply> {
    if (!identifierSchema.safeParse(reference).success) throw new Error("The adapter returned an invalid reference.");
    const { signingKey, providerId } = this.options;
    const receipt = signReceipt(
      {
        receipt_id: `rcpt_${randomUUID()}`,
        provider_id: providerId,
        key_id: signingKey.keyId,
        ...bindingOf(entry),
        provider_operation_id: reference,
        booking_reference: reference,
        operation_status: status,
        issued_at: this.clock().toISOString(),
      },
      signingKey.privateKey,
    );
    await this.options.ledger.save([...others, { ...entry, status, reference, receipt }]);
    return { status: 201, body: { ok: true, duplicate: false, receipt } };
  }

  private async reject(entry: LedgerEntry, reason: string): Promise<Reply> {
    const rejected: LedgerEntry = { ...entry, status: "REJECTED", reason };
    await this.options.ledger.save([rejected]);
    return this.rejection(rejected, 409);
  }

  private rejection(entry: LedgerEntry, status: number): Reply {
    return {
      status,
      body: {
        ok: false,
        error: "PROVIDER_REJECTED",
        message: entry.reason,
        statusAttestation: this.attest(entry, "REJECTED", `rej_${randomUUID()}`),
      },
    };
  }

  private attest(entry: LedgerEntry, status: ProviderStatus, nonce: string) {
    const { signingKey, providerId } = this.options;
    return signStatus(
      {
        status_id: `sts_${randomUUID()}`,
        provider_id: providerId,
        key_id: signingKey.keyId,
        ...bindingOf(entry),
        provider_operation_id: entry.reference,
        operation_status: status,
        receipt_id: entry.receipt?.payload.receipt_id ?? null,
        nonce,
        observed_at: this.clock().toISOString(),
      },
      signingKey.privateKey,
    );
  }

  private async status(raw: unknown): Promise<Reply> {
    const { nonce, ...query } = parse(statusQuerySchema, raw);
    const entry = await this.options.ledger.get(query.idempotencyKey);
    if (!entry) {
      const missing: LedgerEntry = { ...query, operationType: "create_booking", status: "REJECTED", reference: null, request: {}, receipt: null, reason: null };
      return { status: 200, body: { ok: true, statusAttestation: this.attest(missing, "NOT_FOUND", nonce), receipt: null } };
    }
    return { status: 200, body: { ok: true, statusAttestation: this.attest(entry, entry.status, nonce), receipt: entry.receipt } };
  }

  private async alternatives(raw: unknown): Promise<Reply> {
    const request = parse(operationRequestSchema, isObject(raw) ? raw.request : undefined);
    const options = (await this.options.adapter.alternatives?.(request)) ?? [];
    return {
      status: 200,
      body: { ok: true, providerId: this.options.providerId, alternatives: options.slice(0, 10).map((item) => parse(alternativeSchema, item)) },
    };
  }

  private async cancellation(reference: unknown): Promise<{ quote: CancellationQuote; original: LedgerEntry }> {
    const id = parse(identifierSchema, reference);
    const { adapter } = this.options;
    if (!adapter.cancellationFee || !adapter.cancel) throw new ContractError(409, "CANCELLATION_UNSUPPORTED", "This provider does not offer cancellations.");
    const original = (await this.options.ledger.list()).find(
      (entry) => entry.operationType === "create_booking" && entry.reference === id && entry.status !== "REJECTED",
    );
    if (!original) throw new ContractError(404, "BOOKING_NOT_FOUND", "No operation matches that reference.");
    if (original.status === "CANCELLED") throw new ContractError(409, "ALREADY_CANCELLED", "That operation is already cancelled.");
    const feeMinor = await adapter.cancellationFee(original);
    if (feeMinor === null) throw new ContractError(409, "CANCELLATION_UNSUPPORTED", "That operation cannot be cancelled.");
    if (!Number.isSafeInteger(feeMinor) || feeMinor <= 0 || feeMinor > original.amountMinor) {
      throw new Error("The adapter returned an invalid cancellation fee.");
    }
    const request = { originalOperationId: original.operationId, providerOperationId: id, feeMinor, refundMinor: original.amountMinor - feeMinor };
    const terms = buildTerms({ providerId: this.options.providerId, operationType: "cancel_booking", request, amountMinor: feeMinor, currency: original.currency });
    return { original, quote: { request, terms, termsHash: termsHash(terms) } };
  }

  private async matchingCancellation(write: ProviderWrite) {
    const found = await this.cancellation(write.request.providerOperationId);
    if (found.quote.termsHash !== write.termsHash || canonicalize(found.quote.request) !== canonicalize(write.request)) {
      throw new ContractError(409, "COMMITMENT_TERMS_MISMATCH", "The cancellation terms changed or do not match.");
    }
    return found;
  }

  private async quoteCancellation(raw: unknown): Promise<Reply> {
    const { quote } = await this.cancellation(isObject(raw) ? raw.providerOperationId : undefined);
    return { status: 200, body: { ok: true, ...quote } };
  }
}

function contextOf({ workflowId, commitmentId, operationId, idempotencyKey }: ProviderWrite): WriteContext {
  return { workflowId, commitmentId, operationId, idempotencyKey };
}

function bindingOf(entry: LedgerEntry) {
  return {
    workflow_id: entry.workflowId,
    commitment_id: entry.commitmentId,
    operation_id: entry.operationId,
    idempotency_key: entry.idempotencyKey,
    request_hash: entry.requestHash,
    terms_hash: entry.termsHash,
    amount_minor: entry.amountMinor,
    currency: entry.currency,
  };
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new ContractError(413, "BODY_TOO_LARGE", "Request body is too large.");
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ContractError(400, "INVALID_REQUEST", "Body must be valid JSON.");
  }
  if (!isObject(parsed)) throw new ContractError(400, "INVALID_REQUEST", "Body must be a JSON object.");
  return parsed;
}
