# sanctions-oracle

Off-chain adapter that checks a list of Stellar addresses against a
pluggable sanctions/watchlist data provider, then syncs any flagged
addresses into a Soroban `denylist-gate` contract instance (see
[compliance-primitives](https://github.com/stellar-compliance-kit/compliance-primitives))
by invoking its `add_to_denylist(address)` contract function.

> ---
> **WARNING: PLACEHOLDER MOCK DATA — DEVELOPMENT/TESTING ONLY**
>
> The `MockSanctionsProvider` shipped in this package (`src/mockProvider.ts`)
> is a placeholder mock for development and testing ONLY. It contains NO
> real sanctions data and must NEVER be used as a real compliance data
> source in production. See the root [README](../README.md) disclaimer
> section for the repo-wide version of this warning.
> ---

## Architecture

```mermaid
flowchart LR
  subgraph Off-chain["sanctions-oracle (off-chain)"]
    direction TB
    subgraph Providers["SanctionsProvider implementations"]
      Mock["MockSanctionsProvider<br/>(dev/test only)"]
      CSV["CsvSanctionsProvider"]
      REST["RestSanctionsProvider"]
      Reg["ProviderRegistry<br/>(multi-provider policies)"]
      RL["RateLimitedSanctionsProvider"]
      CB["CircuitBreakerSanctionsProvider"]
    end
    Sync["syncSanctionsToDenylist<br/>(retry, cache, concurrency,<br/>checkpoint, reconcile)"]
    Writer["DenylistWriter<br/>(createRpcDenylistWriter)"]
    Audit["AuditLogger<br/>(JSONL)"]
    Metrics["MetricsRegistry / DefaultTracer"]
  end

  subgraph Shared["@compliance-adapters/shared"]
    Norm["normalizeStellarAddress()"]
  end

  subgraph Auth["auth package"]
    Signer["Signer<br/>(KeypairSigner / KMS / HSM)"]
  end

  subgraph Chain["On-chain (Soroban)"]
    Gate["denylist-gate contract<br/>add_to_denylist(address)<br/>remove_from_denylist(address)"]
  end

  Providers -->|checkAddress| Sync
  Sync -->|flagged addresses| Writer
  Sync --> Norm
  Sync --> Metrics
  Writer --> Signer
  Writer -->|invoke| Gate
  Writer --> Audit
  Reg -.->|wraps| Providers
  RL -.->|wraps| Providers
  CB -.->|wraps| Providers
```

The oracle is the off-chain half of the compliance stack: it screens
addresses with one or more `SanctionsProvider` implementations, then
`syncSanctionsToDenylist` drives a `DenylistWriter` (signed via the
`auth` package's `Signer` abstraction) to call `add_to_denylist` /
`remove_from_denylist` on the on-chain `denylist-gate` contract from
[compliance-primitives](https://github.com/stellar-compliance-kit/compliance-primitives).

## What it does

- Defines a generic `SanctionsProvider` interface so any external
  sanctions/watchlist data source can be plugged into the sync flow.
- Ships three reference implementations: `MockSanctionsProvider`,
  backed by a small static in-file list (development/testing only);
  `CsvSanctionsProvider`, which loads flagged addresses from a CSV
  file (see [Loading a watchlist from CSV](#loading-a-watchlist-from-csv-csvsanctionsprovider));
  and `RestSanctionsProvider`, a REST-backed provider that calls a
  configurable HTTP endpoint per address (see
  [Using RestSanctionsProvider](#using-restsanctionsprovider)).
- Provides `syncSanctionsToDenylist`, a function that checks a list of
  candidate addresses against a `SanctionsProvider` and, for any flagged
  addresses, calls `add_to_denylist(address)` on a Soroban `denylist-gate`
  contract instance via `@stellar/stellar-sdk`.
- The actual "submit a transaction" step is isolated behind an injectable
  `DenylistWriter` interface, so the sync logic can be unit tested with a
  fake writer, with no live network required.

This package ships a reference `RestSanctionsProvider` that calls a
configurable HTTP endpoint per address. For production use,
replace it with a provider backed by your real sanctions data
source (or wrap `RestSanctionsProvider` with
`RateLimitedSanctionsProvider` for automatic back-off on 429s).

Provider calls made during a sync (`provider.checkAddress`) are wrapped in
a retry-with-backoff helper (`withRetry`, see `src/retry.ts`): on failure
they retry with exponential backoff up to a configurable number of
attempts (`SyncOptions.retry`, default 3 attempts). If an address's
provider check still fails after exhausting all attempts, that address is
recorded in `SyncResult.failed` instead of aborting the whole sync run.
`SyncResult.failedWithReasons` carries the same addresses paired with the
message of the error that caused each one to fail, so callers can react to
specific failure types programmatically without parsing log output.

### Input validation

Every input address is checked with `isValidScreeningAddress()` (exported by
`@compliance-adapters/shared`) **before** it reaches the provider. Valid
Ed25519 account addresses (`G...`) and Soroban contract addresses (`C...`) are
both accepted, since sanctioned entities may control contracts. Entries that
are not well-formed screening addresses (a typo, a truncated paste, a
non-Stellar identifier) are never checked or written — they are reported in
`SyncResult.invalid`, kept distinct from `SyncResult.failed` (which means "the
provider couldn't determine an answer").

### Address normalization

Addresses from CSV files, JSON input or REST providers may carry stray
whitespace or lowercase letters. Every ingestion boundary (CLI input, sync
input and `currentDenylist`, `CsvSanctionsProvider`, `MockSanctionsProvider`,
`RestSanctionsProvider`) normalizes addresses with `normalizeStellarAddress()`
(trim, then uppercase, exported by `@compliance-adapters/shared`) before the
provider lookup, the cache key and the denylist write. Padded or mixed-case
spellings of one account are checked, cached and written once, under the
canonical address. Input that is still not a valid `G...` or `C...` address
after normalization is reported verbatim in `SyncResult.invalid`.

### Delisting with `reconcile`

By default sync only adds addresses. Pass `reconcile: true` together with
`currentDenylist` (the on-chain denylist or your last snapshot) to also remove
addresses that providers have cleared:

```ts
const result = await syncSanctionsToDenylist({
  provider,
  addresses,
  writer, // must implement removeFromDenylist; createRpcDenylistWriter does
  currentDenylist,
  reconcile: true,
  // dryRun: true  // preview only
});
// result.removed          addresses removed from the denylist
// result.plannedRemovals  { address, source } for every cleared address (shown in dry-run)
// result.failedRemovals   removals whose transaction failed
```

- Removals only happen when `reconcile` is enabled.
- Every denylist address is re-checked with the provider; only addresses the
  provider reports as **not flagged** are removed. A failed check is never
  treated as a clearing.
- Each removal is audit-logged with the provider source that cleared it:
  `createRpcDenylistWriter().removeFromDenylistWithSource` calls the configured
  `auditLogger` with `action: 'remove'`, and sync logs
  `address removed from denylist` with the same source.
- With `dryRun: true`, the planned removals are returned in
  `plannedRemovals` and logged; nothing is removed.

From the CLI, use `--reconcile --denylist-snapshot <path>` (a JSON array of the
addresses currently on the denylist); combine with `--dry-run` to preview.

### Score thresholds (`minScoreToBlock`)

Providers may return an optional `score` in their `CheckResult`
(`ProviderRegistry` carries it through as the highest score among the
providers agreeing with the verdict). Set `minScoreToBlock` and flagged results
with `score < minScoreToBlock` are reported in `SyncResult.needsReview`
(`{ address, source, score }`) for manual review and are **never written**.
Results with no score, or `score >= minScoreToBlock`, are written as usual.

```ts
const result = await syncSanctionsToDenylist({ provider, addresses, writer, minScoreToBlock: 0.9 });
console.log(result.needsReview);
```

### Resuming an interrupted sync

Pass a `SyncOptions.checkpoint` store (interface `CheckpointStore`, with
`FileCheckpointStore`, `RedisCheckpointStore`, and an in-memory reference
implementation `InMemoryCheckpointStore`) and
the sync records each address as it finishes: clean addresses right after
the provider check, flagged addresses only once their denylist write
succeeds. On a later run with `resume: true`, any address the checkpoint
already reports as complete is skipped (reported in `SyncResult.skipped`)
instead of being re-checked and re-written — so a large sync that crashed
after writing 500 of 2000 addresses picks up from 501 rather than paying
the fees to re-write the first 500.

### Persisting checkpoints to a file

`FileCheckpointStore(path, logger?)` persists completed addresses as a JSON
array. Writes are atomic (written to `<path>.tmp`, then renamed), and a
corrupt or truncated file is moved aside to `<path>.corrupt-<timestamp>` with a
warning instead of crashing the sync. From the CLI, pass `--checkpoint <path>`
to enable it for a live sync (resume is automatic).

### Durable audit log (JSONL)

`createJsonlAuditLogger(path, { fsync? })` returns an `AuditLogger` that
appends one JSON line (with its ISO 8601 `timestamp`) per denylist write to an
append-only file. Writes are serialized so concurrent events never interleave;
set `fsync: true` to flush each line to disk. From the CLI, use
`--audit-log <path>`.

### Remote audit sinks (S3 / GCS)

Local JSONL files disappear with ephemeral containers. `createS3AuditLogger`
and `createGcsAuditLogger` implement the same `AuditLogger` interface, writing
one immutable JSON object per event under `prefix/YYYY/MM/DD/`. Credentials
come from the AWS default credential chain / GCP ADC; the cloud SDKs
(`@aws-sdk/client-s3`, `@google-cloud/storage`) are loaded lazily and clients
can be injected for tests. From the CLI:

```sh
sanctions-sync --audit-s3 s3://my-bucket/audit/sanctions --audit-gcs gs://my-bucket/audit
```

Multiple sinks can be combined with `combineAuditLoggers(...)`; every event is
delivered to all of them. Sink failures never fail a successful on-chain
write — they are reported through the writer's `logger.error`.

### Machine-readable CLI output (`--json`)

With `--json`, stdout contains only the final `SyncResult` as JSON and all
progress logs go to stderr, so CI and cron wrappers can pipe it straight into
`jq`. Exit codes are unchanged.

### Sync notifications

Pass a `SyncNotifier` as `SyncOptions.notifier` to be told when a sync
completes or throws. The built-in `WebhookNotifier` POSTs a Slack-compatible
JSON payload (`{ text, status, checked, added, failed, invalid, removed, ... }`)
to an incoming webhook or any JSON webhook endpoint. Addresses are redacted
(`GABC…WXYZ`) in both the message and the structured fields; full Stellar
addresses are never sent. Notification failures are logged but never break a
sync.

```ts
import { syncSanctionsToDenylist, WebhookNotifier } from 'sanctions-oracle';

await syncSanctionsToDenylist({
  provider,
  addresses,
  writer,
  notifier: new WebhookNotifier(process.env.SANCTIONS_ORACLE_NOTIFY_WEBHOOK!),
});
```

From the CLI, use `--notify-webhook <url>` or set
`SANCTIONS_ORACLE_NOTIFY_WEBHOOK`. Custom destinations can implement the
`SyncNotifier` interface (`notify(notification): void | Promise<void>`).

### Tamper-evident sync reports

`signReport(report, key)` produces a `SignedReport` containing the original
report, its SHA-256 digest, the signer's `G...` public key, and a base64 Ed25519
signature over the canonical JSON bytes (object keys are sorted recursively so
the same report always signs to the same bytes). Configure the key with a
Stellar `Keypair` or an `S...` secret string, e.g. from
`SANCTIONS_ORACLE_REPORT_SIGNING_KEY`. `verifyReportSignature(signed, expectedPublicKey?)`
checks the digest and signature and returns `false` for tampered or malformed
input.

```ts
import { Keypair } from '@stellar/stellar-sdk';
import { signReport, verifyReportSignature } from 'sanctions-oracle';

const key = Keypair.fromSecret(process.env.SANCTIONS_ORACLE_REPORT_SIGNING_KEY!);
const signed = signReport(result, key);
if (!verifyReportSignature(signed, key.publicKey())) {
  throw new Error('Sync report signature is invalid');
}
// Store or publish JSON.stringify(signed) as the tamper-evident record.
```

### Example: Chainalysis provider

[`examples/providers/chainalysis.ts`](../examples/providers/chainalysis.ts)
adapts the free Chainalysis sanctions screening API to `SanctionsProvider`
(API key via `CHAINALYSIS_API_KEY`, response mapping, and
`RateLimitedSanctionsProvider` wrapping).

## Using `OpenSanctionsProvider`

`OpenSanctionsProvider` is a built-in provider backed by
[OpenSanctions](https://www.opensanctions.org/), which aggregates many
official sanctions and watchlists (including crypto wallet identifiers)
behind a single API. One provider therefore covers several jurisdictions.

```ts
import { OpenSanctionsProvider, syncSanctionsToDenylist } from 'sanctions-oracle';

const provider = new OpenSanctionsProvider({
  apiKey: process.env.OPENSANCTIONS_API_KEY!, // optional for the public dataset
});

await syncSanctionsToDenylist({ provider, addresses, writer });
```

| Option | Description |
|---|---|
| `apiKey` | OpenSanctions API key, sent as `Authorization: ApiKey <key>`. Defaults to the `OPENSANCTIONS_API_KEY` environment variable. Optional when querying the public dataset. |
| `apiBaseUrl` | Base URL of the OpenSanctions API. Defaults to `https://api.opensanctions.org`. A trailing slash is stripped automatically. |
| `dataset` | Dataset to query (e.g. `default`, `sanctions`, `crypto`). Defaults to `default`. |
| `timeoutMs` | Request timeout in milliseconds. Defaults to `5000`. Implemented via `AbortController`. |
| `fetchImpl` | Injectable `fetch` implementation. Defaults to the global `fetch`. Override in tests to avoid real network I/O. |
| `cache` | Optional `ProviderResultCache` used to memoize per-address lookups (see [Caching provider results](#caching-provider-results-providerresultcache)). |

The provider queries the OpenSanctions `/search/<dataset>` endpoint with the
address as the search term and filters the response to entities that carry a
**Stellar address identifier** (`G...` Stellar account IDs, matched via
`normalizeStellarAddress()`), so hits on unrelated identifiers (names,
other chains' wallets) are ignored. An address is reported as flagged only
when a matching entity is found; `source` is the OpenSanctions entity ID(s)
that matched, or `"opensanctions"` when the API returns no entity IDs.

On non-2xx responses the provider throws an error including the HTTP status
and the address; network failures and timeouts throw a descriptive error that
`syncSanctionsToDenylist`'s retry logic handles. Wrap it in
`RateLimitedSanctionsProvider` and/or `CircuitBreakerSanctionsProvider` for
production use against the hosted API.

## The `SanctionsProvider` interface

```ts
export interface SanctionsProvider {
  checkAddress(address: string): Promise<{ flagged: boolean; source: string }>;
}
```

Implement this to plug in a real data source. For a production-ready starting point, use the built-in {@link RestSanctionsProvider} (see its constructor options for `apiBaseUrl`, `apiKey`, `timeoutMs`, and `fetchImpl`). You can also write a custom implementation — see the {@link SanctionsProvider} interface JSDoc for a minimal example.

A minimal implementation:

```ts
import { SanctionsProvider } from 'sanctions-oracle';

class MyProvider implements SanctionsProvider {
  async checkAddress(address: string) {
    const flagged = await myWatchlistApi.lookup(address);
    return { flagged: Boolean(flagged), source: 'my-watchlist-api' };
  }
}
```

Anything conforming to this interface — a REST client, a cache in front of
multiple upstream lists, a local CSV loader — can be passed to
`syncSanctionsToDenylist` in place of `MockSanctionsProvider`.

## Using `RestSanctionsProvider`

`RestSanctionsProvider` is a reference REST-backed implementation of
`SanctionsProvider` that calls a configurable HTTP endpoint for each
address. It is suitable as a closer-to-production starting point than
`MockSanctionsProvider`.

```ts
import { RestSanctionsProvider, syncSanctionsToDenylist } from 'sanctions-oracle';

const provider = new RestSanctionsProvider({
  apiBaseUrl: 'https://api.watchlist-provider.com',
  apiKey: process.env.WATCHLIST_API_KEY!,
});

await syncSanctionsToDenylist({ provider, addresses, writer });
```

| Option | Description |
|---|---|
| `apiBaseUrl` | Base URL of the watchlist REST API (e.g. `https://api.watchlist-provider.com`). A trailing slash is stripped automatically. |
| `apiKey` | API key sent as a `Bearer` token in the `Authorization` header. |
| `timeoutMs` | Request timeout in milliseconds. Defaults to `5000`. Implemented via `AbortController`. |
| `fetchImpl` | Injectable `fetch` implementation. Defaults to the global `fetch`. Override in tests to avoid real network I/O. |

The provider issues a `GET <apiBaseUrl>/check?address=<address>` request and maps the JSON response to `{ flagged, source }`:

- `flagged` — taken from `response.is_flagged`
- `source` — the `response.lists` array joined by commas, or
  `"external-watchlist-api"` when the list is empty

On non-2xx responses the provider throws an error including the HTTP
status and the address. On network failures or timeouts it throws a
descriptive error message that `syncSanctionsToDenylist`'s retry
logic (see [Resuming an interrupted sync](#resuming-an-interrupted-sync)) can handle.

## Cache and concurrency behavior

`syncSanctionsToDenylist` supports both an optional `cache` (`ProviderResultCache`)
and a `concurrency` limit. When the same address is checked concurrently, the
implementation coalesces duplicate in-flight lookups so only one underlying
`provider.checkAddress(address)` call is issued for that address until the result
is cached or fails. This means a shared cache and a bounded concurrency limit work
well together, and the same address is still treated as a single logical check in
`SyncResult.checked` even if several tasks race.

This is intentionally documented behavior rather than relying on the input array
being de-duplicated in advance; the per-address check is now safe even if a caller
passes the same address multiple times or two tasks reach the same cache miss at
once.

### Caching provider results (`ProviderResultCache`)

Pass a `ProviderResultCache` as `SyncOptions.cache` to skip redundant
`checkAddress` calls for addresses checked recently — useful for frequent
sync jobs over largely-overlapping address sets against a rate-limited API.
Entries expire after a TTL (default **1 hour**, `3_600_000` ms); an optional
second argument caps the number of entries (least-recently-used eviction).

```ts
import { ProviderResultCache, syncSanctionsToDenylist } from 'sanctions-oracle';

// Reuse one cache instance across sync runs.
const cache = new ProviderResultCache(15 * 60_000, 10_000); // 15 min TTL, max 10k entries

await syncSanctionsToDenylist({ provider, addresses, writer, cache });
```

`cache.delete(address)` drops a single stale entry and `cache.clear()`
empties the cache.

### Persistent provider cache across runs

`ProviderResultCache` is in-memory only: every sync run starts cold and
re-fetches every provider in full. To cut provider load and speed up runs
when upstream lists have not changed, use a persistent cache backed by a
`ProviderCacheStore`:

- `FileProviderCacheStore(path)` — stores entries as JSON alongside the
  checkpoint file. Writes are atomic (written to `<path>.tmp`, then renamed),
  and a corrupt or truncated file is moved aside to
  `<path>.corrupt-<timestamp>` with a warning instead of crashing the sync.
- `RedisProviderCacheStore({ client, prefix? })` — stores entries in Redis
  under `<prefix>:<provider>:<address>` keys with a TTL.

```ts
import {
  FileProviderCacheStore,
  PersistentProviderCache,
  syncSanctionsToDenylist,
} from 'sanctions-oracle';

const cache = new PersistentProviderCache({
  store: new FileProviderCacheStore('./.sanctions-cache.json'),
  ttlMs: 6 * 60 * 60_000, // 6 hours (default: 1 hour)
});

await syncSanctionsToDenylist({ provider, addresses, writer, cache });
```

| Option | Default | Description |
|---|---|---|
| `store` | — | Backing `ProviderCacheStore` (`FileProviderCacheStore` or `RedisProviderCacheStore`). |
| `ttlMs` | `3_600_000` | How long a cached result stays valid. Entries older than the TTL are re-fetched. |
| `providerId` | provider name | Cache key namespace, so several providers can share one store. |

**Conditional requests.** Where a provider supports it (e.g.
`OpenSanctionsProvider` and `RestSanctionsProvider`), the cache stores the
response `ETag` / `Last-Modified` header alongside the result and sends it
back as `If-None-Match` / `If-Modified-Since` on the next run. A `304 Not
Modified` response refreshes the entry's TTL without re-downloading the body.

**From the CLI**, the persistent cache is enabled by default at
`--cache-file <path>` (default `.sanctions-cache.json`, next to the
checkpoint file). Pass `--cache-ttl <ms>` to change the TTL and
`--no-cache` to disable the persistent cache entirely for a run (useful for
one-off audits that must see fresh provider data).

### Concurrency and progress logging

| Option | Default | Description |
|---|---|---|
| `concurrency` | unbounded | Maximum number of in-flight `provider.checkAddress` calls. Set it to avoid overwhelming a rate-limited upstream API. |
| `progressInterval` | `100` | Emit a `Progress: <checked>/<total> addresses checked` log every N addresses. Requires `logger`. |

```ts
await syncSanctionsToDenylist({
  provider,
  addresses,
  writer,
  concurrency: 5,
  logger,
  progressInterval: 500,
});
```

## Rate limiting with `RateLimitedSanctionsProvider`

`RateLimitedSanctionsProvider` wraps any `SanctionsProvider` and adds
429-aware truncated exponential backoff (with jitter) plus optional
concurrency limiting — intended for commercial watchlist APIs such as
Chainalysis, Elliptic, or TRM Labs that enforce per-key rate limits.

```ts
import { RateLimitedSanctionsProvider, syncSanctionsToDenylist } from 'sanctions-oracle';
import { MyRestProvider } from './myRestProvider';

const provider = new RateLimitedSanctionsProvider(new MyRestProvider(), {
  maxRetries:  5,       // give up after 5 attempts (default: 4)
  baseDelayMs: 500,     // first back-off window in ms (default: 250)
  maxDelayMs:  30_000,  // cap individual delay at 30 s (default: 16 000)
  concurrency: 3,       // at most 3 in-flight requests (default: unlimited)
});

await syncSanctionsToDenylist({ provider, addresses, writer });
```

Backoff: `delay = min(baseDelayMs × 2^attempt, maxDelayMs) + jitter [0, baseDelayMs)`.
After `maxRetries` attempts the last error is re-thrown.

**`concurrency` here vs. `SyncOptions.concurrency`:** the wrapper's
`concurrency` only limits calls that are actually issued in parallel. If
`syncSanctionsToDenylist` runs with its default (sequential) concurrency, the
wrapper's limit has no effect. When you raise `SyncOptions.concurrency`, the
wrapper's `concurrency` acts as a tighter cap on requests reaching the
upstream API — useful when the same wrapped provider is shared across
several concurrent sync jobs.

## Metrics and tracing

`syncSanctionsToDenylist` accepts optional `metrics` and `tracer` options.
Both default to no-op implementations with zero overhead.

- `metrics` — a Prometheus-compatible `MetricsRegistry` recording a
  per-phase/outcome counter and a latency histogram.
- `tracer` — an OpenTelemetry-compatible `DefaultTracer` that emits one span
  per operation to a pluggable `exporter`. Stellar addresses are **not**
  attached to spans unless `redactPayload: false` is set on the tracer.

Tracked phases: `address_check` (each `provider.checkAddress` call) and
`denylist_write` (each `add_to_denylist` submission).

```ts
import { MetricsRegistry, DefaultTracer, syncSanctionsToDenylist } from 'sanctions-oracle';

const metrics = new MetricsRegistry();
const tracer = new DefaultTracer({ exporter: async (span) => console.log(span) });

await syncSanctionsToDenylist({ provider, addresses, writer, metrics, tracer });

// Serve this from your /metrics endpoint.
console.log(metrics.expose());
```

Sample `expose()` output:

```
# HELP sanctions_oracle_requests_total Total requests by phase and outcome
# TYPE sanctions_oracle_requests_total counter
sanctions_oracle_requests_total{phase="address_check",outcome="success"} 42
sanctions_oracle_requests_total{phase="denylist_write",outcome="success"} 3
# HELP sanctions_oracle_duration_ms Histogram of phase durations (ms)
# TYPE sanctions_oracle_duration_ms histogram
sanctions_oracle_duration_ms_bucket{phase="address_check",le="100"} 40
...
```

### Provider freshness gauge

Pass the same registry to `ProviderRegistry` (used as the sync `provider`) to
record a per-provider gauge of the last successful fetch time:

```ts
const metrics = new MetricsRegistry();
const registry = new ProviderRegistry({ policy: 'any-flag-wins', metrics });
registry.register('ofac-style', ofacProvider);

await syncSanctionsToDenylist({ provider: registry, addresses, writer, metrics });
// sanctions_oracle_provider_last_success_timestamp_seconds{provider="ofac-style"} 1764000000.000
```

Failures never advance the timestamp. Example Prometheus alert rule for stale
provider data:

```yaml
groups:
  - name: sanctions-oracle-provider-freshness
    rules:
      - alert: SanctionsProviderDataStale
        expr: time() - sanctions_oracle_provider_last_success_timestamp_seconds{provider=~".+"} > 3600
        for: 10m
        labels:
          severity: page
        annotations:
          summary: "Sanctions provider {{ $labels.provider }} has not fetched successfully in over 1h"
```

## Running multiple providers with `ProviderRegistry`

Real deployments often want to check an address against more than one
source at once (e.g. an OFAC-style list, a regional list, and an internal
denylist) rather than a single `SanctionsProvider`. `ProviderRegistry` holds
several providers, queries all of them, and resolves disagreements according
to a configurable policy. It implements `SanctionsProvider` itself, so it's
a drop-in replacement anywhere a single provider is expected — including
`syncSanctionsToDenylist`:

```ts
import { ProviderRegistry, syncSanctionsToDenylist } from 'sanctions-oracle';

const registry = new ProviderRegistry({ policy: 'any-flag-wins' });
registry.register('ofac-style', ofacProvider);
registry.register('regional-list', regionalProvider);
registry.register('internal-denylist', internalProvider);

await syncSanctionsToDenylist({ provider: registry, addresses, writer });
```

Supported conflict-resolution policies: `'any-flag-wins'` (flagged if any
provider flags it), `'majority-vote'` (flagged if a majority of responding
providers flag it, with a configurable tie-break), and
`'priority-override'` (the highest-priority registered provider's answer
wins outright). See
[`docs/provider-registry-design.md`](./docs/provider-registry-design.md)
for the full design, including how provider errors are handled.

## Configuration

Copy the root [`.env.example`](../.env.example) to `.env` at the repo root and
fill in the `sanctions-oracle` variables before running a live sync:

| Variable | CLI flag equivalent | Description |
|---|---|---|
| `STELLAR_RPC_URL` | `--rpc-url` | Soroban RPC endpoint |
| `STELLAR_NETWORK_PASSPHRASE` | `--network-passphrase` | Must match the network the RPC endpoint serves |
| `DENYLIST_GATE_CONTRACT_ID` | `--contract-id` | Deployed `denylist-gate` contract to write flagged addresses into |
| `SANCTIONS_ORACLE_SECRET_KEY` | `--secret-key` | Signing keypair that funds and signs denylist transactions (preferred over the CLI flag, which is visible in shell history) |
| `OPENSANCTIONS_API_KEY` | `--opensanctions-api-key` | API key for `OpenSanctionsProvider` (optional for the public dataset) |

See the comments in `.env.example` for allowed values and testnet guidance.

Dry-run mode (`--dry-run`) does not require `DENYLIST_GATE_CONTRACT_ID` or
`SANCTIONS_SOURCE_SECRET` — it only logs planned calls without touching the network.

## End-to-end example: RestSanctionsProvider with syncSanctionsToDenylist

This example shows how to wire the built-in `RestSanctionsProvider`
with `syncSanctionsToDenylist` to check a list of addresses against
a watchlist REST API and submit flagged ones to a denylist contract:

```ts
import {
  RestSanctionsProvider,
  syncSanctionsToDenylist,
  createRpcDenylistWriter,
} from 'sanctions-oracle';
import { Keypair } from '@stellar/stellar-sdk';

// 1. Create a REST-backed provider
const provider = new RestSanctionsProvider({
  apiBaseUrl: 'https://api.watchlist-provider.com',
  apiKey: process.env.WATCHLIST_API_KEY!,
});

// 2. Create a writer that submits to your denylist contract
const writer = createRpcDenylistWriter({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  contractId: 'CABCDEF...',
  sourceKeypair: Keypair.fromSecret(process.env.SECRET_KEY!),
});

// 3. Sync: check addresses and write flagged ones to denylist
const result = await syncSanctionsToDenylist({
  provider,
  addresses: ['GABC...', 'GDEF...'],
  writer,
  dryRun: false,
});

console.log(`Checked ${result.checked}, flagged ${result.flagged.length}, wrote ${result.written.length}`);
```

## Local / testnet walkthrough

This section walks through everything needed to run a live (non-dry-run) sync against a local or public Soroban testnet: funding an account, deploying the `denylist-gate` contract, and obtaining the `--rpc-url`, `--contract-id`, and `--secret-key` values the CLI requires.

### Prerequisites

- [Node.js ≥ 20](https://nodejs.org/)
- [Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/cli/stellar-cli) — install with:
  ```sh
  cargo install --locked stellar-cli --features opt
  ```
  Or via the pre-built binaries on the [releases page](https://github.com/stellar/stellar-cli/releases).
- (Optional) [Docker](https://www.docker.com/) — only needed if you want a fully local network instead of the public testnet.

### Option A — Public Stellar testnet (quickest)

The Stellar Development Foundation runs a free, public Soroban-compatible testnet. No local Docker setup required.

```
RPC URL:            https://soroban-testnet.stellar.org
Network passphrase: Test SDF Network ; September 2015
```

#### 1. Generate a funded account

```sh
# Generate a new keypair
stellar keys generate --global alice --network testnet

# Print the secret key (keep this safe — treat it like a password)
stellar keys show alice

# The public key / address
stellar keys address alice
```

Friendbot automatically funds any newly generated testnet keypair when you use `--network testnet` with the Stellar CLI. If you created the keypair another way, fund it manually:

```sh
curl "https://friendbot.stellar.org/?addr=$(stellar keys address alice)"
```

Verify the account exists and has a balance:

```sh
stellar account balances --account-id $(stellar keys address alice) --network testnet
```

#### 2. Deploy the `denylist-gate` contract

> The `denylist-gate` Soroban contract lives in the [compliance-primitives](https://github.com/stellar-compliance-kit/compliance-primitives) repo. Clone it and build the `.wasm` first:
>
> ```sh
> git clone https://github.com/stellar-compliance-kit/compliance-primitives
> cd compliance-primitives
> cargo build --release --target wasm32-unknown-unknown
> ```
>
> The compiled artifact will be at something like
> `target/wasm32-unknown-unknown/release/denylist_gate.wasm`.

Deploy the contract to testnet and capture the contract ID:

```sh
CONTRACT_ID=$(stellar contract deploy \
  --wasm path/to/denylist_gate.wasm \
  --source alice \
  --network testnet)

echo "Contract ID: $CONTRACT_ID"
```

The CLI prints the contract ID (a `C…` address). Keep it — this is your `--contract-id` value.

#### 3. Build the CLI

From inside the `sanctions-oracle` package:

```sh
npm install
npm run build
```

#### 4. Prepare an addresses file

Create a JSON file containing the Stellar addresses you want to check:

```json
["GABC...", "GDEF..."]
```

```sh
echo '["GABC...","GDEF..."]' > addresses.json
```

#### 5. Run a live sync

```sh
node dist/sync.js \
  --addresses ./addresses.json \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --contract-id "$CONTRACT_ID" \
  --secret-key "$(stellar keys show alice)"
```

The CLI submits one `add_to_denylist(address)` transaction per flagged address and prints a JSON summary, for example:

```json
{
  "checked": 2,
  "flagged": ["GABC..."],
  "written": ["GABC..."],
  "failed": [],
  "invalid": [],
  "skipped": [],
  "dryRun": false
}
```

---

### Option B — Fully local network (no public testnet)

Use `stellar network start` (backed by Docker) to run an isolated local environment:

```sh
# Start a local Stellar/Soroban node (runs in the background)
stellar network start local

# The local RPC endpoint and passphrase
#   RPC URL:            http://localhost:8000/soroban/rpc
#   Network passphrase: Standalone Network ; February 2017
```

Generate and fund a local account:

```sh
stellar keys generate --global alice --network local

# Friendbot for the local network
curl "http://localhost:8000/friendbot?addr=$(stellar keys address alice)"
```

Deploy and run exactly as in Option A, substituting:

```sh
--rpc-url http://localhost:8000/soroban/rpc \
--network-passphrase "Standalone Network ; February 2017"
```

Stop the local node when done:

```sh
stellar network stop local
```

---

### Quick-reference: values at a glance

| Flag | Public testnet | Local network |
|---|---|---|
| `--rpc-url` | `https://soroban-testnet.stellar.org` | `http://localhost:8000/soroban/rpc` |
| `--network-passphrase` | `Test SDF Network ; September 2015` | `Standalone Network ; February 2017` |
| `--contract-id` | output of `stellar contract deploy …` | output of `stellar contract deploy …` |
| `--secret-key` | output of `stellar keys show <name>` | output of `stellar keys show <name>` |

---

## Running the sync script

Once built (`npm run build`), the sync script is available as the
`sanctions-sync` CLI bin, or can be run directly with `node dist/sync.js`.

It reads a JSON file containing an array of candidate addresses to check
(in a real deployment this list might come from a chain scan or an
existing account list — the CLI takes it as a plain file for simplicity):

```json
[
  "GABC...",
  "GDEF..."
]
```

### Insomnia Collection

For a complete interactive reference of the sync script's CLI flags and
expected JSON input format, import [`insomnia_collection.json`](./insomnia_collection.json)
into [Insomnia](https://insomnia.rest/) or another API client. The collection includes:

- **Dry-run example** — Check addresses without submitting transactions
- **Live sync example** — Submit transactions to a Soroban contract
- **JSON schema documentation** — Expected addresses file format
- **CLI flags reference** — Complete parameter documentation

### View CLI flags

To see a summary of all available flags and examples:

```sh
node dist/sync.js --help
```

or the short form:

```sh
node dist/sync.js -h
```

### Dry-run against testnet (no transactions submitted)

```sh
node dist/sync.js --addresses ./addresses.json --dry-run
```

This checks every address against the (mock) provider and logs each
planned `add_to_denylist(address)` call, without calling the writer at
all.

### Live sync

```sh
node dist/sync.js \
  --addresses ./addresses.json \
  --contract-id CABCDEF... \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --secret-key SABCDEF...
```

This builds, signs, and submits one `add_to_denylist` invocation per
flagged address using `@stellar/stellar-sdk`'s `Contract`,
`TransactionBuilder`, and `rpc.Server`.

### Fee estimate in dry-run

Pass `--contract-id`, `--rpc-url`, `--network-passphrase` and the secret key
together with `--dry-run` to simulate one representative `add_to_denylist`
transaction (nothing is signed or submitted). The fee is multiplied by the
number of pending writes and reported both in the log output and as
`feeEstimate` (`pendingWrites`, `perTxFeeStroops`, `totalFeeStroops`,
`totalFeeXlm`) in the JSON report. A simulation failure is reported as
`feeEstimate.error` and does not fail the dry-run. Programmatically, pass
`feeEstimator: createRpcFeeEstimator({...})` to `syncSanctionsToDenylist`.

### Scheduled syncs

Run the CLI with `--every <duration>` for a built-in scheduler, e.g.
`--every 15m --jitter 1m`. Each tick adds a random delay of up to the jitter
amount to avoid synchronized thundering herds, and an exclusive lock file
(prevent overlapping runs); a tick that finds the lock held is skipped. The
default lock lives in the OS temp directory per user; set `--lock-file <path>`
or `SANCTIONS_ORACLE_SCHEDULER_LOCK` to share it across replicas. Programmatic
callers can use `runScheduler({ everyMs, jitterMs, run })`.

See [`docs/deploy/`](../docs/deploy/README.md) for a Kubernetes CronJob and a
systemd service + timer; the Helm chart in [`charts/sanctions-oracle`](../charts/sanctions-oracle)
uses the CronJob approach.

## Troubleshooting

- **`addToDenylist should not be called in dry-run mode` error** — This
  error occurs when the dry-run writer stub is used outside the intended
  CLI path (e.g., when calling `syncSanctionsToDenylist` programmatically
  with `dryRun: true` but accidentally providing a real writer). This is
  a deliberate guard to prevent accidental contract modifications. Ensure
  that when `dryRun: true`, you pass a stub writer (as the CLI does) that
  never actually submits transactions.
- **RPC url unreachable / request timeout** — verify `--rpc-url` is
  reachable from where you're running the script (e.g.
  `curl <rpc-url>`), and that you're not pointed at a local/private RPC
  endpoint from an environment that can't reach it.
- **Wrong network passphrase** — a `--network-passphrase` that doesn't
  match the network the RPC endpoint actually serves will cause
  transaction build or submission to fail (signature/hash mismatches,
  or the network rejecting the transaction). Double check you're using
  the testnet passphrase against a testnet RPC endpoint, and the
  pubnet/mainnet passphrase against a pubnet RPC endpoint.
- **Insufficient XLM balance for fees** — the account behind
  `--secret-key` needs enough XLM to cover the transaction fee (and to
  be funded/exist on the target network at all). Fund it via
  [friendbot](https://friendbot.stellar.org/) on testnet.
- **Contract not found** — a `--contract-id` that's misspelled, or that
  refers to a contract not deployed on the network your `--rpc-url`
  points at, will fail when the transaction is simulated/prepared.
  Double check the contract ID and that it's deployed on the same
  network you're targeting.
- **Sequence number errors (`tx_bad_seq` or similar)** — the error
  message typically includes `bad sequence` or an HTTP 400 with
  `transaction failed` during `sendTransaction`. This happens when the
  source account's sequence number in the transaction doesn't match what
  the network expects. Common causes:
  - The source account is being used by another process or script
    simultaneously (e.g. another sync run, a bot, or a manual wallet
    transaction), causing sequence numbers to drift.
  - A previous transaction from the same account hasn't been fully
    ingested by the network yet before the next one is submitted.

  **Fix:** ensure only one instance of the sync script runs against a
  given source account at a time. If you need to run concurrent syncs,
  use separate source accounts. If you're submitting many transactions
  in a loop (one per flagged address), add a small delay between
  submissions or poll `server.getTransaction(hash)` and wait for
  `status === 'SUCCESS'` before submitting the next one.
- **Rate limiting from the RPC endpoint (HTTP 429 or `ECONNRESET`)** —
  public RPC endpoints (including `https://soroban-testnet.stellar.org`)
  often enforce rate limits. Symptoms include:
  - `HTTP 429 Too Many Requests` responses.
  - Connection resets (`ECONNRESET`, `socket hang up`) mid-sync when
    submitting many transactions in quick succession.
  - Requests hanging or timing out after a batch of successful calls.

  **Fix:** first run a `--dry-run` to confirm that address checking
  works independently of submission throughput issues. Then add a
  delay between transaction submissions (e.g. 1–2 seconds) to stay
  within rate limits. For production workloads, consider using a
  dedicated RPC provider with higher rate limits, or self-hosting an
  RPC node.
- **Clock skew causing transaction submission failures** — if the local
  machine's clock is significantly out of sync with the Stellar network,
  transactions may be rejected because their time bounds don't align
  with the current ledger close time. The error may appear as a generic
  `sendTransaction` failure or a `transaction failed` status with no
  obvious explanation in the result codes.

  **Fix:** synchronize your system clock with NTP. On most Linux
  systems: `sudo ntpdate -u pool.ntp.org` or `sudo timedatectl
  set-ntp true`. On macOS, ensure "Set date and time automatically" is
  enabled in System Settings. A clock drift of more than 30 seconds is
  likely to cause issues.

## Related

- Root repo [README](../README.md)
- [compliance-primitives](https://github.com/stellar-compliance-kit/compliance-primitives) —
  the Soroban contracts (including `denylist-gate`) this package talks to.

## Circuit breaker

Wrap any provider with `CircuitBreakerSanctionsProvider` so a dead upstream fails fast instead of every address waiting out the full retry cycle. It composes with `RateLimitedSanctionsProvider` and `ProviderRegistry`.

```ts
const provider = new CircuitBreakerSanctionsProvider(
  new RateLimitedSanctionsProvider(rest),
  { failureThreshold: 5, cooldownMs: 30_000, name: 'rest' },
);
provider.renderPrometheus(); // provider_circuit_state{provider="rest"} 0|1|2 (closed|half-open|open)
```

## Pluggable signer (KMS/HSM)

`createRpcDenylistWriter` accepts any `Signer` (`{ publicKey(): string; sign(txHash: Buffer): Promise<Buffer> }`) via `signer` or `sourceKeypair`. Passing a `Keypair` keeps working unchanged (it is wrapped in `KeypairSigner`).

Example AWS KMS signer (Ed25519 key, `@aws-sdk/client-kms`):

```ts
import { KMSClient, SignCommand } from '@aws-sdk/client-kms';
import type { Signer } from 'sanctions-oracle';

const kms = new KMSClient({});
const kmsSigner: Signer = {
  publicKey: () => process.env.ORACLE_PUBLIC_KEY!, // G... address of the KMS key
  async sign(txHash) {
    const { Signature } = await kms.send(
      new SignCommand({
        KeyId: process.env.ORACLE_KMS_KEY_ID!,
        Message: txHash,
        MessageType: 'RAW',
        SigningAlgorithm: 'ED25519_SHA_512',
      }),
    );
    return Buffer.from(Signature!);
  },
};

const writer = createRpcDenylistWriter({ rpcUrl, networkPassphrase, contractId, signer: kmsSigner });
```

## Fee-bump transactions

Set `feeSource` (a `Keypair` or `Signer`) on the writer, or `SANCTIONS_ORACLE_FEE_SOURCE_SECRET_KEY` for the CLI, and each transaction is wrapped in a `FeeBumpTransaction` paid by that account. The oracle key then only authorizes the call and needs no XLM for fees. Dry-run never builds or submits transactions.

## Max duration

`SyncOptions.maxDurationMs` / `--max-duration <ms>` sets a hard deadline. When it elapses no new checks start, in-flight checks finish, flagged addresses are written and checkpointed, and the result reports `deadlineExceeded: true` plus `unprocessed`. The CLI then exits with code **3** (`EXIT_CODE_DEADLINE_EXCEEDED`).
