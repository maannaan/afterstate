import { timingSafeEqual } from "node:crypto";
import { MemoryLedger, ProviderServer, generateSigningKey, type OperationRequest, type ProviderLedger } from "@afterstate/sdk";

const CATALOG: Record<string, { name: string; unitMinor: number }> = {
  poster: { name: "A2 poster", unitMinor: 40000 },
  canvas: { name: "Canvas print", unitMinor: 90000 },
};

function price(request: OperationRequest): number | null {
  const item = Object.hasOwn(CATALOG, String(request.serviceId)) ? CATALOG[String(request.serviceId)] : undefined;
  const quantity = request.quantity;
  if (!item || typeof quantity !== "number" || quantity < 1 || quantity > 20) return null;
  return item.unitMinor * quantity;
}

/** A simulated print shop. Replace the adapter with your own business logic. */
export function createPrintShop(writeToken: string, ledger: ProviderLedger = new MemoryLedger()) {
  const orders: string[] = [];
  const state = { soldOut: false };
  const expected = Buffer.from(`Bearer ${writeToken}`);

  const server = new ProviderServer({
    providerId: "printshop",
    name: "Example Print Shop",
    signingKey: generateSigningKey("printshop"),
    ledger,
    authorizeWrite: (request) => {
      const given = Buffer.from(request.headers.authorization ?? "");
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
    adapter: {
      quote(request) {
        const amountMinor = price(request);
        return amountMinor === null ? { rejected: "Unknown product or quantity." } : { amountMinor, currency: "INR" };
      },
      commit() {
        if (state.soldOut) return { rejected: "The print shop is out of stock." };
        const reference = `PS-${orders.length + 1}`;
        orders.push(reference);
        return { reference };
      },
      alternatives(request) {
        return Object.entries(CATALOG)
          .filter(([serviceId]) => serviceId !== request.serviceId)
          .flatMap(([serviceId, item]) => {
            const next = { ...request, serviceId };
            const amountMinor = price(next);
            return amountMinor === null ? [] : [{ serviceName: item.name, request: next, amountMinor, currency: "INR" }];
          });
      },
      cancellationFee: () => 5000,
      cancel(entry) {
        orders.splice(orders.indexOf(entry.reference!), 1);
      },
    },
  });
  return { server, orders, state };
}
