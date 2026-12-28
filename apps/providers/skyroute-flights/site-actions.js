import { App } from "./script.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.quoteAction());
    actions.register(SiteActions.statusAction());
    actions.register(SiteActions.cancellationQuoteAction());
    actions.register(SiteActions.createBookingAction());
    actions.register(SiteActions.cancelBookingAction());
  }

  static readStateAction() {
    return {
      name: "get_provider_state",
      description: "Read SkyRoute's simulated flight catalog, prices, availability and booking count. Call it before answering about services or prices. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static quoteAction() {
    return {
      name: "quote_service",
      description: "Quote one simulated flight. Use a service id from website_get_provider_state. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "travelDate", "passengerCount"],
        properties: {
          serviceId: { type: "string", enum: ["FL-102", "FL-218"], description: "Service id from website_get_provider_state." },
          travelDate: { type: "string", format: "date", description: "Travel date as YYYY-MM-DD." },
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
          providerOperationId: { type: "string", description: "SkyRoute booking reference, such as SR-102." },
          idempotencyKey: { type: "string", description: "Original idempotency key." },
        },
      },
      execute: (args) => App.page.status(args),
    };
  }

  static cancellationQuoteAction() {
    return {
      name: "get_cancellation_quote",
      description: "Quote the simulated cancellation fee and refund for one booking. Read-only. Call it before cancelling.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          providerOperationId: { type: "string" },
          idempotencyKey: { type: "string" },
        },
      },
      execute: (args) => App.page.cancellationQuote(args),
    };
  }

  static createBookingAction() {
    return {
      name: "create_booking",
      description: "Create one simulated SkyRoute booking. Call website_quote_service first. The browser asks the visitor to confirm. The same idempotency key returns the original booking. No payment is taken.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "travelDate", "passengerCount", "idempotencyKey", "travellerName"],
        properties: {
          serviceId: { type: "string", enum: ["FL-102", "FL-218"] },
          travelDate: { type: "string", format: "date" },
          passengerCount: { type: "integer", minimum: 1, maximum: 8 },
          idempotencyKey: { type: "string", minLength: 8, maxLength: 80 },
          travellerName: { type: "string", minLength: 1, maxLength: 80 },
        },
      },
      execute: (args) => App.page.createBooking(args, args.travellerName),
    };
  }

  static cancelBookingAction() {
    return {
      name: "cancel_booking",
      description: "Cancel one simulated SkyRoute booking. Call website_get_cancellation_quote first. The browser asks the visitor to confirm. No payment is taken.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["idempotencyKey"],
        properties: {
          providerOperationId: { type: "string" },
          idempotencyKey: { type: "string", minLength: 8, maxLength: 80 },
        },
      },
      execute: (args) => App.page.cancelBooking(args),
    };
  }
}

export const registerActions = SiteActions.registerActions;
