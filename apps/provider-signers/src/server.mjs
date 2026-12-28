import { randomUUID } from "node:crypto";
import http from "node:http";
import { bookingTerms, canonicalize, requestHash, signReceipt, signStatus, termsHash } from "@afterstate/evidence";
import { DEMO_FAULTS, DemoFaults } from "./demo-faults.mjs";
import { ProviderKeystore } from "./keystore.mjs";
import { ReceiptLedger } from "./ledger.mjs";
import { pickRequest, providerConfig } from "./providers.mjs";

const MAX_BODY_BYTES = 16 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const HASH = /^[0-9a-f]{64}$/;
const BINDING_FIELDS = ["workflowId", "commitmentId", "operationId", "idempotencyKey"];

export { DEMO_FAULTS };

class SignerError extends Error {
  constructor(statusCode, code, message, details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function requireIds(body, fields) {
  for (const field of fields) {
    if (typeof body[field] !== "string" || !ID.test(body[field])) {
      throw new SignerError(400, "INVALID_REQUEST", `${field} is required.`);
    }
  }
}

function requireHash(value, field) {
  if (typeof value !== "string" || !HASH.test(value)) {
    throw new SignerError(400, "INVALID_REQUEST", `${field} must be a SHA-256 hex digest.`);
  }
}

/**
 * Provider-owned server component.
 *
 * It holds the provider's Ed25519 private key and the authoritative ledger of
 * commitment-bound bookings. Writes are only accepted from the provider's own
 * origin, after the visitor confirmed in the provider window. Status, catalog
 * and quotes are read-only.
 */
export function createSigner({
  providerId,
  dataDir,
  clock = () => new Date(),
  providerOrigin,
  demoFaults = false,
  faultTtlMs = 0,
  maxEntries = Infinity,
}) {
  const config = providerConfig(providerId);
  const origin = providerOrigin ?? config.providerOrigin;
  const keystore = new ProviderKeystore({ providerId, dataDir, clock });
  const ledger = new ReceiptLedger({ providerId, dataDir });
  const demo = new DemoFaults(demoFaults, faultTtlMs);
  const faults = demo.active;
  keystore.ensure();

  function computeTerms(rawRequest) {
    const picked = pickRequest(config, rawRequest);
    if (!picked.ok) {
      throw new SignerError(400, "INVALID_REQUEST", picked.reason);
    }
    const quote = config.quote(picked.request);
    if (!quote.ok) {
      throw new SignerError(409, "QUOTE_REJECTED", quote.reason);
    }
    const terms = bookingTerms({
      providerId,
      operationType: config.operationType,
      request: picked.request,
      amountMinor: quote.amountMinor,
      currency: quote.currency,
    });
    return { request: picked.request, terms, termsHash: termsHash(terms), quote };
  }

  function checkCommitment(body) {
    requireHash(body.termsHash, "termsHash");
    const computed = computeTerms(body.request);
    if (computed.termsHash !== body.termsHash) {
      throw new SignerError(409, "COMMITMENT_TERMS_MISMATCH", `${config.providerName} would not book these terms.`, {
        expectedTermsHash: computed.termsHash,
      });
    }
    return {
      ok: true,
      providerId,
      termsHash: computed.termsHash,
      amountMinor: computed.quote.amountMinor,
      currency: computed.quote.currency,
    };
  }

  function attest(binding, status, receiptId, nonce) {
    const keyId = keystore.activeKeyId();
    return signStatus(
      {
        status_id: `sts_${providerId}_${randomUUID()}`,
        provider_id: providerId,
        key_id: keyId,
        workflow_id: binding.workflow_id,
        commitment_id: binding.commitment_id,
        operation_id: binding.operation_id,
        provider_operation_id: binding.provider_operation_id ?? null,
        idempotency_key: binding.idempotency_key,
        request_hash: binding.request_hash,
        terms_hash: binding.terms_hash,
        amount_minor: binding.amount_minor,
        currency: binding.currency,
        operation_status: status,
        receipt_id: receiptId ?? null,
        nonce,
        observed_at: clock().toISOString(),
      },
      keystore.privateKey(keyId),
    );
  }

  function receiptFor(binding) {
    const keyId = keystore.activeKeyId();
    const payload = {
      receipt_id: `rcpt_${providerId}_${randomUUID()}`,
      provider_id: providerId,
      key_id: keyId,
      ...binding,
      issued_at: clock().toISOString(),
    };
    return demo.receiptEnvelope(signReceipt(demo.receiptPayload(payload), keystore.privateKey(keyId)));
  }

  function bindingFor(body, { request, hash, reference, amountMinor, currency, status }) {
    return {
      workflow_id: body.workflowId,
      commitment_id: body.commitmentId,
      operation_id: body.operationId,
      provider_operation_id: reference,
      idempotency_key: body.idempotencyKey,
      request_hash: requestHash(request),
      terms_hash: hash,
      booking_reference: reference,
      amount_minor: amountMinor,
      currency,
      operation_status: status,
    };
  }

  function replay(existing, binding, operationType) {
    if ((existing.operationType ?? "create_booking") !== operationType || canonicalize(existing.binding) !== canonicalize(binding)) {
      throw new SignerError(409, "RECEIPT_CONFLICT", "A different operation was already recorded for this idempotency key.");
    }
    if (existing.status === "REJECTED") {
      return rejection(existing, 200);
    }
    return { status: 200, body: { ok: true, duplicate: true, receipt: existing.envelope } };
  }

  function rejection(entry, status) {
    return {
      status,
      body: {
        ok: false,
        error: "PROVIDER_REJECTED",
        message: entry.reason,
        statusAttestation: attest(entry.binding, "REJECTED", null, `rej_${randomUUID()}`),
      },
    };
  }

  function assertOperationUnused(state, operationId) {
    const entries = ledger.entries(state);
    if (entries.length >= maxEntries) {
      throw new SignerError(503, "LEDGER_FULL", "This demo provider has reached its storage limit.");
    }
    if (entries.some((entry) => entry.binding.operation_id === operationId)) {
      throw new SignerError(409, "OPERATION_ALREADY_RECORDED", "This operation id is already bound to another idempotency key.");
    }
  }

  function book(body) {
    requireIds(body, BINDING_FIELDS);
    checkCommitment(body);
    const { request, termsHash: hash, quote } = computeTerms(body.request);
    const state = ledger.read();
    const existing = ledger.get(body.idempotencyKey, state);
    const reference = existing?.binding.provider_operation_id ?? `${config.prefix}-C${String(state.sequence + 1).padStart(4, "0")}`;
    const binding = bindingFor(body, {
      request,
      hash,
      reference,
      amountMinor: quote.amountMinor,
      currency: quote.currency,
      status: "CONFIRMED",
    });
    if (existing) return replay(existing, binding, "create_booking");
    assertOperationUnused(state, body.operationId);
    state.sequence += 1;
    if (demo.take("REJECT_NEXT")) {
      const entry = {
        operationType: "create_booking",
        status: "REJECTED",
        reason: `${config.providerName} has no availability for ${request.serviceId}.`,
        request,
        binding,
        envelope: null,
      };
      ledger.put(body.idempotencyKey, entry, state);
      return rejection(entry, 409);
    }
    const envelope = receiptFor(binding);
    ledger.put(body.idempotencyKey, { operationType: "create_booking", status: "CONFIRMED", request, binding, envelope }, state);
    return { status: 201, body: { ok: true, duplicate: false, receipt: envelope }, committed: true };
  }

  /**
   * Records that the visitor declined before anything was sent. The key is
   * sealed, so a later write with it is refused.
   */
  function decline(body) {
    requireIds(body, BINDING_FIELDS);
    requireHash(body.termsHash, "termsHash");
    const state = ledger.read();
    const operationType = body.operationType === "cancel_booking" ? "cancel_booking" : "create_booking";
    const existing = ledger.get(body.idempotencyKey, state);
    let request;
    let amountMinor;
    let currency;
    if (operationType === "create_booking") {
      checkCommitment(body);
      const computed = computeTerms(body.request);
      request = computed.request;
      amountMinor = computed.quote.amountMinor;
      currency = computed.quote.currency;
    } else {
      const quote = cancellationQuote(body.request?.providerOperationId, state);
      if (quote.termsHash !== body.termsHash) {
        throw new SignerError(409, "COMMITMENT_TERMS_MISMATCH", "The cancellation terms do not match.");
      }
      request = quote.request;
      amountMinor = quote.terms.amountMinor;
      currency = quote.terms.currency;
    }
    const reference =
      existing?.binding.provider_operation_id ??
      (operationType === "cancel_booking" ? request.providerOperationId : `${config.prefix}-C${String(state.sequence + 1).padStart(4, "0")}`);
    const binding = bindingFor(body, {
      request,
      hash: body.termsHash,
      reference,
      amountMinor,
      currency,
      status: operationType === "cancel_booking" ? "CANCELLED" : "CONFIRMED",
    });
    if (existing) return replay(existing, binding, operationType);
    assertOperationUnused(state, body.operationId);
    if (operationType === "create_booking") state.sequence += 1;
    const entry = {
      operationType,
      status: "REJECTED",
      reason: `The visitor declined in ${config.providerName}'s window.`,
      request,
      binding,
      envelope: null,
    };
    ledger.put(body.idempotencyKey, entry, state);
    return rejection(entry, 409);
  }

  function cancellationQuote(reference, state = ledger.read()) {
    if (config.cancellationFeeMinor === null) {
      throw new SignerError(409, "CANCELLATION_UNSUPPORTED", `${config.providerName} does not offer cancellations.`);
    }
    const original = ledger.findByReference(reference, state);
    if (!original || original.status === "REJECTED") {
      throw new SignerError(404, "BOOKING_NOT_FOUND", "No booking matches that reference.");
    }
    if (original.status === "CANCELLED") {
      throw new SignerError(409, "ALREADY_CANCELLED", "That booking is already cancelled.");
    }
    const feeMinor = config.cancellationFeeMinor;
    const request = {
      originalOperationId: original.binding.operation_id,
      providerOperationId: reference,
      feeMinor,
      refundMinor: original.binding.amount_minor - feeMinor,
    };
    const terms = bookingTerms({
      providerId,
      operationType: "cancel_booking",
      request,
      amountMinor: feeMinor,
      currency: original.binding.currency,
    });
    return { original, request, terms, termsHash: termsHash(terms) };
  }

  function cancel(body) {
    requireIds(body, BINDING_FIELDS);
    requireHash(body.termsHash, "termsHash");
    const request = body.request;
    if (!request || typeof request !== "object" || typeof request.providerOperationId !== "string") {
      throw new SignerError(400, "INVALID_REQUEST", "request.providerOperationId is required.");
    }
    const state = ledger.read();
    const existing = ledger.get(body.idempotencyKey, state);
    if (existing) {
      let same = false;
      try {
        same = canonicalize(existing.request) === canonicalize(request);
      } catch {
        same = false;
      }
      if (!same) throw new SignerError(409, "RECEIPT_CONFLICT", "A different operation was already recorded for this idempotency key.");
      const binding = bindingFor(body, {
        request,
        hash: body.termsHash,
        reference: request.providerOperationId,
        amountMinor: existing.binding.amount_minor,
        currency: existing.binding.currency,
        status: "CANCELLED",
      });
      return replay(existing, binding, "cancel_booking");
    }
    const quote = cancellationQuote(request.providerOperationId, state);
    let matches = false;
    try {
      matches = quote.termsHash === body.termsHash && canonicalize(quote.request) === canonicalize(request);
    } catch {
      matches = false;
    }
    if (!matches) {
      throw new SignerError(409, "COMMITMENT_TERMS_MISMATCH", "The cancellation terms changed or do not match this booking.");
    }
    assertOperationUnused(state, body.operationId);
    const binding = bindingFor(body, {
      request: quote.request,
      hash: quote.termsHash,
      reference: request.providerOperationId,
      amountMinor: quote.terms.amountMinor,
      currency: quote.terms.currency,
      status: "CANCELLED",
    });
    const envelope = receiptFor(binding);
    quote.original.status = "CANCELLED";
    ledger.put(body.idempotencyKey, { operationType: "cancel_booking", status: "CANCELLED", request: quote.request, binding, envelope }, state);
    return { status: 201, body: { ok: true, duplicate: false, receipt: envelope }, committed: true };
  }

  /** Read-only status lookup by the original identifiers. */
  function status(body) {
    requireIds(body, [...BINDING_FIELDS, "nonce"]);
    requireHash(body.requestHash, "requestHash");
    requireHash(body.termsHash, "termsHash");
    if (!Number.isSafeInteger(body.amountMinor) || body.amountMinor < 0 || !/^[A-Z]{3}$/.test(String(body.currency))) {
      throw new SignerError(400, "INVALID_REQUEST", "amountMinor and currency are required.");
    }
    if (demo.has("STATUS_UNAVAILABLE")) {
      throw new SignerError(503, "STATUS_UNAVAILABLE", "The provider status service is unavailable.");
    }
    const entry = ledger.get(body.idempotencyKey);
    if (!entry) {
      const binding = {
        workflow_id: body.workflowId,
        commitment_id: body.commitmentId,
        operation_id: body.operationId,
        provider_operation_id: null,
        idempotency_key: body.idempotencyKey,
        request_hash: body.requestHash,
        terms_hash: body.termsHash,
        amount_minor: body.amountMinor,
        currency: body.currency,
      };
      return { ok: true, statusAttestation: attest(binding, "NOT_FOUND", null, body.nonce), receipt: null };
    }
    const current = demo.status(entry.status ?? entry.binding.operation_status);
    return {
      ok: true,
      statusAttestation: attest(entry.binding, current, entry.envelope?.payload.receipt_id ?? null, body.nonce),
      receipt: entry.envelope,
    };
  }

  function alternatives(body) {
    const picked = pickRequest(config, body.request);
    if (!picked.ok) throw new SignerError(400, "INVALID_REQUEST", picked.reason);
    const options = [];
    for (const service of config.catalog()) {
      if (service.id === picked.request.serviceId) continue;
      const request = { ...picked.request, serviceId: service.id };
      const quote = config.quote(request);
      if (!quote.ok) continue;
      options.push({
        serviceName: quote.serviceName,
        request,
        amountMinor: quote.amountMinor,
        currency: quote.currency,
      });
    }
    return { ok: true, providerId, alternatives: options };
  }

  function publicKeys() {
    return { providerId, algorithm: "Ed25519", keys: keystore.publicKeys() };
  }

  function setFault(body) {
    const active = demo.set(body.fault);
    if (!active) throw new SignerError(400, "INVALID_REQUEST", `fault must be CLEAR or one of ${DEMO_FAULTS.join(", ")}.`);
    return { ok: true, faults: active };
  }

  const writeRoutes = {
    "/v1/commitments/check": (body) => ({ status: 200, body: checkCommitment(body) }),
    "/v1/bookings": book,
    "/v1/cancellations": cancel,
    "/v1/declines": decline,
  };
  const readRoutes = {
    "/v1/operations/status": status,
    "/v1/alternatives": alternatives,
    "/v1/cancellation-quote": (body) => {
      requireIds(body, ["providerOperationId"]);
      const quote = cancellationQuote(body.providerOperationId);
      return { ok: true, request: quote.request, terms: quote.terms, termsHash: quote.termsHash };
    },
    ...(demoFaults ? { "/v1/demo/faults": setFault } : {}),
  };

  async function handle(request, response) {
    const url = new URL(request.url, "http://signer.local");
    const requestOrigin = request.headers.origin;
    const send = (code, body, headers = {}) => {
      response.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...headers,
      });
      response.end(JSON.stringify(body));
    };
    const ownOriginHeaders = requestOrigin === origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : { Vary: "Origin" };
    const isWrite = Object.hasOwn(writeRoutes, url.pathname);
    const isRead = Object.hasOwn(readRoutes, url.pathname);
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return send(200, { status: "ok", providerId, activeKeyId: keystore.activeKeyId() }, { "Access-Control-Allow-Origin": "*" });
      }
      if (request.method === "GET" && url.pathname === "/.well-known/afterstate-provider.json") {
        const capabilities = ["quote_service", "create_booking", "get_operation_status"];
        if (config.cancellationFeeMinor !== null) capabilities.push("get_cancellation_quote", "cancel_booking");
        return send(
          200,
          { protocol: "afterstate-provider/v1", providerId, name: config.providerName, capabilities, keys: keystore.publicKeys() },
          { "Access-Control-Allow-Origin": "*" },
        );
      }
      if (request.method === "GET" && url.pathname === "/v1/keys") {
        return send(200, publicKeys(), { "Access-Control-Allow-Origin": "*" });
      }
      if (request.method === "OPTIONS" && (isWrite || isRead)) {
        if (requestOrigin !== origin) {
          return send(403, { ok: false, error: "ORIGIN_REJECTED", message: "Only this provider's own site may call this endpoint." });
        }
        response.writeHead(204, {
          ...ownOriginHeaders,
          "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "600",
        });
        return response.end();
      }
      if (request.method === "POST" && (isWrite || isRead)) {
        if (isWrite && requestOrigin !== origin) {
          throw new SignerError(403, "ORIGIN_REJECTED", "Only this provider's own site may request signatures.");
        }
        if (isRead && requestOrigin !== undefined && requestOrigin !== origin) {
          throw new SignerError(403, "ORIGIN_REJECTED", "This endpoint is for the provider site and server-side callers.");
        }
        if (!String(request.headers["content-type"] || "").startsWith("application/json")) {
          throw new SignerError(415, "UNSUPPORTED_MEDIA_TYPE", "Send application/json.");
        }
        const body = await readJson(request);
        if (isRead) return send(200, readRoutes[url.pathname](body), ownOriginHeaders);
        if ((url.pathname === "/v1/bookings" || url.pathname === "/v1/cancellations") && demo.take("DROP_REQUEST")) {
          return send(503, { ok: false, error: "REQUEST_LOST", message: "The provider did not process the request." }, ownOriginHeaders);
        }
        const result = writeRoutes[url.pathname](body);
        if (result.committed && demo.take("DROP_RESPONSE")) {
          // A gateway timeout after commit. Closing the socket instead lets
          // browsers silently resend the request on a fresh connection.
          return send(504, { ok: false, error: "RESPONSE_LOST", message: "The provider response was lost." }, ownOriginHeaders);
        }
        return send(result.status, result.body, ownOriginHeaders);
      }
      return send(404, { ok: false, error: "NOT_FOUND" });
    } catch (error) {
      if (error instanceof SignerError) {
        return send(error.statusCode, { ok: false, error: error.code, message: error.message, details: error.details }, ownOriginHeaders);
      }
      process.stderr.write(`[signer:${providerId}] ${error && error.stack ? error.stack : error}\n`);
      return send(500, { ok: false, error: "SIGNER_ERROR", message: "The signer could not complete the request." }, ownOriginHeaders);
    }
  }

  return { providerId, origin, keystore, ledger, faults, checkCommitment, book, cancel, status, publicKeys, handle };
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new SignerError(413, "BODY_TOO_LARGE", "Request body is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new SignerError(400, "INVALID_REQUEST", "Body must be a JSON object."));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new SignerError(400, "INVALID_REQUEST", "Body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

export async function startSigner({ providerId, dataDir, host = "127.0.0.1", port, clock, providerOrigin, demoFaults, faultTtlMs, maxEntries }) {
  const signer = createSigner({ providerId, dataDir, clock, providerOrigin, demoFaults, faultTtlMs, maxEntries });
  const server = http.createServer((request, response) => {
    signer.handle(request, response);
  });
  const listenPort = port ?? providerConfig(providerId).port;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, host, resolve);
  });
  const address = server.address();
  return {
    ...signer,
    server,
    url: `http://${host}:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
