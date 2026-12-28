import { FlightStore } from "../flight-store.js";
import { BookingWindow } from "./booking-window.js";
import { CancelWindow } from "./cancel-window.js";

class BridgeActions {
  static CALLERS = [
    "http://localhost:8080",
  ];

  static registerActions(actions) {
    actions.register(BridgeActions.readStateAction());
    actions.register(BridgeActions.quoteAction());
    actions.register(BridgeActions.statusAction());
    actions.register(BridgeActions.cancellationQuoteAction());
    actions.register(BookingWindow.definition());
    actions.register(CancelWindow.definition());
  }

  static readStateAction() {
    return {
      name: "get_provider_state",
      description: "Read SkyRoute's simulated flight catalog, prices and availability. Changes nothing. Call it before answering about services or prices.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => FlightStore.providerState(),
    };
  }

  static quoteAction() {
    return {
      name: "quote_service",
      description: "Quote one simulated flight. Use a service id from get_provider_state. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "travelDate", "passengerCount"],
        properties: {
          serviceId: { type: "string", enum: FlightStore.serviceIds() },
          travelDate: { type: "string", format: "date" },
          passengerCount: { type: "integer", minimum: 1, maximum: 8 },
        },
      },
      execute: (args) => FlightStore.quote(args),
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
      execute: (args) => FlightStore.status(args),
    };
  }

  static cancellationQuoteAction() {
    return {
      name: "get_cancellation_quote",
      description: "Quote the simulated cancellation fee and refund for one booking. Read-only.",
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
      execute: (args) => FlightStore.cancellationQuote(args),
    };
  }
}

export const registerActions = BridgeActions.registerActions;
