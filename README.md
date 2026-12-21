# compliance-adapters

[![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/stellar-compliance-kit/compliance-adapters/badge)](https://scorecard.dev/viewer/?uri=github.com/stellar-compliance-kit/compliance-adapters)
[![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/compliance-adapters)](https://www.npmjs.com/package/compliance-adapters)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)

Integration adapters connecting Stellar compliance primitives to SEP-10 auth, sanctions oracles, and Horizon/RPC event streams.

## Package status

| Package | npm version | Node support | CI status | Coverage |
| --- | --- | --- | --- | --- |
| [`sep10-auth`](./sep10-auth) | [![npm](https://img.shields.io/npm/v/sep10-auth)](https://www.npmjs.com/package/sep10-auth) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`sanctions-oracle`](./sanctions-oracle) | [![npm](https://img.shields.io/npm/v/sanctions-oracle)](https://www.npmjs.com/package/sanctions-oracle) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`horizon-listener`](./horizon-listener) | [![npm](https://img.shields.io/npm/v/horizon-listener)](https://www.npmjs.com/package/horizon-listener) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`backoff`](./backoff) | [![npm](https://img.shields.io/npm/v/backoff)](https://www.npmjs.com/package/backoff) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`metrics`](./metrics) | [![npm](https://img.shields.io/npm/v/metrics)](https://www.npmjs.com/package/metrics) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`shared`](./shared) | [![npm](https://img.shields.io/npm/v/shared)](https://www.npmjs.com/package/shared) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`logger`](./logger) | [![npm](https://img.shields.io/npm/v/logger)](https://www.npmjs.com/package/logger) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`tracing`](./tracing) | [![npm](https://img.shields.io/npm/v/tracing)](https://www.npmjs.com/package/tracing) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |
| [`tracing-types`](./tracing-types) | [![npm](https://img.shields.io/npm/v/tracing-types)](https://www.npmjs.com/package/tracing-types) | >=20 | [![CI](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) | [![Coverage](https://img.shields.io/badge/coverage-see%20CI%20report-blue)](https://github.com/stellar-compliance-kit/compliance-adapters/actions/workflows/ci.yml) |

Having on-chain compliance controls — allowlists, denylists, jurisdiction flags — is only half the problem. To actually run a compliant app on Stellar, teams still need to verify who's making a request, feed real-world watchlist data into those on-chain controls, and react when compliance state changes. That's a lot of repetitive off-chain glue: SEP-10 authentication, syncing external sanctions data, listening for contract events. This repo provides ready-made, well-tested adapters for that glue layer so app developers don't have to hand-roll it for every project.

## Relationship to `compliance-primitives`

This repo consumes the on-chain Soroban contracts defined in
[`compliance-primitives`](https://github.com/stellar-compliance-kit/compliance-primitives) —
`allowlist-token`, `denylist-gate`, and `jurisdiction-flag`. It does not vendor or reimplement
those contracts; adapters here call into deployed instances of them (or listen for events they
emit) via `@stellar/stellar-sdk`. If you're looking for the on-chain contract logic itself, that
lives in the other repo.

## What's in this repo

This is a monorepo with three independent packages and a runnable examples directory:

- **[`sep10-auth`](./sep10-auth)** — builds and verifies [SEP-10](https://stellar.org/protocol/sep-10)
  web authentication challenges, so you can confirm a request is really coming from the Stellar
  address it claims to be from before running any compliance check. Includes an example Express
  middleware.
- **[`sanctions-oracle`](./sanctions-oracle)** — a `SanctionsProvider` interface plus a mock
  implementation and a sync script that pushes flagged addresses into a deployed `denylist-gate`
  contract instance.
- **[`horizon-listener`](./horizon-listener)** — an example service that polls Soroban RPC for
  `denylist-gate` / `allowlist-token` contract events and re-emits them to a webhook, as a
  reference pattern for reacting to on-chain compliance state changes.

Each package has its own `README.md`, tests, and `package.json`.

## Rate limiting behind a proxy (`sep10-auth`)

The `sep10-auth` rate limiter's default key generator uses `req.ip` to identify clients. If your
app runs behind a load balancer, reverse proxy, or CDN and you have **not** configured Express to
trust that proxy, `req.ip` will be the proxy's address for every request. The result: all clients
share a single IP and get rate limited together, so one busy client can lock everyone else out.

You must tell Express which proxies to trust so `req.ip` reflects the real client address.

### Express

```ts
import express from 'express';

const app = express();

// Trust the first hop (e.g. a single load balancer / reverse proxy in front of the app).
// Use a specific IP/CIDR list or a hop count that matches your deployment topology.
app.set('trust proxy', 1);

// ...register the sep10-auth middleware as usual
```

Set `trust proxy` to the number of proxy hops in front of your app, or to an explicit list of
trusted proxy addresses/subnets (e.g. `app.set('trust proxy', '10.0.0.0/8')`). Avoid
`app.set('trust proxy', true)` in production unless every request is guaranteed to pass through a
trusted proxy — otherwise clients can spoof `X-Forwarded-For` and evade the limiter.

### Fastify

Fastify does not use Express's `trust proxy` setting; configure `trustProxy` on the Fastify
instance instead:

```ts
import Fastify from 'fastify';

const app = Fastify({
  // Trust the first hop, or pass an explicit list of trusted proxy addresses/subnets.
  trustProxy: 1,
});

// ...register the sep10-auth middleware as usual
```

As with Express, prefer a hop count or explicit proxy list over `trustProxy: true` so clients
cannot spoof `X-Forwarded-For` to bypass the rate limiter.

## Examples

Runnable examples live under [`examples/`](./examples). Each is a self-contained npm workspace
that wires the adapters together in a realistic scenario.

### [`examples/sep10-browser-login`](./examples/sep10-browser-login)

A Vite + vanilla TypeScript single-page app that demonstrates the **client-side**
SEP-10 flow using the [Freighter](https://www.freighter.app/) browser wallet:

1. Connect Freighter and obtain the user's Stellar public key.
2. `GET /auth?account=<G…>` — fetch an unsigned challenge XDR from the example server.
3. Sign the XDR in-browser via Freighter's `signTransaction()` API.
4. `POST /auth { transaction }` — submit the signed XDR; receive a JWT.
5. Store the JWT in `sessionStorage` and display it for use as a Bearer token.

Runs against the `full-stack-demo` server (or any SEP-10-compliant API) via a
Vite dev-server proxy. No CORS configuration required during development.

### [`examples/sep10-sanctions-gate`](./examples/sep10-sanctions-gate)

An Express server exposing a single gated route (`GET /gated`) that composes `sep10-auth` and
`sanctions-oracle` end-to-end:

1. `createSep10Middleware` from `sep10-auth` validates the caller's SEP-10 Bearer token and
   attaches the verified Stellar address to `req.stellarAddress`. Unauthenticated requests get
   a 401 before the sanctions check ever runs.
2. The verified address is checked against a `SanctionsProvider`. A flagged address gets a 403;
   a clean address gets a 200 with the verified address echoed back.

To run it locally (requires a real `SERVER_ACCOUNT_ID` env var pointing to a Stellar G... key):

```bash
npm install --workspace=sep10-sanctions-gate
SERVER_ACCOUNT_ID=G... HOME_DOMAIN=localhost:3000 npm run dev --workspace=sep10-sanctions-gate
```

To run its tests:

```bash
npm test --workspace=sep10-sanctions-gate
```

## Architecture

The diagram below shows how the three packages fit together in a typical deployment alongside the on-chain contracts from [`compliance-primitives`](https://github.com/stellar-compliance-kit/compliance-primitives).

```mermaid
flowchart TD
    Client(["Client\n(Stellar wallet)"])
    App["Your API / App Server"]
    Sep10["sep10-auth\n(challenge · verify · middleware)"]
    Oracle["sanctions-oracle\n(SanctionsProvider · syncSanctionsToDenylist)"]
    Listener["horizon-listener\n(RpcEventSource · HorizonListener)"]
    Watchlist[["External watchlist\n/ sanctions data source"]]
    Webhook["Your webhook handler\n(re-acts to on-chain state changes)"]
    Soroban(["Soroban RPC\n(soroban-testnet / pubnet)"])
    Contracts["compliance-primitives contracts\n(denylist-gate · allowlist-token · jurisdiction-flag)"]

    Client -->|"1 · request challenge"| Sep10
    Sep10 -->|"2 · unsigned challenge XDR"| Client
    Client -->|"3 · signed challenge XDR"| Sep10
    Sep10 -->|"4 · verified Stellar address\n(req.stellarAddress)"| App

    App -->|"5 · compliance check\n(is address denied / allowed?)"| Contracts

    Watchlist -->|"flagged addresses"| Oracle
    Oracle -->|"add_to_denylist(address)\nvia Stellar SDK"| Soroban
    Soroban -->|"transaction applied"| Contracts

    Contracts -->|"emit AddedToDenylist /\nAddedToAllowlist events"| Soroban
    Listener -->|"poll getEvents (cursor-based)"| Soroban
    Listener -->|"HTTP POST event payload"| Webhook
    Webhook -->|"trigger re-sync /\nalert / audit log"| Oracle
```

**Flow summary:**

1. `sep10-auth` authenticates the caller's Stellar address before any compliance check runs.
2. Your app server queries the on-chain `denylist-gate` / `allowlist-token` / `jurisdiction-flag` contracts to decide whether the authenticated address is permitted.
3. `sanctions-oracle` periodically pulls flagged addresses from an external watchlist and pushes them into `denylist-gate` via Soroban RPC.
4. `horizon-listener` polls Soroban RPC for contract events (e.g. `AddedToDenylist`) and forwards them to a webhook, allowing downstream services to react to on-chain state changes in near-real-time — for example by triggering a fresh `sanctions-oracle` sync.

## Quick start

Requires Node 20+.

```bash
git clone https://github.com/stellar-compliance-kit/compliance-adapters.git
cd compliance-adapters
npm install

# run every package's test suite
npm test

# run a single package's tests
npm test --workspace=sep10-auth

# build all packages
npm run build

# build a single package
npm run build --workspace=sep10-auth
```

### Using the CLI

The published `compliance-adapters` CLI provides command-line tools for managing compliance data. For example, to sync sanctions data to a contract in dry-run mode:

```bash
npx compliance-adapters sync-sanctions --dry-run --addresses ./sanctions-oracle/test/fixtures/addresses.json
```

Run `npx compliance-adapters --help` for available commands and `npx compliance-adapters sync-sanctions --help` for command-specific options.

To run sync on a schedule, see [`docs/deploy/`](./docs/deploy/README.md) for a Kubernetes CronJob and a systemd service + timer. For production operation of the event listener (sizing, cursor persistence, alerts and recovery), see the [horizon-listener runbook](./docs/runbooks/horizon-listener.md).

### Building

The root-level `npm run build` script runs the TypeScript compiler across all three packages
(`sep10-auth`, `sanctions-oracle`, and `horizon-listener`) using npm workspaces. Each package
produces compiled output in its `dist/` directory. This is equivalent to running `tsc -p .` in
each package independently.

### Working with a single package

If you only need to work on 

```bash
# Install and test sep10-auth
npm install --workspace=sep10-auth
npm test --workspace=sep10-auth

# Install and test sanctions-oracle
npm install --workspace=sanctions-oracle
npm test --workspace=sanctions-oracle

# Install and test horizon-listener
npm install --workspace=horizon-listener
npm test --workspace=horizon-listener
```

## Full-stack demo example

A runnable example app lives at `examples/full-stack-demo`. It demonstrates the end-to-end flow:

- `sep10-auth` protects a `/private` route with SEP-10 bearer token verification
- `horizon-listener` polls Soroban RPC contract events and forwards them to an internal webhook
- `sanctions-oracle` sync logic is exposed via a `/sanctions/sync` endpoint using the mock provider

To run it:

```bash
npm install
npm run build --workspaces --if-present
cd examples/full-stack-demo
npm install
npm start
```

The demo starts an Express server on `http://localhost:3001` and exposes:

- `GET  /health`                   — liveness check
- `GET  /auth?account=G…`          — issue SEP-10 challenge
- `POST /auth`                     — verify signed challenge
- `POST /auth/revoke`              — revoke a bearer token
- `GET  /sanctions/check?address=` — check an address via ProviderRegistry
- `POST /sanctions/sync`           — run a full sanctions sync
- `POST /admin/listener/start`     — start Horizon event listener (requires `X-Admin-Token`)
- `POST /admin/listener/stop`      — stop Horizon event listener (requires `X-Admin-Token`)
- `GET  /metrics`                  — Prometheus metrics

You can configure runtime values with environment variables such as `SERVER_ACCOUNT_ID`, `RPC_URL`, and `CONTRACT_ID`. See the root [`.env.example`](./.env.example) for the full list of documented variables across all packages.

To try the sanctions sync script against testnet in dry-run mode (no transactions submitted, just
logs what it would do):

```bash
npm run build --workspace=sanctions-oracle
npx compliance-adapters sync-sanctions --dry-run --addresses ./sanctions-oracle/test/fixtures/addresses.json
```

Run `npx compliance-adapters --help` for available commands and
`npx compliance-adapters sync-sanctions --help` for command-specific options.

### Local end-to-end stack with Docker Compose

For a one-command local environment that runs Stellar quickstart, Redis, `sep10-auth`,
`sanctions-oracle`, and `horizon-listener` together, use the provided `docker-compose.yml`:

```bash
docker compose up --build
```

This brings up a local Stellar network plus all three adapters wired together, so you can
exercise the full flow without manual setup. See [`e2e-tests/README.md`](./e2e-tests/README.md)
for prerequisites, service URLs, and instructions on running the end-to-end tests against the
stack.

See each package's README for its full API and configuration options.

## API reference

Browsable API docs generated with TypeDoc are published to GitHub Pages:
https://stellar-compliance-kit.github.io/compliance-adapters/ (build locally with `npm run docs`, output in `docs/api`).

## Public API reports

Each published package (`sep10-auth`, `sanctions-oracle`, `horizon-listener`) has an
[api-extractor](https://api-extractor.com/) report committed at `<package>/etc/<package>.api.md`.
CI runs `npm run api:check` and fails when the exported API changes without the report being
updated. If the change is intentional, run `npm run api:update` and commit the updated reports.

## Pre-commit hooks

`npm install` installs a [husky](https://typicode.github.io/husky/) pre-commit hook (via the
`prepare` script) that runs [lint-staged](https://github.com/lint-staged/lint-staged): Prettier and
ESLint on staged files only. Set `HUSKY=0` to skip the hooks (e.g. `HUSKY=0 git commit ...`).

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for release notes and version history.

## Migration guides

Every major (breaking) release gets a dedicated migration guide under
[`docs/migrations/`](./docs/migrations/README.md), with one file per major version
(e.g. `docs/migrations/v1.md`, `docs/migrations/v2.md`). Each guide explains what changed,
who is affected, and the concrete steps to upgrade. Start at the
[migration guides index](./docs/migrations/README.md) to find the guide for the version
you're upgrading from.

## Contributing

Contributions welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) for setup and workflow details.

## Release tooling

This monorepo uses Changesets for coordinated package releases and changelog generation.

To create a release note for changed packages:

```bash
npm run changeset
```

Then to version packages and generate changelog entries:

```bash
npm run version
```

After review, prepare the root changelog entry before publishing:

1. Move the notes under `[Unreleased]` in [`CHANGELOG.md`](./CHANGELOG.md) into a dated heading matching the version in the root `package.json`.
2. Leave `[Unreleased]` empty.
3. Run the release check and publish:

```bash
npm run check:changelog
npm run release
```

The release command repeats the check so a release cannot be published without a matching root
changelog entry. Changesets will manage consistent version bumps across `sep10-auth`,
`sanctions-oracle`, and `horizon-listener`.

### Automated releases

`.github/workflows/release.yml` runs after a green `CI` run on `main`. It builds, tests, then uses
`changesets/action` to open a "version packages" PR or, once merged, publish with
`npm publish --provenance --access public` (OIDC `id-token: write`). Provenance is shown on each
package's npm page. Requires an `NPM_TOKEN` secret, and packages must drop `"private": true` to be published.

**Dry run on a fork:** enable Actions on your fork, open *Actions → Release → Run workflow*, and
leave `dry-run` checked. The job builds, tests and runs `npm pack --dry-run` for each package
without publishing.
New to the Stellar ecosystem? Check the [Glossary](./docs/glossary.md) for definitions of
common terms like StrKey, SEP-10, muxed account, ScVal, and network passphrase.
This repo participates in the [Drips Wave](https://www.drips.network/) Stellar Program and is
deliberately kept full of small, well-scoped issues. Open issues are labeled by complexity
(`complexity: trivial`, `complexity: medium`, `complexity: high`) so you can pick work that
matches your available time — trivial issues are also tagged `good first issue` and don't require
Soroban expertise.

## Security

See [SECURITY.md](./SECURITY.md) for the trust model behind each package and how to report a
vulnerability.

## Disclaimer

The `sanctions-oracle` package's bundled mock provider is a **placeholder for development and
testing only**. It contains no real sanctions or watchlist data and **must not be used as an
actual compliance data source in production**. Integrate a real, licensed sanctions/watchlist
data provider before relying on this package for real compliance decisions.

## License

[MIT](./LICENSE)

## Package-scoped issue labels

This repo uses package-scoped labels to make triage easier. The intended labels are:

- `package: sep10-auth` — issues specific to the `sep10-auth` package
- `package: sanctions-oracle` — issues specific to the `sanctions-oracle` package
- `package: horizon-listener` — issues specific to the `horizon-listener` package

A helper script `scripts/apply-package-labels.js` can create these labels and apply them to open
issues using simple heuristics. It requires a `GITHUB_TOKEN` with repo access to run.

## Handsoff notes

<!-- handsoff-issue-989 -->
- #989: sep10-auth: add a session revocation endpoint
<!-- handsoff-issue-983 -->
- #983: sep10-auth: publish a JWKS endpoint for asymmetric tokens
/* … truncated 4134 chars — edit only what you need near the top … */
