import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { TransferStore } from "../transfer-store.js";

test("quote refuses an unknown service and accepts TR-309", () => {
  assert.equal(TransferStore.quote({ serviceId: "NOPE", pickupDate: "2027-01-20", passengerCount: 2 }).ok, false);
  const quote = TransferStore.quote({ serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 });
  assert.equal(quote.ok, true);
  assert.equal(quote.amountMinor, 120000);
});

test("the same idempotency key returns one booking", () => {
  TransferStore.memoryState = { bookings: [], byKey: {} };
  const request = {
    serviceId: "TR-309",
    pickupDate: "2027-01-20",
    passengerCount: 2,
    idempotencyKey: "as_op_test_v1",
  };
  const first = TransferStore.createBooking(request, "Demo Traveller");
  const second = TransferStore.createBooking(request, "Demo Traveller");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(first.providerOperationId, second.providerOperationId);
  assert.equal(TransferStore.load().bookings.length, 1);
});

test("reusing an idempotency key with a different request is rejected", () => {
  TransferStore.memoryState = { bookings: [], byKey: {} };
  const first = TransferStore.createBooking(
    {
      serviceId: "TR-309",
      pickupDate: "2027-01-20",
      passengerCount: 2,
      idempotencyKey: "as_op_conflict_v1",
    },
    "Demo Traveller",
  );
  const conflict = TransferStore.createBooking(
    {
      serviceId: "TR-410",
      pickupDate: "2027-01-21",
      passengerCount: 3,
      idempotencyKey: "as_op_conflict_v1",
    },
    "Demo Traveller",
  );
  const stored = TransferStore.load();
  assert.equal(first.ok, true);
  assert.equal(conflict.ok, false);
  assert.match(conflict.reason, /already used with a different request/);
  assert.equal(stored.bookings.length, 1);
  assert.equal(stored.bookings[0].providerOperationId, first.providerOperationId);
  assert.equal(stored.bookings[0].serviceId, "TR-309");
  assert.equal(stored.bookings[0].pickupDate, "2027-01-20");
  assert.equal(stored.bookings[0].passengerCount, 2);
});

test("status lookup uses the original idempotency key", () => {
  TransferStore.memoryState = { bookings: [], byKey: {} };
  TransferStore.createBooking(
    {
      serviceId: "TR-309",
      pickupDate: "2027-01-20",
      passengerCount: 2,
      idempotencyKey: "as_op_status_v1",
    },
    "Demo Traveller",
  );
  const status = TransferStore.status({ idempotencyKey: "as_op_status_v1" });
  assert.equal(status.status, "CONFIRMED");
  assert.equal(TransferStore.status({ idempotencyKey: "missing_key" }).status, "NOT_FOUND");
});

test("published network and manifest exist after build", async () => {
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.networks[0].name, "movego_transport");
  const network = JSON.parse(await readFile(new URL("../movego_transport.network.json", import.meta.url), "utf8"));
  assert.equal(network.tools[0].name, "movego_assistant");
});
