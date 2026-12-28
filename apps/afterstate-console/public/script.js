/**
 * Minimal AFTERSTATE console page state for the official runtime.
 */
export class App {
  static page = new App();

  getState() {
    return {
      product: "AFTERSTATE",
      milestone: 9,
      screens: ["Trip", "Providers", "Execution", "Recovery", "Itinerary"],
      currentTrip: globalThis.__afterstateConsole ?? null,
      simulatedProvidersOnly: true,
      demoTrip: {
        destination: "Goa",
        budgetMinor: 3500000,
        currency: "INR",
        items: [
          { providerId: "skyroute", serviceId: "FL-102", amountMinor: 950000 },
          { providerId: "coaststay", serviceId: "HT-205", amountMinor: 1500000 },
          { providerId: "movego", serviceId: "TR-309", amountMinor: 120000 },
        ],
        totalMinor: 2570000,
      },
      providers: [
        {
          id: "skyroute",
          name: "SkyRoute Flights",
          origin: "http://127.0.0.1:8082",
          networkUrl: "http://127.0.0.1:8082/skyroute_flights",
          simulated: true,
        },
        {
          id: "coaststay",
          name: "CoastStay Hotels",
          origin: "http://127.0.0.1:8083",
          networkUrl: "http://127.0.0.1:8083/coaststay_hotels",
          simulated: true,
        },
        {
          id: "movego",
          name: "MoveGo Transport",
          origin: "http://127.0.0.1:8081",
          networkUrl: "http://127.0.0.1:8081/movego_transport",
          simulated: true,
        },
      ],
      notice: "The console books with each provider after consent, verifies signed receipts, reconciles unknown outcomes and asks for approval before any recovery action.",
    };
  }
}
