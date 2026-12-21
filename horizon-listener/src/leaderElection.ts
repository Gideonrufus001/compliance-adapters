/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { randomBytes } from 'crypto';

/**
 * Minimal Redis surface used for the leader lock. ioredis clients satisfy it
 * directly; node-redis can be adapted with a thin wrapper. Keeping it
 * structural avoids a hard Redis client dependency in horizon-listener.
 */
export interface LeaderLockClient {
  set(key: string, value: string, px: 'PX', ttlMs: number, nx: 'NX'): Promise<string | null>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/** Common contract for leader election strategies. */
export interface LeaderElector {
  /** True while this replica holds the lock. */
  isLeader(): boolean;
  /** Begins acquiring/renewing the lock in the background. */
  start(): Promise<void>;
  /** Stops renewing and releases the lock if held. */
  stop(): Promise<void>;
}

export interface LeaderElectionOptions {
  /** Key used for the leader lock. @default 'horizon-listener:leader' */
  lockKey?: string;
  /** Lock TTL in ms; followers take over once it lapses. @default 30000 */
  lockTtlMs?: number;
  /** How often to acquire (followers) or renew (leader), in ms. @default 5000 */
  retryIntervalMs?: number;
  /** Called whenever leadership is gained or lost. */
  onChange?: (isLeader: boolean) => void;
}

export interface RedisLeaderElectorOptions extends LeaderElectionOptions {
  client: LeaderLockClient;
  /** Unique replica identity stored as the lock value. Defaults to a random id. */
  id?: string;
}

// Only extend/delete the lock when we still own it, so a replica that paused
// past its TTL can never clobber the new leader's lock.
const RENEW_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/**
 * Redis lock-based leader election (issue #1000): one replica holds a
 * `SET NX PX` lock and processes events; followers poll and take over when the
 * lock expires. Opt-in — single-replica deployments need not use it.
 *
 * @example
 * ```ts
 * import Redis from 'ioredis';
 * const elector = new RedisLeaderElector({ client: new Redis(process.env.REDIS_URL!) });
 * await elector.start();
 * listener.onEvent = (e) => (elector.isLeader() ? sender.send(e) : undefined);
 * ```
 */
export class RedisLeaderElector implements LeaderElector {
  readonly id: string;
  private readonly client: LeaderLockClient;
  private readonly lockKey: string;
  private readonly lockTtlMs: number;
  private readonly retryIntervalMs: number;
  private readonly onChange?: (isLeader: boolean) => void;
  private leader = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: RedisLeaderElectorOptions) {
    this.client = options.client;
    this.id = options.id ?? randomBytes(16).toString('hex');
    this.lockKey = options.lockKey ?? 'horizon-listener:leader';
    this.lockTtlMs = options.lockTtlMs ?? 30_000;
    this.retryIntervalMs = options.retryIntervalMs ?? 5_000;
    this.onChange = options.onChange;
    if (this.retryIntervalMs >= this.lockTtlMs) {
      throw new RangeError(
        'horizon-listener: RedisLeaderElector retryIntervalMs must be shorter than lockTtlMs',
      );
    }
  }

  isLeader(): boolean {
    return this.leader;
  }

  async start(): Promise<void> {
    if (this.timer) return;
    await this.tick();
    this.timer = setInterval(() => void this.tick(), this.retryIntervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.leader) {
      try {
        await this.client.eval(RELEASE_SCRIPT, 1, this.lockKey, this.id);
      } finally {
        this.setLeader(false);
      }
    }
  }

  /** One acquire-or-renew round. Exposed for tests and custom schedulers. */
  async tick(): Promise<boolean> {
    try {
      if (this.leader) {
        const renewed = await this.client.eval(
          RENEW_SCRIPT,
          1,
          this.lockKey,
          this.id,
          this.lockTtlMs,
        );
        this.setLeader(Number(renewed) === 1);
      } else {
        const acquired = await this.client.set(this.lockKey, this.id, 'PX', this.lockTtlMs, 'NX');
        this.setLeader(acquired === 'OK');
      }
    } catch {
      // Treat Redis errors as loss of leadership: better idle than double-deliver.
      this.setLeader(false);
    }
    return this.leader;
  }

  private setLeader(next: boolean): void {
    if (next === this.leader) return;
    this.leader = next;
    this.onChange?.(next);
  }
}
