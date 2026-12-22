/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import type { EventSource, RawContractEvent } from './eventSource';

/** Minimal shape of a Horizon operation/effect record we map from. */
export interface HorizonRecord {
  paging_token: string;
  type?: string;
  account?: string;
  source_account?: string;
  ledger?: number;
  created_at?: string;
  [key: string]: unknown;
}

export interface HorizonEventSourceOptions {
  /** Base Horizon URL, e.g. `https://horizon.stellar.org`. */
  horizonUrl: string;
  /** When set, streams operations/effects for this account only. */
  accountId?: string;
  /** Which Horizon collection to stream. Defaults to `operations`. */
  endpoint?: 'operations' | 'effects';
  /** Page size per `getEvents` call. Defaults to 10. */
  limit?: number;
  /** Injectable fetch (defaults to global `fetch`); used by tests to mock Horizon. */
  fetchFn?: typeof fetch;
  /**
   * Request timeout in milliseconds. Defaults to 30 000 (30s) so a node that
   * accepts the connection but never answers cannot hang the listener.
   * Pass `0` (or `Infinity`) to disable the timeout.
   */
  timeoutMs?: number;
}

/** Default per-request timeout applied when `timeoutMs` is not provided. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * An {@link EventSource} backed by Horizon's classic operations/effects
 * streaming endpoints. Covers compliance-relevant classic events that are not
 * Soroban events — e.g. `set_trust_line_flags`, `clawback` and account
 * signer/flag changes — mapped onto the common {@link RawContractEvent} shape.
 *
 * Pagination follows Horizon cursors: pass the returned `nextCursor` back as
 * the next call's `cursor` to resume. `nextCursor` is the last record's
 * `paging_token`, falling back to the input cursor when the page is empty.
 *
 * @example
 * ```ts
 * import { HorizonEventSource } from '@stellar-compliance-kit/horizon-listener';
 *
 * const source = new HorizonEventSource({
 *   horizonUrl: 'https://horizon-testnet.stellar.org',
 *   accountId: 'GABC...XYZ',
 *   endpoint: 'operations',
 * });
 *
 * const { events, nextCursor } = await source.getEvents();
 * console.log(events.length, nextCursor);
 * ```
 */
export class HorizonEventSource implements EventSource {
  private readonly options: Required<
    Pick<HorizonEventSourceOptions, 'horizonUrl' | 'endpoint' | 'limit' | 'timeoutMs'>
  > &
    HorizonEventSourceOptions;

  private stopController: AbortController | null = null;

  constructor(options: HorizonEventSourceOptions) {
    if (!options.horizonUrl) {
      throw new Error('horizon-listener: HorizonEventSource requires `horizonUrl`');
    }
    this.options = {
      ...options,
      endpoint: options.endpoint ?? 'operations',
      limit: options.limit ?? 10,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    };
  }

  /**
   * Interrupt any in-flight `getEvents` request. Pending calls reject with an
   * abort error instead of waiting for the node to answer.
   */
  stop(): void {
    this.stopController?.abort();
    this.stopController = null;
  }

  private collectionPath(): string {
    const base = this.options.horizonUrl.replace(/\/+$/, '');
    const { accountId, endpoint } = this.options;
    return accountId
      ? `${base}/accounts/${accountId}/${endpoint}`
      : `${base}/${endpoint}`;
  }

  /**
   * Fetch the next page of Horizon records mapped to {@link RawContractEvent}s.
   *
   * @param cursor - Optional Horizon cursor to resume from (use a previous
   *   call's `nextCursor`).
   * @returns The mapped events and the cursor to pass to the next call.
   *
   * @example
   * ```ts
   * const source = new HorizonEventSource({ horizonUrl: 'https://horizon.stellar.org' });
   * let cursor: string | undefined;
   * for (let page = 0; page < 3; page++) {
   *   const { events, nextCursor } = await source.getEvents(cursor);
   *   console.log(events.map((e) => e.id));
   *   cursor = nextCursor;
   * }
   * ```
   */
  async getEvents(
    cursor: string | undefined,
  ): Promise<{ events: RawContractEvent[]; nextCursor: string }> {
    const fetchFn = this.options.fetchFn ?? fetch;
    const params = new URLSearchParams({
      order: 'asc',
      limit: String(this.options.limit),
      include_failed: 'true',
    });
    if (cursor) params.set('cursor', cursor);
    const url = `${this.collectionPath()}?${params.toString()}`;

    const controller = new AbortController();
    this.stopController = controller;
    const { signal } = controller;

    const fetchPromise = fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal,
    });

    const racers: Promise<Response>[] = [fetchPromise];

    const timeoutMs = this.options.timeoutMs;
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      racers.push(
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`Horizon request timeout after ${timeoutMs}ms`));
          }, timeoutMs);
          // Do not keep the event loop alive solely for the timeout.
          if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
            (timer as { unref?: () => void }).unref?.();
          }
        }),
      );
    }

    racers.push(
      new Promise<never>((_, reject) => {
        if (signal.aborted) {
          reject(new Error('horizon-listener: request aborted by stop()'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => reject(new Error('horizon-listener: request aborted by stop()')),
          { once: true },
        );
      }),
    );

    let response: Response;
    try {
      response = await Promise.race(racers);
    } finally {
      if (this.stopController === controller) {
        this.stopController = null;
      }
    }

    if (!response.ok) {
      throw new Error(
        `horizon-listener: Horizon request failed with status ${response.status} for ${this.options.endpoint}`,
      );
    }
    const body = (await Promise.race([
      response.json(),
      new Promise<never>((_, reject) => {
        if (signal.aborted) {
          reject(new Error('horizon-listener: request aborted by stop()'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => reject(new Error('horizon-listener: request aborted by stop()')),
          { once: true },
        );
      }),
    ])) as {
      _embedded?: { records?: HorizonRecord[] };
    };
    const records = body._embedded?.records ?? [];

    const events: RawContractEvent[] = records.map((record) => {
      const id = String(record.paging_token ?? record.id ?? '');
      const ledger =
        typeof record.ledger === 'number' && Number.isFinite(record.ledger) ? record.ledger : 0;
      const account = String(
        record.account ?? record.source_account ?? this.options.accountId ?? '',
      );
      const topic = [String(record.type ?? this.options.endpoint)];
      return {
        id,
        contractId: account,
        ledger,
        topic,
        value: record,
      };
    });

    const nextCursor =
      events.length > 0 ? events[events.length - 1].id : (cursor ?? '');
    return { events, nextCursor };
  }
}
