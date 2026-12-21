/// <reference types="jest" />

import { Keypair } from '@stellar/stellar-sdk';
import type { NextFunction, Request, Response } from 'express';
import { authenticateRequest, createSep10Middleware } from '../src/middleware';
import { getErrorStatus, SEP10_ERROR_STATUS } from '../src/errors';
import * as verifyModule from '../src/verify';

const options = {
  serverAccountId: Keypair.random().publicKey(),
  homeDomains: 'example.com',
  webAuthDomain: 'example.com',
};

describe('SEP10_ERROR_STATUS / getErrorStatus', () => {
  it('maps middleware codes to their HTTP status', () => {
    expect(getErrorStatus('missing_token')).toBe(401);
    expect(getErrorStatus('malformed_token')).toBe(401);
    expect(getErrorStatus('token_too_large')).toBe(401);
    expect(getErrorStatus('invalid_token')).toBe(401);
    expect(getErrorStatus('token_revoked')).toBe(401);
    expect(getErrorStatus('account_load_failed')).toBe(503);
  });

  it('maps rate limit and router codes to their HTTP status', () => {
    expect(getErrorStatus('rate_limit_exceeded')).toBe(429);
    for (const code of [
      'missing_account',
      'invalid_account',
      'invalid_home_domain',
      'client_domain_unsupported',
      'invalid_client_domain',
      'invalid_memo',
      'invalid_domain',
      'missing_transaction',
      'transaction_too_large',
      'invalid_transaction',
    ] as const) {
      expect(getErrorStatus(code)).toBe(400);
    }
  });

  it('covers every Sep10ErrorCode in the shared map', () => {
    expect(Object.keys(SEP10_ERROR_STATUS).sort()).toEqual(
      [
        'account_load_failed',
        'client_domain_unsupported',
        'invalid_account',
        'invalid_client_domain',
        'invalid_domain',
        'invalid_home_domain',
        'invalid_memo',
        'invalid_token',
        'invalid_transaction',
        'malformed_token',
        'missing_account',
        'missing_token',
        'missing_transaction',
        'rate_limit_exceeded',
        'token_revoked',
        'token_too_large',
        'transaction_too_large',
      ].sort(),
    );
  });
});

describe('authenticateRequest structured error codes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns code missing_token for a missing header', async () => {
    const result = await authenticateRequest({}, options);
    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        error: 'invalid_request',
        code: 'missing_token',
      }),
    );
  });

  it('returns code malformed_token for a token with internal whitespace', async () => {
    const result = await authenticateRequest({ authorization: 'Bearer a b' }, options);
    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        code: 'malformed_token',
        reason: 'malformed bearer token',
      }),
    );
  });

  it('returns code token_too_large for an oversized token', async () => {
    const result = await authenticateRequest(
      { authorization: 'Bearer abcd' },
      { ...options, maxTokenLength: 3 },
    );
    expect(result).toEqual(expect.objectContaining({ ok: false, code: 'token_too_large' }));
  });

  it('returns code invalid_token when challenge verification fails', async () => {
    jest.spyOn(verifyModule, 'verifyChallenge').mockResolvedValue({
      valid: false,
      address: '',
      error: 'Transaction has expired',
      errorCode: 'CHALLENGE_EXPIRED',
    });
    const result = await authenticateRequest({ authorization: 'Bearer some-xdr' }, options);
    expect(result).toEqual(expect.objectContaining({ ok: false, code: 'invalid_token' }));
  });

  it('returns code account_load_failed when the account loader fails', async () => {
    jest.spyOn(verifyModule, 'verifyChallenge').mockResolvedValue({
      valid: false,
      address: '',
      error: 'sep10-auth: failed to load client account',
      errorCode: 'ACCOUNT_LOAD_FAILED',
    });
    const result = await authenticateRequest({ authorization: 'Bearer some-xdr' }, options);
    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        code: 'account_load_failed',
        reason: 'account_load_failed',
      }),
    );
  });

  it('returns code token_revoked when the address is revoked', async () => {
    jest.spyOn(verifyModule, 'verifyChallenge').mockResolvedValue({
      valid: true,
      address: Keypair.random().publicKey(),
    });
    const result = await authenticateRequest(
      { authorization: 'Bearer some-xdr' },
      {
        ...options,
        revocationStore: {
          isRevoked: jest.fn().mockResolvedValue(true),
          revoke: jest.fn(),
          unrevoke: jest.fn(),
        },
      },
    );
    expect(result).toEqual(expect.objectContaining({ ok: false, code: 'token_revoked' }));
  });
});

describe('createSep10Middleware uses structured error codes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns 503 based on the account_load_failed code', async () => {
    jest.spyOn(verifyModule, 'verifyChallenge').mockResolvedValue({
      valid: false,
      address: '',
      error: 'sep10-auth: failed to load client account',
      errorCode: 'ACCOUNT_LOAD_FAILED',
    });
    const res = {} as Response;
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    res.set = jest.fn().mockReturnValue(res);
    const req = {
      header: () => 'Bearer some-xdr',
      ip: '127.0.0.1',
      path: '/me',
    } as unknown as Request;

    await createSep10Middleware(options)(req, res, jest.fn() as unknown as NextFunction);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      error: 'account lookup unavailable',
      code: 'account_load_failed',
      details: { reason: 'account_load_failed' },
    });
  });
});
