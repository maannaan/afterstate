/**
 * Thin browser client for this provider's own server-side ledger and signer.
 *
 * Holds no keys and performs no cryptography. Commitment-bound bookings are
 * committed on that server, so the provider can answer later status lookups.
 */
export class SignerClient {
  static COMMITMENT_SCHEMA = {
    workflowId: { type: "string", minLength: 1, maxLength: 160 },
    commitmentId: { type: "string", minLength: 1, maxLength: 160 },
    operationId: { type: "string", minLength: 1, maxLength: 160 },
    termsHash: { type: "string", minLength: 64, maxLength: 64 },
  };

  static commitmentFrom(args) {
    const fields = Object.keys(SignerClient.COMMITMENT_SCHEMA);
    const present = fields.filter((field) => args[field] !== undefined);
    if (present.length === 0) {
      return null;
    }
    if (present.length !== fields.length) {
      return { error: "Commitment fields workflowId, commitmentId, operationId and termsHash must be sent together." };
    }
    return Object.fromEntries(fields.map((field) => [field, args[field]]));
  }

  static checkCommitment(signerUrl, termsHash, request) {
    return SignerClient.post(`${signerUrl}/v1/commitments/check`, { termsHash, request });
  }

  static cancellationQuote(signerUrl, providerOperationId) {
    return SignerClient.post(`${signerUrl}/v1/cancellation-quote`, { providerOperationId });
  }

  /**
   * Sends one confirmed write. A lost response is reported as UNKNOWN, never
   * as a failure, because the provider may already have committed it.
   */
  static async commit(signerUrl, path, { commitment, idempotencyKey, request, operationType }) {
    const result = await SignerClient.post(`${signerUrl}${path}`, {
      ...commitment,
      idempotencyKey,
      request,
      ...(operationType ? { operationType } : {}),
    });
    if (result.ok) {
      const payload = result.receipt.payload;
      return {
        ok: true,
        outcome: "RESPONSE",
        duplicate: result.duplicate,
        providerOperationId: payload.provider_operation_id,
        status: payload.operation_status,
        amountMinor: payload.amount_minor,
        currency: payload.currency,
        signedReceipt: result.receipt,
      };
    }
    if (result.statusAttestation) {
      return { ok: false, outcome: "REJECTED", reason: result.reason, statusAttestation: result.statusAttestation };
    }
    if (result.ambiguous || result.error === "RECEIPT_CONFLICT" || result.error === "OPERATION_ALREADY_RECORDED") {
      return { ok: false, outcome: "UNKNOWN", reason: "The provider response was lost. Do not book again; reconcile this operation." };
    }
    return { ok: false, outcome: "REFUSED", reason: result.reason };
  }

  /** Mirrors a server-committed booking into this origin's local view. */
  static mirror(store, request, idempotencyKey, travellerName, outcome) {
    const stored = store.load();
    if (stored.byKey[idempotencyKey]) {
      return;
    }
    stored.bookings.push({
      providerOperationId: outcome.providerOperationId,
      idempotencyKey,
      requestHash: store.requestHash(request),
      ...request,
      amountMinor: outcome.amountMinor,
      currency: outcome.currency,
      status: outcome.status,
      travellerName,
      commitmentBound: true,
      createdAt: new Date().toISOString(),
    });
    stored.byKey[idempotencyKey] = outcome.providerOperationId;
    store.save(stored);
  }

  static mirrorCancellation(store, providerOperationId) {
    const stored = store.load();
    const booking = stored.bookings.find((item) => item.providerOperationId === providerOperationId);
    if (booking) {
      booking.status = "CANCELLED";
      store.save(stored);
    }
  }

  static async post(url, body) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      const parsed = await response.json().catch(() => null);
      if (!parsed) {
        return { ok: false, ambiguous: true, reason: "The provider server returned an unreadable response." };
      }
      if (!response.ok || !parsed.ok) {
        return {
          ok: false,
          ambiguous: response.status >= 500,
          error: parsed.error || "SIGNER_REJECTED",
          reason: parsed.message || "The provider server rejected this request.",
          statusAttestation: parsed.statusAttestation,
        };
      }
      return parsed;
    } catch {
      return { ok: false, ambiguous: true, error: "SIGNER_UNREACHABLE", reason: "The provider's server-side receipt signer is unreachable." };
    }
  }
}
