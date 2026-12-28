import { TransferStore } from "./transfer-store.js";

/**
 * MoveGo Transport page. Buttons and the assistant call the same methods.
 */
export class App {
  static page = new App();

  getState() {
    return TransferStore.providerState();
  }

  quote(request) {
    return TransferStore.quote(request);
  }

  checkBooking(request) {
    return TransferStore.quote(request);
  }

  createBooking(request, travellerName) {
    return TransferStore.createBooking(request, travellerName);
  }

  status(query) {
    return TransferStore.status(query);
  }

  render() {
    const catalog = document.querySelector("#service-list");
    const status = document.querySelector("#booking-status");
    if (!catalog || !status) {
      return;
    }
    catalog.replaceChildren();
    for (const service of TransferStore.catalog()) {
      const item = document.createElement("li");
      item.textContent = `${service.id} · ${service.name} · ₹${(service.amountMinor / 100).toFixed(0)} · ${service.pickupLocation} to ${service.dropLocation}`;
      catalog.append(item);
    }
    const bookings = TransferStore.load().bookings;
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
      pickupDate: form.pickupDate.value,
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
        pickupDate: form.pickupDate.value,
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
}
