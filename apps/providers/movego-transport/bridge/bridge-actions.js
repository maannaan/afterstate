import { TransferStore } from "../transfer-store.js";
import { BookingWindow } from "./booking-window.js";

class BridgeActions {
  static CALLERS = [
    "http://localhost:8080",
  ];

  static registerActions(actions) {
    actions.register(BridgeActions.readStateAction());
    actions.register(BridgeActions.quoteAction());
    actions.register(BridgeActions.statusAction());
    actions.register(BookingWindow.definition());
  }

  static readStateAction() {
    return {
      name: "get_provider_state",
      description: "Read MoveGo's simulated transfer catalog, prices and availability. Changes nothing. Call it before answering about services or prices.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => TransferStore.providerState(),
    };
  }

  static quoteAction() {
    return {
      name: "quote_service",
      description: "Quote one simulated transfer. Use a service id from get_provider_state. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "pickupDate", "passengerCount"],
        properties: {
          serviceId: { type: "string", enum: TransferStore.serviceIds() },
          pickupDate: { type: "string", format: "date" },
          passengerCount: { type: "integer", minimum: 1, maximum: 8 },
        },
      },
      execute: (args) => TransferStore.quote(args),
    };
  }

  static statusAction() {
    return {
      name: "get_operation_status",
      description: "Look up a simulated booking by provider operation id or idempotency key. Read-only.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          providerOperationId: { type: "string" },
          idempotencyKey: { type: "string" },
        },
      },
      execute: (args) => TransferStore.status(args),
    };
  }
}

export const registerActions = BridgeActions.registerActions;
