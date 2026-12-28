/**
 * Simulated CoastStay booking store.
 *
 * Bookings stay in this origin's localStorage. There is no real hotel inventory
 * and no payment.
 */
export class HotelStore {
  static STORAGE_KEY = "coaststay.simulated.bookings.v1";

  static SERVICES = [
    {
      id: "HT-205",
      name: "Goa beach stay",
      destination: "Goa",
      nights: 3,
      amountMinor: 1500000,
      currency: "INR",
      guests: 4,
      available: true,
    },
    {
      id: "HT-318",
      name: "Goa garden stay",
      destination: "Goa",
      nights: 2,
      amountMinor: 900000,
      currency: "INR",
      guests: 3,
      available: true,
    },
  ];

  static catalog() {
    return HotelStore.SERVICES.map((service) => ({ ...service }));
  }

  static serviceIds() {
    return HotelStore.SERVICES.map((service) => service.id);
  }

  static findService(serviceId) {
    return HotelStore.SERVICES.find((service) => service.id === serviceId);
  }

  static load() {
    if (typeof localStorage === "undefined") {
      return HotelStore.memoryFallback();
    }
    const raw = localStorage.getItem(HotelStore.STORAGE_KEY);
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
      HotelStore.memoryState = state;
      return;
    }
    localStorage.setItem(HotelStore.STORAGE_KEY, JSON.stringify(state));
  }

  static memoryFallback() {
    if (!HotelStore.memoryState) {
      HotelStore.memoryState = { bookings: [], byKey: {} };
    }
    return HotelStore.memoryState;
  }

  static providerState() {
    const stored = HotelStore.load();
    return {
      simulated: true,
      providerId: "coaststay",
      providerName: "CoastStay Hotels",
      notice: "Simulated provider. No real rooms, stays or payments.",
      services: HotelStore.catalog(),
      bookingCount: stored.bookings.length,
    };
  }

  static quote(request) {
    const service = HotelStore.findService(request.serviceId);
    if (!service) {
      return { ok: false, reason: "Unknown hotel id.", field: "serviceId" };
    }
    if (!service.available) {
      return { ok: false, reason: "That stay is unavailable.", field: "serviceId" };
    }
    if (request.nights !== service.nights) {
      return { ok: false, reason: `That stay is sold as ${service.nights} nights.`, field: "nights" };
    }
    if (request.guestCount > service.guests) {
      return { ok: false, reason: "That stay cannot take this guest count.", field: "guestCount" };
    }
    return {
      ok: true,
      simulated: true,
      serviceId: service.id,
      serviceName: service.name,
      destination: service.destination,
      checkInDate: request.checkInDate,
      nights: request.nights,
      guestCount: request.guestCount,
      amountMinor: service.amountMinor,
      currency: service.currency,
    };
  }

  static createBooking(request, travellerName) {
    const quote = HotelStore.quote(request);
    if (!quote.ok) {
      return quote;
    }
    const name = String(travellerName || "").trim();
    if (!name) {
      return { ok: false, reason: "Enter the guest name on this site.", field: "travellerName" };
    }
    const stored = HotelStore.load();
    const existingId = stored.byKey[request.idempotencyKey];
    if (existingId) {
      const existing = stored.bookings.find((booking) => booking.providerOperationId === existingId);
      if (!existing) {
        return { ok: false, reason: "The original booking record is missing." };
      }
      if (existing.requestHash !== HotelStore.requestHash(request)) {
        return { ok: false, reason: "This idempotency key was already used with a different request." };
      }
      return { ok: true, duplicate: true, ...HotelStore.publicReceipt(existing) };
    }
    const booking = {
      providerOperationId: `CS-${String(stored.bookings.length + 205).padStart(3, "0")}`,
      idempotencyKey: request.idempotencyKey,
      requestHash: HotelStore.requestHash(request),
      serviceId: request.serviceId,
      checkInDate: request.checkInDate,
      nights: request.nights,
      guestCount: request.guestCount,
      amountMinor: quote.amountMinor,
      currency: quote.currency,
      status: "CONFIRMED",
      travellerName: name,
      createdAt: new Date().toISOString(),
    };
    stored.bookings.push(booking);
    stored.byKey[request.idempotencyKey] = booking.providerOperationId;
    HotelStore.save(stored);
    return { ok: true, duplicate: false, ...HotelStore.publicReceipt(booking) };
  }

  static status(query) {
    const booking = HotelStore.findBooking(query);
    if (!booking) {
      return { ok: true, status: "NOT_FOUND", simulated: true };
    }
    return { ok: true, simulated: true, ...HotelStore.publicReceipt(booking) };
  }

  static cancellationQuote(query) {
    const booking = HotelStore.findBooking(query);
    if (!booking) {
      return { ok: false, reason: "No simulated booking matches that identifier." };
    }
    if (booking.status === "CANCELLED") {
      return { ok: false, reason: "That booking is already cancelled." };
    }
    const feeMinor = 100000;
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
    const stored = HotelStore.load();
    const booking = HotelStore.findBooking(request, stored);
    if (!booking) {
      return { ok: false, reason: "No simulated booking matches that identifier." };
    }
    if (booking.commitmentBound) {
      return { ok: false, reason: "This booking is bound to a commitment. Cancel it through an approved cancellation." };
    }
    if (request.idempotencyKey && booking.cancelIdempotencyKey === request.idempotencyKey) {
      return { ok: true, duplicate: true, ...HotelStore.publicReceipt(booking) };
    }
    if (booking.status === "CANCELLED") {
      return { ok: false, reason: "That booking is already cancelled." };
    }
    booking.status = "CANCELLED";
    booking.cancelIdempotencyKey = request.idempotencyKey || null;
    HotelStore.save(stored);
    return { ok: true, duplicate: false, ...HotelStore.publicReceipt(booking) };
  }

  static findBooking(query, stored = HotelStore.load()) {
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
      checkInDate: booking.checkInDate,
      nights: booking.nights,
      guestCount: booking.guestCount,
      amountMinor: booking.amountMinor,
      currency: booking.currency,
    };
  }

  static requestHash(request) {
    return [request.serviceId, request.checkInDate, String(request.nights), String(request.guestCount)].join("|");
  }
}
