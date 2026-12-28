import { TransferStore } from "../transfer-store.js";
import { SignerClient } from "./signer-client.js";

/**
 * Shared write: a partner visitor confirms a simulated booking on MoveGo's origin.
 */
export class BookingWindow {
  static CALLERS = [
    "http://localhost:8080",
  ];
  static SIGNER_URL = "http://127.0.0.1:9081";

  static definition() {
    return {
      name: "book_transfer",
      description: "Create one simulated MoveGo booking. Call quote_service first. A window opens on this site, where the visitor checks the trip and types their own name, so never ask for it. Returns the booking reference and what was booked, or ok false with the site's reason.",
      effect: "irreversible",
      availability: "bridge",
      callerOrigins: BookingWindow.CALLERS,
      confirmsInWindow: true,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "pickupDate", "passengerCount", "idempotencyKey"],
        properties: {
          serviceId: { type: "string", enum: TransferStore.serviceIds() },
          pickupDate: { type: "string", format: "date" },
          passengerCount: { type: "integer", minimum: 1, maximum: 8 },
          idempotencyKey: { type: "string", minLength: 8, maxLength: 80 },
          ...SignerClient.COMMITMENT_SCHEMA,
        },
      },
      execute: BookingWindow.start,
    };
  }

  static async start(args, context) {
    const quote = TransferStore.quote(args);
    if (!quote.ok) {
      return quote;
    }
    const commitment = SignerClient.commitmentFrom(args);
    if (commitment?.error) {
      return { ok: false, reason: commitment.error };
    }
    const bookingRequest = {
      serviceId: args.serviceId,
      pickupDate: args.pickupDate,
      passengerCount: args.passengerCount,
    };
    if (commitment) {
      const check = await SignerClient.checkCommitment(BookingWindow.SIGNER_URL, commitment.termsHash, bookingRequest);
      if (!check.ok) {
        return { ok: false, reason: check.reason };
      }
    }
    const state = {
      request: args,
      bookingRequest,
      commitment,
      quote: quote,
      caller: BookingWindow.hostOf(context?.callerOrigin),
      done: false,
    };
    return new Promise(BookingWindow.showForm.bind(null, state));
  }

  static showForm(state, resolve) {
    state.resolve = resolve;
    document.title = "MoveGo Transport";
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = new URL("../styles.css", import.meta.url).href;
    document.head.append(sheet);
    const main = document.createElement("main");
    const heading = document.createElement("h1");
    heading.textContent = "Confirm simulated transfer";
    const note = document.createElement("p");
    note.textContent = `The assistant on ${state.caller} asked MoveGo to book this simulated transfer. Type your name here, not in the chat. No payment is taken.`;
    const summary = document.createElement("p");
    summary.textContent = `${state.quote.serviceName} on ${state.quote.pickupDate} for ${state.quote.passengerCount} passenger(s): ₹${(state.quote.amountMinor / 100).toFixed(0)}.`;
    const form = document.createElement("form");
    const label = document.createElement("label");
    label.textContent = "Traveller name";
    const input = document.createElement("input");
    input.name = "travellerName";
    input.required = true;
    input.maxLength = 80;
    label.append(input);
    const confirm = document.createElement("button");
    confirm.type = "submit";
    confirm.textContent = "Create simulated booking";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Don't book";
    form.append(label, confirm, cancel);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.done) {
        return;
      }
      if (state.commitment) {
        const name = input.value.trim();
        if (!name) {
          note.textContent = "Enter a name on this site.";
          return;
        }
        state.done = true;
        const outcome = await SignerClient.commit(BookingWindow.SIGNER_URL, "/v1/bookings", {
          commitment: state.commitment,
          idempotencyKey: state.request.idempotencyKey,
          request: state.bookingRequest,
        });
        if (outcome.ok) {
          SignerClient.mirror(TransferStore, state.bookingRequest, state.request.idempotencyKey, name, outcome);
        }
        main.replaceChildren(heading, document.createTextNode(outcome.ok ? `Booked ${outcome.providerOperationId}. This window can close.` : outcome.reason));
        state.resolve(outcome);
        return;
      }
      const result = TransferStore.createBooking(state.request, input.value);
      if (!result.ok) {
        note.textContent = result.reason;
        return;
      }
      state.done = true;
      main.replaceChildren(heading, document.createTextNode(`Booked ${result.providerOperationId}. This window can close.`));
      state.resolve({
        ok: true,
        providerOperationId: result.providerOperationId,
        status: result.status,
        amountMinor: result.amountMinor,
        currency: result.currency,
        note: "Done. The visitor confirmed on MoveGo. The chat gets the reference, not the traveller name.",
      });
    });
    cancel.addEventListener("click", async () => {
      if (state.done) {
        return;
      }
      state.done = true;
      if (state.commitment) {
        state.resolve(await SignerClient.commit(BookingWindow.SIGNER_URL, "/v1/declines", {
          commitment: state.commitment,
          idempotencyKey: state.request.idempotencyKey,
          request: state.bookingRequest,
        }));
        return;
      }
      state.resolve({ ok: false, reason: "The visitor cancelled in MoveGo's window. Nothing was booked." });
    });
    main.append(heading, note, summary, form);
    document.body.append(main);
    input.focus();
  }

  static hostOf(origin) {
    try {
      return new URL(origin).host;
    } catch {
      return "another site";
    }
  }
}
