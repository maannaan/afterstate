/** Base class for every error the SDK raises. `code` is stable and machine-readable. */
export class AfterstateError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** The AFTERSTATE API answered with an error. */
export class ApiError extends AfterstateError {
  constructor(
    readonly status: number,
    code: string,
    message: string,
    details?: unknown,
    readonly requestId?: string,
  ) {
    super(code, message, details);
  }

  get isStale(): boolean {
    return this.code === "STALE_VERSION" || this.code === "STALE_PROPOSAL" || this.code === "STALE_APPROVAL";
  }
}

/** The API could not be reached or its answer could not be read. The request may still have been applied. */
export class TransportError extends AfterstateError {
  constructor(
    code: "TIMEOUT" | "NETWORK_ERROR" | "INVALID_RESPONSE",
    message: string,
    details?: unknown,
  ) {
    super(code, message, details);
  }
}

export class ValidationError extends AfterstateError {
  constructor(message: string, details?: unknown) {
    super("VALIDATION_ERROR", message, details);
  }
}

export class ProviderUnavailableError extends AfterstateError {
  constructor(message: string, details?: unknown) {
    super("PROVIDER_UNAVAILABLE", message, details);
  }
}

/** A provider write finished but its outcome was not saved. Resubmit `outcome` with `operations.recordOutcome`. */
export class OutcomeNotRecordedError<T = unknown> extends AfterstateError {
  constructor(
    readonly operation: { id: string; version: number },
    readonly outcome: T,
    cause: unknown,
  ) {
    super("OUTCOME_NOT_RECORDED", `The outcome of ${operation.id} could not be recorded.`, cause);
  }
}

export class InvalidTransitionError extends AfterstateError {
  constructor(message: string) {
    super("INVALID_TRANSITION", message);
  }
}
