/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { computeBackoffDelayMs } from '@compliance-adapters/backoff';
import type { RawContractEvent } from './eventSource';
import { type AnyMetricsRegistry, NoopMetricsRegistry } from './metrics';
import { type AnyTracer, NoopTracer, type TracingContext } from './tracing';

/**
 * Version of the webhook payload shape. Sent as the
 * `X-Compliance-Schema-Version` header and the `schemaVersion` body field.
 * Bumped only on breaking payload changes; see the README versioning policy.
 */
export const WEBHOOK_SCHEMA_VERSION = 1;

/**
 * Returns the webhook payload schema version currently emitted by
 * {@link HttpWebhookSender}. Contract tests use this to select the matching
 * JSON Schema file (e.g. `schemas/v1.json`) and validate the sender's
 * serialized output against it.
 */
export function getWebhookSchemaVersion(): number {
  return WEBHOOK_SCHEMA_VERSION;
}

/**
 * Shape of a single-event webhook payload (the body emitted when batching is
 * disabled). Mirrors `schemas/v1.json`.
 */
export interface WebhookEventPayload {
  /** Payload schema version; matches `X-Compliance-Schema-Version` and `schemas/v1.json`. */
  schemaVersion: number;
  event: RawContractEvent;
}

/**
 * Shape of a batched webhook payload (the body emitted when `batchSize > 1`).
 * Mirrors `schemas/v1.json`.
 */
export interface WebhookBatchPayload {
  /** Payload schema version; matches `X-Compliance-Schema-Version` and `schemas/v1.json`. */
  schemaVersion: number;
  events: RawContractEvent[];
}

export type WebhookPayload = WebhookEventPayload | WebhookBatchPayload;

export interface WebhookSender {
  /**
   * Sends one event. `context` is the tracing context of the caller's span
   * (e.g. the listener's `event_relay` span); when provided, the delivery span
   * is nested under it instead of starting a new root trace. It takes
   * precedence over the constructor's `parentContext` option.
   */
  send(event: RawContractEvent, context?: TracingContext): Promise<void>;
}

/**
 * Thrown when the webhook endpoint responds with a non-OK HTTP status.
 * Carries the status code so callers (and the retry loop below) can tell a
 * permanent client error (4xx) apart from a transient server error (5xx).
 *
 * @example
 * ```ts
 * import { HttpWebhookSender, WebhookHttpError } from 'horizon-listener';
 *
 * try {
 *   await sender.send(event);
 * } catch (err) {
 *   if (err instanceof WebhookHttpError) {
 *     console.error('webhook returned HTTP', err.status);
 *   }
 * }
 * ```
 */
export class WebhookHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'WebhookHttpError';
  }
}

export interface HttpWebhookSenderOptions {
  url: string;
  /**
   * Shared secret used to sign outbound requests. When set, every request
   * carries an `X-Timestamp` header (Unix seconds) and an `X-Signature`
   * header (`sha256=<hex hmac>`) computed over `<timestamp>.<raw body>` so
   * receivers can verify the request came from this sender *and* reject
   * stale/replayed deliveries by enforcing a freshness window on the
   * timestamp. See horizon-listener/README.md for the verification recipe.
   *
   * Pass an array to rotate secrets without downtime: the first entry is the
   * primary, and one comma-separated signature is sent per secret
   * (`sha256=<a>,sha256=<b>`) so receivers on either secret keep verifying.
   *
   * An empty string (or an array containing an empty/whitespace-only entry)
   * is rejected at construction — omit the option entirely to send unsigned
   * requests on purpose.
   */
  signingSecret?: string | string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * Maximum retry attempts (with exponential backoff) for transient
   * failures: 5xx responses and network errors. A 4xx response is treated
   * as a permanent client error (bad config, auth, etc.) and is never
   * retried, regardless of this setting. Defaults to 3.
   */
  maxRetries?: number;
  /**
   * Optional metrics registry.  Pass a `MetricsRegistry` instance to record
   * per-call counters and latency histograms for the `webhook` phase.
   * Defaults to a no-op registry — zero overhead when omitted.
   */
  metrics?: AnyMetricsRegistry;
  /**
   * Optional tracer for OpenTelemetry-compatible distributed tracing.
   * When omitted, a no-op tracer is used — zero overhead and no exports.
   *
   * Pass a `TracingContext` to `send(event, context)` (or a `parentContext`
   * below) to nest webhook spans inside an existing trace tree (e.g. a parent
   * `event_relay` span). A per-call context wins over this option.
   */
  tracer?: AnyTracer;
  /**
   * Parent context for outbound webhook spans. Prefer passing the relay
   * context to `send(event, context)` when the sender is driven by
   * `HorizonListener`'s `onEvent` handler.
   */
  parentContext?: TracingContext;
  /**
   * Opt-in batching. When greater than 1, events are buffered and POSTed as
   * `{ events: [...] }` once `batchSize` events are queued or `batchMaxWaitMs`
   * elapses, whichever comes first. The signature covers the whole body and
   * the batch is retried as a unit. Defaults to 1 (one event per request).
   */
  batchSize?: number;
  /** Maximum time (ms) an event waits in a partial batch. Defaults to 1000. */
  batchMaxWaitMs?: number;
  /** When `false`, no `traceparent` header is sent. Defaults to `true`. */
  propagateTraceContext?: boolean;
  /** Custom undici dispatcher passed through to fetch (e.g. a pre-configured mTLS Agent). */
  dispatcher?: unknown;
}

/** Maximum number of response-body characters included in error messages. */
export const MAX_ERROR_BODY_CHARS = 2048;

// Reads at most MAX_ERROR_BODY_CHARS of the body, strips control characters
// and appends a marker when truncated, so large HTML error pages don't flood
// logs or leak data.
async function readErrorBody(response: Response): Promise<string> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return '';
  }
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return clean.length > MAX_ERROR_BODY_CHARS
    ? `${clean.slice(0, MAX_ERROR_BODY_CHARS)}…[truncated ${clean.length - MAX_ERROR_BODY_CHARS} chars]`
    : clean;
}

/**
 * Default freshness window (in seconds) applied by
 * {@link verifyWebhookSignature} when no `toleranceSeconds` is supplied.
 */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Verifies an `X-Signature` header produced by {@link HttpWebhookSender}
 * against one or more secrets. Returns true when any signature in the header
 * matches any secret, so receivers can accept both old and new secrets
 * during a rotation window.
 *
 * The `X-Timestamp` header is also checked for freshness: timestamps older
 * than `toleranceSeconds` (stale/replayed) or further in the future than
 * `toleranceSeconds` (clock skew / forged) are rejected. Pass
 * `toleranceSeconds: 0` to disable the freshness check entirely. Empty or
 * whitespace-only secrets are rejected, since they usually indicate an unset
 * environment variable rather than a real shared secret.
 */
export function verifyWebhookSignature(
  rawBody: string | Buffer,
  timestamp: string,
  signatureHeader: string,
  secrets: string | string[],
  toleranceSeconds: number = DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
): boolean {
  // Reject empty secrets outright: an empty string usually means an unset
  // environment variable, and "verifying" against it would accept forged
  // signatures computed with the empty key.
  const secretList = Array.isArray(secrets) ? secrets : [secrets];
  if (secretList.length === 0 || secretList.some((secret) => secret.trim() === '')) {
    return false;
  }
  if (toleranceSeconds > 0) {
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;
    const nowSeconds = Date.now() / 1000;
    if (Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
  }
  const provided = signatureHeader.split(',').map((s) => Buffer.from(s.trim()));
  const material = Buffer.concat([Buffer.from(`${timestamp}.`), Buffer.from(rawBody)]);
  return secretList.some((secret) => {
    const expected = Buffer.from(
      `sha256=${createHmac('sha256', secret).update(material).digest('hex')}`,
    );
    return provided.some((p) => p.length === expected.length && timingSafeEqual(p, expected));
  });
}

interface PendingDelivery {
  event: RawContractEvent;
  /** Relay tracing context to parent the batch's webhook span under. */
  context?: TracingContext;
  resolve: () => void;
  reject: (err: Error) => void;
}

/**
 * Sends contract events to an HTTP endpoint, with optional HMAC signing,
 * retries with exponential backoff, batching, metrics and tracing.
 *
 * @example
 * ```ts
 * import { HttpWebhookSender } from 'horizon-listener';
 *
 * const sender = new HttpWebhookSender({
 *   url: 'https://example.com/webhooks/events',
 *   signingSecret: process.env.WEBHOOK_SECRET,
 *   maxRetries: 3,
 * });
 *
 * await sender.send(event);
 * // On shutdown, flush any partially-filled batch:
 * await sender.flush();
 * ```
 */
export class HttpWebhookSender implements WebhookSender {
  /** Payload schema version sent in `X-Compliance-Schema-Version` (see `schemas/v<N>.json`). */
  static readonly WEBHOOK_SCHEMA_VERSION = WEBHOOK_SCHEMA_VERSION;
  /** Every schema version this sender can emit; each has a JSON Schema under `schemas/`. */
  static readonly SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [WEBHOOK_SCHEMA_VERSION];

  private readonly requestUrl: string;
  /** Origin + path only; never contains credentials (query/userinfo). */
  private readonly url: string;
  private readonly signingSecrets: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number | undefined;
  private readonly maxRetries: number;
  private readonly metrics: AnyMetricsRegistry;
  private readonly tracer: AnyTracer;
  private readonly parentContext: TracingContext | undefined;
  /** Relay context for the delivery currently being sent; set by send/sendBatch/flush. */
  private relayContext: TracingContext | undefined;
  private readonly batchSize: number;
  private readonly batchMaxWaitMs: number;
  private readonly propagateTraceContext: boolean;
  private readonly dispatcher: unknown;
  private buffer: PendingDelivery[] = [];
  private batchTimer: NodeJS.Timeout | undefined;

  constructor(options: HttpWebhookSenderOptions) {
    // Validate URL is syntactically valid and has a protocol (http/https)
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(options.url);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `horizon-listener: HttpWebhookSender invalid URL "${options.url}" (${reason})`,
      );
    }

    // Ensure URL has a protocol (http or https) to catch typos like "localhost:3000"
    if (!parsedUrl.protocol.startsWith('http')) {
      throw new Error(
        `horizon-listener: HttpWebhookSender invalid URL "${options.url}" (must start with http:// or https://)`,
      );
    }

    this.url = options.url;
    const secrets = options.signingSecret;
    // An empty secret almost always means an unset environment variable.
    // Treating it as "signing disabled" silently sends unsigned requests that
    // receivers reject only once they start enforcing signatures, so fail fast
    // at construction instead. Omit `signingSecret` entirely to deliberately
    // send unsigned requests.
    const secretList = secrets == null ? [] : Array.isArray(secrets) ? secrets : [secrets];
    if (secretList.some((secret) => secret.trim() === '')) {
      throw new Error(
        'horizon-listener: HttpWebhookSender signingSecret must be a non-empty string when set; ' +
          'omit the option entirely to send unsigned requests',
      );
    }
    this.signingSecrets = secretList;
    // Node 20+ ships a global fetch; fetchImpl is injectable so tests never
    // make a real network call.
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs;
    this.maxRetries = options.maxRetries ?? 3;
    this.metrics = options.metrics ?? new NoopMetricsRegistry();
    this.tracer = options.tracer ?? new NoopTracer();
    this.parentContext = options.parentContext;
    this.batchSize = Math.max(1, options.batchSize ?? 1);
    this.propagateTraceContext = options.propagateTraceContext !== false;
    this.dispatcher = options.dispatcher;
    this.batchMaxWaitMs = options.batchMaxWaitMs ?? 1000;
    // Reporting surfaces (error messages, span attributes, dead-letter entries)
    // must never carry credentials, which webhook providers commonly place in
    // the query string (`?token=...`) or userinfo (`https://user:pass@host/`).
    // `this.url` therefore holds only the origin + path; the full URL is kept
    // separately and used solely for the fetch call below.
    this.requestUrl = options.url;
    this.url = `${parsedUrl.origin}${parsedUrl.pathname}`;
  }

  /**
   * Sends an event to the configured webhook URL.
   * @throws {Error} When the HTTP response is not OK (status >= 400).
   * Consumers should handle this error with retry logic or fallback behavior.
   *
   * @example
   * ```ts
   * const sender = new HttpWebhookSender({ url: 'https://example.com/hook' });
   * await sender.send({ id: 'evt-1', ledger: 123, contractId: 'C...', topics: [], value: '' });
   * ```
   */
  async send(event: RawContractEvent, context?: TracingContext): Promise<void> {
    this.relayContext = context;
    if (this.batchSize <= 1) {
      const payload: WebhookEventPayload = { schemaVersion: WEBHOOK_SCHEMA_VERSION, event };
      return this.deliver(JSON.stringify(payload), event.id, [event.id]);
    }
    return new Promise<void>((resolve, reject) => {
      this.buffer.push({ event, context, resolve, reject });
      if (this.buffer.length >= this.batchSize) {
        void this.flush();
      } else if (!this.batchTimer) {
        this.batchTimer = setTimeout(() => void this.flush(), this.batchMaxWaitMs);
      }
    });
  }

  /**
   * Delivers `events` immediately as a single `{ events: [...] }` request,
   * bypassing the batch buffer. The idempotency key is derived from the event
   * ids, so retries of the same batch can be deduplicated by receivers.
   */
  async sendBatch(events: RawContractEvent[], context?: TracingContext): Promise<void> {
    if (events.length === 0) return;
    this.relayContext = context;
    const ids = events.map((e) => e.id);
    const idempotencyKey = createHmac('sha256', 'batch').update(ids.join(',')).digest('hex');
    const payload: WebhookBatchPayload = { schemaVersion: WEBHOOK_SCHEMA_VERSION, events };
    await this.deliver(JSON.stringify(payload), idempotencyKey, ids);
  }

  /**
   * Delivers any partially-filled batch immediately. Call on shutdown so
   * buffered events are not lost. No-op when batching is disabled.
   *
   * @example
   * ```ts
   * const sender = new HttpWebhookSender({ url: 'https://example.com/hook', batchSize: 10 });
   * await sender.send(event); // buffered
   * await sender.flush();    // delivers the partial batch now
   * ```
   */
  async flush(): Promise<void> {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = undefined;
    }
    const pending = this.buffer;
    this.buffer = [];
    if (pending.length === 0) return;
    const events = pending.map((p) => p.event);
    const ids = events.map((e) => e.id);
    // Stable across retries of the same batch, so receivers can deduplicate.
    const idempotencyKey = createHmac('sha256', 'batch').update(ids.join(',')).digest('hex');
    // The batch spans the relay contexts of its buffered events; parent under
    // the first one so the delivery stays in the relay's trace.
    this.relayContext = pending[0]?.context;
    try {
      const payload: WebhookBatchPayload = { schemaVersion: WEBHOOK_SCHEMA_VERSION, events };
      await this.deliver(JSON.stringify(payload), idempotencyKey, ids);
      pending.forEach((p) => p.resolve());
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      pending.forEach((p) => p.reject(error));
    }
  }

  /**
   * Flushes any partial batch. Alias for {@link flush} for shutdown hooks.
   *
   * @example
   * ```ts
   * process.on('SIGTERM', async () => {
   *   await sender.stop();
   *   process.exit(0);
   * });
   * ```
   */
  stop(): Promise<void> {
    return this.flush();
  }

  private async deliver(body: string, idempotencyKey: string, eventIds: string[]): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      // Derived from the event id, so identical across retries of one event.
      'Idempotency-Key': idempotencyKey,
      // Lets receivers pick the matching payload schema for this delivery.
      'X-Compliance-Schema-Version': String(WEBHOOK_SCHEMA_VERSION),
    };

    // A relay context supplied by send()/sendBatch()/flush() wins over the
    // constructor-level parentContext so listener-driven deliveries nest
    // under their `event_relay` span.
    const spanParent = this.relayContext ?? this.parentContext;
    // The span covers the entire logical delivery (including retries), so it
    // is started once here and ended exactly once below on final success or
    // final failure — not per attempt.
    const span = this.tracer.startSpan('webhook', spanParent);
    span.setAttribute('webhook.url', this.url);
    // event.id is a stable, low-cardinality correlation identifier — safe to attach
    span.setAttribute('event.id', eventIds.join(','));
    if (eventIds.length > 1) span.setAttribute('webhook.batch_size', eventIds.length);

    // Inject W3C traceparent for downstream correlation (disable via propagateTraceContext: false).
    const traceparent =
      this.propagateTraceContext && span.traceId
        ? this.tracer.injectContext({ traceId: span.traceId, spanId: span.spanId })
        : undefined;
    if (traceparent) {
      headers['traceparent'] = traceparent;
      // Pass vendor tracestate through unchanged from the parent context
      const tracestate = spanParent ? this.tracer.injectTraceState(spanParent) : undefined;
      if (tracestate) {
        headers['tracestate'] = tracestate;
      }
    }

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const delayMs = computeBackoffDelayMs(attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      const start = Date.now();
      try {
        const attemptHeaders = { ...headers };
        // Re-sign every attempt so retries carry a fresh timestamp and are not
        // rejected by receivers enforcing a replay window.
        if (this.signingSecrets.length > 0) {
          const timestamp = Math.floor(Date.now() / 1000).toString();
          attemptHeaders['X-Timestamp'] = timestamp;
          attemptHeaders['X-Signature'] = this.signingSecrets
            .map((secret) => `sha256=${this.sign(secret, timestamp, body)}`)
            .join(',');
        }

        const controller = this.timeoutMs ? new AbortController() : undefined;
        let timeoutHandle: NodeJS.Timeout | undefined;

        try {
          if (controller && this.timeoutMs) {
            timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
          }

          const response = await this.fetchImpl(this.requestUrl, {
            method: 'POST',
            headers: attemptHeaders,
            body,
            signal: controller?.signal,
            ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
          } as RequestInit);

          const durationMs = Date.now() - start;

          if (!response.ok) {
            const errorBody = await readErrorBody(response);
            throw new WebhookHttpError(
              `horizon-listener: webhook POST to ${this.url} failed with status ${response.status}` +
                (errorBody ? `: ${errorBody}` : ''),
              response.status,
            );
          }

          this.metrics.counter.inc('webhook', 'success');
          this.metrics.histogram.observe('webhook', durationMs);
          span.setAttribute('http.status_code', response.status);
          span.end('ok');
          return;
        } finally {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
          }
        }
      } catch (error) {
        const httpError = error instanceof WebhookHttpError ? error : undefined;
        const durationMs = Date.now() - start;
        this.metrics.counter.inc('webhook', 'failure');
        this.metrics.histogram.observe('webhook', durationMs);
        lastError = error instanceof Error ? error : new Error(String(error));

        // 4xx responses are permanent client errors (bad config, auth, etc.)
        // that will never succeed on retry, so fail fast instead of burning
        // the retry budget. 5xx responses and network errors are treated as
        // transient and keep retrying up to maxRetries.
        const isPermanentClientError =
          httpError !== undefined && httpError.status >= 400 && httpError.status < 500;
        if (isPermanentClientError || attempt === this.maxRetries) {
          span.end('error', lastError);
          throw lastError;
        }
      }
    }
  }

  private sign(secret: string, timestamp: string, body: string): string {
    return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  }
}
