# Testing

Requirements: Node.js 22 or later and pnpm 12. Browser checks also need Google Chrome installed in `/Applications` on macOS.

```bash
pnpm install
pnpm build
pnpm test
```

Build before testing, because the API and the example import the compiled SDK.

## Unit and integration tests

| Command | Scope |
| --- | --- |
| `pnpm test` | Every package, app and protocol check |
| `pnpm test:faults` | Fault injection and peer isolation |
| `pnpm --filter @afterstate/sdk test` | SDK |
| `pnpm --filter @afterstate/api test` | API, fault injection and SDK integration |
| `pnpm --filter @afterstate/example-minimal-provider test` | Example provider |
| `pnpm --filter @afterstate/evidence test` | Canonical JSON and signatures |
| `pnpm --filter @afterstate/provider-signers test` | Demo provider servers |

Tests use temporary databases and local ports. They need no network access or model key.

## Checks without servers

```bash
pnpm check:networks
pnpm verify:milestone-8
node scripts/verify-restart.mjs
```

`pnpm verify:milestone-8` packs the SDK, imports and typechecks it from a separate project, and runs the provider example.

## Checks against running servers

Start the stack in one terminal with `pnpm serve`, then run:

```bash
pnpm check:partners
node scripts/verify-browser.mjs
node scripts/verify-milestone-3.mjs
node scripts/verify-milestone-5.mjs
node scripts/verify-milestone-6.mjs
node scripts/verify-milestone-7.mjs
```

Set `AFTERSTATE_REPORT_DIR` to write results somewhere other than the default report folder. Model turns in these scripts are scripted.

## Conformance

```bash
node vendor/conformance/check_site.mjs http://localhost:8080/ --local-site --scripted-only
```

Repeat for `http://127.0.0.1:8081/`, `8082` and `8083`.

For the public deployment, load `deploy/production.env` and run `pnpm verify:milestone-9`. It checks the live sites, runs conformance without flags and repeats the Milestone 6 and 7 browser checks over HTTPS. GitHub Actions runs the tests and a deployment rehearsal on every push to `main` and every pull request.

## Manual faults

`pnpm serve` enables demo faults. The console's fault controls and `docs/fault-testing.md` describe each one.
