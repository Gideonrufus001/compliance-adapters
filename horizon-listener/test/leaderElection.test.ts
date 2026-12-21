import { RedisLeaderElector, type LeaderLockClient } from '../src/leaderElection';

/** In-memory stand-in for the subset of Redis the elector uses. */
function fakeRedis(): LeaderLockClient & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async set(key, value) {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async eval(script, _numKeys, key, id) {
      if (store.get(String(key)) !== String(id)) return 0;
      if (script.includes("'del'")) store.delete(String(key));
      return 1;
    },
  };
}

describe('RedisLeaderElector', () => {
  it('lets exactly one replica acquire the lock', async () => {
    const redis = fakeRedis();
    const a = new RedisLeaderElector({ client: redis, id: 'a' });
    const b = new RedisLeaderElector({ client: redis, id: 'b' });

    expect(await a.tick()).toBe(true);
    expect(await b.tick()).toBe(false);
    expect(a.isLeader()).toBe(true);
    expect(b.isLeader()).toBe(false);
  });

  it('renews while holding the lock and hands over once it is released', async () => {
    const redis = fakeRedis();
    const changes: boolean[] = [];
    const a = new RedisLeaderElector({ client: redis, id: 'a', onChange: (l) => changes.push(l) });
    const b = new RedisLeaderElector({ client: redis, id: 'b' });

    await a.tick();
    expect(await a.tick()).toBe(true); // renewal
    await a.stop();
    expect(redis.store.has('horizon-listener:leader')).toBe(false);
    expect(await b.tick()).toBe(true);
    expect(changes).toEqual([true, false]);
  });

  it('drops leadership when the lock was taken over (e.g. after expiry)', async () => {
    const redis = fakeRedis();
    const a = new RedisLeaderElector({ client: redis, id: 'a' });
    await a.tick();
    redis.store.set('horizon-listener:leader', 'someone-else');
    expect(await a.tick()).toBe(false);
  });

  it('treats Redis errors as loss of leadership', async () => {
    const redis = fakeRedis();
    const a = new RedisLeaderElector({ client: redis, id: 'a' });
    await a.tick();
    redis.eval = async () => {
      throw new Error('connection lost');
    };
    expect(await a.tick()).toBe(false);
  });

  it('rejects a retry interval that is not shorter than the TTL', () => {
    expect(
      () => new RedisLeaderElector({ client: fakeRedis(), lockTtlMs: 1000, retryIntervalMs: 1000 }),
    ).toThrow(RangeError);
  });
});
