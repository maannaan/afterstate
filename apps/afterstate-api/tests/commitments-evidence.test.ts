import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bookingTerms,
  keyIdFor,
  publicKeyToJwk,
  requestHash,
  signReceipt,
  termsHash,
  type ReceiptEnvelope,
  type ReceiptPayload,
} from "@afterstate/evidence";
import { startSigner } from "../../provider-signers/src/server.mjs";
import { openDatabase } from "../src/db/client.js";
import { adminHeaders, sampleWorkflow, startTestApi, type TestApi } from "./helpers.js";

function makeKey(providerId: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyJwk = publicKeyToJwk(publicKey);
  return { providerId, privateKey, publicKeyJwk, keyId: keyIdFor(providerId, publicKeyJwk) };
}

const skyRequest = { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 };
const skyTerms = bookingTerms({
  providerId: "skyroute",
  operationType: "create_booking",
  request: skyRequest,
  amountMinor: 950000,
  currency: "INR",
});

describe("commitments, provider keys and cryptographic evidence", () => {
  let api: TestApi | undefined;

  afterEach(async () => {
    await api?.close();
    api = undefined;
  });

  async function registerKey(current: TestApi, key: ReturnType<typeof makeKey>, status: "ACTIVE" | "RETIRED" = "ACTIVE") {
    const res = await current.app.inject({
      method: "POST",
      url: `/api/v1/providers/${key.providerId}/keys`, headers: adminHeaders,
      payload: { keyId: key.keyId, algorithm: "Ed25519", publicKeyJwk: key.publicKeyJwk, status },
    });
    expect([200, 201]).toContain(res.statusCode);
    return res.json();
  }

  async function setupOperation(current: TestApi, providerId = "skyroute", request: Record<string, string | number> = skyRequest, amountMinor = 950000) {
    const workflow = (
      await current.app.inject({ method: "POST", url: "/api/v1/workflows", payload: { ...sampleWorkflow, budgetMinor: 3500000 } })
    ).json();
    const terms = bookingTerms({ providerId, operationType: "create_booking", request, amountMinor, currency: "INR" });
    const commitment = (
      await current.app.inject({
        method: "POST",
        url: `/api/v1/workflows/${workflow.id}/commitments`,
        payload: { providerId, operationType: "create_booking", terms, currency: "INR", amountMinor },
      })
    ).json();
    const accepted = (
      await current.app.inject({
        method: "POST",
        url: `/api/v1/commitments/${commitment.id}/accept`,
        payload: { expectedVersion: 1, termsHash: commitment.termsHash },
      })
    ).json();
    const operation = (
      await current.app.inject({
        method: "POST",
        url: `/api/v1/workflows/${workflow.id}/operations`,
        payload: {
          providerId,
          operationType: "create_booking",
          idempotencyKey: `as_op_${providerId}_${Math.random().toString(36).slice(2, 10)}`,
          commitmentId: commitment.id,
          request,
        },
      })
    ).json();
    await current.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "AUTHORIZED", expectedVersion: 1 },
    });
    await current.app.inject({
      method: "POST",
      url: `/api/v1/operations/${operation.id}/transitions`,
      payload: { to: "EXECUTING", expectedVersion: 2 },
    });
    return { workflow, commitment: accepted, operation, terms, request };
  }

  function makeReceipt(
    key: ReturnType<typeof makeKey>,
    ctx: { workflow: { id: string }; commitment: { id: string; termsHash: string; amountMinor: number }; operation: { id: string; idempotencyKey: string }; request: Record<string, unknown> },
    overrides: Partial<ReceiptPayload> = {},
  ): ReceiptEnvelope {
    const payload: ReceiptPayload = {
      receipt_id: `rcpt_${key.providerId}_${Math.random().toString(36).slice(2, 10)}`,
      provider_id: key.providerId,
      key_id: key.keyId,
      workflow_id: ctx.workflow.id,
      commitment_id: ctx.commitment.id,
      operation_id: ctx.operation.id,
      provider_operation_id: "SR-102",
      idempotency_key: ctx.operation.idempotencyKey,
      request_hash: requestHash(ctx.request),
      terms_hash: ctx.commitment.termsHash,
      booking_reference: "SR-102",
      amount_minor: ctx.commitment.amountMinor,
      currency: "INR",
      operation_status: "CONFIRMED",
      issued_at: new Date().toISOString(),
      ...overrides,
    };
    return signReceipt(payload, key.privateKey);
  }

  it("manages commitment lifecycle, immutability, compatibility checks and events", async () => {
    api = await startTestApi();
    const workflow = (
      await api.app.inject({ method: "POST", url: "/api/v1/workflows", payload: { ...sampleWorkflow, budgetMinor: 3500000 } })
    ).json();

    const created = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/commitments`,
      payload: { providerId: "skyroute", operationType: "create_booking", terms: skyTerms, currency: "INR", amountMinor: 950000 },
    });
    expect(created.statusCode).toBe(201);
    const commitment = created.json();
    expect(commitment.status).toBe("PROPOSED");
    expect(commitment.termsHash).toBe(termsHash(skyTerms));
    expect(commitment.version).toBe(1);

    const fetched = await api.app.inject({ method: "GET", url: `/api/v1/commitments/${commitment.id}` });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().id).toBe(commitment.id);

    // Unaccepted commitment is rejected for an operation.
    const unaccepted = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: { providerId: "skyroute", operationType: "create_booking", idempotencyKey: "as_op_unaccepted_v1", commitmentId: commitment.id, request: skyRequest },
    });
    expect(unaccepted.statusCode).toBe(409);
    expect(unaccepted.json().error).toBe("COMMITMENT_NOT_ACCEPTED");

    // Wrong terms hash on accept is rejected.
    const wrongHash = await api.app.inject({
      method: "POST",
      url: `/api/v1/commitments/${commitment.id}/accept`,
      payload: { expectedVersion: 1, termsHash: "0".repeat(64) },
    });
    expect(wrongHash.statusCode).toBe(409);

    const accepted = await api.app.inject({
      method: "POST",
      url: `/api/v1/commitments/${commitment.id}/accept`,
      payload: { expectedVersion: 1, termsHash: commitment.termsHash },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().status).toBe("ACCEPTED");
    expect(accepted.json().version).toBe(2);

    // SQLite triggers enforce immutability even against direct SQL.
    const raw = openDatabase(api.dbPath);
    expect(() =>
      raw.sqlite.prepare("UPDATE commitments SET amount_minor = 1 WHERE id = ?").run(commitment.id),
    ).toThrow(/immutable/);
    expect(() =>
      raw.sqlite.prepare("UPDATE commitments SET status = 'PROPOSED' WHERE id = ?").run(commitment.id),
    ).toThrow(/final/);
    expect(() => raw.sqlite.prepare("DELETE FROM commitments WHERE id = ?").run(commitment.id)).toThrow(/cannot be deleted/);
    raw.sqlite.close();

    // Incompatible provider or request is rejected.
    const wrongProvider = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: { providerId: "coaststay", operationType: "create_booking", idempotencyKey: "as_op_wrong_prv_v1", commitmentId: commitment.id, request: skyRequest },
    });
    expect(wrongProvider.statusCode).toBe(409);
    expect(wrongProvider.json().error).toBe("COMMITMENT_INCOMPATIBLE");

    const wrongRequest = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: { providerId: "skyroute", operationType: "create_booking", idempotencyKey: "as_op_wrong_req_v1", commitmentId: commitment.id, request: { ...skyRequest, passengerCount: 4 } },
    });
    expect(wrongRequest.statusCode).toBe(409);
    expect(wrongRequest.json().error).toBe("COMMITMENT_INCOMPATIBLE");

    const events = (await api.app.inject({ method: "GET", url: `/api/v1/workflows/${workflow.id}/events` })).json();
    expect(events.map((event: { eventType: string }) => event.eventType)).toEqual([
      "WORKFLOW_CREATED",
      "COMMITMENT_CREATED",
      "COMMITMENT_ACCEPTED",
    ]);
  });

  it("verifies a valid receipt, persists evidence and only then allows SUCCEEDED", async () => {
    api = await startTestApi();
    const key = makeKey("skyroute");
    await registerKey(api, key);
    const ctx = await setupOperation(api);

    // Without verified evidence, SUCCEEDED is blocked.
    const premature = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${ctx.operation.id}/transitions`,
      payload: { to: "SUCCEEDED", expectedVersion: 3, providerOperationId: "SR-102", amountMinor: 950000 },
    });
    expect(premature.statusCode).toBe(409);
    expect(premature.json().error).toBe("VERIFIED_EVIDENCE_REQUIRED");

    const receipt = makeReceipt(key, ctx);
    const submitted = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${ctx.operation.id}/evidence`,
      payload: { evidenceType: "PROVIDER_RECEIPT", receipt, submittedBy: "console" },
    });
    expect(submitted.statusCode).toBe(201);
    expect(submitted.json().evidence.verificationStatus).toBe("VERIFIED");

    // Duplicate receipt returns the existing evidence record without overwriting.
    const duplicate = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${ctx.operation.id}/evidence`,
      payload: { evidenceType: "PROVIDER_RECEIPT", receipt, submittedBy: "console" },
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().duplicate).toBe(true);
    expect(duplicate.json().evidence.id).toBe(submitted.json().evidence.id);

    // Now SUCCEEDED works and updates workflow total.
    const succeeded = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${ctx.operation.id}/transitions`,
      payload: { to: "SUCCEEDED", expectedVersion: 3, providerOperationId: "SR-102", amountMinor: 950000 },
    });
    expect(succeeded.statusCode).toBe(200);
    expect(succeeded.json().status).toBe("SUCCEEDED");

    // A conflicting second receipt for the same operation is recorded as INVALID.
    const conflicting = makeReceipt(key, ctx, { provider_operation_id: "SR-999", booking_reference: "SR-999" });
    const conflictRes = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${ctx.operation.id}/evidence`,
      payload: { evidenceType: "PROVIDER_RECEIPT", receipt: conflicting },
    });
    expect(conflictRes.statusCode).toBe(422);
    expect(conflictRes.json().evidence.verificationStatus).toBe("INVALID");
    expect(conflictRes.json().evidence.rejectionReason).toContain("PROVIDER_OPERATION_MISMATCH");
    expect(api.store.evidence.hasConflict(ctx.operation)).toBe(true);

    const byOp = (await api.app.inject({ method: "GET", url: `/api/v1/operations/${ctx.operation.id}/evidence` })).json();
    const byWf = (await api.app.inject({ method: "GET", url: `/api/v1/workflows/${ctx.workflow.id}/evidence` })).json();
    expect(byOp).toHaveLength(2);
    expect(byWf).toHaveLength(2);
    expect(byOp.map((item: { verificationStatus: string }) => item.verificationStatus)).toEqual(["VERIFIED", "INVALID"]);

    const events = (await api.app.inject({ method: "GET", url: `/api/v1/workflows/${ctx.workflow.id}/events` })).json();
    const types = events.map((event: { eventType: string }) => event.eventType);
    expect(types).toContain("PROVIDER_RECEIPT_RECEIVED");
    expect(types).toContain("RECEIPT_VERIFIED");
    expect(types).toContain("RECEIPT_REJECTED");
  });

  it("persists every invalid receipt with its rejection reason and never confirms the operation", async () => {
    api = await startTestApi();
    const skyKey = makeKey("skyroute");
    const coastKey = makeKey("coaststay");
    const unknownKey = makeKey("skyroute");
    await registerKey(api, skyKey);
    await registerKey(api, coastKey);
    const ctx = await setupOperation(api);

    const valid = makeReceipt(skyKey, ctx);
    const badSigBytes = Buffer.from(valid.signature, "base64url");
    badSigBytes[0] = (badSigBytes[0] ?? 0) ^ 0xff;

    const badCases: Array<[string, ReceiptEnvelope, string]> = [
      ["invalid signature", { ...valid, signature: badSigBytes.toString("base64url") }, "INVALID_SIGNATURE"],
      ["modified payload", { ...valid, payload: { ...valid.payload, booking_reference: "SR-777" } }, "INVALID_SIGNATURE"],
      ["wrong provider", makeReceipt(coastKey, ctx), "PROVIDER_MISMATCH"],
      ["unknown key", makeReceipt(unknownKey, ctx), "UNKNOWN_KEY"],
      ["wrong operation", makeReceipt(skyKey, ctx, { operation_id: "op_other" }), "OPERATION_MISMATCH"],
      ["wrong commitment", makeReceipt(skyKey, ctx, { commitment_id: "cmt_other" }), "COMMITMENT_MISMATCH"],
      ["wrong amount", makeReceipt(skyKey, ctx, { amount_minor: 1 }), "AMOUNT_MISMATCH"],
      ["wrong currency", makeReceipt(skyKey, ctx, { currency: "USD" }), "CURRENCY_MISMATCH"],
      ["request hash mismatch", makeReceipt(skyKey, ctx, { request_hash: "a".repeat(64) }), "REQUEST_HASH_MISMATCH"],
      ["terms hash mismatch", makeReceipt(skyKey, ctx, { terms_hash: "b".repeat(64) }), "TERMS_HASH_MISMATCH"],
      ["future timestamp", makeReceipt(skyKey, ctx, { issued_at: "2099-01-01T00:00:00.000Z" }), "TIMESTAMP_IN_FUTURE"],
    ];

    for (const [label, receipt, expectedCode] of badCases) {
      const res = await api.app.inject({
        method: "POST",
        url: `/api/v1/operations/${ctx.operation.id}/evidence`,
        payload: { evidenceType: "PROVIDER_RECEIPT", receipt },
      });
      expect(res.statusCode, label).toBe(422);
      expect(res.json().evidence.verificationStatus, label).toBe("INVALID");
      expect(res.json().evidence.rejectionReason, label).toContain(expectedCode);
    }

    const stored = (await api.app.inject({ method: "GET", url: `/api/v1/operations/${ctx.operation.id}/evidence` })).json();
    expect(stored).toHaveLength(badCases.length);
    const stillBlocked = await api.app.inject({
      method: "POST",
      url: `/api/v1/operations/${ctx.operation.id}/transitions`,
      payload: { to: "SUCCEEDED", expectedVersion: 3 },
    });
    expect(stillBlocked.statusCode).toBe(409);
    expect(stillBlocked.json().error).toBe("VERIFIED_EVIDENCE_REQUIRED");
  });

  it("supports key rotation via GET /api/v1/providers/:id/keys and rejects private key registration", async () => {
    api = await startTestApi();
    const first = makeKey("skyroute");
    const second = makeKey("skyroute");
    await registerKey(api, first);

    // Private key material is refused.
    const privateJwk = first.privateKey.export({ format: "jwk" });
    const rejected = await api.app.inject({
      method: "POST",
      url: "/api/v1/providers/skyroute/keys", headers: adminHeaders,
      payload: { keyId: first.keyId, algorithm: "Ed25519", publicKeyJwk: privateJwk },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error).toBe("PRIVATE_KEY_REJECTED");

    const ctx1 = await setupOperation(api);
    const r1 = makeReceipt(first, ctx1);

    // Rotate: retire first, register second.
    await api.app.inject({
      method: "POST",
      url: `/api/v1/providers/skyroute/keys/${first.keyId}/status`, headers: adminHeaders,
      payload: { status: "RETIRED" },
    });
    await registerKey(api, second);

    const listed = (await api.app.inject({ method: "GET", url: "/api/v1/providers/skyroute/keys" })).json();
    expect(listed.keys).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain('"d"');

    // Old receipt still verifies against the retired key; new receipt verifies against the new key.
    expect(
      (await api.app.inject({ method: "POST", url: `/api/v1/operations/${ctx1.operation.id}/evidence`, payload: { evidenceType: "PROVIDER_RECEIPT", receipt: r1 } })).statusCode,
    ).toBe(201);
    const ctx2 = await setupOperation(api);
    const r2 = makeReceipt(second, ctx2);
    expect(
      (await api.app.inject({ method: "POST", url: `/api/v1/operations/${ctx2.operation.id}/evidence`, payload: { evidenceType: "PROVIDER_RECEIPT", receipt: r2 } })).statusCode,
    ).toBe(201);
  });

  it("integrates end-to-end with all three provider signers", async () => {
    api = await startTestApi();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "afterstate-e2e-signers-"));
    const providers = [
      { id: "skyroute", request: { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 }, amountMinor: 950000, ref: "SR-102" },
      { id: "coaststay", request: { serviceId: "HT-205", checkInDate: "2027-01-20", nights: 3, guestCount: 2 }, amountMinor: 1500000, ref: "CS-205" },
      { id: "movego", request: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 }, amountMinor: 120000, ref: "MG-309" },
    ];
    for (const item of providers) {
      const signer = await startSigner({ providerId: item.id, dataDir, port: 0 });
      try {
        const { keys } = await (await fetch(`${signer.url}/v1/keys`)).json();
        for (const key of keys) {
          await api.app.inject({
            method: "POST",
            url: `/api/v1/providers/${item.id}/keys`, headers: adminHeaders,
            payload: { keyId: key.keyId, algorithm: key.alg, publicKeyJwk: key.publicKeyJwk, status: key.status, createdAt: key.createdAt },
          });
        }
        const ctx = await setupOperation(api, item.id, item.request, item.amountMinor);
        const signed = await (
          await fetch(`${signer.url}/v1/bookings`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: signer.origin },
            body: JSON.stringify({
              workflowId: ctx.workflow.id,
              commitmentId: ctx.commitment.id,
              operationId: ctx.operation.id,
              termsHash: ctx.commitment.termsHash,
              idempotencyKey: ctx.operation.idempotencyKey,
              request: item.request,
            }),
          })
        ).json();
        expect(signed.ok).toBe(true);
        const verified = await api.app.inject({
          method: "POST",
          url: `/api/v1/operations/${ctx.operation.id}/evidence`,
          payload: { evidenceType: "PROVIDER_RECEIPT", receipt: signed.receipt, submittedBy: item.id },
        });
        expect(verified.statusCode).toBe(201);
        expect(verified.json().evidence.verificationStatus).toBe("VERIFIED");
      } finally {
        await signer.close();
      }
    }
  });
});
