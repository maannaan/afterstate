import { z } from "zod";
import { OPERATION_STATUSES } from "./state-machine.js";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const createWorkflowSchema = z
  .object({
    userId: z.string().min(1).max(80),
    workflowType: z.string().min(1).max(80),
    destination: z.string().min(1).max(120),
    startDate: dateSchema,
    endDate: dateSchema,
    currency: z.string().regex(/^[A-Z]{3}$/),
    budgetMinor: z.number().int().nonnegative(),
  })
  .strict();

export const createProviderSchema = z
  .object({
    id: z.string().min(1).max(80).optional(),
    name: z.string().min(1).max(120),
    origin: z.string().url(),
    manifestUrl: z.string().url(),
    networkUrl: z.string().url(),
    capabilities: z.array(z.string().min(1)).min(1),
    status: z.string().min(1).max(40).optional(),
  })
  .strict();

const identifierSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/);
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const timestampSchema = z.string().datetime({ offset: false, precision: 3 });
const termValueSchema = z.union([z.string().max(200), z.number().int().safe(), z.boolean()]);

export const createOperationSchema = z
  .object({
    providerId: z.string().min(1),
    operationType: z.string().min(1).max(80),
    idempotencyKey: z.string().min(8).max(80),
    commitmentId: identifierSchema.optional(),
    request: z.record(z.unknown()),
  })
  .strict();

export const createCommitmentSchema = z
  .object({
    providerId: identifierSchema,
    operationType: z.string().min(1).max(80),
    terms: z
      .record(termValueSchema)
      .refine((terms) => Object.keys(terms).length <= 32, "Commitment terms may have at most 32 fields."),
    currency: z.string().regex(/^[A-Z]{3}$/),
    amountMinor: z.number().int().safe().positive(),
  })
  .strict();

export const acceptCommitmentSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    termsHash: sha256Schema,
  })
  .strict();

export const registerProviderKeySchema = z
  .object({
    keyId: identifierSchema,
    algorithm: z.literal("Ed25519"),
    publicKeyJwk: z.record(z.unknown()),
    status: z.enum(["ACTIVE", "RETIRED"]).optional(),
    createdAt: timestampSchema.optional(),
    retiredAt: timestampSchema.nullable().optional(),
  })
  .strict();

export const updateProviderKeyStatusSchema = z
  .object({
    status: z.enum(["RETIRED", "REVOKED"]),
    at: timestampSchema.optional(),
  })
  .strict();

const evidenceMetaSchema = {
  submittedBy: z.string().min(1).max(80).optional(),
  correlationId: z.string().min(1).max(160).optional(),
};

export const submitEvidenceSchema = z.discriminatedUnion("evidenceType", [
  z
    .object({
      evidenceType: z.literal("PROVIDER_RECEIPT"),
      receipt: z.custom<unknown>((value) => value !== undefined, "receipt is required"),
      ...evidenceMetaSchema,
    })
    .strict(),
  z
    .object({
      evidenceType: z.literal("PROVIDER_STATUS_OBSERVATION"),
      observation: z.record(z.unknown()),
      providerReference: z.string().min(1).max(160).optional(),
      observedAt: timestampSchema.optional(),
      ...evidenceMetaSchema,
    })
    .strict(),
]);

export const providerKeyParamSchema = z.object({
  id: z.string().min(1),
  keyId: z.string().min(1),
});

export const transitionOperationSchema = z
  .object({
    to: z.enum(OPERATION_STATUSES),
    expectedVersion: z.number().int().positive(),
    providerOperationId: z.string().min(1).max(80).optional(),
    amountMinor: z.number().int().nonnegative().optional(),
  })
  .strict();

export const idParamSchema = z.object({
  id: z.string().min(1),
});

export const outcomeSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    outcome: z.enum(["RESPONSE", "REJECTED", "TIMEOUT", "TRANSPORT_ERROR", "REFUSED"]),
    receipt: z.unknown().optional(),
    statusAttestation: z.unknown().optional(),
    reason: z.string().max(300).optional(),
  })
  .strict();

export const reconcileSchema = z.object({ expectedVersion: z.number().int().positive() }).strict();

export const executeProposalSchema = z
  .object({ proposalHash: sha256Schema, expectedVersion: z.number().int().positive() })
  .strict();

export const decideProposalSchema = executeProposalSchema.extend({ userId: z.string().min(1).max(80) }).strict();

export const expireStaleSchema = z.object({ olderThanMs: z.number().int().min(0).max(86_400_000) }).strict();
