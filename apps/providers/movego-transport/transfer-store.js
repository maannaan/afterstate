/**
 * Simulated MoveGo booking store.
 *
 * Milestone 1 keeps bookings in this origin's localStorage so the page and the
 * partner write window share one provider-owned record. There is no payment and
 * no real vehicle dispatch.
 */
export class TransferStore {
  static STORAGE_KEY = "movego.simulated.bookings.v1";

  static SERVICES = [
    {
      id: "TR-309",
      name: "Airport sedan transfer",
      vehicleClass: "SEDAN",
      amountMinor: 120000,
      currency: "INR",
      pickupLocation: "Goa Airport",
      dropLocation: "Calangute",
      seats: 3,
      available: true,
    },
    {
      id: "TR-410",
      name: "Airport SUV transfer",
      vehicleClass: "SUV",
      amountMinor: 180000,
      currency: "INR",
      pickupLocation: "Goa Airport",
      dropLocation: "Calangute",
      seats: 6,
      available: true,
    },
  ];

  /**
   * :return: A fresh copy of the simulated catalog.
   */
  static catalog() {
    return TransferStore.SERVICES.map((service) => ({ ...service }));
  }

  /**
   * :return: Service ids.
   */
  static serviceIds() {
    return TransferStore.SERVICES.map((service) => service.id);
  }

  /**
   * :param serviceId: Catalog id.
   * :return: The service, or undefined.
   */
  static findService(serviceId) {
    return TransferStore.SERVICES.find((service) => service.id === serviceId);
  }

  /**
   * :return: Stored bookings, keyed for lookup.
   */
  static load() {
    if (typeof localStorage === "undefined") {
      return TransferStore.memoryFallback();
    }
    const raw = localStorage.getItem(TransferStore.STORAGE_KEY);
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

  /**
   * :param state: Bookings to persist.
   */
  static save(state) {
    if (typeof localStorage === "undefined") {
      TransferStore.memoryState = state;
      return;
    }
    localStorage.setItem(TransferStore.STORAGE_KEY, JSON.stringify(state));
  }

  static memoryFallback() {
    if (!TransferStore.memoryState) {
      TransferStore.memoryState = { bookings: [], byKey: {} };
    }
    return TransferStore.memoryState;
  }

  /**
   * :return: Public provider state with no traveller details.
   */
  static providerState() {
    const stored = TransferStore.load();
    return {
      simulated: true,
      providerId: "movego",
      providerName: "MoveGo Transport",
      notice: "Simulated provider. No real vehicles, payments or airport pickups.",
      services: TransferStore.catalog(),
      bookingCount: stored.bookings.length,
    };
  }

  /**
   * :param request: Quote request.
   * :return: Quote or refusal.
   */
  static quote(request) {
    const service = TransferStore.findService(request.serviceId);
    if (!service) {
      return { ok: false, reason: "Unknown service id.", field: "serviceId" };
    }
    if (!service.available) {
      return { ok: false, reason: "That vehicle is unavailable.", field: "serviceId" };
    }
    if (request.passengerCount > service.seats) {
      return { ok: false, reason: "That vehicle cannot take this passenger count.", field: "passengerCount" };
    }
    return {
      ok: true,
      simulated: true,
      serviceId: service.id,
      serviceName: service.name,
      pickupDate: request.pickupDate,
      passengerCount: request.passengerCount,
      amountMinor: service.amountMinor,
      currency: service.currency,
      pickupLocation: service.pickupLocation,
      dropLocation: service.dropLocation,
    };
  }

  /**
   * Create one simulated booking. The same idempotency key returns the original result.
   *
   * :param request: Booking request.
   * :param travellerName: Name typed on this origin, never sent to a partner chat.
   * :return: Receipt or refusal.
   */
  static createBooking(request, travellerName) {
    const quote = TransferStore.quote(request);
    if (!quote.ok) {
      return quote;
    }
    const name = String(travellerName || "").trim();
    if (!name) {
      return { ok: false, reason: "Enter the traveller name on this site.", field: "travellerName" };
    }
    const stored = TransferStore.load();
    const existingId = stored.byKey[request.idempotencyKey];
    if (existingId) {
      const existing = stored.bookings.find((booking) => booking.providerOperationId === existingId);
      if (!existing) {
        return { ok: false, reason: "The original booking record is missing." };
      }
      if (existing.requestHash !== TransferStore.requestHash(request)) {
        return { ok: false, reason: "This idempotency key was already used with a different request." };
      }
      return { ok: true, duplicate: true, ...TransferStore.publicReceipt(existing) };
    }
    const booking = {
      providerOperationId: `MG-${String(stored.bookings.length + 309).padStart(3, "0")}`,
      idempotencyKey: request.idempotencyKey,
      requestHash: TransferStore.requestHash(request),
      serviceId: request.serviceId,
      pickupDate: request.pickupDate,
      passengerCount: request.passengerCount,
      amountMinor: quote.amountMinor,
      currency: quote.currency,
      status: "CONFIRMED",
      travellerName: name,
      createdAt: new Date().toISOString(),
    };
    stored.bookings.push(booking);
    stored.byKey[request.idempotencyKey] = booking.providerOperationId;
    TransferStore.save(stored);
    return { ok: true, duplicate: false, ...TransferStore.publicReceipt(booking) };
  }

  /**
   * :param query: Status lookup.
   * :return: Current booking status or NOT_FOUND.
   */
  static status(query) {
    const stored = TransferStore.load();
    let booking = null;
    if (query.providerOperationId) {
      booking = stored.bookings.find((item) => item.providerOperationId === query.providerOperationId) || null;
    }
    if (!booking && query.idempotencyKey) {
      const id = stored.byKey[query.idempotencyKey];
      booking = stored.bookings.find((item) => item.providerOperationId === id) || null;
    }
    if (!booking) {
      return { ok: true, status: "NOT_FOUND", simulated: true };
    }
    return { ok: true, simulated: true, ...TransferStore.publicReceipt(booking) };
  }

  /**
   * :param booking: Stored booking.
   * :return: Receipt without traveller name.
   */
  static publicReceipt(booking) {
    return {
      providerOperationId: booking.providerOperationId,
      idempotencyKey: booking.idempotencyKey,
      status: booking.status,
      serviceId: booking.serviceId,
      pickupDate: booking.pickupDate,
      passengerCount: booking.passengerCount,
      amountMinor: booking.amountMinor,
      currency: booking.currency,
    };
  }

  /**
   * :param request: Booking fields that define the business request.
   * :return: Stable request fingerprint.
   */
  static requestHash(request) {
    return [request.serviceId, request.pickupDate, String(request.passengerCount)].join("|");
  }
}
