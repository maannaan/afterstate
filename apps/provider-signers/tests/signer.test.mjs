import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bookingTerms, requestHash, termsHash, verifyReceipt } from "@afterstate/evidence";
import { SIGNER_PROVIDERS } from "../src/providers.mjs";
import { startSigner } from "../src/server.mjs";

const CASES = {
  skyroute: { request: { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 }, amountMinor: 950000, reference: "SR-102" },
  coaststay: { request: { serviceId: "HT-205", checkInDate: "2027-01-20", nights: 3, guestCount: 2 }, amountMinor: 1500000, reference: "CS-205" },
  movego: { request: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 }, amountMinor: 120000, reference: "MG-309" },
};

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-signer-"));
}

async function post(signer, pathname, body, origin = signer.origin) {
  const response = await fetch(`${signer.url}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json(), cors: response.headers.get("access-control-allow-origin") };
}

function termsFor(providerId) {
  const item = CASES[providerId];
  return bookingTerms({ providerId, operationType: "create_booking", request: item.request, amountMinor: item.amountMinor, currency: "INR" });
}

function receiptRequest(providerId, overrides = {}) {
  const item = CASES[providerId];
  return {
    workflowId: "wf_test",
    commitmentId: "cmt_test",
    operationId: "op_test",
    termsHash: termsHash(termsFor(providerId)),
    idempotencyKey: `as_op_${providerId}_signer_v1`,
    request: item.request,
    ...overrides,
  };
}

for (const providerId of Object.keys(CASES)) {
  test(`${providerId}: signs a receipt that verifies against its published key`, async () => {
    const signer = await startSigner({ providerId, dataDir: tempDir(), port: 0 });
    try {
      const check = await post(signer, "/v1/commitments/check", { termsHash: termsHash(termsFor(providerId)), request: CASES[providerId].request });
      assert.equal(check.status, 200);
      assert.equal(check.body.amountMinor, CASES[providerId].amountMinor);
      assert.equal(check.cors, SIGNER_PROVIDERS[providerId].providerOrigin);

      const issued = await post(signer, "/v1/bookings", receiptRequest(providerId));
      assert.equal(issued.status, 201, JSON.stringify(issued.body));
      const receipt = issued.body.receipt;
      assert.equal(receipt.payload.provider_id, providerId);
      assert.equal(receipt.payload.request_hash, requestHash(CASES[providerId].request));

      const keys = await (await fetch(`${signer.url}/v1/keys`)).json();
      assert.equal(keys.keys.length, 1);
      assert.equal(JSON.stringify(keys).includes('"d"'), false);
      const result = verifyReceipt(receipt, {
        resolveKey: (_providerId, keyId) => {
          const key = keys.keys.find((item) => item.keyId === keyId);
          return key ? { providerId: key.providerId, publicKeyJwk: key.publicKeyJwk, status: key.status, retiredAt: key.retiredAt } : null;
        },
        expected: {
          providerId,
          workflowId: "wf_test",
          commitmentId: "cmt_test",
          operationId: "op_test",
          idempotencyKey: `as_op_${providerId}_signer_v1`,
          requestHash: requestHash(CASES[providerId].request),
          termsHash: termsHash(termsFor(providerId)),
          amountMinor: CASES[providerId].amountMinor,
          currency: "INR",
          allowedStatuses: ["CONFIRMED"],
        },
      });
      assert.equal(result.status, "VERIFIED", JSON.stringify(result.reasons));
    } finally {
      await signer.close();
    }
  });
}

test("repeated request returns the identical receipt; a conflicting one is refused", async () => {
  const signer = await startSigner({ providerId: "skyroute", dataDir: tempDir(), port: 0 });
  try {
    const first = await post(signer, "/v1/bookings", receiptRequest("skyroute"));
    const second = await post(signer, "/v1/bookings", receiptRequest("skyroute"));
    assert.equal(second.status, 200);
    assert.equal(second.body.duplicate, true);
    assert.deepEqual(second.body.receipt, first.body.receipt);
    const conflict = await post(signer, "/v1/bookings", receiptRequest("skyroute", { commitmentId: "cmt_other" }));
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, "RECEIPT_CONFLICT");
    const otherOperation = await post(signer, "/v1/bookings", receiptRequest("skyroute", { operationId: "op_other" }));
    assert.equal(otherOperation.status, 409);
  } finally {
    await signer.close();
  }
});

test("signer refuses terms it would not book", async () => {
  const signer = await startSigner({ providerId: "skyroute", dataDir: tempDir(), port: 0 });
  try {
    const cheap = bookingTerms({ providerId: "skyroute", operationType: "create_booking", request: CASES.skyroute.request, amountMinor: 1, currency: "INR" });
    const check = await post(signer, "/v1/commitments/check", { termsHash: termsHash(cheap), request: CASES.skyroute.request });
    assert.equal(check.status, 409);
    assert.equal(check.body.error, "COMMITMENT_TERMS_MISMATCH");
    const issued = await post(signer, "/v1/bookings", receiptRequest("skyroute", { termsHash: termsHash(cheap) }));
    assert.equal(issued.status, 409);
    const padded = await post(signer, "/v1/bookings", receiptRequest("skyroute", { request: { ...CASES.skyroute.request, note: "x" } }));
    assert.equal(padded.status, 400);
    const coastTerms = await post(signer, "/v1/bookings", receiptRequest("skyroute", { termsHash: termsHash(termsFor("coaststay")) }));
    assert.equal(coastTerms.status, 409);
  } finally {
    await signer.close();
  }
});

test("signer only accepts signing requests from its own provider origin", async () => {
  const signer = await startSigner({ providerId: "skyroute", dataDir: tempDir(), port: 0 });
  try {
    for (const origin of ["http://localhost:8080", "http://127.0.0.1:8083", null]) {
      const response = await post(signer, "/v1/bookings", receiptRequest("skyroute"), origin);
      assert.equal(response.status, 403, String(origin));
      assert.equal(response.cors, null);
    }
    const preflight = await fetch(`${signer.url}/v1/bookings`, { method: "OPTIONS", headers: { Origin: "http://localhost:8080" } });
    assert.equal(preflight.status, 403);
  } finally {
    await signer.close();
  }
});

test("private keys stay on disk with owner-only permissions and never appear in public output", async () => {
  const dataDir = tempDir();
  const signer = await startSigner({ providerId: "coaststay", dataDir, port: 0 });
  try {
    const privateDir = path.join(dataDir, "coaststay", "private");
    const files = fs.readdirSync(privateDir);
    assert.equal(files.length, 1);
    const pem = fs.readFileSync(path.join(privateDir, files[0]), "utf8");
    assert.match(pem, /BEGIN PRIVATE KEY/);
    assert.equal(fs.statSync(path.join(privateDir, files[0])).mode & 0o777, 0o600);
    assert.equal(fs.statSync(privateDir).mode & 0o777, 0o700);
    const keyBody = pem.split("\n").filter((line) => line && !line.startsWith("-----")).join("");
    const outputs = [
      await (await fetch(`${signer.url}/v1/keys`)).text(),
      await (await fetch(`${signer.url}/health`)).text(),
      JSON.stringify((await post(signer, "/v1/bookings", receiptRequest("coaststay"))).body),
      fs.readFileSync(path.join(dataDir, "coaststay", "keyring.json"), "utf8"),
    ];
    for (const output of outputs) {
      assert.equal(output.includes("PRIVATE KEY"), false);
      assert.equal(output.includes(keyBody), false);
      assert.equal(output.includes('"d"'), false);
    }
  } finally {
    await signer.close();
  }
});

test("key rotation keeps the retired public key published and signs new receipts with the new key", async () => {
  const dataDir = tempDir();
  let now = new Date("2027-01-10T10:00:00.000Z");
  const signer = await startSigner({ providerId: "movego", dataDir, port: 0, clock: () => now });
  try {
    const before = await post(signer, "/v1/bookings", receiptRequest("movego"));
    const firstKey = before.body.receipt.payload.key_id;
    now = new Date("2027-01-10T11:00:00.000Z");
    const rotated = signer.keystore.rotate();
    assert.notEqual(rotated.activeKeyId, firstKey);
    const after = await post(signer, "/v1/bookings", receiptRequest("movego", { idempotencyKey: "as_op_movego_signer_v2", operationId: "op_test_2" }));
    assert.equal(after.body.receipt.payload.key_id, rotated.activeKeyId);
    const keys = (await (await fetch(`${signer.url}/v1/keys`)).json()).keys;
    assert.deepEqual(keys.map((key) => key.status), ["RETIRED", "ACTIVE"]);
    assert.equal(keys[0].retiredAt, "2027-01-10T11:00:00.000Z");
    const replay = await post(signer, "/v1/bookings", receiptRequest("movego"));
    assert.equal(replay.body.receipt.payload.key_id, firstKey, "stored receipts are not re-signed after rotation");
  } finally {
    await signer.close();
  }
});

test("bookings and idempotency survive a provider restart", async () => {
  const dataDir = tempDir();
  const first = await startSigner({ providerId: "movego", dataDir, port: 0 });
  const issued = await post(first, "/v1/bookings", receiptRequest("movego"));
  await first.close();
  const second = await startSigner({ providerId: "movego", dataDir, port: 0 });
  try {
    const again = await post(second, "/v1/bookings", receiptRequest("movego"));
    assert.equal(again.body.duplicate, true);
    assert.deepEqual(again.body.receipt, issued.body.receipt);
    assert.equal(second.ledger.entries().length, 1);
  } finally {
    await second.close();
  }
});

test("concurrent duplicate bookings create one reservation", async () => {
  const signer = await startSigner({ providerId: "movego", dataDir: tempDir(), port: 0 });
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => post(signer, "/v1/bookings", receiptRequest("movego"))));
    assert.equal(new Set(results.map((item) => item.body.receipt.payload.receipt_id)).size, 1);
    assert.equal(signer.ledger.entries().length, 1);
  } finally {
    await signer.close();
  }
});

test("demo fault injection is off unless enabled", async () => {
  const signer = await startSigner({ providerId: "movego", dataDir: tempDir(), port: 0 });
  try {
    const response = await post(signer, "/v1/demo/faults", { fault: "DROP_RESPONSE" }, null);
    assert.equal(response.status, 404);
  } finally {
    await signer.close();
  }
});

test("a declined booking is sealed as rejected and cannot be booked later", async () => {
  const signer = await startSigner({ providerId: "movego", dataDir: tempDir(), port: 0 });
  try {
    const declined = await post(signer, "/v1/declines", receiptRequest("movego"));
    assert.equal(declined.status, 409);
    assert.equal(declined.body.statusAttestation.payload.operation_status, "REJECTED");
    const later = await post(signer, "/v1/bookings", receiptRequest("movego"));
    assert.equal(later.body.ok, false);
    assert.equal(later.body.statusAttestation.payload.operation_status, "REJECTED");
    assert.equal(signer.ledger.entries().length, 1);
    const foreign = await post(signer, "/v1/declines", receiptRequest("movego"), "http://localhost:8080");
    assert.equal(foreign.status, 403);
  } finally {
    await signer.close();
  }
});

test("declining a cancellation keeps the booking and seals the cancellation key", async () => {
  const signer = await startSigner({ providerId: "skyroute", dataDir: tempDir(), port: 0 });
  try {
    const booked = await post(signer, "/v1/bookings", receiptRequest("skyroute"));
    const reference = booked.body.receipt.payload.provider_operation_id;
    const quote = await post(signer, "/v1/cancellation-quote", { providerOperationId: reference });
    const body = {
      workflowId: "wf_test",
      commitmentId: "cmt_cancel",
      operationId: "op_cancel",
      termsHash: quote.body.termsHash,
      idempotencyKey: "as_cancel_skyroute_v1",
      request: quote.body.request,
    };
    const declined = await post(signer, "/v1/declines", { ...body, operationType: "cancel_booking" });
    assert.equal(declined.body.statusAttestation.payload.operation_status, "REJECTED");
    const later = await post(signer, "/v1/cancellations", body);
    assert.equal(later.body.ok, false);
    assert.equal(signer.ledger.findByReference(reference).status, "CONFIRMED");
  } finally {
    await signer.close();
  }
});
