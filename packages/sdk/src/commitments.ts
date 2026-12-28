import { bookingTerms, requestFromTerms, termsHash } from "./vendor/index.js";
import { AfterstateError, ValidationError } from "./errors.js";
import { segment, type ApiTransport } from "./http.js";
import { acceptCommitmentSchema, createCommitmentSchema, operationRequestSchema, operationTypeSchema, parse } from "./schemas.js";
import type { Commitment, OperationRequest, OperationType, Terms } from "./types.js";

export type TermsInput = {
  providerId: string;
  operationType?: OperationType;
  request: OperationRequest;
  amountMinor: number;
  currency: string;
};

/** Builds the canonical commitment terms for one exact operation. */
export function buildTerms(input: TermsInput): Terms {
  const request = parse(operationRequestSchema, input.request);
  const keys = Object.keys(request);
  if (keys.length === 0) throw new ValidationError("The request needs at least one field.");
  if (keys.some((key) => /^(0|[1-9]\d*)$/.test(key))) throw new ValidationError("Request field names cannot be integers.");
  try {
    return bookingTerms({
      providerId: input.providerId,
      operationType: parse(operationTypeSchema, input.operationType ?? "create_booking"),
      request,
      amountMinor: input.amountMinor,
      currency: input.currency,
    }) as Terms;
  } catch (error) {
    if (error instanceof AfterstateError) throw error;
    throw new ValidationError(error instanceof Error ? error.message : String(error));
  }
}

export function requestOf(commitment: Pick<Commitment, "terms">): OperationRequest {
  return requestFromTerms(commitment.terms) as OperationRequest;
}

export function verifyTermsHash(commitment: Pick<Commitment, "terms" | "termsHash">): boolean {
  try {
    return termsHash(commitment.terms) === commitment.termsHash;
  } catch {
    return false;
  }
}

export class Commitments {
  constructor(private readonly api: ApiTransport) {}

  /** Proposes a commitment. Nothing is authorized until `accept`. */
  async create(input: TermsInput): Promise<Commitment> {
    const terms = buildTerms(input);
    const body = parse(createCommitmentSchema, {
      providerId: input.providerId,
      operationType: terms.operationType,
      terms,
      currency: input.currency,
      amountMinor: input.amountMinor,
    });
    const commitment = await this.api.call<Commitment>("POST", `/workflows/${segment(this.api.workflowId())}/commitments`, body);
    if (commitment.termsHash !== termsHash(terms) || !verifyTermsHash(commitment)) {
      throw new AfterstateError("TERMS_HASH_MISMATCH", "The API stored different terms than were sent.");
    }
    return commitment;
  }

  get(id: string): Promise<Commitment> {
    return this.api.call("GET", `/commitments/${segment(id)}`);
  }

  /** Accepts the exact terms the user reviewed. */
  accept(commitment: Pick<Commitment, "id" | "version" | "termsHash">): Promise<Commitment & { duplicate: boolean }> {
    const body = parse(acceptCommitmentSchema, { expectedVersion: commitment.version, termsHash: commitment.termsHash });
    return this.api.call("POST", `/commitments/${segment(commitment.id)}/accept`, body);
  }
}
