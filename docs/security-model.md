# Security Model

## Trust boundaries

- **Provider booking ownership:** SkyRoute, CoastStay and MoveGo remain independent origins (`8081`–`8083`) and keep ownership of their bookings. AFTERSTATE (`8090`) is the commitment and evidence verifier, not the booking authority.
- **Server-side signing boundary:** Ed25519 private keys exist only in `apps/provider-signers/data/` on the server. They are gitignored, never bundled into browser assets, and never placed in `agent-manifest.json` or `*.network.json` (enforced by `tests/protocol/key-hygiene.test.mjs`).
- **Origin restriction:** Each signer only accepts `POST /v1/commitments/check`, `POST /v1/bookings` and `POST /v1/cancellations` when the `Origin` header matches its own provider origin. A non-browser client can forge this header.
- **Key administration:** Registering or changing provider keys requires `AFTERSTATE_ADMIN_TOKEN`. Without it, those endpoints are disabled.

## Threat mitigations

- **Tampered or forged receipts:** Rejected by Ed25519 verification over domain-separated canonical JSON (`AFTERSTATE-RECEIPT-V1\n`). A `signature` field alone is never trusted.
- **Cross-provider / cross-operation replay:** Every receipt binds `provider_id`, `key_id`, `workflow_id`, `commitment_id`, `operation_id`, `idempotency_key`, `request_hash`, `terms_hash`, `amount_minor` and `currency`.
- **Silent evidence loss:** Invalid receipts are persisted with `INVALID` status and reason codes, and emit `RECEIPT_REJECTED`.
- **Term drift:** Commitment terms are immutable in SQLite; operations cannot reference unaccepted or incompatible commitments.
- **Cross-workflow access:** Each workflow has its own 256-bit bearer token. The API stores only its SHA-256 digest and compares digests in constant time.
- **Unauthorized provider registration:** Registering providers and keys requires the admin token.
- **Hostile provider responses:** The API refuses redirects, times out, caps responses at 64 KB and drops malformed alternatives and cancellation quotes. The console checks the provider's manifest, bridge origin, catalog and quote.
- **Unapproved recovery:** Cancellations and replacement bookings start only from an approved proposal. An approved action is refused if conflicting evidence arrives before it runs.
- **Overspending:** The API refuses a commitment-bound booking that would take the workflow over budget.

## Agent and browser boundaries

- The console contacts only the three providers in its `allowed_peers` list, and only after the visitor consents.
- Provider bridges accept calls only from the console origin.
- No network or bridge action forwards private context across origins.
- The model has no write access to operation state.

## SDK security

- `ProviderServer` requires an `authorizeWrite` function. Use a real credential check there.
- `AfterstateProvider` trusts the keys in a provider's metadata unless you pass a pinned `KeyRing`. Pin keys, for example with `client.providers.keyRing(id)`, when you verify evidence yourself.
- The client checks commitment and proposal hashes before accepting or approving them.
- Requests never follow redirects, are size-limited and are never retried automatically.
- Keep signing keys, workflow tokens and the admin token on servers.

## Remaining security limitations

- **Local HTTP in development:** Local demo origins use `http://127.0.0.1` / `http://localhost`; production deployment requires HTTPS.
- **No user accounts:** The workflow token is the only credential. The console keeps it in `localStorage`, so clearing browser storage loses access to that trip. Workflows created before migration `004_workflow_access` have no token and cannot be opened.
- **Open provider server:** Anyone who can reach a provider server can create a simulated booking by sending the provider's `Origin` header, and can read status for identifiers they know. The server assigns booking references and prices from its own catalog.
- **Truthfulness vs integrity:** A valid signature establishes integrity and possession of the corresponding private key. It does not independently establish that the provider's business claim is truthful.
- **Rate limits:** The public deployment limits API, workflow, provider and demo fault requests per client address. Locally, only reconciliation is rate-limited.
- **SDK provider ledger:** `ProviderServer` serializes writes in one process. If `commit` succeeds and saving the ledger fails, the outcome is unknown, so make `commit` idempotent on `context.idempotencyKey`.
- **Demo faults:** Fault injection is on so visitors can try recovery. On the public deployment a fault applies to every visitor of that provider, expires after two minutes and is rate-limited. Set `AFTERSTATE_DEMO_FAULTS=0` to turn it off.
