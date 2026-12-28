/**
 * Simulated SkyRoute booking store.
 *
 * Bookings stay in this origin's localStorage. There is no real airline inventory
 * and no payment.
 */
export class FlightStore {
  static STORAGE_KEY = "skyroute.simulated.bookings.v1";

  static SERVICES = [
    {
      id: "FL-102",
      name: "Udaipur to Goa",
      originCity: "Udaipur",
      destinationCity: "Goa",
      amountMinor: 950000,
      currency: "INR",
      seats: 8,
      available: true,
    },
    {
      id: "FL-218",
      name: "Goa to Udaipur",
      originCity: "Goa",
      destinationCity: "Udaipur",
      amountMinor: 980000,
      currency: "INR",
      seats: 8,
      available: true,
    },
  ];

  static catalog() {
    return FlightStore.SERVICES.map((service) => ({ ...service }));
  }

  static serviceIds() {
    return FlightStore.SERVICES.map((service) => service.id);
  }

  static findService(serviceId) {
    return FlightStore.SERVICES.find((service) => service.id === serviceId);
  }

  static load() {
    if (typeof localStorage === "undefined") {
      return FlightStore.memoryFallback();
    }
    const raw = localStorage.getItem(FlightStore.STORAGE_KEY);
    if (!raw) {
      return { bookings: [], byKey: {} };
    }
    try {
      const parsed = JSON.parse(raw);
      return {
        bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
        byKey: parsed.byKey && typeof parsed.byKey === "object" ? parsed.byKey : {},
      };
    } catch {
      return { bookings: [], byKey: {} };
    }
  }

  static save(state) {
    if (typeof localStorage === "undefined") {
      FlightStore.memoryState = state;
      return;
    }
    localStorage.setItem(FlightStore.STORAGE_KEY, JSON.stringify(state));
  }

  static memoryFallback() {
    if (!FlightStore.memoryState) {
      FlightStore.memoryState = { bookings: [], byKey: {} };
    }
    return FlightStore.memoryState;
  }

  static providerState() {
    const stored = FlightStore.load();
    return {
      simulated: true,
      providerId: "skyroute",
      providerName: "SkyRoute Flights",
      notice: "Simulated provider. No real flights, tickets or payments.",
      services: FlightStore.catalog(),
      bookingCount: stored.bookings.length,
    };
  }

  static quote(request) {
    const service = FlightStore.findService(request.serviceId);
    if (!service) {
      return { ok: false, reason: "Unknown flight id.", field: "serviceId" };
    }
    if (!service.available) {
      return { ok: false, reason: "That flight is unavailable.", field: "serviceId" };
    }
    if (request.passengerCount > service.seats) {
      return { ok: false, reason: "That flight cannot take this passenger count.", field: "passengerCount" };
    }
    return {
      ok: true,
      simulated: true,
      serviceId: service.id,
      serviceName: service.name,
      travelDate: request.travelDate,
      passengerCount: request.passengerCount,
      amountMinor: service.amountMinor,
      currency: service.currency,
      originCity: service.originCity,
      destinationCity: service.destinationCity,
    };
  }

  static createBooking(request, travellerName) {
    const quote = FlightStore.quote(request);
    if (!quote.ok) {
      return quote;
    }
    const name = String(travellerName || "").trim();
    if (!name) {
      return { ok: false, reason: "Enter the traveller name on this site.", field: "travellerName" };
    }
    const stored = FlightStore.load();
    const existingId = stored.byKey[request.idempotencyKey];
    if (existingId) {
      const existing = stored.bookings.find((booking) => booking.providerOperationId === existingId);
      if (!existing) {
        return { ok: false, reason: "The original booking record is missing." };
      }
      if (existing.requestHash !== FlightStore.requestHash(request)) {
        return { ok: false, reason: "This idempotency key was already used with a different request." };
      }
      return { ok: true, duplicate: true, ...FlightStore.publicReceipt(existing) };
    }
    const booking = {
      providerOperationId: `SR-${String(stored.bookings.length + 102).padStart(3, "0")}`,
      idempotencyKey: request.idempotencyKey,
      requestHash: FlightStore.requestHash(request),
      serviceId: request.serviceId,
      travelDate: request.travelDate,
      passengerCount: request.passengerCount,
      amountMinor: quote.amountMinor,
      currency: quote.currency,
      status: "CONFIRMED",
      travellerName: name,
      createdAt: new Date().toISOString(),
    };
    stored.bookings.push(booking);
    stored.byKey[request.idempotencyKey] = booking.providerOperationId;
    FlightStore.save(stored);
    return { ok: true, duplicate: false, ...FlightStore.publicReceipt(booking) };
  }

  static status(query) {
    const booking = FlightStore.findBooking(query);
    if (!booking) {
      return { ok: true, status: "NOT_FOUND", simulated: true };
    }
    return { ok: true, simulated: true, ...FlightStore.publicReceipt(booking) };
  }

  static cancellationQuote(query) {
    const booking = FlightStore.findBooking(query);
    if (!booking) {
      return { ok: false, reason: "No simulated booking matches that identifier." };
    }
    if (booking.status === "CANCELLED") {
      return { ok: false, reason: "That booking is already cancelled." };
    }
    const feeMinor = 50000;
    return {
      ok: true,
      simulated: true,
      providerOperationId: booking.providerOperationId,
      status: booking.status,
      amountMinor: booking.amountMinor,
      feeMinor,
      refundMinor: booking.amountMinor - feeMinor,
      currency: booking.currency,
    };
  }

  static cancelBooking(request) {
    const stored = FlightStore.load();
    const booking = FlightStore.findBooking(request, stored);
    if (!booking) {
      return { ok: false, reason: "No simulated booking matches that identifier." };
    }
    if (booking.commitmentBound) {
      return { ok: false, reason: "This booking is bound to a commitment. Cancel it through an approved cancellation." };
    }
    if (request.idempotencyKey && booking.cancelIdempotencyKey === request.idempotencyKey) {
      return { ok: true, duplicate: true, ...FlightStore.publicReceipt(booking) };
    }
    if (booking.status === "CANCELLED") {
      return { ok: false, reason: "That booking is already cancelled." };
    }
    booking.status = "CANCELLED";
    booking.cancelIdempotencyKey = request.idempotencyKey || null;
    FlightStore.save(stored);
    return { ok: true, duplicate: false, ...FlightStore.publicReceipt(booking) };
  }

  static findBooking(query, stored = FlightStore.load()) {
    if (query.providerOperationId) {
      return stored.bookings.find((item) => item.providerOperationId === query.providerOperationId) || null;
    }
    if (query.idempotencyKey) {
      const id = stored.byKey[query.idempotencyKey];
      return stored.bookings.find((item) => item.providerOperationId === id) || null;
    }
    return null;
  }

  static publicReceipt(booking) {
    return {
      providerOperationId: booking.providerOperationId,
      idempotencyKey: booking.idempotencyKey,
      status: booking.status,
      serviceId: booking.serviceId,
      travelDate: booking.travelDate,
      passengerCount: booking.passengerCount,
      amountMinor: booking.amountMinor,
      currency: booking.currency,
    };
  }

  static requestHash(request) {
    return [request.serviceId, request.travelDate, String(request.passengerCount)].join("|");
  }
}
