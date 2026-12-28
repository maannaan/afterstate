# Provider integration

AFTERSTATE talks to three independent simulated providers through the official Cognizant Open Agentic Web runtime.

To add your own provider, implement the server contract in `docs/protocol.md`, most easily with `ProviderServer` from `@afterstate/sdk`. `examples/minimal-provider` is a complete example. Then register the provider and its public key with the API and add its URL to `AFTERSTATE_PROVIDER_ENDPOINTS`.

## Shared contract

Every provider publishes:

- `agent-manifest.json`
- a resolved `.network.json`
- `links.json`
- `.well-known/nsdeploy.json` and `.well-known/nsdeploy-agent.json`
- `bridge/action-bridge.html`

Public agent files are served with `Access-Control-Allow-Origin: *`.

Core capabilities:

- `get_provider_state`
- `quote_service`
- `create_booking`
- `get_operation_status`

Idempotency:

- The same key and the same request hash return the original booking.
- The same key and a different request hash are rejected.

Page writes use `create_booking` and ask the visitor to confirm. Partner writes open a provider window. The traveller name is typed on the provider origin and is not returned to the caller chat.

## MoveGo Transport

- Origin: `http://127.0.0.1:8081`
- Network: `http://127.0.0.1:8081/movego_transport`
- Booking authority: MoveGo
- Storage key: `movego.simulated.bookings.v1`
- Demo service: TR-309, ₹1,200, 120000 paise
- Quote fields: `serviceId`, `pickupDate`, `passengerCount`
- Partner write: `book_transfer`
- Capabilities: `get_provider_state`, `quote_service`, `create_booking`, `get_operation_status`, `book_transfer`

MoveGo was not rewritten for Milestone 3.

## SkyRoute Flights

- Origin: `http://127.0.0.1:8082`
- Network: `http://127.0.0.1:8082/skyroute_flights`
- Booking authority: SkyRoute
- Storage key: `skyroute.simulated.bookings.v1`
- Demo service: FL-102, Udaipur to Goa, ₹9,500, 950000 paise
- Quote fields: `serviceId`, `travelDate`, `passengerCount`
- Partner write: `book_flight`
- Partner cancel: `cancel_flight`
- Extra capabilities: `get_cancellation_quote`, `cancel_booking`

## CoastStay Hotels

- Origin: `http://127.0.0.1:8083`
- Network: `http://127.0.0.1:8083/coaststay_hotels`
- Booking authority: CoastStay
- Storage key: `coaststay.simulated.bookings.v1`
- Demo service: HT-205, Goa, 3 nights, ₹15,000, 1500000 paise
- Quote fields: `serviceId`, `checkInDate`, `nights`, `guestCount`
- Partner write: `book_stay`
- Partner cancel: `cancel_stay`
- Extra capabilities: `get_cancellation_quote`, `cancel_booking`

## Console integration

The console manifest allows:

- `http://127.0.0.1:8081`
- `http://127.0.0.1:8082`
- `http://127.0.0.1:8083`

The console network calls each provider network URL. Contact requires visitor consent for that provider. Provider actions stay on the provider origin.

## Backend registration

The API seeds:

- `movego`
- `skyroute`
- `coaststay`

Each record stores origin, manifest URL, network URL and capabilities. The API does not execute bookings.
