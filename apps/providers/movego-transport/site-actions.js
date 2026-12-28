import { App } from "./script.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.quoteAction());
    actions.register(SiteActions.statusAction());
    actions.register(SiteActions.createBookingAction());
  }

  static readStateAction() {
    return {
      name: "get_provider_state",
      description: "Read MoveGo's simulated transfer catalog, prices, availability and booking count. Call it before answering about services or prices. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static quoteAction() {
    return {
      name: "quote_service",
      description: "Quote one simulated transfer. Use a service id from website_get_provider_state. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "pickupDate", "passengerCount"],
        properties: {
          serviceId: { type: "string", enum: ["TR-309", "TR-410"], description: "Service id from website_get_provider_state." },
          pickupDate: { type: "string", format: "date", description: "Pickup date as YYYY-MM-DD." },
          passengerCount: { type: "integer", minimum: 1, maximum: 8, description: "Number of passengers." },
        },
      },
      execute: (args) => App.page.quote(args),
    };
  }

  static statusAction() {
    return {
      name: "get_operation_status",
      description: "Look up a simulated booking by provider operation id or idempotency key. Read-only. Call it when a booking outcome is uncertain.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          providerOperationId: { type: "string", description: "MoveGo booking reference, such as MG-309." },
          idempotencyKey: { type: "string", description: "Original idempotency key." },
        },
      },
      execute: (args) => App.page.status(args),
    };
  }

  static createBookingAction() {
    return {
      name: "create_booking",
      description: "Create one simulated MoveGo booking. Call website_quote_service first. The browser asks the visitor to confirm. The same idempotency key returns the original booking. No payment is taken.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "pickupDate", "passengerCount", "idempotencyKey", "travellerName"],
        properties: {
          serviceId: { type: "string", enum: ["TR-309", "TR-410"] },
          pickupDate: { type: "string", format: "date" },
          passengerCount: { type: "integer", minimum: 1, maximum: 8 },
          idempotencyKey: { type: "string", minLength: 8, maxLength: 80 },
          travellerName: { type: "string", minLength: 1, maxLength: 80 },
        },
      },
      execute: (args) => App.page.createBooking(args, args.travellerName),
    };
  }
}

export const registerActions = SiteActions.registerActions;
