# Milestone 1 completion report

Date: 23 December 2026

Scope: foundation plus one independent provider. Milestone 2 has not started.

## What was built

- pnpm monorepo that builds
- Official Cognizant browser runtime copied unchanged into the console and MoveGo
- Shared provider action contracts in `@afterstate/protocol`
- Minimal React console
- MoveGo Transport, the first implemented simulated provider
- Local Stage 1 conformance results for both sites
- Browser verification of consent, peer invocation, booking and origin isolation

SkyRoute and CoastStay remain future providers.

## How to run

```bash
pnpm install
pnpm build
pnpm test
pnpm serve
```

- Console: http://localhost:8080/
- MoveGo: http://127.0.0.1:8081/

The two loopback hosts keep consent, cookies and origins separate.

## Architecture decisions

- The console is the caller. MoveGo is the only peer.
- Provider writes stay on the MoveGo origin. A partner booking opens `book_transfer` in MoveGo's own window. The page booking uses `create_booking` and asks before it runs.
- Bookings in Milestone 1 live in MoveGo's browser storage. There is no Fastify or SQLite backend yet.
- The LLM cannot decide booking state. The official runtime reports unknown outcomes if a write throws.
- All travel data is simulated and labelled.

## Tests

`pnpm test` passed:

- Protocol contracts: 3
- MoveGo quote, idempotency, conflict and status: 5
- Console peer configuration: 2
- Runtime copies match the vendor snapshot: 1

`pnpm check:networks` reported both published networks up to date.

`node scripts/verify-browser.mjs` passed 23/23 scripted browser checks.

## Scripted checks and live model checks

These are different:

- Official Stage 1 conformance used `--scripted-only`. The checker intercepted model requests and stood in for the model.
- Browser verification replaced `LlmClient.chat` with a scripted stand-in, then used the official runtime's `runTurn`, consent cards, confirmation dialogs and provider windows.
- No visitor API key was available. A live model request was not run. P2 remains INFO on both sites.

## Conformance

Command:

```bash
node vendor/conformance/check_site.mjs http://localhost:8080/ --local-site --scripted-only
node vendor/conformance/check_site.mjs http://127.0.0.1:8081/ --local-site --scripted-only
```

Results, saved in `docs/verification/` and `docs/conformance/`:

- Console: PASS
- MoveGo: PASS

Both results include a warning that local HTTP is acceptable for testing and the published sites must use HTTPS. Both skipped the real model request because `--scripted-only` was used.

Observed Stage 1 behaviors:

- Console ran `website_get_console_state`.
- Before contacting MoveGo, the console showed a consent card naming MoveGo Transport and `127.0.0.1:8081`.
- The official checker declined that card. The page sent MoveGo nothing (`P5 page.partner` PASS).
- MoveGo asked before `website_create_booking`. The checker declined. Nothing was sent (`P4 page.asks` PASS).
- The visitor key used by the checker went only to the model router.

## Verified consent and peer-invocation paths

Browser verification used the official runtime on the live local pages.

1. Discovery: the console network lists `http://127.0.0.1:8081/movego_transport`, and `allowed_peers` is `http://127.0.0.1:8081`. From the console origin, MoveGo's manifest and network files loaded with CORS `*`.
2. Consent card: title `Contact MoveGo Transport on your behalf?`, origin `127.0.0.1:8081`.
3. Decline: MoveGo received no request. The turn returned `The user declined to contact 127.0.0.1:8081`.
4. Allow: the console fetched MoveGo `agent-manifest.json`, `movego_transport.network.json`, `links.json` and `bridge/action-bridge.html`.
5. Peer quote: MoveGo ran `quote_service` on `127.0.0.1:8081` and returned TR-309, `amountMinor` 120000.
6. Peer booking: the console asked to open MoveGo on `127.0.0.1:8081`. The booking window origin was `http://127.0.0.1:8081`. Confirming created `MG-309` CONFIRMED. The chat received the reference, not the traveller name.
7. Provider confirmation: declining in MoveGo's window created no booking. Cancelling the window prompt created no booking. The console origin held no MoveGo booking record.
8. Leak check: a dummy visitor key and a private-context marker did not appear in requests to MoveGo.

## Booking and idempotency

On the MoveGo page:

- Quote TR-309 returned `Quote: ₹1200 for Airport sedan transfer.`
- Booking with key `as_op_browser_v1` created `MG-309` CONFIRMED.
- The same key returned the same booking. Exactly one booking remained.
- The same key with TR-410 / 2027-01-21 / 3 passengers was rejected. The original TR-309 booking stayed unchanged.
- Declining the page confirmation created no booking.

## Origin isolation

- Console origin: `http://localhost:8080`
- MoveGo origin: `http://127.0.0.1:8081`
- MoveGo owns booking storage. The console cannot write that record.
- Manifest and network files load with `Access-Control-Allow-Origin: *`.
- No critical browser errors were recorded.

## Runtime integrity

Both runtime copies, including the console `dist/runtime`, match `vendor/agentify-website/runtime` from commit `6d14439f0e3c311e83b48ed84ba0fb6fae1d0fb4`. Each copy has 39 files. `diff -rq` reported no differences.

## Remaining limitations

- Sites are local HTTP only. Public HTTPS is a later milestone.
- Live model requests were not run. A visitor key is required for a real chat turn.
- Scripted peer invocation proves the runtime path. It does not prove that a live model will choose the same tools.
- Bookings are in browser storage. There is no durable backend.
- SkyRoute and CoastStay are not implemented.
- There is no recovery engine, receipt signature, SDK, or control-room workflow.
- Stage 1 accepts one agent. The spec's two-agent example is not required for this pass.

## Confirmation

Milestone 2 has not started.
