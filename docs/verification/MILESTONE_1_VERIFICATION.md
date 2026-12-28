# Milestone 1 final verification

Date: 23 December 2026

Milestone 2 has not started. The official Cognizant runtime was not modified.

## 1. Verification summary

The existing console-to-MoveGo integration was verified on the local origins:

- Console: http://localhost:8080
- MoveGo: http://127.0.0.1:8081

All executed checks passed. Live model execution was not run because no API key was available. Scripted checks used the official runtime and the real consent, confirmation and provider-window UI.

## 2. Consent approval results

Scripted browser verification, official runtime APIs:

- The console network lists MoveGo at `http://127.0.0.1:8081/movego_transport`.
- The consent card named MoveGo Transport and `127.0.0.1:8081`.
- Decline sent MoveGo nothing.
- Allow fetched MoveGo's published files and ran the peer network.
- A dummy visitor key and a private-context marker did not appear in requests to MoveGo.

Official Stage 1 also showed the consent card and, after Decline, sent MoveGo nothing.

## 3. Peer-invocation results

After Allow:

- MoveGo ran `quote_service` on origin `127.0.0.1:8081`.
- TR-309 returned `amountMinor` 120000.
- `book_transfer` opened a window on `http://127.0.0.1:8081`.
- Confirming created `MG-309` CONFIRMED. The chat received the reference, not the traveller name.

## 4. Idempotency results

- Quote then book persisted `MG-309` with key `as_op_browser_v1`.
- The same key returned the original booking. Exactly one booking existed.
- The same key with a different payload was rejected. The original TR-309 booking stayed unchanged.
- Declining page confirmation or the MoveGo booking window created no booking.

## 5. Origin isolation results

- Console origin `http://localhost:8080` and MoveGo origin `http://127.0.0.1:8081` are distinct.
- MoveGo owns booking storage.
- Cancelling the provider window created no booking on either origin.
- Manifests, networks and well-known files loaded with `Access-Control-Allow-Origin: *`.
- No critical browser errors were recorded.

## 6. Runtime integrity results

Commit `6d14439f0e3c311e83b48ed84ba0fb6fae1d0fb4`.

`diff -rq` against `vendor/agentify-website/runtime` reported no differences for:

- `apps/afterstate-console/public/runtime`
- `apps/afterstate-console/dist/runtime`
- `apps/providers/movego-transport/runtime`

Each copy has 39 files.

## 7. Commands executed

See `docs/verification/commands.txt`.

## 8. Actual test outputs

Saved in this folder:

- `pnpm-build.txt`
- `pnpm-test.txt`
- `provider-integration.txt`
- `browser-tests.txt` and `browser-tests.json`
- `network-validation.txt`
- `check-partners.txt`
- `origin-isolation.txt`
- `runtime-integrity.txt`
- `conformance-console.txt` and `conformance-console.json`
- `conformance-movego.txt` and `conformance-movego.json`

## 9. Files changed

- `apps/providers/movego-transport/tests/movego.test.mjs`
- `scripts/verify-browser.mjs`
- `package.json`
- `README.md`
- `docs/MILESTONE_1_REPORT.md`
- `docs/conformance/*`
- `docs/verification/*`

## 10. Remaining risks

- Live model turns were not executed.
- Sites are local HTTP.
- Bookings are in browser storage.
- SkyRoute and CoastStay are not implemented.
- Recovery, signatures, SDK and dashboard work belong to later milestones.
