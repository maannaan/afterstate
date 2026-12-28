import { FlightStore } from "../flight-store.js";
import { SignerClient } from "./signer-client.js";

/**
 * Shared write: a partner visitor confirms a simulated cancellation on SkyRoute's origin.
 */
export class CancelWindow {
  static CALLERS = [
    "http://localhost:8080",
  ];

  static SIGNER_URL = "http://127.0.0.1:9082";

  static definition() {
    return {
      name: "cancel_flight",
      description: "Cancel one simulated SkyRoute booking. Call get_cancellation_quote first. A window opens on this site, where the visitor confirms the cancellation. Returns the booking reference, or ok false with the site's reason.",
      effect: "irreversible",
      availability: "bridge",
      callerOrigins: CancelWindow.CALLERS,
      confirmsInWindow: true,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["idempotencyKey"],
        properties: {
          providerOperationId: { type: "string" },
          idempotencyKey: { type: "string", minLength: 8, maxLength: 80 },
          ...SignerClient.COMMITMENT_SCHEMA,
        },
      },
      execute: CancelWindow.start,
    };
  }

  static async start(args, context) {
    const commitment = SignerClient.commitmentFrom(args);
    if (commitment?.error) {
      return { ok: false, reason: commitment.error };
    }
    let quote;
    if (commitment) {
      const server = await SignerClient.cancellationQuote(CancelWindow.SIGNER_URL, args.providerOperationId);
      if (!server.ok) {
        return { ok: false, reason: server.reason };
      }
      if (server.termsHash !== commitment.termsHash) {
        return { ok: false, reason: "The cancellation terms changed. Review a new proposal." };
      }
      quote = { ok: true, ...server.request, request: server.request };
    } else {
      quote = FlightStore.cancellationQuote(args);
    }
    if (!quote.ok) {
      return quote;
    }
    const state = {
      request: args,
      commitment,
      quote: quote,
      caller: CancelWindow.hostOf(context?.callerOrigin),
      done: false,
    };
    return new Promise(CancelWindow.showForm.bind(null, state));
  }

  static showForm(state, resolve) {
    state.resolve = resolve;
    document.title = "SkyRoute Flights";
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = new URL("../styles.css", import.meta.url).href;
    document.head.append(sheet);
    const main = document.createElement("main");
    const heading = document.createElement("h1");
    heading.textContent = "Confirm simulated cancellation";
    const note = document.createElement("p");
    note.textContent = `The assistant on ${state.caller} asked SkyRoute to cancel this simulated booking. No payment is taken.`;
    const summary = document.createElement("p");
    summary.textContent = `Booking ${state.quote.providerOperationId}: fee ₹${(state.quote.feeMinor / 100).toFixed(0)}, refund ₹${(state.quote.refundMinor / 100).toFixed(0)}.`;
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.textContent = "Cancel simulated booking";
    const decline = document.createElement("button");
    decline.type = "button";
    decline.textContent = "Keep booking";
    confirm.addEventListener("click", async () => {
      if (state.done) {
        return;
      }
      if (state.commitment) {
        state.done = true;
        const outcome = await SignerClient.commit(CancelWindow.SIGNER_URL, "/v1/cancellations", {
          commitment: state.commitment,
          idempotencyKey: state.request.idempotencyKey,
          request: state.quote.request,
        });
        if (outcome.ok) {
          SignerClient.mirrorCancellation(FlightStore, outcome.providerOperationId);
        }
        main.replaceChildren(heading, document.createTextNode(outcome.ok ? `Cancelled ${outcome.providerOperationId}. This window can close.` : outcome.reason));
        state.resolve(outcome);
        return;
      }
      const result = FlightStore.cancelBooking(state.request);
      if (!result.ok) {
        note.textContent = result.reason;
        return;
      }
      state.done = true;
      main.replaceChildren(heading, document.createTextNode(`Cancelled ${result.providerOperationId}. This window can close.`));
      state.resolve({
        ok: true,
        providerOperationId: result.providerOperationId,
        status: result.status,
        note: "Done. The visitor confirmed the cancellation on SkyRoute.",
      });
    });
    decline.addEventListener("click", async () => {
      if (state.done) {
        return;
      }
      state.done = true;
      if (state.commitment) {
        state.resolve(await SignerClient.commit(CancelWindow.SIGNER_URL, "/v1/declines", {
          commitment: state.commitment,
          idempotencyKey: state.request.idempotencyKey,
          request: state.quote.request,
          operationType: "cancel_booking",
        }));
        return;
      }
      state.resolve({ ok: false, reason: "The visitor kept the booking in SkyRoute's window. Nothing was cancelled." });
    });
    main.append(heading, note, summary, confirm, decline);
    document.body.append(main);
  }

  static hostOf(origin) {
    try {
      return new URL(origin).host;
    } catch {
      return "another site";
    }
  }
}
