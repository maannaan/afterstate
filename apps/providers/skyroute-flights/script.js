import { FlightStore } from "./flight-store.js";

/**
 * SkyRoute Flights page. Buttons and the assistant call the same methods.
 */
export class App {
  static page = new App();

  getState() {
    return FlightStore.providerState();
  }

  quote(request) {
    return FlightStore.quote(request);
  }

  checkBooking(request) {
    return FlightStore.quote(request);
  }

  createBooking(request, travellerName) {
    return FlightStore.createBooking(request, travellerName);
  }

  status(query) {
    return FlightStore.status(query);
  }

  cancellationQuote(query) {
    return FlightStore.cancellationQuote(query);
  }

  checkCancellation(query) {
    return FlightStore.cancellationQuote(query);
  }

  cancelBooking(request) {
    return FlightStore.cancelBooking(request);
  }

  render() {
    const catalog = document.querySelector("#service-list");
    const status = document.querySelector("#booking-status");
    if (!catalog || !status) {
      return;
    }
    catalog.replaceChildren();
    for (const service of FlightStore.catalog()) {
      const item = document.createElement("li");
      item.textContent = `${service.id} · ${service.name} · ₹${(service.amountMinor / 100).toFixed(0)} · ${service.originCity} to ${service.destinationCity}`;
      catalog.append(item);
    }
    const bookings = FlightStore.load().bookings;
    status.textContent = bookings.length
      ? `${bookings.length} simulated booking(s) on this origin.`
      : "No simulated bookings yet.";
  }
}

if (typeof document !== "undefined" && document.querySelector("#service-list")) {
  App.page.render();
  document.querySelector("#quote-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const result = App.page.quote({
      serviceId: form.serviceId.value,
      travelDate: form.travelDate.value,
      passengerCount: Number(form.passengerCount.value),
    });
    document.querySelector("#quote-result").textContent = result.ok
      ? `Quote: ₹${(result.amountMinor / 100).toFixed(0)} for ${result.serviceName}.`
      : result.reason;
  });
  document.querySelector("#booking-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const result = App.page.createBooking(
      {
        serviceId: form.serviceId.value,
        travelDate: form.travelDate.value,
        passengerCount: Number(form.passengerCount.value),
        idempotencyKey: form.idempotencyKey.value,
      },
      form.travellerName.value,
    );
    document.querySelector("#booking-result").textContent = result.ok
      ? `Simulated booking ${result.providerOperationId} is ${result.status}.`
      : result.reason;
    App.page.render();
  });
  document.querySelector("#cancel-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const result = App.page.cancelBooking({
      providerOperationId: form.providerOperationId.value,
      idempotencyKey: form.idempotencyKey.value,
    });
    document.querySelector("#cancel-result").textContent = result.ok
      ? `Simulated booking ${result.providerOperationId} is ${result.status}.`
      : result.reason;
    App.page.render();
  });
}
