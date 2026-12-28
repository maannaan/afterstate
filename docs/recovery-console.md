# Recovery console

The console at `http://localhost:8080/` walks a visitor through a simulated trip in five steps.

1. **Trip.** Destination, dates, travellers, budget and preferences. Traveller count and preferences stay in browser storage. The workflow itself is stored by the API.
2. **Providers.** Each card shows the provider's origin, network, capabilities and the data that will be shared. Nothing is fetched from a provider until the visitor selects **Allow contact**. Consent lasts for the page session. A quote becomes a proposed commitment, and the visitor accepts its exact terms hash.
3. **Execution.** Provider cards show status, amount, operation id and the latest evidence, above the event timeline.
4. **Recovery.** Each affected operation explains what happened and what is uncertain, lists its evidence, and separates safe actions from actions that need approval.
5. **Itinerary.** Confirmed bookings, total confirmed cost, unresolved operations, receipts, recovery decisions, the full timeline and a downloadable JSON report.

## Talking to providers

The console uses the official runtime's `ActionBridgeClient`. It loads a separate instance of `runtime/action-transport.js` so its own window handling does not replace the assistant's prompt. The runtime files are unchanged.

Reads run in a hidden frame on the provider origin. A write opens the provider's own window from the visitor's click. The operation moves to `EXECUTING` only after that window connects, so a blocked or early-closed window leaves it `AUTHORIZED`.

| Provider window result | Recorded outcome |
| --- | --- |
| Signed receipt | `RESPONSE` |
| Signed rejection, including the visitor declining | `REJECTED` |
| Refusal before sending | `REFUSED` |
| Lost response, closed window or timeout | `TRANSPORT_ERROR` or `TIMEOUT` |

Declining in a provider window calls `/v1/declines` on that provider's server. The server seals the idempotency key as `REJECTED` and signs that status.

Discovery checks that the provider publishes the expected network and a bridge on its own origin, and that it offers the required actions. Catalog entries and quotes are validated before use.

## Reloads and access

The console stores each workflow's access token in `localStorage` under `afterstate.tokens`.

A provider result is saved in `localStorage` before it is sent to the API. If saving fails, the console offers **Save result** and retries on the next load. If the tab is reloaded while a write is in flight, the console marks that operation unknown. A result that arrives after an operation was marked unknown is submitted as evidence and reconciled.

## Demo faults

When `AFTERSTATE_DEMO_FAULTS=1`, the API exposes `POST /api/v1/demo/providers/:id/faults` and the console shows fault controls. `pnpm serve` enables this unless `PROVIDER_DEMO_FAULTS=0`. It is off by default in the API itself.
