import { z } from "zod";

export const PROTOCOL_ID = "afterstate-provider/v1";

export const PROVIDER_ACTIONS = [
  "get_provider_state",
  "quote_service",
  "create_booking",
  "get_operation_status",
] as const;

export const EXTENDED_PROVIDER_ACTIONS = [
  "get_cancellation_quote",
  "cancel_booking",
] as const;

export const getProviderStateRequestSchema = z.object({}).strict();

export const quoteServiceRequestSchema = z
  .object({
    serviceId: z.string().min(1),
    pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    passengerCount: z.number().int().min(1).max(8),
  })
  .strict();

export const createBookingRequestSchema = z
  .object({
    serviceId: z.string().min(1),
    pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    passengerCount: z.number().int().min(1).max(8),
    idempotencyKey: z.string().min(8).max(80),
  })
  .strict();

export const getOperationStatusRequestSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(80).optional(),
    providerOperationId: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (value) => Boolean(value.idempotencyKey || value.providerOperationId),
    "Provide an idempotency key or a provider operation id.",
  );

export const flightQuoteRequestSchema = z
  .object({
    serviceId: z.string().min(1),
    travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    passengerCount: z.number().int().min(1).max(8),
  })
  .strict();

export const flightBookingRequestSchema = z
  .object({
    serviceId: z.string().min(1),
    travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    passengerCount: z.number().int().min(1).max(8),
    idempotencyKey: z.string().min(8).max(80),
  })
  .strict();

export const hotelQuoteRequestSchema = z
  .object({
    serviceId: z.string().min(1),
    checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    nights: z.number().int().min(1).max(14),
    guestCount: z.number().int().min(1).max(8),
  })
  .strict();

export const hotelBookingRequestSchema = z
  .object({
    serviceId: z.string().min(1),
    checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    nights: z.number().int().min(1).max(14),
    guestCount: z.number().int().min(1).max(8),
    idempotencyKey: z.string().min(8).max(80),
  })
  .strict();

export const cancellationQuoteRequestSchema = getOperationStatusRequestSchema;

export const cancelBookingRequestSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(80),
    providerOperationId: z.string().min(1).optional(),
  })
  .strict();

export type QuoteServiceRequest = z.infer<typeof quoteServiceRequestSchema>;
export type CreateBookingRequest = z.infer<typeof createBookingRequestSchema>;
export type GetOperationStatusRequest = z.infer<typeof getOperationStatusRequestSchema>;
export type FlightQuoteRequest = z.infer<typeof flightQuoteRequestSchema>;
export type FlightBookingRequest = z.infer<typeof flightBookingRequestSchema>;
export type HotelQuoteRequest = z.infer<typeof hotelQuoteRequestSchema>;
export type HotelBookingRequest = z.infer<typeof hotelBookingRequestSchema>;
export type CancelBookingRequest = z.infer<typeof cancelBookingRequestSchema>;
