/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * A cached provider response plus the HTTP validators needed to revalidate it
 * with a conditional request (issue #1062).
 */
export interface ProviderCacheEntry {
  /** Parsed response body captured when the entry was stored. */
  body: unknown;
  /** `ETag` returned by the provider, sent back as `If-None-Match`. */
  etag?: string;
  /** `Last-Modified` returned by the provider, sent back as `If-Modified-Since`. */
  lastModified?: string;
  /** Epoch milliseconds at which the entry was stored. Set by the cache when omitted. */
  storedAt?: number;
}

/**
 * Key-value store for provider responses. Implementations may be synchronous
 * or asynchronous (e.g. Redis); `get` resolves to `null`/`undefined` on a miss.
 */
export interface ProviderCache {
  get(
    key: string,
  ): ProviderCacheEntry | null | undefined | Promise<ProviderCacheEntry | null | undefined>;
  set(key: string, entry: ProviderCacheEntry): void | Promise<void>;
}

export interface InMemoryProviderCacheOptions {
  /** Entries older than this are treated as misses and evicted. */
  ttlMs: number;
  /** Injectable clock for tests. Defaults to `Date.now`. */
  now?: () => number;
}

/** In-process {@link ProviderCache} with TTL-based expiry. */
export class InMemoryProviderCache implements ProviderCache {
  private readonly entries = new Map<string, ProviderCacheEntry & { storedAt: number }>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: InMemoryProviderCacheOptions) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new RangeError('InMemoryProviderCache: ttlMs must be a positive number');
    }
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? Date.now;
  }

  async get(key: string): Promise<ProviderCacheEntry | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.storedAt >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  async set(key: string, entry: ProviderCacheEntry): Promise<void> {
    this.entries.set(key, { ...entry, storedAt: entry.storedAt ?? this.now() });
  }
}
