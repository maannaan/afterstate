# @afterstate/sdk

Recovery and reconciliation for operations whose outcome can become uncertain. The SDK records what was agreed, verifies signed provider evidence and decides from that evidence whether an operation happened. An unknown outcome is never retried blindly.

It runs on Node.js 22 or later and has no dependency on React or the travel demo.

## Install

The package is not published to npm. Inside this repository, depend on it with `"@afterstate/sdk": "workspace:*"`. Elsewhere, pack it and install the tarball:

```bash
pnpm --filter @afterstate/sdk build
cd packages/sdk && pnpm pack
npm install /path/to/afterstate-sdk-0.1.0.tgz
```

## Minimal provider

```ts
import { FileLedger, ProviderServer, generateSigningKey } from "@afterstate/sdk";

const provider = new ProviderServer({
  providerId: "printshop",
  name: "Example Print Shop",
  signingKey: generateSigningKey("printshop"), // load a stored key in production
  ledger: new FileLedger("data/ledger.json"),
  authorizeWrite: (request) => request.headers.authorization === `Bearer ${process.env.WRITE_TOKEN}`,
  adapter: {
    quote: (request) => ({ amountMinor: 40000 * Number(request.quantity), currency: "INR" }),
    commit: (request, context) => ({ reference: `PS-${context.operationId}` }),
  },
});

const { url } = await provider.listen(9100);
```

`quote` and `commit` may return `{ rejected: "reason" }` when nothing happened. If `commit` throws, the outcome stays unknown. Add `alternatives`, `cancellationFee` and `cancel` to support replacements and cancellations.

## Client

Start the AFTERSTATE API with the provider's endpoint and an admin token:

```bash
AFTERSTATE_ADMIN_TOKEN=change-me \
AFTERSTATE_PROVIDER_ENDPOINTS='{"printshop":"http://127.0.0.1:9100"}' \
node apps/afterstate-api/dist/index.js
```

Then register the provider once and run an operation:

```ts
import { AfterstateClient, AfterstateProvider, providerWriteFor, sendProviderWrite } from "@afterstate/sdk";

const client = new AfterstateClient({ baseUrl: "http://127.0.0.1:8090", adminToken: "change-me" });
const shop = new AfterstateProvider({ providerId: "printshop", baseUrl: "http://127.0.0.1:9100" });
const metadata = await shop.discover();

await client.providers.register({
  id: metadata.providerId,
  name: metadata.name,
  origin: shop.baseUrl,
  manifestUrl: shop.metadataUrl,
  networkUrl: shop.baseUrl,
  capabilities: metadata.capabilities,
});
await client.providers.registerKey(metadata.keys[0]!);

await client.workflows.create({ userId: "customer-1", workflowType: "PRINT_ORDER", currency: "INR", budgetMinor: 100000 });
const proposed = await client.commitments.create({
  providerId: "printshop",
  request: { serviceId: "poster", quantity: 2 },
  amountMinor: 80000,
  currency: "INR",
});
const commitment = await client.commitments.accept(proposed);
const operation = await client.operations.authorize(await client.operations.create(commitment));

let result = await client.operations.execute(operation, (running) =>
  sendProviderWrite(shop.baseUrl, providerWriteFor(running, commitment), {
    headers: { authorization: `Bearer ${process.env.WRITE_TOKEN}` },
  }),
);

if (result.operation.status === "UNKNOWN") {
  result = await client.reconciliation.run(result.operation);
}
console.log(result.operation.status, result.decision.reasons);
```

`client.workflows.create` returns an `accessToken`. Store it and pass it back with `workflowId` to resume the workflow later.

## Recovery with approval

```ts
const proposals = await client.approvals.propose(operation.id);
const choice = proposals.find((item) => item.requiresApproval);
if (choice) {
  const approved = await client.approvals.approve(choice, "customer-1");
  const next = await client.approvals.execute(approved);
  await client.operations.execute(next.operation, (running) =>
    sendProviderWrite(shop.baseUrl, providerWriteFor(running, next.commitment), {
      operationType: running.operationType,
      headers: { authorization: `Bearer ${process.env.WRITE_TOKEN}` },
    }),
  );
}
```

## Without the API

`AfterstateProvider.reconcile` reads a provider's signed status and returns a decision. `RecoveryEngine` applies the same deterministic policy the API uses.

## Modules

| Module | Contents |
| --- | --- |
| workflow | `client.workflows`: create, load, summarize, expire stale writes |
| commitments | `client.commitments`, `buildTerms`, `verifyTermsHash` |
| operations | `client.operations`, the state machine, `providerWriteFor` |
| evidence | `client.evidence`, `checkReceipt`, `checkStatus`, `toPolicyEvidence` |
| reconciliation | `client.reconciliation`, `AfterstateProvider`, `sendProviderWrite` |
| recovery | `RecoveryEngine`, `decideRecovery` |
| approvals | `client.approvals`, `verifyProposalHash` |
| events | `client.events`, `verifyEventChain`, `reconstructWorkflow` |
| crypto | `KeyRing`, `generateSigningKey`, signing and verification |
| schemas | Zod schemas and `schemas/*.schema.json` |
| provider | `ProviderServer`, `MemoryLedger`, `FileLedger` |

## Errors

Every SDK error extends `AfterstateError` and has a `code`.

- `ApiError`: the API refused the request. `isStale` marks version and approval conflicts.
- `TransportError`: the API could not be reached or read. The request may have been applied.
- `ValidationError`: input did not match the protocol.
- `InvalidTransitionError`: the state machine forbids the move.
- `ProviderUnavailableError`: a provider read failed.
- `OutcomeNotRecordedError`: a write finished but its outcome was not saved. Resubmit `error.outcome`.

Unknown provider outcomes are returned as values, with `operation.status === "UNKNOWN"`.

## Limits

- Operation types are `create_booking` for a new side effect and `cancel_booking` for compensation.
- Amounts are positive integers in minor units. A workflow has one currency.
- Replacements may differ from the original request only in `serviceId`.
- `ProviderServer` serializes writes within one process. `FileLedger` is for a single process.
