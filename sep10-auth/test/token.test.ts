import { createMemoryRevocationStore } from '../src/token';

describe('createMemoryRevocationStore', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('prunes expired entries on write and does not keep expired revocations', () => {
    const store = createMemoryRevocationStore();
    const nowSec = Math.floor(Date.now() / 1000);

    store.revoke('expired-soon', nowSec + 10);
    store.revoke('still-valid', nowSec + 3600);

    // Advance past the first token's expiry but before the second.
    jest.setSystemTime(new Date('2026-01-01T00:05:00.000Z'));

    // Writing another revocation should drop expired entries.
    store.revoke('fresh', Math.floor(Date.now() / 1000) + 3600);

    expect(store.isRevoked('expired-soon')).toBe(false);
    expect(store.isRevoked('still-valid')).toBe(true);
    expect(store.isRevoked('fresh')).toBe(true);
  });

  it('does not store an already-expired revocation', () => {
    const store = createMemoryRevocationStore();
    const nowSec = Math.floor(Date.now() / 1000);

    store.revoke('already-expired', nowSec - 1);

    expect(store.isRevoked('already-expired')).toBe(false);
  });
});
