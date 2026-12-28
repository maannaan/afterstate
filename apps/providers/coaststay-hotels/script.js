import { HotelStore } from "./hotel-store.js";

/**
 * CoastStay Hotels page. Buttons and the assistant call the same methods.
 */
export class App {
  static page = new App();

  getState() {
    return HotelStore.providerState();
  }

  quote(request) {
    return HotelStore.quote(request);
  }

  checkBooking(request) {
    return HotelStore.quote(request);
  }

  createBooking(request, travellerName) {
    return HotelStore.createBooking(request, travellerName);
  }

  status(query) {
    return HotelStore.status(query);
  }

  cancellationQuote(query) {
    return HotelStore.cancellationQuote(query);
  }

  checkCancellation(query) {
    return HotelStore.cancellationQuote(query);
  }

  cancelBooking(request) {
    return HotelStore.cancelBooking(request);
  }

  render() {
    const catalog = document.querySelector("#service-list");
    const status = document.querySelector("#booking-status");
    if (!catalog || !status) {
      return;
    }
    catalog.replaceChildren();
    for (const service of HotelStore.catalog()) {
      const item = document.createElement("li");
      item.textContent = `${service.id} · ${service.name} · ₹${(service.amountMinor / 100).toFixed(0)} · ${service.nights} nights in ${service.destination}`;
      catalog.append(item);
    }
    const bookings = HotelStore.load().bookings;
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
      checkInDate: form.checkInDate.value,
      nights: Number(form.nights.value),
      guestCount: Number(form.guestCount.value),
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
        checkInDate: form.checkInDate.value,
        nights: Number(form.nights.value),
        guestCount: Number(form.guestCount.value),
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
