import fc from 'fast-check';
import { computeBackoffDelayMs, withRetry } from '../src/index';

describe('computeBackoffDelayMs', () => {
  it('grows exponentially with the attempt number when jitter is disabled', () => {
    const delays = [0, 1, 2, 3, 4].map((attempt) =>
      computeBackoffDelayMs(attempt, { jitter: false }),
    );

    expect(delays).toEqual([500, 1000, 2000, 4000, 8000]);
  });

  it('caps the delay at maxMs', () => {
    const delay = computeBackoffDelayMs(10, { jitter: false, maxMs: 30000 });
    expect(delay).toBe(30000);
  });

  it('respects a custom baseMs', () => {
    const delay = computeBackoffDelayMs(2, { jitter: false, baseMs: 100 });
    expect(delay).toBe(400);
  });

  it('is deterministic when a fixed randomFn is injected', () => {
    const delay = computeBackoffDelayMs(1, { randomFn: () => 0.5 });
    // uncapped = 500 * 2^1 = 1000, jitter factor = 0.5 + 0.5*0.5 = 0.75
    expect(delay).toBe(750);
  });

  it('applies jitter within the documented [0.5, 1) range of the capped value', () => {
    const first = computeBackoffDelayMs(3, { randomFn: Math.random });
    const second = computeBackoffDelayMs(3, { randomFn: Math.random });

    const cappedValue = 500 * 2 ** 3;

    for (const delay of [first, second]) {
      expect(delay).toBeGreaterThanOrEqual(cappedValue * 0.5);
      expect(delay).toBeLessThan(cappedValue);
    }
  });

  it('returns baseMs for attempt 0', () => {
    const delay = computeBackoffDelayMs(0, { jitter: false, baseMs: 500 });
    expect(delay).toBe(500);
  });

  it('handles very large attempt numbers gracefully', () => {
    const delay = computeBackoffDelayMs(100, { jitter: false, maxMs: 60000 });
    expect(delay).toBe(60000);
  });

  it('respects maxMs cap even with custom baseMs', () => {
    const delay = computeBackoffDelayMs(5, { jitter: false, baseMs: 1000, maxMs: 5000 });
    expect(delay).toBe(5000);
  });

  it('produces correct delays with minMs option (attempt 1 with base 500)', () => {
    const delay = computeBackoffDelayMs(1, { jitter: false });
    expect(delay).toBe(1000);
  });

  it('minimum jitter bound is exactly 0.5x the capped value', () => {
    const cappedValue = 500 * Math.pow(2, 4);
    const delay = computeBackoffDelayMs(4, { randomFn: () => 0, jitter: true });
    expect(delay).toBe(cappedValue * 0.5);
  });

  it('maximum jitter bound approaches but never reaches 1.0x the capped value', () => {
    const cappedValue = 500 * Math.pow(2, 2);
    const delay = computeBackoffDelayMs(2, { randomFn: () => 0.9999, jitter: true });
    expect(delay).toBeLessThan(cappedValue);
    expect(delay).toBeGreaterThan(cappedValue * 0.9);
  });

  it('jitter disabled flag prevents jitter application', () => {
    const delay1 = computeBackoffDelayMs(3, { randomFn: () => 0.2, jitter: false });
    const delay2 = computeBackoffDelayMs(3, { randomFn: () => 0.8, jitter: false });
    expect(delay1).toBe(delay2);
    expect(delay1).toBe(500 * Math.pow(2, 3));
  });

  it('applies consistent jitter multiplier across different base values', () => {
    const jitterFactor = 0.75;
    const randomFn = () => 0.5;

    const delay1 = computeBackoffDelayMs(2, { randomFn, baseMs: 100 });
    const delay2 = computeBackoffDelayMs(2, { randomFn, baseMs: 200 });

    const expectedDelay1 = 100 * Math.pow(2, 2) * jitterFactor;
    const expectedDelay2 = 200 * Math.pow(2, 2) * jitterFactor;

    expect(delay1).toBe(expectedDelay1);
    expect(delay2).toBe(expectedDelay2);
  });

  it('caps take precedence over jitter calculations', () => {
    const uncappedValue = 500 * Math.pow(2, 10);
    const maxCap = 30000;

    const delay = computeBackoffDelayMs(10, { randomFn: () => 0.9, maxMs: maxCap });
    expect(delay).toBeLessThanOrEqual(maxCap);
    expect(delay).toBeGreaterThanOrEqual(maxCap * 0.5);
  });

  it('returns exactly min(maxMs, baseMs * 2**attempt) when jitter is disabled', () => {
    const testCases = [
      { attempt: 0, baseMs: 500, maxMs: 30000, expected: 500 },
      { attempt: 1, baseMs: 500, maxMs: 30000, expected: 1000 },
      { attempt: 2, baseMs: 500, maxMs: 30000, expected: 2000 },
      { attempt: 5, baseMs: 500, maxMs: 30000, expected: 16000 },
      { attempt: 6, baseMs: 500, maxMs: 30000, expected: 30000 },
      { attempt: 7, baseMs: 500, maxMs: 30000, expected: 30000 },
      { attempt: 3, baseMs: 100, maxMs: 5000, expected: 800 },
      { attempt: 4, baseMs: 100, maxMs: 5000, expected: 1600 },
      { attempt: 5, baseMs: 100, maxMs: 5000, expected: 3200 },
      { attempt: 6, baseMs: 100, maxMs: 5000, expected: 5000 },
    ];

    for (const { attempt, baseMs, maxMs, expected } of testCases) {
      const delay = computeBackoffDelayMs(attempt, { jitter: false, baseMs, maxMs });
      expect(delay).toBe(expected);
    }
  });

  it('never exceeds maxMs at high attempt counts and does not overflow or produce NaN', () => {
    const maxMs = 30000;
    const testAttempts = [10, 20, 50, 100, 1000];

    for (const attempt of testAttempts) {
      const delay = computeBackoffDelayMs(attempt, { jitter: false, maxMs });
      expect(delay).toBe(maxMs);
      expect(Number.isNaN(delay)).toBe(false);
      expect(Number.isFinite(delay)).toBe(true);
    }
  });

  it('throws RangeError for invalid attempt values (NaN, negative, Infinity)', () => {
    expect(() => computeBackoffDelayMs(NaN)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(-1)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(Infinity)).toThrow(RangeError);
  });

  describe('getRetryAfterMs hook', () => {
    it('uses the Retry-After value when it is larger than the computed delay', () => {
      const err = { status: 429, retryAfterMs: 5000 };
      const delay = computeBackoffDelayMs(0, {
        jitter: false,
        getRetryAfterMs: (e) => (e as typeof err).retryAfterMs,
        err,
      });
      expect(delay).toBe(5000);
    });

    it('uses the computed delay when it is larger than the Retry-After value', () => {
      const err = { status: 503, retryAfterMs: 100 };
      const delay = computeBackoffDelayMs(3, {
        jitter: false,
        getRetryAfterMs: (e) => (e as typeof err).retryAfterMs,
        err,
      });
      expect(delay).toBe(4000);
    });

    it('falls back to the computed delay when the hook returns undefined', () => {
      const delay = computeBackoffDelayMs(2, {
        jitter: false,
        getRetryAfterMs: () => undefined,
        err: new Error('no retry-after'),
      });
      expect(delay).toBe(2000);
    });

    it('is a no-op when the hook is not provided', () => {
      const delay = computeBackoffDelayMs(1, { jitter: false });
      expect(delay).toBe(1000);
    });
  });

  describe('decorrelated jitter strategy', () => {
    it('derives the next delay from the previous delay and base with injected random', () => {
      // AWS decorrelated jitter: next = min(maxMs, base + random * (prev * 3 - base))
      // prev = 1000, base = 500, random = 0.5 => 500 + 0.5 * (3000 - 500) = 1750
      const delay = computeBackoffDelayMs(1, {
        jitterStrategy: 'decorrelated',
        baseMs: 500,
        prevDelayMs: 1000,
        randomFn: () => 0.5,
      });
      expect(delay).toBe(1750);
    });

    it('uses baseMs as the previous delay when none is provided', () => {
      // prev = base = 500, random = 0 => 500 + 0 * (1500 - 500) = 500
      const delay = computeBackoffDelayMs(0, {
        jitterStrategy: 'decorrelated',
        baseMs: 500,
        randomFn: () => 0,
      });
      expect(delay).toBe(500);
    });

    it('caps the decorrelated delay at maxMs', () => {
      const delay = computeBackoffDelayMs(5, {
        jitterStrategy: 'decorrelated',
        baseMs: 500,
        maxMs: 30000,
        prevDelayMs: 20000,
        randomFn: () => 0.9999,
      });
      expect(delay).toBe(30000);
    });

    it('never returns less than baseMs', () => {
      const delay = computeBackoffDelayMs(3, {
        jitterStrategy: 'decorrelated',
        baseMs: 500,
        prevDelayMs: 500,
        randomFn: () => 0,
      });
      expect(delay).toBe(500);
    });

    it('is deterministic with a fixed randomFn across repeated calls', () => {
      const opts = {
        jitterStrategy: 'decorrelated' as const,
        baseMs: 500,
        prevDelayMs: 2000,
        randomFn: () => 0.25,
      };
      // 500 + 0.25 * (6000 - 500) = 1875
      expect(computeBackoffDelayMs(2, opts)).toBe(1875);
      expect(computeBackoffDelayMs(2, opts)).toBe(1875);
    });
  });
});

describe('withRetry onRetry hook', () => {
  it('invokes onRetry with attempt, error, and delayMs on each retry', async () => {
    const error = new Error('boom');
    const onRetry = jest.fn();
    const fn = jest.fn().mockRejectedValue(error);

    await expect(
      withRetry(fn, {
        retries: 2,
        jitter: false,
        onRetry,
        sleepFn: () => Promise.resolve(),
      }),
    ).rejects.toBe(error);

    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenNthCalledWith(1, {
      attempt: 0,
      error,
      delayMs: 500,
    });
    expect(onRetry).toHaveBeenNthCalledWith(2, {
      attempt: 1,
      error,
      delayMs: 1000,
    });
  });
});

describe('withRetry maxElapsedMs budget', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stops retrying when the next delay would exceed the total time budget', async () => {
    const error = new Error('boom');
    const fn = jest.fn().mockRejectedValue(error);

    // Delays with jitter disabled: 500, 1000, 2000, 4000...
    // Budget of 1200ms: after attempt 0 (500ms) elapsed=500, next delay 1000
    // would push elapsed to 1500 > 1200, so retrying stops after the first retry.
    const promise = withRetry(fn, {
      retries: 10,
      jitter: false,
      maxElapsedMs: 1200,
    });

    // Attach a rejection handler before advancing timers to avoid unhandled rejections.
    const assertion = expect(promise).rejects.toBe(error);

    await jest.advanceTimersByTimeAsync(500);

    await assertion;

    // First call plus one retry (the 500ms delay fit within the budget).
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not retry at all when the first delay already exceeds the budget', async () => {
    const error = new Error('boom');
    const fn = jest.fn().mockRejectedValue(error);

    const promise = withRetry(fn, {
      retries: 5,
      jitter: false,
      maxElapsedMs: 100,
    });

    const assertion = expect(promise).rejects.toBe(error);

    await jest.advanceTimersByTimeAsync(0);

    await assertion;

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('still retries up to maxAttempts when the budget is generous', async () => {
    const error = new Error('boom');
    const fn = jest.fn().mockRejectedValue(error);

    const promise = withRetry(fn, {
      retries: 2,
      jitter: false,
      maxElapsedMs: 60000,
    });

    const assertion = expect(promise).rejects.toBe(error);

    // 500 + 1000 = 1500ms of total delay for two retries.
    await jest.advanceTimersByTimeAsync(1500);

    await assertion;

    expect(fn).toHaveBeenCalledTimes(3);
  });
  describe('option validation', () => {
    it('throws RangeError for negative or NaN baseMs', () => {
      expect(() => computeBackoffDelayMs(1, { baseMs: -1 })).toThrow(RangeError);
      expect(() => computeBackoffDelayMs(1, { baseMs: NaN })).toThrow(RangeError);
    });

    it('throws RangeError for negative or NaN maxMs', () => {
      expect(() => computeBackoffDelayMs(1, { maxMs: -1 })).toThrow(RangeError);
      expect(() => computeBackoffDelayMs(1, { maxMs: NaN })).toThrow(RangeError);
    });

    it('throws RangeError for negative or NaN jitterMin', () => {
      expect(() => computeBackoffDelayMs(1, { jitterMin: -0.1 })).toThrow(RangeError);
      expect(() => computeBackoffDelayMs(1, { jitterMin: NaN })).toThrow(RangeError);
    });

    it('throws RangeError for negative or NaN jitterMax', () => {
      expect(() => computeBackoffDelayMs(1, { jitterMax: -0.1 })).toThrow(RangeError);
      expect(() => computeBackoffDelayMs(1, { jitterMax: NaN })).toThrow(RangeError);
    });

    it('throws RangeError when jitterMin > jitterMax', () => {
      expect(() => computeBackoffDelayMs(1, { jitterMin: 0.9, jitterMax: 0.5 })).toThrow(
        RangeError,
      );
    });

    it('accepts valid option combinations', () => {
      expect(() =>
        computeBackoffDelayMs(1, { baseMs: 100, maxMs: 5000, jitterMin: 0.5, jitterMax: 1 }),
      ).not.toThrow();
    });
  });
});

describe('computeBackoffDelayMs property tests', () => {
  const attemptArb = fc.integer({ min: 0, max: 30 });
  const baseMsArb = fc.integer({ min: 1, max: 10000 });
  const maxMsArb = fc.integer({ min: 1, max: 60000 });

  it('always returns a delay within [0, maxMs] with jitter enabled', () => {
    fc.assert(
      fc.property(attemptArb, baseMsArb, maxMsArb, (attempt, baseMs, maxMs) => {
        const delay = computeBackoffDelayMs(attempt, { baseMs, maxMs, jitter: true });
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(maxMs);
        expect(Number.isFinite(delay)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('always returns a delay within [0, maxMs] with jitter disabled', () => {
    fc.assert(
      fc.property(attemptArb, baseMsArb, maxMsArb, (attempt, baseMs, maxMs) => {
        const delay = computeBackoffDelayMs(attempt, { baseMs, maxMs, jitter: false });
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(maxMs);
        expect(Number.isFinite(delay)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('equals min(maxMs, baseMs * 2**attempt) when jitter is disabled', () => {
    fc.assert(
      fc.property(attemptArb, baseMsArb, maxMsArb, (attempt, baseMs, maxMs) => {
        const expected = Math.min(maxMs, baseMs * 2 ** attempt);
        expect(computeBackoffDelayMs(attempt, { baseMs, maxMs, jitter: false })).toBe(expected);
        expect(computeBackoffDelayMs(attempt, { baseMs, maxMs, jitterStrategy: 'none' })).toBe(
          expected,
        );
      }),
      { numRuns: 200 },
    );
  });

  it('is monotonically non-decreasing in attempt when jitter is disabled', () => {
    fc.assert(
      fc.property(attemptArb, baseMsArb, maxMsArb, (attempt, baseMs, maxMs) => {
        const lower = computeBackoffDelayMs(attempt, { baseMs, maxMs, jitter: false });
        const higher = computeBackoffDelayMs(attempt + 1, { baseMs, maxMs, jitter: false });
        expect(higher).toBeGreaterThanOrEqual(lower);
      }),
      { numRuns: 200 },
    );
  });

  it('is deterministic for a fixed randomFn', () => {
    const randomArb = fc.double({ min: 0, max: 0.9999, noNaN: true });
    fc.assert(
      fc.property(attemptArb, baseMsArb, maxMsArb, randomArb, (attempt, baseMs, maxMs, r) => {
        const first = computeBackoffDelayMs(attempt, { baseMs, maxMs, randomFn: () => r });
        const second = computeBackoffDelayMs(attempt, { baseMs, maxMs, randomFn: () => r });
        expect(first).toBe(second);
      }),
      { numRuns: 200 },
    );
  });
});
