import fs from "node:fs";
import path from "node:path";

/**
 * The provider's authoritative record of commitment-bound operations.
 *
 * Each entry is keyed by idempotency key and holds the operation state and
 * its signed receipt together. The whole file is replaced atomically, so a
 * booking and its receipt are committed in one step.
 */
export class ReceiptLedger {
  constructor({ providerId, dataDir }) {
    this.path = path.join(dataDir, providerId, "receipts.json");
  }

  read() {
    if (!fs.existsSync(this.path)) {
      return { sequence: 0, byIdempotencyKey: {} };
    }
    const state = JSON.parse(fs.readFileSync(this.path, "utf8"));
    state.sequence ??= 0;
    return state;
  }

  write(state) {
    fs.mkdirSync(path.dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.tmp`;
    const fd = fs.openSync(temp, "w", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(state, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, this.path);
  }

  get(idempotencyKey, state = this.read()) {
    return Object.hasOwn(state.byIdempotencyKey, idempotencyKey) ? state.byIdempotencyKey[idempotencyKey] : null;
  }

  entries(state = this.read()) {
    return Object.values(state.byIdempotencyKey);
  }

  findByReference(providerOperationId, state = this.read()) {
    return this.entries(state).find(
      (entry) =>
        (entry.operationType ?? "create_booking") === "create_booking" &&
        entry.binding.provider_operation_id === providerOperationId,
    ) ?? null;
  }

  put(idempotencyKey, entry, state = this.read()) {
    if (this.get(idempotencyKey, state)) {
      throw new Error("A record already exists for this idempotency key.");
    }
    Object.defineProperty(state.byIdempotencyKey, idempotencyKey, {
      value: entry,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    this.write(state);
  }
}
