/**
 * Demo fault injection. Provider business logic only calls these hooks, and
 * every hook is a no-op unless demo faults are enabled.
 */
export const DEMO_FAULTS = Object.freeze([
  "DROP_RESPONSE",
  "REJECT_NEXT",
  "STATUS_UNAVAILABLE",
  "CONTRADICTORY_STATUS",
  "INVALID_SIGNATURE",
  "MISMATCHED_AMOUNT",
  "DROP_REQUEST",
]);

export class DemoFaults {
  constructor(enabled = false, ttlMs = 0) {
    this.enabled = enabled;
    this.active = new Set();
    this.ttlMs = ttlMs;
    this.expiresAt = 0;
  }

  expire() {
    if (this.ttlMs > 0 && this.active.size > 0 && Date.now() >= this.expiresAt) this.active.clear();
  }

  has(fault) {
    this.expire();
    return this.enabled && this.active.has(fault);
  }

  take(fault) {
    this.expire();
    return this.enabled && this.active.delete(fault);
  }

  set(fault) {
    this.expire();
    if (DEMO_FAULTS.includes(fault)) this.expiresAt = Date.now() + this.ttlMs;
    if (fault === "CLEAR") this.active.clear();
    else if (DEMO_FAULTS.includes(fault)) this.active.add(fault);
    else return null;
    return [...this.active];
  }

  receiptPayload(payload) {
    return this.take("MISMATCHED_AMOUNT") ? { ...payload, amount_minor: payload.amount_minor + 100 } : payload;
  }

  receiptEnvelope(envelope) {
    if (!this.take("INVALID_SIGNATURE")) return envelope;
    const bytes = Buffer.from(envelope.signature, "base64url");
    bytes[0] ^= 0xff;
    return { ...envelope, signature: bytes.toString("base64url") };
  }

  status(current) {
    if (!this.has("CONTRADICTORY_STATUS")) return current;
    return current === "CANCELLED" ? "CONFIRMED" : "CANCELLED";
  }
}
