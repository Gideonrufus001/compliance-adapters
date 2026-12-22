/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { rpc } from '@stellar/stellar-sdk';
import { type EventDecodeMode, decodeScValToJson, decodeTopicToString } from './decode';
import { type AnyMetricsRegistry, NoopMetricsRegistry } from './metrics';

/**
 * Raised when the requested cursor/startLedger points at history the RPC node
 * has already pruned (i.e. it falls outside the node's retention window).
 * Retrying the same request can never succeed, so the listener stops (or, with
 * `onGap: 'skipToOldest'`, resumes from `oldestAvailable`).
 */
export class CursorOutOfRangeError extends Error {
  readonly requested: string | number | undefined;
  readonly oldestAvailable: number | undefined;

  constructor(
    requested: string | number | undefined,
    oldestAvailable: number | undefined,
    cause?: unknown,
  ) {
    super(
      `horizon-listener: requested ${requested ?? 'position'} is outside the RPC retention window` +
        (oldestAvailable != null ? ` (oldest available ledger: ${oldestAvailable})` : ''),
    );
    this.name = 'CursorOutOfRangeError';
    this.requested = requested;
    this.oldestAvailable = oldestAvailable;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * Raised when the requested `startLedger` (or cursor ledger) is ahead of the
 * latest ledger known to the RPC node. This is a configuration error, not a
 * retention gap: retrying or skipping to `oldestAvailable` would replay the
 * whole retention window, so the listener fails fast instead.
 */
export class StartLedgerAheadOfNetworkError extends Error {
  readonly requested: string | number | undefined;
  readonly latestLedger: number | undefined;

  constructor(
    requested: string | number | undefined,
    latestLedger: number | undefined,
    cause?: unknown,
  ) {
    super(
      `horizon-listener: requested ${requested ?? 'position'} is ahead of the network` +
        (latestLedger != null ? ` (latest ledger: ${latestLedger})` : ''),
    );
    this.name = 'StartLedgerAheadOfNetworkError';
    this.requested = requested;
    this.latestLedger = latestLedger;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

const OUT_OF_RANGE_PATTERN =
  /out of range|ledger range|outside (of )?the (retention|ledger)|pruned|older than the oldest/i;

/**
 * Extracts the ledger sequence encoded in a cursor (`<ledger>-<index>`), if any.
 */
function ledgerFromCursor(cursor: string | number | undefined): number | undefined {
  if (typeof cursor === 'number') return cursor;
  if (typeof cursor !== 'string') return undefined;
  const match = /^(\d+)-/.exec(cursor);
  return match ? Number(match[1]) : undefined;
}

/**
 * Converts a Soroban RPC "out of range" error into a
 * {@link CursorOutOfRangeError} (cursor/startLedger too old) or a
 * {@link StartLedgerAheadOfNetworkError} (requested ledger above the latest
 * ledger in the RPC's reported range); returns undefined for any other error.
 */
export function toCursorOutOfRangeError(
  err: unknown,
  requested: string | number | undefined,
): CursorOutOfRangeError | StartLedgerAheadOfNetworkError | undefined {
  if (err instanceof CursorOutOfRangeError || err instanceof StartLedgerAheadOfNetworkError) {
    return err;
  }
  const e = err as {
    message?: unknown;
    code?: unknown;
    response?: { data?: { error?: { message?: unknown } } };
  };
  const message = String(e?.response?.data?.error?.message ?? e?.message ?? err ?? '');
  if (!OUT_OF_RANGE_PATTERN.test(message)) return undefined;
  const range = /(\d+)\s*-\s*(\d+)/.exec(message);
  const oldest = range ? Number(range[1]) : undefined;
  const latest = range ? Number(range[2]) : undefined;
  const requestedLedger = ledgerFromCursor(requested);
  if (latest != null && requestedLedger != null && requestedLedger > latest) {
    return new StartLedgerAheadOfNetworkError(requested, latest, err);
  }
  return new CursorOutOfRangeError(requested, oldest, err);
}

/**
 * A normalised representation of a single Soroban contract event as returned
 * by the Soroban RPC `getEvents` endpoint.
 *
 * Field shapes are derived from the Stellar SDK's `rpc.Server.getEvents`
 * response. Only the fields needed by the listener pipeline are surfaced here;
 * the rest are intentionally dropped so downstream code isn't coupled to every
 * SDK version's response shape.
 */
export interface RawContractEvent {
  /**
   * Opaque, globally-unique event identifier assigned by the Soroban RPC
   * node. Formatted as `<ledger_sequence>-<event_index>` (e.g.
   * `"4611686018427388004-1"`). Safe to use as a pagination cursor — passing
   * it back as the `cursor` argument to {@link EventSource.getEvents} will
   * resume the stream from the event that immediately follows this one.
   */
  id: string;

  /**
   * The `C…` StrKey-encoded Soroban contract address that emitted the event.
   * Useful for routing events to the correct handler when a single listener
   * subscribes to multiple contracts.
   */
  contractId: string;

  /**
   * The ledger sequence number in which this event was included. Monotonically
   * increasing; can be used to track the highest processed ledger and choose a
   * safe `startLedger` value on restart.
   */
  ledger: number;

  /**
   * Ordered list of topic segments that categorise the event. Each element is
   * the result of calling `String()` on the raw SDK topic value, which
   * serialises Soroban `ScVal` topic entries as their human-readable string
   * representation (e.g. `"SymbolSmall(add)"`, `"Address(G…)"`) rather than
   * raw bytes. Consumers that need the original `ScVal` structure should parse
   * these strings or extend this interface to carry the raw SDK value instead.
   */
  topic: string[];

  /**
   * The event's data payload as emitted by the contract. The shape depends
   * entirely on the emitting contract and event type; callers must narrow this
   * with a type guard or cast after inspecting `topic` to determine the event
   * kind.
   */
  value: unknown;
}

/**
 * The seam the listener pipeline depends on for fetching contract events.
 * Implement this interface to plug in a custom transport (e.g. a mock in tests
 * or a caching proxy) instead of {@link RpcEventSource}.
 *
 * @example
 * ```ts
 * const source: EventSource = {
 *   async getEvents(cursor) {
 *     return { events: [], nextCursor: cursor ?? '' };
 *   },
 * };
 * const { events, nextCursor } = await source.getEvents(undefined);
 * ```
 */
export interface EventSource {
  /**
   * Fetches the next page of contract events.
   *
   * @param cursor - Opaque cursor from a previous call's `nextCursor`, or
   *   `undefined` to start from the configured `startLedger`.
   * @returns The page of events, the cursor to resume from, and optionally the
   *   latest ledger known to the RPC node.
   *
   * @example
   * ```ts
   * const page = await source.getEvents(undefined);
   * const next = await source.getEvents(page.nextCursor);
   * ```
   */
  getEvents(
    cursor: string | undefined,
  ): Promise<{ events: RawContractEvent[]; nextCursor: string; latestLedger?: number }>;
  /**
   * Optional: restart from `ledger` on the next cursor-less call. Used by the
   * listener's `onGap: 'skipToOldest'` recovery after a retention gap.
   */
  resetToLedger?(ledger: number): void;
}

export interface RpcEventSourceOptions {
  /** Single RPC endpoint. Either `rpcUrl` or `rpcUrls` is required. */
  rpcUrl?: string;
  /**
   * Ordered list of RPC endpoints for failover. The first entry is the
   * primary; after `failoverAfter` consecutive failures the source rotates to
   * the next URL (the listener's cursor is kept, so no events are skipped).
   */
  rpcUrls?: string[];
  /** Consecutive failures on one URL before rotating to the next. @default 3 */
  failoverAfter?: number;
  /** How long to stay on a fallback before retrying the primary. @default 60000 */
  primaryCooldownMs?: number;
  /** Called whenever the active URL changes. */
  onFailover?: (from: string, to: string) => void;
  /** Records an `rpc_failover` counter increment on every rotation. */
  metrics?: AnyMetricsRegistry;
  networkPassphrase: string;
  contractIds: string[];
  // Soroban RPC requires a starting ledger for the very first (cursor-less)
  // call; callers should pass a recent ledger they know is within the RPC's
  // retention window (commonly ~24h / 17,280 ledgers). Left undefined, the
  // first cursor-less getEvents call throws a descriptive error rather than
  // falling back to ledger 0, which real RPC nodes reject.
  startLedger?: number;
  /**
   * Timeout in milliseconds for each RPC `getEvents` call. If the call takes
   * longer than this, it is rejected with an error and the listener can retry
   * or fail over.
   *
   * Defaults to `30000` (30 seconds) so a node that accepts the connection but
   * never answers cannot hang the listener indefinitely.
   *
   * Pass `0` or `Infinity` to disable the timeout entirely (the request then
   * relies on the SDK/transport's own timeout, if any).
   */
  timeoutMs?: number;
  /**
   * 'none' (default): topics are `String()`-ed and `value` is the raw SDK
   * ScVal. 'native': `scValToNative` is applied to topics and value, encoded
   * JSON-safely (bigint as decimal string, bytes as hex), so consumers and
   * webhook receivers don't need stellar-sdk. Non-string topic segments are
   * JSON-encoded so `topic` stays `string[]`.
   */
  decode?: EventDecodeMode;
  /**
   * Optional topic filters passed through to Soroban RPC `getEvents`. Each
   * filter is an array of 1-4 topic segments (base64 XDR `ScVal` strings),
   * where `*` matches any single segment. Events matching any filter are
   * returned. Left undefined, all topics are returned.
   */
  topics?: string[][];
  /**
   * Which event types to request: `contract` (default), `system`,
   * `diagnostic`, or `all` (no type restriction).
   */
  eventType?: RpcEventType;
  /**
   * Page size sent as `pagination.limit` on every getEvents request. Must be
   * an integer between 1 and 10000 (the range Soroban RPC accepts). Left
   * undefined, the RPC default is used.
   */
  limit?: number;
}

export type RpcEventType = 'contract' | 'system' | 'diagnostic' | 'all';

const EVENT_TYPES: readonly RpcEventType[] = ['contract', 'system', 'diagnostic', 'all'];

/** Default per-request timeout for RPC `getEvents` calls (30 seconds). */
const DEFAULT_TIMEOUT_MS = 30_000;

// Real Soroban RPC request/response shapes vary slightly by SDK minor version and
// require live network access to validate, so this class is intentionally kept out
// of the unit test suite (EventSource above is the seam the rest of the package
// depends on instead) and only needs to compile and behave reasonably. Request/
// response types are derived structurally from `server.getEvents` itself rather
// than naming the SDK's exported type, so this keeps compiling across minor
// SDK versions that rename or relocate that type.
type GetEventsRequest = Parameters<rpc.Server['getEvents']>[0];
type GetEventsResponse = Awaited<ReturnType<rpc.Server['getEvents']>>;

/**
 * {@link EventSource} implementation backed by the Soroban RPC `getEvents`
 * endpoint, with optional multi-endpoint failover, request timeouts, and
 * native ScVal decoding.
 *
 * @example
 * ```ts
 * const source = new RpcEventSource({
 *   rpcUrl: 'https://soroban-testnet.stellar.org',
 *   networkPassphrase: Networks.TESTNET,
 *   contractIds: ['CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM'],
 *   startLedger: 1000,
 * });
 * const { events, nextCursor } = await source.getEvents(undefined);
 * ```
 *
 * @example
 * ```ts
 * // Failover across two endpoints with native decoding.
 * const source = new RpcEventSource({
 *   rpcUrls: ['https://primary.example.org', 'https://fallback.example.org'],
 *   failoverAfter: 3,
 *   networkPassphrase: Networks.TESTNET,
 *   contractIds: ['CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM'],
 *   startLedger: 1000,
 *   decode: 'native',
 * });
 * ```
 */
export class RpcEventSource implements EventSource {
  private readonly options: RpcEventSourceOptions;
  private readonly rpcUrls: string[];
  private readonly servers = new Map<string, rpc.Server>();
  private readonly metrics: AnyMetricsRegistry;
  private startLedger: number | undefined;
  private urlIndex = 0;
  private consecutiveFailures = 0;
  private failedOverAt = 0;
  private stopped = false;
  private readonly stopController = new AbortController();

  constructor(options: RpcEventSourceOptions) {
    this.rpcUrls = options.rpcUrls?.length
      ? options.rpcUrls
      : options.rpcUrl
        ? [options.rpcUrl]
        : [];
    if (this.rpcUrls.length === 0) {
      throw new Error(
        'horizon-listener: RpcEventSource requires `rpcUrl` or a non-empty `rpcUrls` array',
      );
    }
    this.metrics = options.metrics ?? new NoopMetricsRegistry();
    this.startLedger = options.startLedger;
    if (options.contractIds.length === 0) {
      throw new Error(
        'horizon-listener: RpcEventSource requires at least one contract ID (contractIds array cannot be empty)',
      );
    }
    if (options.contractIds.length > MAX_CONTRACT_IDS) {
      throw new Error(
        `horizon-listener: RpcEventSource supports at most ${MAX_CONTRACT_IDS} contract IDs ` +
          `(${MAX_FILTERS_PER_REQUEST} filters x ${MAX_CONTRACT_IDS_PER_FILTER} contract IDs per filter); ` +
          `received ${options.contractIds.length}. Split the listener across multiple instances.`,
      );
    }
    if (options.limit !== undefined) {
      if (
        typeof options.limit !== 'number' ||
        !Number.isInteger(options.limit) ||
        options.limit < MIN_PAGE_LIMIT ||
        options.limit > MAX_PAGE_LIMIT
      ) {
        throw new Error(
          `horizon-listener: RpcEventSource invalid limit "${String(options.limit)}" ` +
            `(expected an integer between ${MIN_PAGE_LIMIT} and ${MAX_PAGE_LIMIT})`,
        );
      }
    }
    if (options.topics !== undefined) {
      if (!Array.isArray(options.topics)) {
        throw new Error(
          'horizon-listener: RpcEventSource `topics` must be an array of topic filters',
        );
      }
      options.topics.forEach((filter, i) => {
        if (
          !Array.isArray(filter) ||
          filter.length === 0 ||
          filter.length > 4 ||
          !filter.every((segment) => typeof segment === 'string' && segment.length > 0)
        ) {
          throw new Error(
            `horizon-listener: RpcEventSource invalid topic filter at index ${i} ` +
              '(expected 1-4 non-empty string segments; use "*" as a wildcard)',
          );
        }
      });
    }
    if (options.eventType !== undefined && !EVENT_TYPES.includes(options.eventType)) {
      throw new Error(
        `horizon-listener: RpcEventSource invalid eventType "${String(options.eventType)}" ` +
          `(expected one of ${EVENT_TYPES.join(', ')})`,
      );
    }
    this.options = options;
  }

  /**
   * Builds the `filters` array sent with every getEvents request. Contract IDs
   * are chunked into groups of at most 5, one filter per group (Soroban RPC
   * accepts at most 5 contract IDs per filter and 5 filters per request).
   *
   * @returns One filter per chunk of contract IDs, each carrying the event type
   *   and (if configured) topic filters.
   *
   * @example
   * ```ts
   * const source = new RpcEventSource({
   *   rpcUrl: 'https://soroban-testnet.stellar.org',
   *   networkPassphrase: Networks.TESTNET,
   *   contractIds: ['CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM'],
   * });
   * const filters = source.buildFilters();
   * // => [{ contractIds: ['C…'], type: 'contract' }]
   * ```
   */
  buildFilters(): Record<string, unknown>[] {
    const eventType = this.options.eventType ?? 'contract';
    const filters: Record<string, unknown>[] = [];
    for (let i = 0; i < this.options.contractIds.length; i += MAX_CONTRACT_IDS_PER_FILTER) {
      const filter: Record<string, unknown> = {
        contractIds: this.options.contractIds.slice(i, i + MAX_CONTRACT_IDS_PER_FILTER),
      };
      if (eventType !== 'all') filter.type = eventType;
      if (this.options.topics && this.options.topics.length > 0) {
        filter.topics = this.options.topics;
      }
      filters.push(filter);
    }
    return filters;
  }

  /** The RPC endpoint currently in use (changes on failover). */
  get activeRpcUrl(): string {
    return this.rpcUrls[this.urlIndex];
  }

  /** Restart from `ledger` on the next cursor-less call (retention-gap recovery). */
  resetToLedger(ledger: number): void {
    this.startLedger = ledger;
  }

  /**
   * Interrupts any in-flight `getEvents` request and prevents new ones from
   * being issued. A pending call rejects promptly with an abort error instead
   * of waiting for the RPC node (or the timeout) to respond.
   */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stopController.abort();
  }

  /** Whether {@link stop} has been called. */
  get isStopped(): boolean {
    return this.stopped;
  }

  private getServer(): rpc.Server {
    const url = this.activeRpcUrl;
    let server = this.servers.get(url);
    if (!server) {
      server = new rpc.Server(url, { allowHttp: url.startsWith('http://') });
      this.servers.set(url, server);
    }
    return server;
  }

  private switchTo(index: number): void {
    const from = this.activeRpcUrl;
    this.urlIndex = index;
    this.consecutiveFailures = 0;
    this.metrics.counter.inc('rpc_failover', 'success');
    this.options.onFailover?.(from, this.activeRpcUrl);
  }

  /**
   * Fetches the next page of contract events from the active RPC endpoint,
   * rotating to the next URL on repeated failures.
   *
   * @param cursor - Cursor from a previous `nextCursor`, or `undefined` for the
   *   first call (requires `startLedger` to have been configured).
   * @returns The decoded events, the cursor to resume from, and optionally the
   *   latest ledger known to the RPC node.
   * @throws If called without a cursor before `startLedger` was configured, if
   *   the request exceeds the configured `timeoutMs` (default 30s), or if
   *   {@link stop} is called while the request is in flight.
   *
   * @example
   * ```ts
   * const source = new RpcEventSource({
   *   rpcUrl: 'https://soroban-testnet.stellar.org',
   *   networkPassphrase: Networks.TESTNET,
   *   contractIds: ['CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM'],
   *   startLedger: 1000,
   * });
   * let cursor: string | undefined;
   * const page = await source.getEvents(cursor);
   * cursor = page.nextCursor;
   * ```
   */
  async getEvents(
    cursor: string | undefined,
  ): Promise<{ events: RawContractEvent[]; nextCursor: string; latestLedger?: number }> {
    if (this.stopped) {
      throw new Error('horizon-listener: RpcEventSource has been stopped');
    }
    // Return to a healthy primary once the cooldown has elapsed.
    if (
      this.urlIndex !== 0 &&
      Date.now() - this.failedOverAt >= (this.options.primaryCooldownMs ?? 60_000)
    ) {
      this.switchTo(0);
    }
    try {
      const result = await this.fetchEvents(cursor);
      this.consecutiveFailures = 0;
      return result;
    } catch (err) {
      const gapErr = toCursorOutOfRangeError(err, cursor ?? this.startLedger);
      if (gapErr) throw gapErr;
      this.consecutiveFailures += 1;
      if (
        this.rpcUrls.length > 1 &&
        this.consecutiveFailures >= (this.options.failoverAfter ?? 3)
      ) {
        this.failedOverAt = Date.now();
        this.switchTo((this.urlIndex + 1) % this.rpcUrls.length);
      }
      throw err;
    }
  }

  private async fetchEvents(
    cursor: string | undefined,
  ): Promise<{ events: RawContractEvent[]; nextCursor: string; latestLedger?: number }> {
    if (!cursor && this.startLedger == null) {
      throw new Error(
        'horizon-listener: RpcEventSource requires `startLedger` for the first cursor-less ' +
          "getEvents call. Pass a recent ledger within the RPC node's event retention window " +
          '(commonly ~24h / 17,280 ledgers); see the horizon-listener README.',
      );
    }

    const server = this.getServer();

    const pagination =
      this.options.limit !== undefined ? { pagination: { limit: this.options.limit } } : {};
    const request = (
      cursor
        ? {
            cursor,
            filters: this.buildFilters(),
            ...pagination,
          }
        : {
            startLedger: this.startLedger,
            filters: this.buildFilters(),
            ...pagination,
          }
    ) as GetEventsRequest;

    const getEventsPromise = server.getEvents(request);

    // The Stellar SDK does not expose an AbortSignal on getEvents. Attach a
    // rejection handler to the in-flight request so a late failure after the
    // timeout or stop cannot become an unhandled rejection for the process.
    void getEventsPromise.catch(() => undefined);

    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutEnabled = Number.isFinite(timeoutMs) && timeoutMs > 0;

    let response: GetEventsResponse;
    if (timeoutEnabled || !this.stopped) {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;

      const guardPromise = new Promise<never>((_, reject) => {
        if (timeoutEnabled) {
          timeoutHandle = setTimeout(
            () => reject(new Error(`RPC getEvents timeout after ${timeoutMs}ms`)),
            timeoutMs,
          );
        }
        if (this.stopController.signal.aborted) {
          reject(new Error('horizon-listener: RpcEventSource stopped while awaiting getEvents'));
          return;
        }
        onAbort = () =>
          reject(new Error('horizon-listener: RpcEventSource stopped while awaiting getEvents'));
        this.stopController.signal.addEventListener('abort', onAbort, { once: true });
      });

      try {
        response = await Promise.race([getEventsPromise, guardPromise]);
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (onAbort) this.stopController.signal.removeEventListener('abort', onAbort);
      }
    } else {
      response = await getEventsPromise;
    }

    const rawEvents = (response as unknown as { events?: unknown[] }).events ?? [];

    const events: RawContractEvent[] = rawEvents.map((rawEvent) => {
      const event = rawEvent as {
        id: string;
        contractId: string;
        ledger: number;
        topic?: unknown[];
        value: unknown;
      };
      const native = this.options.decode === 'native';
      return {
        id: event.id,
        contractId: event.contractId,
        ledger: event.ledger,
        topic: (event.topic ?? []).map((topicItem) =>
          native ? decodeTopicToString(topicItem) : String(topicItem),
        ),
        value: native ? decodeScValToJson(event.value) : event.value,
      };
    });

    // Always surface the cursor returned by the RPC, including on empty pages:
    // the node may advance the cursor past ledgers that held no matching events
    // while more ledgers remain, so the listener must compare the cursor
    // position against `latestLedger` rather than treating an empty page as
    // caught up.
    const responseCursor = (response as unknown as { cursor?: string }).cursor;
    const nextCursor =
      responseCursor ?? (events.length > 0 ? events[events.length - 1].id : (cursor ?? ''));

    const latestLedger = (response as unknown as { latestLedger?: number }).latestLedger;

    return { events, nextCursor, latestLedger };
  }
}
