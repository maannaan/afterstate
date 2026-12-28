import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { FlightStore } from "../flight-store.js";

const demoRequest = {
  serviceId: "FL-102",
  travelDate: "2027-01-20",
  passengerCount: 2,
  idempotencyKey: "as_op_test_v1",
};

test("quote refuses an unknown service and accepts FL-102", () => {
  assert.equal(FlightStore.quote({ serviceId: "NOPE", travelDate: "2027-01-20", passengerCount: 2 }).ok, false);
  const quote = FlightStore.quote({ serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 });
  assert.equal(quote.ok, true);
  assert.equal(quote.amountMinor, 950000);
  assert.equal(quote.currency, "INR");
  assert.equal(quote.originCity, "Udaipur");
  assert.equal(quote.destinationCity, "Goa");
});

test("booking creates a confirmed simulated flight", () => {
  FlightStore.memoryState = { bookings: [], byKey: {} };
  const booked = FlightStore.createBooking(demoRequest, "Demo Traveller");
  assert.equal(booked.ok, true);
  assert.equal(booked.status, "CONFIRMED");
  assert.equal(booked.amountMinor, 950000);
  assert.equal(FlightStore.load().bookings.length, 1);
});

test("the same idempotency key returns one booking", () => {
  FlightStore.memoryState = { bookings: [], byKey: {} };
  const first = FlightStore.createBooking(demoRequest, "Demo Traveller");
  const second = FlightStore.createBooking(demoRequest, "Demo Traveller");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(first.providerOperationId, second.providerOperationId);
  assert.equal(FlightStore.load().bookings.length, 1);
});

test("reusing an idempotency key with a different request is rejected", () => {
  FlightStore.memoryState = { bookings: [], byKey: {} };
  const first = FlightStore.createBooking(demoRequest, "Demo Traveller");
  const conflict = FlightStore.createBooking(
    {
      serviceId: "FL-218",
      travelDate: "2027-01-21",
      passengerCount: 3,
      idempotencyKey: demoRequest.idempotencyKey,
    },
    "Demo Traveller",
  );
  const stored = FlightStore.load();
  assert.equal(first.ok, true);
  assert.equal(conflict.ok, false);
  assert.match(conflict.reason, /already used with a different request/);
  assert.equal(stored.bookings.length, 1);
  assert.equal(stored.bookings[0].serviceId, "FL-102");
});

test("status lookup uses the original idempotency key", () => {
  FlightStore.memoryState = { bookings: [], byKey: {} };
  FlightStore.createBooking({ ...demoRequest, idempotencyKey: "as_op_status_v1" }, "Demo Traveller");
  const status = FlightStore.status({ idempotencyKey: "as_op_status_v1" });
  assert.equal(status.status, "CONFIRMED");
  assert.equal(FlightStore.status({ idempotencyKey: "missing_key" }).status, "NOT_FOUND");
});

test("cancellation quote and cancel stay on this provider", () => {
  FlightStore.memoryState = { bookings: [], byKey: {} };
  const booked = FlightStore.createBooking({ ...demoRequest, idempotencyKey: "as_op_cancel_v1" }, "Demo Traveller");
  const quote = FlightStore.cancellationQuote({ providerOperationId: booked.providerOperationId });
  assert.equal(quote.ok, true);
  assert.equal(quote.feeMinor, 50000);
  assert.equal(quote.refundMinor, 900000);
  const cancelled = FlightStore.cancelBooking({
    providerOperationId: booked.providerOperationId,
    idempotencyKey: "as_op_cancel_key_v1",
  });
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(FlightStore.status({ providerOperationId: booked.providerOperationId }).status, "CANCELLED");
});

test("booking without a traveller name is refused", () => {
  FlightStore.memoryState = { bookings: [], byKey: {} };
  const refused = FlightStore.createBooking(demoRequest, "  ");
  assert.equal(refused.ok, false);
  assert.equal(FlightStore.load().bookings.length, 0);
});

test("storage key is independent of other providers", () => {
  assert.equal(FlightStore.STORAGE_KEY, "skyroute.simulated.bookings.v1");
  assert.notEqual(FlightStore.STORAGE_KEY, "movego.simulated.bookings.v1");
  assert.notEqual(FlightStore.STORAGE_KEY, "coaststay.simulated.bookings.v1");
});

test("published network and manifest exist after build", async () => {
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.networks[0].name, "skyroute_flights");
  assert.deepEqual(manifest.allowed_peers, []);
  assert.equal(manifest.actions.agentTools.includes("book_flight"), true);
  assert.equal(manifest.actions.agentTools.includes("cancel_booking"), true);
  const network = JSON.parse(await readFile(new URL("../skyroute_flights.network.json", import.meta.url), "utf8"));
  assert.equal(network.tools[0].name, "skyroute_assistant");
  const actions = await readFile(new URL("../site-actions.js", import.meta.url), "utf8");
  assert.match(actions, /get_cancellation_quote/);
  assert.match(actions, /cancel_booking/);
});
