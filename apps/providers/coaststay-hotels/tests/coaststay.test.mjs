import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { HotelStore } from "../hotel-store.js";

const demoRequest = {
  serviceId: "HT-205",
  checkInDate: "2027-01-20",
  nights: 3,
  guestCount: 2,
  idempotencyKey: "as_op_test_v1",
};

test("quote refuses an unknown service and accepts HT-205", () => {
  assert.equal(HotelStore.quote({ serviceId: "NOPE", checkInDate: "2027-01-20", nights: 3, guestCount: 2 }).ok, false);
  const quote = HotelStore.quote({ serviceId: "HT-205", checkInDate: "2027-01-20", nights: 3, guestCount: 2 });
  assert.equal(quote.ok, true);
  assert.equal(quote.amountMinor, 1500000);
  assert.equal(quote.currency, "INR");
  assert.equal(quote.destination, "Goa");
  assert.equal(quote.nights, 3);
});

test("booking creates a confirmed simulated stay", () => {
  HotelStore.memoryState = { bookings: [], byKey: {} };
  const booked = HotelStore.createBooking(demoRequest, "Demo Guest");
  assert.equal(booked.ok, true);
  assert.equal(booked.status, "CONFIRMED");
  assert.equal(booked.amountMinor, 1500000);
  assert.equal(HotelStore.load().bookings.length, 1);
});

test("the same idempotency key returns one booking", () => {
  HotelStore.memoryState = { bookings: [], byKey: {} };
  const first = HotelStore.createBooking(demoRequest, "Demo Guest");
  const second = HotelStore.createBooking(demoRequest, "Demo Guest");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(first.providerOperationId, second.providerOperationId);
  assert.equal(HotelStore.load().bookings.length, 1);
});

test("reusing an idempotency key with a different request is rejected", () => {
  HotelStore.memoryState = { bookings: [], byKey: {} };
  const first = HotelStore.createBooking(demoRequest, "Demo Guest");
  const conflict = HotelStore.createBooking(
    {
      serviceId: "HT-318",
      checkInDate: "2027-01-21",
      nights: 2,
      guestCount: 3,
      idempotencyKey: demoRequest.idempotencyKey,
    },
    "Demo Guest",
  );
  const stored = HotelStore.load();
  assert.equal(first.ok, true);
  assert.equal(conflict.ok, false);
  assert.match(conflict.reason, /already used with a different request/);
  assert.equal(stored.bookings.length, 1);
  assert.equal(stored.bookings[0].serviceId, "HT-205");
});

test("status lookup uses the original idempotency key", () => {
  HotelStore.memoryState = { bookings: [], byKey: {} };
  HotelStore.createBooking({ ...demoRequest, idempotencyKey: "as_op_status_v1" }, "Demo Guest");
  const status = HotelStore.status({ idempotencyKey: "as_op_status_v1" });
  assert.equal(status.status, "CONFIRMED");
  assert.equal(HotelStore.status({ idempotencyKey: "missing_key" }).status, "NOT_FOUND");
});

test("cancellation quote and cancel stay on this provider", () => {
  HotelStore.memoryState = { bookings: [], byKey: {} };
  const booked = HotelStore.createBooking({ ...demoRequest, idempotencyKey: "as_op_cancel_v1" }, "Demo Guest");
  const quote = HotelStore.cancellationQuote({ providerOperationId: booked.providerOperationId });
  assert.equal(quote.ok, true);
  assert.equal(quote.feeMinor, 100000);
  assert.equal(quote.refundMinor, 1400000);
  const cancelled = HotelStore.cancelBooking({
    providerOperationId: booked.providerOperationId,
    idempotencyKey: "as_op_cancel_key_v1",
  });
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(HotelStore.status({ providerOperationId: booked.providerOperationId }).status, "CANCELLED");
});

test("booking without a guest name is refused", () => {
  HotelStore.memoryState = { bookings: [], byKey: {} };
  const refused = HotelStore.createBooking(demoRequest, "  ");
  assert.equal(refused.ok, false);
  assert.equal(HotelStore.load().bookings.length, 0);
});

test("storage key is independent of other providers", () => {
  assert.equal(HotelStore.STORAGE_KEY, "coaststay.simulated.bookings.v1");
  assert.notEqual(HotelStore.STORAGE_KEY, "movego.simulated.bookings.v1");
  assert.notEqual(HotelStore.STORAGE_KEY, "skyroute.simulated.bookings.v1");
});

test("published network and manifest exist after build", async () => {
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.networks[0].name, "coaststay_hotels");
  assert.deepEqual(manifest.allowed_peers, []);
  assert.equal(manifest.actions.agentTools.includes("book_stay"), true);
  assert.equal(manifest.actions.agentTools.includes("cancel_booking"), true);
  const network = JSON.parse(await readFile(new URL("../coaststay_hotels.network.json", import.meta.url), "utf8"));
  assert.equal(network.tools[0].name, "coaststay_assistant");
  const actions = await readFile(new URL("../site-actions.js", import.meta.url), "utf8");
  assert.match(actions, /get_cancellation_quote/);
  assert.match(actions, /cancel_booking/);
});
