/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * Tests for isValidStellarAddress utility.
 * Issue #125: Add a shared TypeScript utility type/package for cross-package
 * Stellar address validation.
 */

import { Keypair } from '@stellar/stellar-sdk';
import {
  isValidStellarAddress,
  isValidContractAddress,
  isValidScreeningAddress,
  normalizeStellarAddress,
  resolveFederationAddress,
  clearFederationCache,
  ok,
  err,
  isOk,
  isErr,
  type Result,
} from '../src/index';

describe('isValidStellarAddress', () => {
  it('returns true for a valid Ed25519 public key (G... prefix)', () => {
    const validAddress = Keypair.random().publicKey();
    expect(isValidStellarAddress(validAddress)).toBe(true);
  });

  it('returns false for an empty string', () => {
    expect(isValidStellarAddress('')).toBe(false);
  });

  it('returns false for a string with an invalid prefix', () => {
    expect(isValidStellarAddress('MAAZI4T7S6XNVW5RQFYNLJNHVBRFXRWUN5Q3NXPKV2HCEHZ3Y7WV2QHJR')).toBe(
      false,
    );
  });

  it('returns false for a string that is too short', () => {
    expect(isValidStellarAddress('GABC')).toBe(false);
  });

  it('returns false for a string with lowercase letters in the payload', () => {
    expect(isValidStellarAddress('GaaZI4T7S6XNVW5RQFYNLJNHVBRFXRWUN5Q3NXPKV2HCEHZ3Y7WV2QHJR')).toBe(
      false,
    );
  });

  it('returns false for a random non-Stellar string', () => {
    expect(isValidStellarAddress('not-a-stellar-address')).toBe(false);
  });
});

describe('contract and screening address validation', () => {
  const CONTRACT = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

  it('accepts a valid C... contract address', () => {
    expect(isValidContractAddress(CONTRACT)).toBe(true);
    expect(isValidScreeningAddress(CONTRACT)).toBe(true);
    expect(isValidStellarAddress(CONTRACT)).toBe(false);
  });

  it('accepts G... account addresses for screening', () => {
    const account = Keypair.random().publicKey();
    expect(isValidScreeningAddress(account)).toBe(true);
  });

  it('rejects invalid C... addresses and muxed accounts', () => {
    expect(isValidScreeningAddress('CBADEXAMPLE')).toBe(false);
    expect(
      isValidScreeningAddress('MAAZI4T7S6XNVW5RQFYNLJNHVBRFXRWUN5Q3NXPKV2HCEHZ3Y7WV2QHJR'),
    ).toBe(false);
  });

  it('normalizes a padded lowercase contract address to a valid screening address', () => {
    expect(isValidScreeningAddress(normalizeStellarAddress(` ${CONTRACT.toLowerCase()} `))).toBe(
      true,
    );
  });
});

describe('normalizeStellarAddress', () => {
  const address = Keypair.random().publicKey();

  it('trims surrounding whitespace', () => {
    expect(normalizeStellarAddress(`  ${address}\t\n`)).toBe(address);
  });

  it('uppercases a lowercase address', () => {
    expect(normalizeStellarAddress(address.toLowerCase())).toBe(address);
  });

  it('maps mixed-case and padded input to one canonical, valid address', () => {
    const messy = ` ${address.slice(0, 20).toLowerCase()}${address.slice(20)} `;
    expect(normalizeStellarAddress(messy)).toBe(address);
    expect(isValidStellarAddress(normalizeStellarAddress(messy))).toBe(true);
  });

  it('does not validate: garbage stays invalid after normalizing', () => {
    expect(isValidStellarAddress(normalizeStellarAddress(' not-a-stellar-address '))).toBe(false);
  });
});

describe('resolveFederationAddress', () => {
  const accountId = Keypair.random().publicKey();
  const FEDERATION_URL = 'https://fed.example.com/federation';

  /**
   * Routes the stellar.toml request and the SEP-2 federation request to
   * separate canned responses, like a real domain + federation server.
   */
  function mockFederation(
    federationBody: unknown,
    init: { ok?: boolean; status?: number } = {},
  ): jest.Mock {
    return jest.fn(async (url: string) => {
      if (String(url).includes('/.well-known/stellar.toml')) {
        return {
          ok: true,
          status: 200,
          text: async () => `FEDERATION_SERVER = "${FEDERATION_URL}"\n`,
        };
      }
      return {
        ok: init.ok ?? true,
        status: init.status ?? 200,
        json: async () => federationBody,
      };
    });
  }

  const resolve = (address: string, fetchMock: jest.Mock) =>
    resolveFederationAddress(address, { fetch: fetchMock as unknown as typeof fetch });

  beforeEach(() => {
    clearFederationCache();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('resolves name*domain.com to an account id via stellar.toml discovery', async () => {
    const fetchMock = mockFederation({ account_id: accountId });

    const result = await resolve('alice*example.com', fetchMock);

    expect(result).toEqual({ ok: true, value: accountId });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://example.com/.well-known/stellar.toml');
    const federationUrl = new URL(String(fetchMock.mock.calls[1][0]));
    expect(federationUrl.origin + federationUrl.pathname).toBe(FEDERATION_URL);
    expect(federationUrl.searchParams.get('type')).toBe('name');
    expect(federationUrl.searchParams.get('q')).toBe('alice*example.com');
  });

  it('caches successful resolutions so the second call does not hit the network', async () => {
    const fetchMock = mockFederation({ account_id: accountId });

    expect(await resolve('alice*example.com', fetchMock)).toEqual({ ok: true, value: accountId });
    expect(await resolve('alice*example.com', fetchMock)).toEqual({ ok: true, value: accountId });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('expires cached entries after the TTL', async () => {
    const fetchMock = mockFederation({ account_id: accountId });

    await resolve('alice*example.com', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const nowSpy = jest.spyOn(Date, 'now');
    nowSpy.mockReturnValue(Date.now() + 10 * 60 * 1000);

    await resolve('alice*example.com', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('rejects addresses that are not in name*domain.com format without network calls', async () => {
    const fetchMock = mockFederation({ account_id: accountId });

    for (const bad of ['not-a-federation-address', 'alice@example.com', '*example.com']) {
      const result = await resolve(bad, fetchMock);
      expect(isErr(result) && result.error.code).toBe('INVALID_ADDRESS');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns FEDERATION_LOOKUP_FAILED when the federation server responds with an error status', async () => {
    const result = await resolve(
      'alice*example.com',
      mockFederation({}, { ok: false, status: 500 }),
    );
    expect(isErr(result) && result.error.code).toBe('FEDERATION_LOOKUP_FAILED');
  });

  it('returns an error when the federation response has no account_id', async () => {
    const result = await resolve('alice*example.com', mockFederation({}));
    expect(isErr(result)).toBe(true);
  });

  it('does not cache failed resolutions', async () => {
    const failing = mockFederation({}, { ok: false, status: 500 });
    expect(isErr(await resolve('alice*example.com', failing))).toBe(true);

    const succeeding = mockFederation({ account_id: accountId });
    expect(await resolve('alice*example.com', succeeding)).toEqual({ ok: true, value: accountId });
    expect(succeeding).toHaveBeenCalledTimes(2);
  });
});

describe('Result helpers', () => {
  it('ok() builds a success result', () => {
    const result = ok(42);
    expect(result.ok).toBe(true);
    expect(isOk(result)).toBe(true);
    expect(isErr(result)).toBe(false);
    if (isOk(result)) {
      expect(result.value).toBe(42);
    }
  });

  it('err() builds a failure result', () => {
    const result = err(new Error('boom'));
    expect(result.ok).toBe(false);
    expect(isErr(result)).toBe(true);
    expect(isOk(result)).toBe(false);
    if (isErr(result)) {
      expect(result.error.message).toBe('boom');
    }
  });

  it('narrows the union type via isOk/isErr', () => {
    const result: Result<number, string> = Math.random() > 2 ? ok(1) : err('nope');

    if (isOk(result)) {
      const value: number = result.value;
      expect(value).toBe(1);
    } else {
      const error: string = result.error;
      expect(error).toBe('nope');
    }
  });

  it('preserves falsy success values', () => {
    const result = ok(0);
    expect(isOk(result)).toBe(true);
    if (isOk(result)) {
      expect(result.value).toBe(0);
    }
  });
});
