import { randomUUID } from "node:crypto";
import { AfterstateClient, AfterstateProvider, providerWriteFor, sendProviderWrite, type Commitment, type Operation } from "@afterstate/sdk";
import { createPrintShop } from "./provider.js";

export type ExampleOptions = { apiUrl: string; adminToken: string; providerPort: number; log?: (line: string) => void };

/** Runs one order whose response is lost, then a rejected order that is replaced with approval. */
export async function runExample({ apiUrl, adminToken, providerPort, log = () => {} }: ExampleOptions) {
  const writeToken = randomUUID();
  const shop = createPrintShop(writeToken);
  const listener = await shop.server.listen(providerPort);
  try {
    const client = new AfterstateClient({ baseUrl: apiUrl, adminToken });
    const provider = new AfterstateProvider({ providerId: "printshop", baseUrl: listener.url });
    const metadata = await provider.discover();
    await client.providers.register({
      id: metadata.providerId,
      name: metadata.name,
      origin: listener.url,
      manifestUrl: provider.metadataUrl,
      networkUrl: listener.url,
      capabilities: metadata.capabilities,
    });
    for (const key of metadata.keys) await client.providers.registerKey(key);
    log(`Registered ${metadata.name} at ${listener.url}`);

    const send = (operation: Operation, commitment: Commitment) =>
      sendProviderWrite(listener.url, providerWriteFor(operation, commitment), {
        operationType: operation.operationType,
        headers: { authorization: `Bearer ${writeToken}` },
      });

    const order = async (quantity: number) => {
      const workflow = await client.workflows.create({
        userId: "customer-1",
        workflowType: "PRINT_ORDER",
        subject: "Posters for the office",
        currency: "INR",
        budgetMinor: 500000,
      });
      const proposed = await client.commitments.create({
        providerId: "printshop",
        request: { serviceId: "poster", quantity },
        amountMinor: 40000 * quantity,
        currency: "INR",
      });
      const commitment = await client.commitments.accept(proposed);
      const operation = await client.operations.authorize(await client.operations.create(commitment));
      return { workflow, commitment, operation };
    };

    // 1. The shop commits the order, but the response never arrives.
    const first = await order(2);
    const lost = await client.operations.execute(first.operation, async (operation) => {
      await send(operation, first.commitment);
      return { outcome: "TIMEOUT", reason: "The response was lost." };
    });
    log(`Order 1 after a lost response: ${lost.operation.status}`);
    const checked = await client.reconciliation.run(lost.operation);
    log(`Order 1 after reconciliation: ${checked.operation.status} (${checked.decision.reasons.join(", ")})`);
    const replay = await client.events.replay();
    log(`Event log intact: ${replay.chain.valid}`);

    // 2. The shop rejects an order, and the customer approves a replacement.
    const second = await order(1);
    shop.state.soldOut = true;
    const failed = await client.operations.execute(second.operation, (operation) => send(operation, second.commitment));
    shop.state.soldOut = false;
    log(`Order 2: ${failed.operation.status}`);
    const replacement = (await client.approvals.propose(failed.operation.id)).find((item) => item.type === "REPLACE");
    if (!replacement) throw new Error("No replacement was proposed.");
    const approved = await client.approvals.approve(replacement, second.workflow.userId);
    const next = await client.approvals.execute(approved);
    const replaced = await client.operations.execute(next.operation, (operation) => send(operation, next.commitment));
    log(`Approved replacement: ${replaced.operation.status}`);

    return {
      lost: lost.operation.status,
      reconciled: checked.operation.status,
      chainValid: replay.chain.valid,
      failed: failed.operation.status,
      replaced: replaced.operation.status,
      orders: [...shop.orders],
    };
  } finally {
    await listener.close();
  }
}
