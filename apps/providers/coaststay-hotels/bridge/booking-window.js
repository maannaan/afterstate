import { HotelStore } from "../hotel-store.js";
import { SignerClient } from "./signer-client.js";

/**
 * Shared write: a partner visitor confirms a simulated booking on CoastStay's origin.
 */
export class BookingWindow {
  static CALLERS = [
    "http://localhost:8080",
  ];
  static SIGNER_URL = "http://127.0.0.1:9083";

  static definition() {
    return {
      name: "book_stay",
      description: "Create one simulated CoastStay booking. Call quote_service first. A window opens on this site, where the visitor checks the stay and types their own name, so never ask for it. Returns the booking reference and what was booked, or ok false with the site's reason.",
      effect: "irreversible",
      availability: "bridge",
      callerOrigins: BookingWindow.CALLERS,
      confirmsInWindow: true,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["serviceId", "checkInDate", "nights", "guestCount", "idempotencyKey"],
        properties: {
          serviceId: { type: "string", enum: HotelStore.serviceIds() },
          checkInDate: { type: "string", format: "date" },
          nights: { type: "integer", minimum: 1, maximum: 14 },
          guestCount: { type: "integer", minimum: 1, maximum: 8 },
          idempotencyKey: { type: "string", minLength: 8, maxLength: 80 },
          ...SignerClient.COMMITMENT_SCHEMA,
        },
      },
      execute: BookingWindow.start,
    };
  }

  static async start(args, context) {
    const quote = HotelStore.quote(args);
    if (!quote.ok) {
      return quote;
    }
    const commitment = SignerClient.commitmentFrom(args);
    if (commitment?.error) {
      return { ok: false, reason: commitment.error };
    }
    const bookingRequest = {
      serviceId: args.serviceId,
      checkInDate: args.checkInDate,
      nights: args.nights,
      guestCount: args.guestCount,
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
    document.title = "CoastStay Hotels";
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = new URL("../styles.css", import.meta.url).href;
    document.head.append(sheet);
    const main = document.createElement("main");
    const heading = document.createElement("h1");
    heading.textContent = "Confirm simulated stay";
    const note = document.createElement("p");
    note.textContent = `The assistant on ${state.caller} asked CoastStay to book this simulated stay. Type your name here, not in the chat. No payment is taken.`;
    const summary = document.createElement("p");
    summary.textContent = `${state.quote.serviceName} checking in ${state.quote.checkInDate} for ${state.quote.nights} night(s) and ${state.quote.guestCount} guest(s): ₹${(state.quote.amountMinor / 100).toFixed(0)}.`;
    const form = document.createElement("form");
    const label = document.createElement("label");
    label.textContent = "Guest name";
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
          SignerClient.mirror(HotelStore, state.bookingRequest, state.request.idempotencyKey, name, outcome);
        }
        main.replaceChildren(heading, document.createTextNode(outcome.ok ? `Booked ${outcome.providerOperationId}. This window can close.` : outcome.reason));
        state.resolve(outcome);
        return;
      }
      const result = HotelStore.createBooking(state.request, input.value);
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
        note: "Done. The visitor confirmed on CoastStay. The chat gets the reference, not the guest name.",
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
      state.resolve({ ok: false, reason: "The visitor cancelled in CoastStay's window. Nothing was booked." });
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
