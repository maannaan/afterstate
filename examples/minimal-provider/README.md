# Minimal provider example

A simulated print shop built only on `@afterstate/sdk`.

```bash
pnpm install
pnpm build
pnpm example
```

`scripts/run-example.mjs` starts a temporary AFTERSTATE API and runs `src/main.ts`.

- `src/provider.ts` defines the shop's pricing, ordering, replacements and cancellation.
- `src/run.ts` registers the shop, loses the response to one order and reconciles it, then replaces a rejected order after approval.
- `src/example.test.ts` checks the shop without the API.

To use an API you already run, set `AFTERSTATE_API_URL`, `AFTERSTATE_ADMIN_TOKEN` and `EXAMPLE_PROVIDER_PORT`, and include `printshop` in the API's `AFTERSTATE_PROVIDER_ENDPOINTS`.
