import { HotelStore } from "../../providers/coaststay-hotels/hotel-store.js";
import { TransferStore } from "../../providers/movego-transport/transfer-store.js";
import { FlightStore } from "../../providers/skyroute-flights/flight-store.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Each signer is bound to exactly one provider. The catalog comes from that
 * provider's own store module, so the signer prices terms the same way the
 * provider site does.
 */
export const SIGNER_PROVIDERS = Object.freeze({
  movego: {
    providerId: "movego",
    providerName: "MoveGo Transport",
    providerOrigin: "http://127.0.0.1:8081",
    port: 9081,
    operationType: "create_booking",
    fields: {
      serviceId: "string",
      pickupDate: "date",
      passengerCount: "integer",
    },
    quote: (request) => TransferStore.quote(request),
    catalog: () => TransferStore.catalog(),
    prefix: "MG",
    cancellationFeeMinor: null,
  },
  skyroute: {
    providerId: "skyroute",
    providerName: "SkyRoute Flights",
    providerOrigin: "http://127.0.0.1:8082",
    port: 9082,
    operationType: "create_booking",
    fields: {
      serviceId: "string",
      travelDate: "date",
      passengerCount: "integer",
    },
    quote: (request) => FlightStore.quote(request),
    catalog: () => FlightStore.catalog(),
    prefix: "SR",
    cancellationFeeMinor: 50000,
  },
  coaststay: {
    providerId: "coaststay",
    providerName: "CoastStay Hotels",
    providerOrigin: "http://127.0.0.1:8083",
    port: 9083,
    operationType: "create_booking",
    fields: {
      serviceId: "string",
      checkInDate: "date",
      nights: "integer",
      guestCount: "integer",
    },
    quote: (request) => HotelStore.quote(request),
    catalog: () => HotelStore.catalog(),
    prefix: "CS",
    cancellationFeeMinor: 100000,
  },
});

export function providerConfig(providerId) {
  const config = SIGNER_PROVIDERS[providerId];
  if (!config) {
    throw new Error(`Unknown signer provider ${providerId}.`);
  }
  return config;
}

/**
 * Returns the booking request restricted to the provider's declared fields,
 * or a reason. Extra fields are refused so the hash cannot be padded.
 */
export function pickRequest(config, raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "request must be an object." };
  }
  const expected = Object.keys(config.fields);
  const extra = Object.keys(raw).filter((key) => !expected.includes(key));
  if (extra.length > 0) {
    return { ok: false, reason: `Unexpected request fields: ${extra.join(", ")}.` };
  }
  const request = {};
  for (const [field, type] of Object.entries(config.fields)) {
    const value = raw[field];
    if (type === "integer" && (!Number.isSafeInteger(value) || value < 1 || value > 14)) {
      return { ok: false, reason: `${field} must be an integer between 1 and 14.` };
    }
    if (type === "string" && (typeof value !== "string" || value.length === 0 || value.length > 80)) {
      return { ok: false, reason: `${field} must be a short string.` };
    }
    if (type === "date" && (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) {
      return { ok: false, reason: `${field} must be a YYYY-MM-DD date.` };
    }
    request[field] = value;
  }
  return { ok: true, request };
}
