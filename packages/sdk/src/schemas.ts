import { PROVIDER_STATUSES, RECEIPT_FORMAT, STATUS_FORMAT } from "./vendor/index.js";
import { z, type ZodTypeAny } from "zod";
import { ValidationError } from "./errors.js";

export * from "./api-schemas.js";

export const PROTOCOL_ID = "afterstate-provider/v1";
export const PROTOCOL_VERSION = 1;
export const PROVIDER_METADATA_PATH = "/.well-known/afterstate-provider.json";

export const PROVIDER_ENDPOINTS = Object.freeze({
  keys: "/v1/keys",
  checkCommitment: "/v1/commitments/check",
  commit: "/v1/bookings",
  cancel: "/v1/cancellations",
  decline: "/v1/declines",
  status: "/v1/operations/status",
  alternatives: "/v1/alternatives",
  cancellationQuote: "/v1/cancellation-quote",
});

export const identifierSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/);
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,79}$/);
export const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);
export const amountSchema = z.number().int().safe().nonnegative();
export const timestampSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
export const operationTypeSchema = z.enum(["create_booking", "cancel_booking"]);

export const operationRequestSchema = z.record(z.union([z.string().max(200), z.number().int().safe(), z.boolean()]));

export const publicKeyJwkSchema = z
  .object({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
  .strict();

export const providerKeySchema = z.object({
  keyId: identifierSchema,
  providerId: identifierSchema,
  alg: z.literal("Ed25519"),
  publicKeyJwk: publicKeyJwkSchema,
  status: z.enum(["ACTIVE", "RETIRED", "REVOKED"]),
  createdAt: timestampSchema,
  retiredAt: timestampSchema.nullable(),
});

export const providerKeySetSchema = z.object({
  providerId: identifierSchema,
  algorithm: z.literal("Ed25519"),
  keys: z.array(providerKeySchema).min(1).max(50),
});

export const providerMetadataSchema = z
  .object({
    protocol: z.literal(PROTOCOL_ID),
    providerId: identifierSchema,
    name: z.string().min(1).max(120),
    capabilities: z.array(z.string().min(1).max(80)).min(1).max(50),
    keys: z.array(providerKeySchema).min(1).max(50),
  })
  .strict();

const binding = {
  workflowId: identifierSchema,
  commitmentId: identifierSchema,
  operationId: identifierSchema,
  idempotencyKey: idempotencyKeySchema,
};

export const commitmentCheckSchema = z.object({ termsHash: hashSchema, request: operationRequestSchema }).strict();

export const providerWriteSchema = z.object({ ...binding, termsHash: hashSchema, request: operationRequestSchema }).strict();

export const providerDeclineSchema = providerWriteSchema.extend({ operationType: operationTypeSchema.optional() }).strict();

export const statusQuerySchema = z
  .object({
    ...binding,
    requestHash: hashSchema,
    termsHash: hashSchema,
    amountMinor: amountSchema,
    currency: currencySchema,
    nonce: identifierSchema,
  })
  .strict();

export const alternativeSchema = z.object({
  serviceName: z.string().min(1).max(120),
  request: operationRequestSchema,
  amountMinor: amountSchema,
  currency: currencySchema,
});

export const cancellationQuoteSchema = z.object({
  request: operationRequestSchema,
  terms: operationRequestSchema,
  termsHash: hashSchema,
});

const evidenceBinding = {
  provider_id: identifierSchema,
  key_id: identifierSchema,
  workflow_id: identifierSchema,
  commitment_id: identifierSchema,
  operation_id: identifierSchema,
  idempotency_key: identifierSchema,
  request_hash: hashSchema,
  terms_hash: hashSchema,
  amount_minor: amountSchema,
  currency: currencySchema,
};

export const receiptPayloadSchema = z
  .object({
    receipt_id: identifierSchema,
    ...evidenceBinding,
    provider_operation_id: identifierSchema,
    booking_reference: identifierSchema,
    operation_status: identifierSchema,
    issued_at: timestampSchema,
  })
  .strict();

export const statusPayloadSchema = z
  .object({
    status_id: identifierSchema,
    ...evidenceBinding,
    provider_operation_id: identifierSchema.nullable(),
    operation_status: z.enum(PROVIDER_STATUSES as [string, ...string[]]),
    receipt_id: identifierSchema.nullable(),
    nonce: identifierSchema,
    observed_at: timestampSchema,
  })
  .strict();

const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);

export const receiptEnvelopeSchema = z
  .object({ format: z.literal(RECEIPT_FORMAT), alg: z.literal("Ed25519"), payload: receiptPayloadSchema, signature: signatureSchema })
  .strict();

export const statusEnvelopeSchema = z
  .object({ format: z.literal(STATUS_FORMAT), alg: z.literal("Ed25519"), payload: statusPayloadSchema, signature: signatureSchema })
  .strict();

export type ProviderKey = z.infer<typeof providerKeySchema>;
export type ProviderMetadata = z.infer<typeof providerMetadataSchema>;
export type ProviderWrite = z.infer<typeof providerWriteSchema>;
export type StatusQuery = z.infer<typeof statusQuerySchema>;
export type Alternative = z.infer<typeof alternativeSchema>;
export type CancellationQuote = z.infer<typeof cancellationQuoteSchema>;

/** Parses input or throws a `ValidationError` listing every problem. */
export function parse<T extends ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  throw new ValidationError(issues.map((issue) => `${issue.path || "input"}: ${issue.message}`).join("; "), issues);
}

type JsonSchema = Record<string, unknown>;

/** Converts the Zod subset used by this protocol into JSON Schema 2020-12. */
export function toJsonSchema(schema: ZodTypeAny): JsonSchema {
  const def = schema._def as any;
  switch (def.typeName) {
    case "ZodString": {
      const out: JsonSchema = { type: "string" };
      for (const check of def.checks) {
        if (check.kind === "min") out.minLength = check.value;
        if (check.kind === "max") out.maxLength = check.value;
        if (check.kind === "regex") out.pattern = check.regex.source;
        if (check.kind === "url") out.format = "uri";
        if (check.kind === "datetime") out.format = "date-time";
      }
      return out;
    }
    case "ZodNumber": {
      const out: JsonSchema = { type: "number" };
      for (const check of def.checks) {
        if (check.kind === "int") out.type = "integer";
        if (check.kind === "min") out[check.inclusive ? "minimum" : "exclusiveMinimum"] = check.value;
        if (check.kind === "max") out[check.inclusive ? "maximum" : "exclusiveMaximum"] = check.value;
      }
      return out;
    }
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodLiteral":
      return { const: def.value };
    case "ZodEnum":
      return { enum: [...def.values] };
    case "ZodNullable":
      return { anyOf: [toJsonSchema(def.innerType), { type: "null" }] };
    case "ZodOptional":
      return toJsonSchema(def.innerType);
    case "ZodEffects":
      return toJsonSchema(def.schema);
    case "ZodUnion":
    case "ZodDiscriminatedUnion":
      return { anyOf: [...def.options].map(toJsonSchema) };
    case "ZodArray": {
      const out: JsonSchema = { type: "array", items: toJsonSchema(def.type) };
      if (def.minLength) out.minItems = def.minLength.value;
      if (def.maxLength) out.maxItems = def.maxLength.value;
      return out;
    }
    case "ZodRecord":
      return { type: "object", additionalProperties: toJsonSchema(def.valueType) };
    case "ZodObject": {
      const shape = def.shape() as Record<string, ZodTypeAny>;
      const required = Object.keys(shape).filter((key) => !shape[key]!.isOptional());
      return {
        type: "object",
        properties: Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, toJsonSchema(value)])),
        required,
        ...(def.unknownKeys === "strict" ? { additionalProperties: false } : {}),
      };
    }
    default:
      return {};
  }
}

export const PROTOCOL_SCHEMAS = {
  "provider-metadata": providerMetadataSchema,
  "provider-keys": providerKeySetSchema,
  "commitment-check": commitmentCheckSchema,
  "provider-write": providerWriteSchema,
  "provider-decline": providerDeclineSchema,
  "status-query": statusQuerySchema,
  alternative: alternativeSchema,
  "cancellation-quote": cancellationQuoteSchema,
  receipt: receiptEnvelopeSchema,
  status: statusEnvelopeSchema,
} as const;

export function protocolJsonSchemas(): Record<string, JsonSchema> {
  return Object.fromEntries(
    Object.entries(PROTOCOL_SCHEMAS).map(([name, schema]) => [
      name,
      {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $id: `urn:afterstate:provider:v1:${name}`,
        title: name,
        ...toJsonSchema(schema),
      },
    ]),
  );
}
