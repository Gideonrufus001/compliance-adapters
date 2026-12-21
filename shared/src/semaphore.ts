/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * Error thrown when a semaphore acquisition exceeds its configured timeout.
 *
 * @example
 * ```ts
 * import { createSemaphore, SemaphoreTimeoutError } from './semaphore';
 *
 * const sem = createSemaphore(1);
 * const release = await sem.acquire();
 * try {
 *   await sem.acquire({ timeoutMs: 10 });
 * } catch (err) {
 *   if (err instanceof SemaphoreTimeoutError) {
 *     console.log(`timed out after ${err.timeoutMs}ms`);
 *   }
 * } finally {
 *   release();
 * }
 * ```
 */
export class SemaphoreTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`semaphore acquire timed out after ${timeoutMs}ms`);
    this.name = 'SemaphoreTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export interface SemaphoreAcquireOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Optional observability hooks for a semaphore.
 *
 * All callbacks are optional; when omitted the semaphore behaves exactly as
 * before. Callbacks are invoked synchronously and any error they throw is
 * swallowed so that a faulty metrics sink can never break acquisition.
 */
export interface SemaphoreMetrics {
  /** Called with the current number of queued waiters whenever it changes. */
  onQueueDepthChange?: (depth: number) => void;
  /** Called with the time (ms) a waiter spent queued before being granted. */
  onWaitTime?: (waitMs: number) => void;
}

export interface SemaphoreOptions {
  metrics?: SemaphoreMetrics;
}

export interface Semaphore {
  acquire(options?: SemaphoreAcquireOptions): Promise<() => void>;
}

const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const safeInvoke = (fn: (() => void) | undefined): void => {
  if (!fn) {
    return;
  }
  try {
    fn();
  } catch {
    // Metrics hooks must never interfere with semaphore behavior.
  }
};

/**
 * Creates a FIFO semaphore for concurrency control.
 *
 * @param limit - Maximum number of concurrent holders, or `Infinity` for no limit.
 * @param options - Optional observability hooks (see {@link SemaphoreMetrics}).
 * @returns A {@link Semaphore} whose `acquire` resolves to an idempotent release function.
 *
 * @example
 * ```ts
 * import { createSemaphore } from './semaphore';
 *
 * const sem = createSemaphore(2, {
 *   metrics: {
 *     onQueueDepthChange: (depth) => console.log('queue depth', depth),
 *     onWaitTime: (ms) => console.log('waited', ms),
 *   },
 * });
 * const release = await sem.acquire({ timeoutMs: 1000 });
 * try {
 *   await doWork();
 * } finally {
 *   release();
 * }
 * ```
 */
export function createSemaphore(limit: number, options?: SemaphoreOptions): Semaphore {
  if (limit !== Infinity && (!Number.isFinite(limit) || limit <= 0)) {
    throw new Error('semaphore limit must be a positive number or Infinity');
  }

  const metrics = options?.metrics;

  if (limit === Infinity) {
    return {
      acquire: async (acquireOptions?: SemaphoreAcquireOptions) => {
        acquireOptions?.signal?.throwIfAborted();
        const startedAt = now();
        // No queueing is possible with an unlimited semaphore, so the wait
        // time is always ~0 and the depth is always 0.
        safeInvoke(() => metrics?.onWaitTime?.(Math.max(0, now() - startedAt)));
        safeInvoke(() => metrics?.onQueueDepthChange?.(0));
        let released = false;
        return () => {
          if (released) {
            return;
          }
          released = true;
        };
      },
    };
  }

  let inUse = 0;

  interface Waiter {
    grant: () => void;
    cancel: () => void;
    settled: boolean;
    enqueuedAt: number;
  }

  const queue: Waiter[] = [];

  const reportDepth = (): void => {
    const depth = queue.length;
    safeInvoke(() => metrics?.onQueueDepthChange?.(depth));
  };

  const removeWaiter = (waiter: Waiter): void => {
    const index = queue.indexOf(waiter);
    if (index !== -1) {
      queue.splice(index, 1);
      reportDepth();
    }
  };

  const drain = (): void => {
    while (inUse < limit && queue.length > 0) {
      const waiter = queue.shift();
      if (!waiter || waiter.settled) {
        continue;
      }
      waiter.settled = true;
      reportDepth();
      waiter.grant();
    }
  };

  const buildRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;

      if (inUse > 0) {
        inUse--;
      }
      drain();
    };
  };

  return {
    acquire: (acquireOptions?: SemaphoreAcquireOptions) => {
      // Surface an already-aborted signal as a rejected promise, matching the
      // async contract, rather than throwing synchronously.
      if (acquireOptions?.signal?.aborted) {
        return Promise.reject(acquireOptions.signal.reason ?? new Error('Aborted'));
      }

      const requestedAt = now();

      if (inUse < limit) {
        inUse++;
        safeInvoke(() => metrics?.onWaitTime?.(Math.max(0, now() - requestedAt)));
        return Promise.resolve(buildRelease());
      }

      return new Promise<() => void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const signal = acquireOptions?.signal;

        const waiter: Waiter = {
          settled: false,
          enqueuedAt: requestedAt,
          grant: () => {
            if (timer !== undefined) {
              clearTimeout(timer);
            }
            signal?.removeEventListener('abort', onAbort);
            inUse++;
            safeInvoke(() => metrics?.onWaitTime?.(Math.max(0, now() - waiter.enqueuedAt)));
            resolve(buildRelease());
          },
          cancel: () => {
            if (timer !== undefined) {
              clearTimeout(timer);
            }
            signal?.removeEventListener('abort', onAbort);
          },
        };

        const fail = (err: unknown): void => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          removeWaiter(waiter);
          waiter.cancel();
          reject(err);
        };

        const onAbort = (): void => {
          fail(signal?.reason ?? new Error('semaphore acquire aborted'));
        };

        if (acquireOptions?.timeoutMs !== undefined) {
          timer = setTimeout(() => {
            fail(new SemaphoreTimeoutError(acquireOptions.timeoutMs as number));
          }, acquireOptions.timeoutMs);
        }

        signal?.addEventListener('abort', onAbort, { once: true });
        queue.push(waiter);
        reportDepth();
      });
    },
  };
}
