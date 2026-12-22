///<reference types="jest" />
import { Keypair } from '@stellar/stellar-sdk';
import { signJwt, verifyJwt } from '../src/jwt';
import { createJwtMiddleware } from '../src/middleware';
import type { NextFunction, Request, Response } from 'express';
import type { RevocationStore } from '../src/revocation';

const secret = 'test-jwt-secret';
const address = Keypair.random().publicKey();

function makeReq(authHeader: string | undefined): Request {
  return {
    header: (name: string) => (name === 'Authorization' ? authHeader : undefined),
    ip: '127.0.0.1',
    path: '/protected',
  } as unknown as Request;
}

function makeRes(): Response {
  const res = {} as Response;
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('JWT helpers and middleware', () => {
  it('verifies signed token claims and rejects invalid signatures and issuers', () => {
    const token = signJwt(address, { secret, issuer: 'test', expiresInSeconds: 60 });
    expect(verifyJwt(token, { secret, issuer: 'test' })?.sub).toBe(address);
    expect(verifyJwt(token, { secret: 'wrong', issuer: 'test' })).toBeNull();
    expect(verifyJwt(token, { secret, issuer: 'wrong' })).toBeNull();
  });

  it('sets req.stellarAddress for a valid bearer JWT', async () => {
    const token = signJwt(address, { secret });
    const req = makeReq(`Bearer ${token}`);
    const res = makeRes();
    const next = jest.fn() as unknown as NextFunction;
    await createJwtMiddleware({ secret })(req, res, next);
    expect(req.stellarAddress).toBe(address);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('rejects revoked addresses', async () => {
    const store: RevocationStore = {
      isRevoked: jest.fn().mockResolvedValue(true),
      revoke: jest.fn(),
      unrevoke: jest.fn(),
    };
    const res = makeRes();
    const next = jest.fn() as unknown as NextFunction;
    await createJwtMiddleware({ secret, revocationStore: store })(
      makeReq(`Bearer ${signJwt(address, { secret })}`), res, next,
    );
    expect(store.isRevoked).toHaveBeenCalledWith(address);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});
