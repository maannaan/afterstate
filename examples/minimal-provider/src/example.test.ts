import assert from "node:assert/strict";
import test from "node:test";
import { AfterstateProvider, buildTerms, requestHash, sendProviderWrite, termsHash } from "@afterstate/sdk";
import { createPrintShop } from "./provider.js";

test("the minimal provider commits once and reconciles through the SDK", async () => {
  const shop = createPrintShop("secret");
  const listener = await shop.server.listen();
  try {
    const request = { serviceId: "poster", quantity: 1 };
    const terms = buildTerms({ providerId: "printshop", request, amountMinor: 40000, currency: "INR" });
    const write = {
      workflowId: "wf_example",
      commitmentId: "cmt_example",
      operationId: "op_example",
      idempotencyKey: "example_key_1",
      termsHash: termsHash(terms),
      request,
    };
    const headers = { authorization: "Bearer secret" };
    assert.equal((await sendProviderWrite(listener.url, write, { headers })).outcome, "RESPONSE");
    assert.equal((await sendProviderWrite(listener.url, write, { headers })).outcome, "RESPONSE");
    assert.equal(shop.orders.length, 1);

    const provider = new AfterstateProvider({ providerId: "printshop", baseUrl: listener.url });
    const { request: _request, ...binding } = write;
    const result = await provider.reconcile({
      operationType: "create_booking",
      expected: { ...binding, providerId: "printshop", requestHash: requestHash(request), amountMinor: 40000, currency: "INR", allowedStatuses: ["CONFIRMED"] },
    });
    assert.equal(result.decision.decision, "CONFIRM");
  } finally {
    await listener.close();
  }
});
