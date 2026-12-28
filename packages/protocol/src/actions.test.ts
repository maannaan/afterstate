import assert from "node:assert/strict";
import test from "node:test";
import {
  PROTOCOL_ID,
  PROVIDER_ACTIONS,
  EXTENDED_PROVIDER_ACTIONS,
  cancelBookingRequestSchema,
  createBookingRequestSchema,
  flightBookingRequestSchema,
  flightQuoteRequestSchema,
  getOperationStatusRequestSchema,
  hotelBookingRequestSchema,
  hotelQuoteRequestSchema,
  quoteServiceRequestSchema,
} from "./actions.ts";

test("protocol id and action names stay frozen for Milestone 1", () => {
  assert.equal(PROTOCOL_ID, "afterstate-provider/v1");
  assert.deepEqual([...PROVIDER_ACTIONS], [
    "get_provider_state",
    "quote_service",
    "create_booking",
    "get_operation_status",
  ]);
});

test("quote and booking requests reject missing fields", () => {
  assert.equal(quoteServiceRequestSchema.safeParse({}).success, false);
  assert.equal(
    quoteServiceRequestSchema.safeParse({
      serviceId: "TR-309",
      pickupDate: "2027-01-20",
      passengerCount: 2,
    }).success,
    true,
  );
  assert.equal(
    createBookingRequestSchema.safeParse({
      serviceId: "TR-309",
      pickupDate: "2027-01-20",
      passengerCount: 2,
    }).success,
    false,
  );
});

test("status lookup requires an original identifier", () => {
  assert.equal(getOperationStatusRequestSchema.safeParse({}).success, false);
  assert.equal(
    getOperationStatusRequestSchema.safeParse({ idempotencyKey: "as_op_demo_v1" }).success,
    true,
  );
});

test("flight, hotel and cancellation contracts accept the demo requests", () => {
  assert.deepEqual([...EXTENDED_PROVIDER_ACTIONS], ["get_cancellation_quote", "cancel_booking"]);
  assert.equal(
    flightQuoteRequestSchema.safeParse({
      serviceId: "FL-102",
      travelDate: "2027-01-20",
      passengerCount: 2,
    }).success,
    true,
  );
  assert.equal(
    flightBookingRequestSchema.safeParse({
      serviceId: "FL-102",
      travelDate: "2027-01-20",
      passengerCount: 2,
    }).success,
    false,
  );
  assert.equal(
    hotelQuoteRequestSchema.safeParse({
      serviceId: "HT-205",
      checkInDate: "2027-01-20",
      nights: 3,
      guestCount: 2,
    }).success,
    true,
  );
  assert.equal(
    hotelBookingRequestSchema.safeParse({
      serviceId: "HT-205",
      checkInDate: "2027-01-20",
      nights: 3,
      guestCount: 2,
      idempotencyKey: "as_op_hotel_v1",
    }).success,
    true,
  );
  assert.equal(cancelBookingRequestSchema.safeParse({ providerOperationId: "SR-102" }).success, false);
  assert.equal(
    cancelBookingRequestSchema.safeParse({
      providerOperationId: "SR-102",
      idempotencyKey: "as_op_cancel_v1",
    }).success,
    true,
  );
});
