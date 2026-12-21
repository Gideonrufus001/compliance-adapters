import { Account, Keypair, MuxedAccount, Networks, Transaction } from '@stellar/stellar-sdk';
import {
  assertBareDomain,
  generateChallenge,
  InvalidClientAddressError,
  InvalidDomainError,
  InvalidMemoError,
  InvalidTimeoutError,
  resolveHomeDomain,
  ServerKeypairCannotSignError,
  UnknownHomeDomainError,
} from '../src/challenge';

describe('assertBareDomain', () => {
  it.each(['example.com', 'auth.example.com', 'localhost', 'localhost:8000', 'a.b-c.example'])(
    'accepts valid bare domain %p',
    (value) => {
      expect(() => assertBareDomain('homeDomain', value)).not.toThrow();
    },
  );

  it.each([
    '',
    'https://example.com',
    'http://example.com',
    'example.com/',
    'example.com/path',
    'exa mple.com',
    'user@host',
    'a.com?x=1',
    'a"b',
    'localhost:8000/',
    ':8000',
  ])('rejects invalid domain %p', (value) => {
    expect(() => assertBareDomain('homeDomain', value)).toThrow(InvalidDomainError);
  });
});

describe('generateChallenge', () => {
  const homeDomain = 'localhost:3000';

  it('builds a challenge transaction for the given client address', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();

    const before = Date.now();
    const challenge = generateChallenge(clientKeypair.publicKey(), serverKeypair, {
      homeDomain,
      webAuthDomain: homeDomain,
      networkPassphrase: Networks.TESTNET,
      timeoutSeconds: 300,
    });
    const after = Date.now();

    expect(typeof challenge.transactionXDR).toBe('string');
    expect(challenge.networkPassphrase).toBe(Networks.TESTNET);

    const tx = new Transaction(challenge.transactionXDR, Networks.TESTNET);
    expect(tx).toBeDefined();

    expect(challenge.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 300 * 1000);
    expect(challenge.expiresAt.getTime()).toBeLessThanOrEqual(after + 300 * 1000 + 50);
  });

  it('defaults homeDomain, webAuthDomain and networkPassphrase when omitted', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();

    const challenge = generateChallenge(clientKeypair.publicKey(), serverKeypair);

    expect(challenge.networkPassphrase).toBe(Networks.TESTNET);
    expect(challenge.transactionXDR.length).toBeGreaterThan(0);
  });

  it('round-trips a custom memo into the built challenge transaction', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();
    const memo = '123456789';

    const challenge = generateChallenge(clientKeypair.publicKey(), serverKeypair, {
      homeDomain,
      webAuthDomain: homeDomain,
      networkPassphrase: Networks.TESTNET,
      memo,
    });

    const tx = new Transaction(challenge.transactionXDR, Networks.TESTNET);

    expect(tx.memo.type).toBe('id');
    expect(tx.memo.value).toBe(memo);
  });

  it('omits the memo from the built transaction when not provided', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();

    const challenge = generateChallenge(clientKeypair.publicKey(), serverKeypair, {
      homeDomain,
      webAuthDomain: homeDomain,
      networkPassphrase: Networks.TESTNET,
    });

    const tx = new Transaction(challenge.transactionXDR, Networks.TESTNET);

    expect(tx.memo.type).toBe('none');
    expect(tx.memo.value).toBeNull();
  });

  it('throws InvalidClientAddressError when clientAddress is not a valid Stellar Ed25519 public key', () => {
    const serverKeypair = Keypair.random();
    const invalidAddress = 'invalid-address';

    expect(() => generateChallenge(invalidAddress, serverKeypair)).toThrow(
      InvalidClientAddressError,
    );
  });

  it('throws ServerKeypairCannotSignError when serverKeypair has no secret key', () => {
    const publicOnly = Keypair.fromPublicKey(Keypair.random().publicKey());

    expect(() => generateChallenge(Keypair.random().publicKey(), publicOnly)).toThrow(
      ServerKeypairCannotSignError,
    );
  });

  it('warns when using default homeDomain in production environment (issue #303)', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();
    const mockLogger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn() };

    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      generateChallenge(clientKeypair.publicKey(), serverKeypair, {
        networkPassphrase: Networks.TESTNET,
        logger: mockLogger as any,
      });

      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('default homeDomain'),
        expect.anything(),
      );
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it('does not warn when an explicit homeDomain is provided', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();
    const mockLogger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn() };

    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      generateChallenge(clientKeypair.publicKey(), serverKeypair, {
        homeDomain: 'example.com',
        webAuthDomain: 'example.com',
        networkPassphrase: Networks.TESTNET,
        logger: mockLogger as any,
      });

      expect(mockLogger.warn).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it('does not warn in development environment even with default homeDomain', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();
    const mockLogger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn() };

    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';

    try {
      generateChallenge(clientKeypair.publicKey(), serverKeypair, {
        networkPassphrase: Networks.TESTNET,
        logger: mockLogger as any,
      });

      expect(mockLogger.warn).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it('does not warn in test environment even with default homeDomain', () => {
    const serverKeypair = Keypair.random();
    const clientKeypair = Keypair.random();
    const mockLogger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn() };

    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';

    try {
      generateChallenge(clientKeypair.publicKey(), serverKeypair, {
        networkPassphrase: Networks.TESTNET,
        logger: mockLogger as any,
      });

      expect(mockLogger.warn).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it.each(['https://example.com', 'example.com/', 'example.com/path', 'exa mple.com'])(
    'rejects non-bare homeDomain %p',
    (bad) => {
      expect(() =>
        generateChallenge(Keypair.random().publicKey(), Keypair.random(), { homeDomain: bad }),
      ).toThrow(InvalidDomainError);
    },
  );

  it('rejects a fractional timeoutSec with InvalidTimeoutError', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), { timeoutSec: 1.5 }),
    ).toThrow(InvalidTimeoutError);
  });

  it('rejects a non-bare webAuthDomain', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        homeDomain: 'example.com',
        webAuthDomain: 'https://example.com',
      }),
    ).toThrow(InvalidDomainError);
  });

  it.each(['abc', '12abc', '-1', '1.5', '', '18446744073709551616'])(
    'rejects invalid memo %p with InvalidMemoError',
    (memo) => {
      expect(() =>
        generateChallenge(Keypair.random().publicKey(), Keypair.random(), { memo }),
      ).toThrow(InvalidMemoError);
    },
  );

  it('accepts a valid uint64 memo', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        memo: '18446744073709551615',
      }),
    ).not.toThrow();
  });

  it('rejects clientDomain without clientSigningKey', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        clientDomain: 'wallet.example.com',
      } as any),
    ).toThrow(/clientDomain and clientSigningKey must both be provided together/);
  });

  it('rejects clientSigningKey without clientDomain', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        clientSigningKey: Keypair.random().publicKey(),
      } as any),
    ).toThrow(/clientDomain and clientSigningKey must both be provided together/);
  });

  it('rejects a non-bare clientDomain', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        clientDomain: 'https://wallet.example.com',
        clientSigningKey: Keypair.random().publicKey(),
      }),
    ).toThrow(InvalidDomainError);
  });

  it('rejects an invalid clientSigningKey', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        clientDomain: 'wallet.example.com',
        clientSigningKey: 'not-a-key',
      }),
    ).toThrow(/clientSigningKey must be a valid Stellar Ed25519 public key/);
  });

  it('accepts a valid clientDomain and clientSigningKey pair', () => {
    expect(() =>
      generateChallenge(Keypair.random().publicKey(), Keypair.random(), {
        clientDomain: 'wallet.example.com',
        clientSigningKey: Keypair.random().publicKey(),
      }),
    ).not.toThrow();
  });
});

describe('resolveHomeDomain', () => {
  const configured = ['example.com', 'other.example.org'];

  it('returns a requested domain that is configured', () => {
    expect(resolveHomeDomain('other.example.org', configured)).toBe('other.example.org');
  });

  it('rejects a domain that is not configured', () => {
    expect(() => resolveHomeDomain('evil.example.net', configured)).toThrow(UnknownHomeDomainError);
  });

  it('falls back to the first configured domain when the param is missing', () => {
    expect(resolveHomeDomain(undefined, configured)).toBe('example.com');
    expect(resolveHomeDomain(null, configured)).toBe('example.com');
    expect(resolveHomeDomain('', configured)).toBe('example.com');
  });

  it('accepts a single configured domain given as a string', () => {
    expect(resolveHomeDomain(undefined, 'example.com')).toBe('example.com');
    expect(resolveHomeDomain('example.com', 'example.com')).toBe('example.com');
    expect(() => resolveHomeDomain('other.com', 'example.com')).toThrow(UnknownHomeDomainError);
  });
});
