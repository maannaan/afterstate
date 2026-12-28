# Fault testing

`pnpm test:faults` runs the fault-injection and peer tests in `tests/fault-injection/`. `pnpm test` includes them. With `pnpm serve` running, `pnpm verify:milestone-7` checks the browser-side cases in headless Chrome.

| ID | Fault | Expected behavior | Covered by |
| --- | --- | --- | --- |
| FI-01 | Provider never receives the request | `UNKNOWN`, and no retry | API |
| FI-02 | Provider commits, then the response is dropped | `UNKNOWN`, then reconciled to `SUCCEEDED` with one booking | API |
| FI-03 | Definitive rejection | `FAILED` | API |
| FI-04 | Status service unavailable | Stays `UNKNOWN` | API |
| FI-05 | Duplicate requests | One operation and one booking | API, browser |
| FI-06 | Invalid signature | Evidence rejected | API |
| FI-07 | Mismatched amount | `MANUAL_REVIEW` | API |
| FI-08 | Browser closes during an operation | State persists and the write becomes `UNKNOWN` | API, browser |
| FI-09 | Consent declined | No peer contact | Browser |
| FI-10 | Compensation rejected | Nothing executes | API |
| FI-11 | Cancellation fee changes | Approval is stale | API |
| FI-12 | Late, older status | Newer state is kept | API |
| FI-13 | Contradictory status | `MANUAL_REVIEW` | API |
| FI-14 | Malformed network definition | Peer invocation rejected | Peer, browser |
| FI-15 | Private context | None is sent to peers | Peer, browser |

The suite also covers concurrent bookings and executions, tampered and replayed receipts, stale approvals, budget limits, hostile provider responses, workflow isolation, peer denial and reload recovery.

## Demo fault controls

Faults are implemented in `apps/provider-signers/src/demo-faults.mjs`. The provider server calls its hooks, and the hooks do nothing unless `PROVIDER_DEMO_FAULTS=1`.

| Fault | Effect |
| --- | --- |
| `DROP_REQUEST` | The next write is lost before the provider processes it |
| `DROP_RESPONSE` | The next write commits and its response is lost |
| `REJECT_NEXT` | The next write is rejected |
| `STATUS_UNAVAILABLE` | Status lookups fail |
| `CONTRADICTORY_STATUS` | Status lookups contradict the ledger |
| `INVALID_SIGNATURE` | The next receipt has a broken signature |
| `MISMATCHED_AMOUNT` | The next receipt carries a different amount |
| `CLEAR` | Removes every active fault |
