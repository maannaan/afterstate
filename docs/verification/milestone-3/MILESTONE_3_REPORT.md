# Milestone 3 completion report

Date: 23 December 2026

Milestone 4 has not started. The official Cognizant runtime was not modified.

## 1. Architecture changes

AFTERSTATE now has three independent provider origins plus the console and API:

- Console: `http://localhost:8080`
- MoveGo Transport: `http://127.0.0.1:8081`
- SkyRoute Flights: `http://127.0.0.1:8082`
- CoastStay Hotels: `http://127.0.0.1:8083`
- API: `http://127.0.0.1:8090`

The console discovers all three providers. Each provider owns its bookings. The API records provider metadata and workflow intent only.

## 2. SkyRoute implementation

`apps/providers/skyroute-flights` is an independent simulated flight provider.

- Demo flight FL-102, Udaipur to Goa, 950000 paise
- Capabilities: `get_provider_state`, `quote_service`, `create_booking`, `get_operation_status`, `get_cancellation_quote`, `cancel_booking`
- Partner writes: `book_flight`, `cancel_flight`
- Storage: `skyroute.simulated.bookings.v1`
- Same idempotency key and request hash returns the original booking
- Same key and a different hash is rejected

## 3. CoastStay implementation

`apps/providers/coaststay-hotels` is an independent simulated hotel provider.

- Demo hotel HT-205, Goa, 3 nights, 1500000 paise
- Same core capabilities as SkyRoute
- Partner writes: `book_stay`, `cancel_stay`
- Storage: `coaststay.simulated.bookings.v1`
- Same idempotency rules as SkyRoute

## 4. MoveGo regression results

MoveGo was not rewritten.

- Unit tests: 5 passed
- Milestone 1 browser regression: PASS 23/23
- Page quote: TR-309 at ₹1200
- Partner quote, booking, decline and origin isolation still passed in Milestone 3 browser verification

## 5. All provider origins

| Provider | Origin | Network |
| --- | --- | --- |
| MoveGo Transport | `http://127.0.0.1:8081` | `movego_transport` |
| SkyRoute Flights | `http://127.0.0.1:8082` | `skyroute_flights` |
| CoastStay Hotels | `http://127.0.0.1:8083` | `coaststay_hotels` |

The four browser origins, including the console, are distinct.

## 6. Agent manifests and network validation

- `pnpm check:networks`: PASS for all four sites
- Each provider manifest is closed with `allowed_peers: []`
- Console `allowed_peers` lists the three provider origins
- Public manifests and networks are served with `Access-Control-Allow-Origin: *`
- Official runtime copies match the vendor snapshot

## 7. Peer-discovery and consent results

Scripted browser verification, official runtime, real consent UI:

- Console discovered all three partner networks
- Decline sent that provider nothing
- Allow fetched that provider's files and ran the quote on the provider origin
- Dummy visitor key and private-context marker did not leak to any provider

Official Stage 1 also showed the console consent card for a partner and, after Decline, sent it nothing.

## 8. Booking and idempotency test results

- SkyRoute page booking: SR-102 CONFIRMED
- CoastStay page booking: CS-205 CONFIRMED
- Duplicate keys returned the original booking
- Conflicting keys were rejected and left the original booking unchanged
- Declining page confirmation created no booking
- Declining a partner booking window created no booking
- Partner bookings persisted on the provider origin, not the console

## 9. Backend registration results

`GET /api/v1/providers` returned:

- `movego` at `http://127.0.0.1:8081`
- `skyroute` at `http://127.0.0.1:8082`
- `coaststay` at `http://127.0.0.1:8083`

Existing workflows remained. Seeding inserted the missing providers without deleting records. The API still does not execute bookings.

## 10. Build and test outputs

- `pnpm build`: PASS
- `pnpm test`: PASS
  - Protocol: 4
  - API: 20
  - MoveGo: 5
  - SkyRoute: 9
  - CoastStay: 9
  - Console: 3
  - Protocol/runtime/origin tests: 3
- Milestone 3 browser verification: PASS 54/54
- MoveGo browser regression: PASS 23/23

## 11. Official conformance results

Command mode: `--local-site --scripted-only`

- Console: PASS
- SkyRoute: PASS
- CoastStay: PASS
- MoveGo: PASS

These runs used the checker's scripted model stand-in. P2 remained INFO because the real model request was skipped. Live model verification was not run.

Partner checks from `http://localhost:8080` passed for all three providers.

## 12. Files created and modified

Created:

- `apps/providers/skyroute-flights/`
- `apps/providers/coaststay-hotels/`
- `scripts/verify-milestone-3.mjs`
- `tests/protocol/provider-origins.test.mjs`
- `docs/architecture.md`
- `docs/provider-integration.md`
- `docs/official-integration-notes.md`
- `docs/verification/milestone-3/`

Modified:

- Console manifest, network, page state, UI and tests
- API seed and provider tests
- Protocol flight, hotel and cancellation schemas
- Serve, copy-runtime, network build and partner-check scripts
- README and backend architecture notes

MoveGo source was left unchanged.

## 13. Remaining limitations

- Sites are local HTTP. Public HTTPS is a later milestone.
- Live model execution has not been verified.
- Provider bookings still live in provider browser storage.
- Recovery, unknown-outcome reconciliation, signing, compensation and the full dashboard are not implemented.
- Milestone 4 has not started.
