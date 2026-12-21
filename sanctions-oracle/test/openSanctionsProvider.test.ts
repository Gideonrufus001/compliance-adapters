/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { Keypair } from '@stellar/stellar-sdk';
import { OpenSanctionsProvider } from '../src/openSanctionsProvider';

const SANCTIONED = Keypair.random().publicKey();
const OTHER_SANCTIONED = Keypair.random().publicKey();
const CLEAN = Keypair.random().publicKey();

const searchResponse = {
  results: [
    {
      id: 'os-1',
      datasets: ['us_ofac_sdn'],
      properties: { cryptoWalletAddress: [SANCTIONED, OTHER_SANCTIONED] },
    },
    {
      id: 'os-2',
      datasets: ['crypto'],
      // Non-Stellar identifier must never count as a Stellar match.
      properties: { cryptoWalletAddress: ['1BoatSLRHtKNngkdXEeobR76b53LETtpyT'] },
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeProvider(fetchImpl: jest.Mock, extra: Record<string, unknown> = {}) {
  return new OpenSanctionsProvider({
    apiKey: 'test-key',
    fetchImpl: fetchImpl as unknown as typeof fetch,
    ...extra,
  });
}

describe('OpenSanctionsProvider', () => {
  it('flags a Stellar address listed on a matching entity, with the dataset as source', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => jsonResponse(searchResponse));
    const result = await makeProvider(fetchImpl).checkAddress(SANCTIONED);
    expect(result).toEqual({ flagged: true, source: 'opensanctions:us_ofac_sdn' });
  });

  it('does not flag an address that no returned entity lists', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => jsonResponse(searchResponse));
    const result = await makeProvider(fetchImpl).checkAddress(CLEAN);
    expect(result.flagged).toBe(false);
  });

  it('rejects non-Stellar identifiers without querying the API', async () => {
    const fetchImpl = jest.fn();
    const result = await makeProvider(fetchImpl).checkAddress('1BoatSLRHtKNngkdXEeobR76b53LETtpyT');
    expect(result.flagged).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends the API key and omits it when not configured', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => jsonResponse(searchResponse));
    await makeProvider(fetchImpl).checkAddress(SANCTIONED);
    expect(new Headers(fetchImpl.mock.calls[0][1].headers).get('authorization')).toBe(
      'ApiKey test-key',
    );

    const prev = process.env.OPENSANCTIONS_API_KEY;
    delete process.env.OPENSANCTIONS_API_KEY;
    try {
      const anon = jest.fn().mockImplementation(async () => jsonResponse(searchResponse));
      await new OpenSanctionsProvider({ fetchImpl: anon as unknown as typeof fetch }).checkAddress(
        SANCTIONED,
      );
      expect(new Headers(anon.mock.calls[0][1].headers).get('authorization')).toBeNull();
    } finally {
      if (prev !== undefined) process.env.OPENSANCTIONS_API_KEY = prev;
    }
  });

  it('caches per-address results until the TTL expires', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => jsonResponse(searchResponse));
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const provider = makeProvider(fetchImpl, { cacheTtlMs: 1000 });
      await provider.checkAddress(SANCTIONED);
      await provider.checkAddress(SANCTIONED);
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_001_500);
      await provider.checkAddress(SANCTIONED);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('throws on HTTP errors and does not cache the failure', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse(searchResponse));
    const provider = makeProvider(fetchImpl);

    await expect(provider.checkAddress(SANCTIONED)).rejects.toThrow('status 500');
    expect((await provider.checkAddress(SANCTIONED)).flagged).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
