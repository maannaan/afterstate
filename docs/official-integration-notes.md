# Official integration notes

AFTERSTATE uses the Cognizant Open Agentic Web MVP profile and the vendored `agentify-website` runtime.

## Snapshot

- Source: Cognizant AI Labs `agentic-web`
- Commit: `6d14439f0e3c311e83b48ed84ba0fb6fae1d0fb4`
- Runtime copies: console, MoveGo, SkyRoute, CoastStay
- The official runtime is not modified.

## Discovery

A caller reads the partner manifest and network from the partner origin. Those files are public and CORS-enabled. The console `allowed_peers` list is closed and names only the three provider origins.

## Consent

Before the first contact with a provider, the official runtime shows a consent card that names the partner and host. Decline sends that provider nothing. Allow loads the partner files and runs the partner network.

Each provider is contacted separately. Consent for one origin does not authorize another.

## Peer execution

- Shared reads run in a hidden frame on the provider origin.
- Shared writes open a provider window. The visitor confirms there.
- The partner receives the request, not the visitor API key or private console context.
- Provider `allowed_peers` stay empty. Providers do not call other sites.

## Conformance

Stage 1 uses:

```bash
node vendor/conformance/check_site.mjs <url> --local-site --scripted-only
```

`--scripted-only` stands in for the model. It is not live model verification.

Partner checks use:

```bash
node vendor/agentify-website/scripts/check_partner.mjs <network-url> --origin http://localhost:8080
```

## Local HTTP

Local loopback HTTP is acceptable for development. Published judging sites must use HTTPS. That hosting work is outside Milestone 3.
